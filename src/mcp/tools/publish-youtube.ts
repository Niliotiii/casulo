import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ResearchDossier, ScriptStoryboard } from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { GeminiProvider } from '../../providers/gemini.js';
import type { YouTubePublisher } from '../../providers/youtube.js';
import { extractVideoThumbnail } from '../../media/ffmpeg.js';
import { estimateCostUsd } from '../../utils/cost.js';

const MAX_TITLE_LENGTH = 70;

export const publishYoutubeShortInputSchema = z.object({
  runId: z.string().min(1),
  title: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  hashtags: z.array(z.string().min(1)).optional(),
  privacyStatus: z.enum(['public', 'unlisted', 'private']).optional(),
  llmModel: z.string().optional(),
});

export type PublishYoutubeShortInput = z.input<typeof publishYoutubeShortInputSchema>;

export interface PublishYoutubeShortOutput {
  videoId: string;
  url: string;
  studioUrl: string;
  title: string;
  actualPrivacyStatus: string;
  publishedAt: string;
  thumbnailApplied?: boolean;
  thumbnailWarning?: string;
}

export interface PublishYoutubeShortDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  youtube: YouTubePublisher;
  gemini: GeminiProvider;
  extractThumbnail?: (
    videoPath: string,
    outputJpegPath: string,
    timestampSec?: number,
  ) => Promise<string>;
}

const generatedMetadataSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  hashtags: z.array(z.string().min(1)).min(1),
});

function clampTitle(rawTitle: string, maxLength = MAX_TITLE_LENGTH): string {
  const cleaned = rawTitle.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  const sliced = cleaned.slice(0, maxLength).trimEnd();
  const lastSpace = sliced.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLength * 0.6)) {
    return sliced.slice(0, lastSpace).trimEnd();
  }
  return sliced;
}

function normalizeHashtags(rawHashtags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of rawHashtags) {
    const cleaned = raw.trim().replace(/^#+/, '').replace(/\s+/g, '');
    if (!cleaned) {
      continue;
    }
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    result.push(`#${lower === 'shorts' ? 'Shorts' : cleaned}`);
  }

  if (!seen.has('shorts')) {
    result.unshift('#Shorts');
  }

  return result.slice(0, 5);
}

async function tryReadJson<T>(store: ArtifactStore, runId: string, filename: string): Promise<T | null> {
  try {
    return await store.readJson<T>(runId, filename);
  } catch {
    return null;
  }
}

