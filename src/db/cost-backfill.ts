import fs from 'node:fs';
import path from 'node:path';
import type { ArtifactStore } from '../storage/artifacts.js';
import type { CaptionTrack, RecordCostEventInput } from '../types.js';
import { COST_TABLE_USD, estimateImageCostUsd } from '../utils/cost.js';
import type { CasuloRepository } from './repository.js';

export interface BackfillDefaults {
  llmModel?: string;
  imageModel?: string;
  ttsModel?: string;
  videoModel?: string;
}

export interface BackfillResult {
  runsBackfilled: number;
  eventsInserted: number;
}

function roundUsd(value: number): number {
  return Number(value.toFixed(6));
}

async function listSceneFiles(scenesDir: string): Promise<{ pngs: string[]; mp4s: string[] }> {
  try {
    const entries = await fs.promises.readdir(scenesDir);
    return {
      pngs: entries.filter((f) => /^scene-\d+\.png$/i.test(f)).sort(),
      mp4s: entries.filter((f) => /^scene-\d+\.mp4$/i.test(f)).sort(),
    };
  } catch {
    return { pngs: [], mp4s: [] };
  }
}

async function tryReadCaptionSource(store: ArtifactStore, runId: string): Promise<string | null> {
  try {
    const captions = await store.readJson<CaptionTrack>(runId, 'captions.json');
    return captions?.source ?? null;
  } catch {
    return null;
  }
}

export async function backfillHistoricalCostEvents(
  repo: CasuloRepository,
  store: ArtifactStore,
  defaults: BackfillDefaults = {},
): Promise<BackfillResult> {
  const defaultLlm = defaults.llmModel ?? 'gemini-3.5-flash-lite';
  const defaultImage = defaults.imageModel ?? 'gemini-2.5-flash-image';
  const defaultTts = defaults.ttsModel ?? 'gemini-2.5-flash-preview-tts';
  const defaultVideo = defaults.videoModel ?? 'fal.ai (legado)';

  const runs = repo.listAllRuns();
  let runsBackfilled = 0;
  let eventsInserted = 0;

  for (const run of runs) {
    const targetTotal = roundUsd(Number(run.estimatedCostUsd ?? 0));
    if (!(targetTotal > 0)) {
      continue;
    }
    if (repo.listCostEventsForRun(run.id).length > 0) {
      continue;
    }

    const runDir = store.getRunDir(run.id);
    const llmModel = run.overridesJson?.llmModel ?? defaultLlm;
    const imageModel = run.overridesJson?.imageModel ?? defaultImage;
    const ttsModel = defaultTts;
    const videoModel = run.overridesJson?.videoModel ?? defaultVideo;
    const createdAt = run.createdAt;

    const events: Array<Omit<RecordCostEventInput, 'runId'>> = [];
    let remaining = targetTotal;

    const allocate = (
      stage: RecordCostEventInput['stage'],
      tool: RecordCostEventInput['tool'],
      model: string,
      desiredUsd: number,
    ): void => {
      if (desiredUsd === 0) {
        events.push({ stage, tool, model, amountUsd: 0, isEstimatedBackfill: true, createdAt });
        return;
      }
      if (remaining <= 0.000001) {
        return;
      }
      const amount = roundUsd(Math.min(remaining, desiredUsd));
      remaining = roundUsd(Math.max(0, remaining - amount));
      events.push({ stage, tool, model, amountUsd: amount, isEstimatedBackfill: true, createdAt });
    };

    const hasResearch = store.exists(path.join(runDir, 'research.json'));
    const hasScript = store.exists(path.join(runDir, 'script.json'));
    const hasNarration = store.exists(path.join(runDir, 'narration.wav'));
    const captionSource = await tryReadCaptionSource(store, run.id);
    const { pngs, mp4s } = await listSceneFiles(path.join(runDir, 'scenes'));
    const isPublished =
      run.status === 'PUBLISHED' ||
      run.status === 'UPLOADED_PRIVATE' ||
      Boolean(repo.getPublishedByRunId(run.id));

    const hasAnyArtifact =
      hasResearch || hasScript || hasNarration || pngs.length > 0 || mp4s.length > 0;

    if (hasAnyArtifact) {
      if (hasResearch) {
        allocate(
          'pesquisa',
          'gemini_search',
          llmModel,
          llmModel.includes('pro')
            ? COST_TABLE_USD.gemini_pro_text
            : COST_TABLE_USD.gemini_flash_search,
        );
      }

      if (hasScript) {
        allocate(
          'roteiro',
          'gemini_llm',
          llmModel,
          llmModel.includes('pro')
            ? COST_TABLE_USD.gemini_pro_text
            : COST_TABLE_USD.gemini_flash_text,
        );
      }

      if (hasNarration) {
        allocate('narracao', 'gemini_tts', ttsModel, COST_TABLE_USD.gemini_tts);
        if (captionSource === 'groq') {
          allocate('narracao', 'groq_whisper', 'whisper-large-v3-turbo', 0);
        }
      }

      if (isPublished) {
        allocate(
          'publicacao',
          'gemini_llm',
          llmModel,
          llmModel.includes('pro')
            ? COST_TABLE_USD.gemini_pro_text
            : COST_TABLE_USD.gemini_flash_text,
        );
      }

      if (pngs.length > 0) {
        const unitImageCost = estimateImageCostUsd(imageModel, 1);
        for (let i = 0; i < pngs.length; i++) {
          allocate('imagens', 'gemini_image', imageModel, unitImageCost);
        }
      }

      if (mp4s.length > 0 && remaining > 0.000001) {
        const perClip = roundUsd(remaining / mp4s.length);
        for (let i = 0; i < mp4s.length; i++) {
          const isLast = i === mp4s.length - 1;
          const amount = isLast ? remaining : perClip;
          allocate('animacao_ia', 'fal_video', videoModel, amount);
        }
      }
    }

    if (remaining > 0.000001 || events.length === 0) {
      allocate('legado', 'legacy', 'histórico', remaining);
    }

    const inserted = repo.insertBackfillCostEvents(run.id, events);
    if (inserted > 0) {
      runsBackfilled += 1;
      eventsInserted += inserted;
    }
  }

  return { runsBackfilled, eventsInserted };
}