function buildMetadataPrompt(params: {
  topic: string;
  category: string;
  hookFormula?: string | null;
  script: ScriptStoryboard | null;
  research: ResearchDossier | null;
}): string {
  const sourcesText =
    params.research?.facts
      .slice(0, 4)
      .map((fact) => `- ${fact.sourceTitle || fact.sourceUrl}: ${fact.sourceUrl}`)
      .join('\n') ?? '- (sem fontes registradas)';

  return [
    'Gere metadados otimizados para YouTube Shorts em Português do Brasil (pt-BR).',
    `Categoria: ${params.category}`,
    `Tema: ${params.topic}`,
    params.hookFormula ? `Gancho: ${params.hookFormula}` : undefined,
    params.research?.summary ? `Resumo da pesquisa: ${params.research.summary}` : undefined,
    params.script?.narrationText ? `Narração: ${params.script.narrationText}` : undefined,
    '',
    'Fontes principais:',
    sourcesText,
    '',
    'Regras obrigatórias:',
    '- "title": título curto e chamativo com NO MÁXIMO 70 caracteres.',
    '- "description": descrição concisa com resumo factual e citação das fontes principais.',
    '- "hashtags": lista com 3 a 5 hashtags relevantes incluindo obrigatoriamente "#Shorts".',
    '',
    'Responda EXCLUSIVAMENTE com JSON válido: { "title": string, "description": string, "hashtags": string[] }',
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n');
}

export async function publishYoutubeShort(
  deps: PublishYoutubeShortDeps,
  rawInput: PublishYoutubeShortInput,
): Promise<PublishYoutubeShortOutput> {
  const input = publishYoutubeShortInputSchema.parse(rawInput);

  const run = deps.repo.getRun(input.runId);
  if (!run || run.status !== 'APPROVED') {
    throw new Error(
      `Cannot publish run "${input.runId}": run must be in APPROVED status (current: ${run?.status ?? 'missing'})`,
    );
  }

  const videoPath = deps.store.getOutputVideoPath(input.runId, run.version);
  if (!deps.store.exists(videoPath)) {
    throw new Error(
      `Rendered video not found for run "${input.runId}" (v${run.version}): ${videoPath}`,
    );
  }

  deps.repo.updateRun(input.runId, { status: 'PUBLISHING', lastError: null });

  try {
    const [script, research] = await Promise.all([
      tryReadJson<ScriptStoryboard>(deps.store, input.runId, 'script.json'),
      tryReadJson<ResearchDossier>(deps.store, input.runId, 'research.json'),
    ]);

    const topic = run.topic ?? research?.topic ?? input.runId;
    const needsMetadata = !input.title || !input.description || !input.hashtags;

    let generated: z.infer<typeof generatedMetadataSchema> | null = null;
    if (needsMetadata) {
      const rawGenerated = await deps.gemini.generateStructuredJson({
        prompt: buildMetadataPrompt({
          topic,
          category: run.category,
          hookFormula: run.hookFormula,
          script,
          research,
        }),
        schema: generatedMetadataSchema,
        model: input.llmModel,
        temperature: 0.5,
      });
      generated = generatedMetadataSchema.parse(rawGenerated);

      const resolvedLlmModel =
        input.llmModel ?? deps.gemini.defaultLlmModel ?? 'gemini-3.5-flash-lite';
      const costKind = resolvedLlmModel.includes('pro') ? 'gemini_pro_text' : 'gemini_flash_text';
      deps.repo.recordCostEvent({
        runId: input.runId,
        stage: 'publicacao',
        tool: 'gemini_llm',
        model: resolvedLlmModel,
        amountUsd: estimateCostUsd(costKind),
      });
    }

    const title = clampTitle(input.title ?? generated!.title);
    const baseDescription = (input.description ?? generated!.description).trim();
    const hashtags = normalizeHashtags(input.hashtags ?? generated!.hashtags);
    const finalDescription = /#shorts\b/i.test(baseDescription)
      ? baseDescription
      : `${baseDescription}\n\n${hashtags.join(' ')}`;
    const tags = hashtags.map((tag) => tag.replace(/^#/, ''));
    const requestedPrivacy = input.privacyStatus ?? 'public';

    const uploadResult = await deps.youtube.uploadShort({
      videoPath,
      title,
      description: finalDescription,
      tags,
      privacyStatus: requestedPrivacy,
    });

    const finalStatus =
      requestedPrivacy === 'public' && uploadResult.actualPrivacyStatus === 'private'
        ? 'UPLOADED_PRIVATE'
        : 'PUBLISHED';

    deps.repo.updateRun(input.runId, {
      status: finalStatus,
      lastError: null,
    });

    deps.repo.recordPublished({
      runId: input.runId,
      category: run.category,
      topic,
      hookFormula: run.hookFormula ?? '',
      youtubeVideoId: uploadResult.videoId,
      youtubeUrl: uploadResult.url,
      title,
      publishedAt: uploadResult.publishedAt,
    });

    let thumbnailApplied: boolean | undefined;
    let thumbnailWarning: string | undefined;

    if (typeof deps.youtube.setThumbnail === 'function') {
      try {
        const extractFn = deps.extractThumbnail ?? extractVideoThumbnail;
        const candidateJpeg = path.join(deps.store.getRunDir(input.runId), 'thumbnail.jpg');
        let thumbnailPath: string | null = null;
        try {
          thumbnailPath = await extractFn(videoPath, candidateJpeg, 0.5);
        } catch {
          const fallbackScene1 = deps.store.getScenePath(input.runId, 1, 'png');
          if (deps.store.exists(fallbackScene1)) {
            const sizeBytes = fs.statSync(fallbackScene1).size;
            if (sizeBytes < 2_000_000) {
              thumbnailPath = fallbackScene1;
            } else {
              try {
                const compressed = await extractFn(fallbackScene1, candidateJpeg, 0);
                if (fs.existsSync(compressed) && fs.statSync(compressed).size < 2_000_000) {
                  thumbnailPath = compressed;
                }
              } catch {
                thumbnailWarning =
                  'Fallback scene-1.png excede o limite de 2 MB do YouTube e não pôde ser comprimido.';
              }
            }
          }
        }

        if (!thumbnailPath) {
          thumbnailApplied = false;
          thumbnailWarning =
            thumbnailWarning ??
            'Não foi possível extrair o frame nem localizar scene-1.png (< 2 MB) para miniatura.';
          console.warn(`[publish] Thumbnail warning for ${uploadResult.videoId}: ${thumbnailWarning}`);
        } else {
          const processed =
            typeof deps.youtube.waitForVideoProcessed === 'function'
              ? await deps.youtube.waitForVideoProcessed(uploadResult.videoId)
              : true;

          if (!processed) {
            thumbnailApplied = false;
            thumbnailWarning =
              'O processamento do vídeo no YouTube falhou ou excedeu o tempo limite; miniatura não aplicada.';
            console.warn(
              `[publish] Thumbnail warning for ${uploadResult.videoId}: ${thumbnailWarning}`,
            );
          } else {
            await deps.youtube.setThumbnail(uploadResult.videoId, thumbnailPath);
            thumbnailApplied = true;
          }
        }
      } catch (thumbErr) {
        const msg = thumbErr instanceof Error ? thumbErr.message : String(thumbErr);
        console.warn(`[publish] Thumbnail warning for ${uploadResult.videoId}: ${msg}`);
        thumbnailApplied = false;
        thumbnailWarning = msg;
      }
    }

    return {
      videoId: uploadResult.videoId,
      url: uploadResult.url,
      studioUrl: uploadResult.studioUrl,
      title,
      actualPrivacyStatus: uploadResult.actualPrivacyStatus,
      publishedAt: uploadResult.publishedAt,
      ...(thumbnailApplied !== undefined ? { thumbnailApplied } : {}),
      ...(thumbnailWarning !== undefined ? { thumbnailWarning } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    deps.repo.updateRun(input.runId, {
      status: 'FAILED',
      lastError: message,
    });
    throw err;
  }
}
