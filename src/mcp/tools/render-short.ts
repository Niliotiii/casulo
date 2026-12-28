import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { CaptionTrack, ScriptStoryboard } from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import { generateAssSubtitles, type CaptionRenderOptions } from '../../media/captions.js';
import { loadMusicCatalog, pickMusicTrack } from '../../media/music.js';
import { renderShortVideo, type RenderSceneInput } from '../../media/ffmpeg.js';
import { renderPuppetMotionOverlay } from '../../media/puppet-motion-engine.js';
import { alignSceneDurationsToCaptions } from '../../media/scene-timing.js';
import { ensureRunRecord } from './ensure-run.js';

export const renderShortInputSchema = z.object({
  runId: z.string().min(1),
  version: z.number().int().positive().optional(),
  musicTrackId: z.string().min(1).optional(),
  excludeTrackId: z.string().min(1).optional(),
  captionStyle: z.string().optional(),
  useAnimatedClips: z.boolean().optional().default(true),
  forceImageOnly: z.boolean().optional().default(false),
});

export type RenderShortToolInput = z.input<typeof renderShortInputSchema>;

export interface RenderShortToolOutput {
  videoPath: string;
  durationSec: number;
  sizeBytes: number;
  musicTrackUsed: string | null;
  version: number;
}

export interface RenderShortDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  musicDir: string;
  renderVideo?: typeof renderShortVideo;
  renderPuppetOverlay?: typeof renderPuppetMotionOverlay;
}

function resolveCaptionStyleOptions(captionStyle?: string): CaptionRenderOptions | undefined {
  const normalized = captionStyle?.trim().toLowerCase();
  if (!normalized || normalized === 'default') {
    return undefined;
  }
  if (normalized === 'large' || normalized === 'bold') {
    return { fontSize: 84, outline: 6 };
  }
  if (normalized === 'compact' || normalized === 'small') {
    return { fontSize: 58, outline: 4 };
  }
  return undefined;
}

function selectMusic(
  musicDir: string,
  mood: ScriptStoryboard['musicMood'],
  musicTrackId?: string,
  excludeTrackId?: string,
): { filePath: string | null; trackId: string | null } {
  if (musicTrackId) {
    const catalog = loadMusicCatalog(musicDir);
    const match = catalog.find((track) => track.id === musicTrackId);
    if (!match || !fs.existsSync(match.filePath)) {
      throw new Error(`Requested musicTrackId "${musicTrackId}" was not found in ${musicDir}`);
    }
    return { filePath: match.filePath, trackId: match.id };
  }

  const picked = pickMusicTrack(musicDir, mood, excludeTrackId);
  return {
    filePath: picked?.filePath ?? null,
    trackId: picked?.id ?? null,
  };
}

export async function renderShort(
  deps: RenderShortDeps,
  rawInput: RenderShortToolInput,
): Promise<RenderShortToolOutput> {
  const input = renderShortInputSchema.parse(rawInput);

  const run = ensureRunRecord(deps.repo, input.runId, {
    status: 'PRODUCING',
    version: input.version ?? 1,
  });
  const version = input.version ?? run.version;

  const script = await deps.store.readJson<ScriptStoryboard>(input.runId, 'script.json');
  if (!script.scenes || script.scenes.length === 0) {
    throw new Error(`Cannot render short for run "${input.runId}": script.json has no scenes`);
  }

  const captions = await deps.store.readJson<CaptionTrack>(input.runId, 'captions.json');
  const defaultNarrationPath = path.join(deps.store.getRunDir(input.runId), 'narration.wav');
  const narrationPath =
    captions.audioPath && deps.store.exists(captions.audioPath)
      ? captions.audioPath
      : defaultNarrationPath;

  if (!deps.store.exists(narrationPath)) {
    throw new Error(`Narration audio file not found for run "${input.runId}": ${narrationPath}`);
  }

  const allowVideo = input.useAnimatedClips && !input.forceImageOnly;
  const sortedScenes = [...script.scenes].sort((a, b) => a.index - b.index);
  const alignedDurations = alignSceneDurationsToCaptions(sortedScenes, captions);
  const resolvedScenes: RenderSceneInput[] = sortedScenes.map((scene, idx) => {
    const mp4Path = deps.store.getScenePath(input.runId, scene.index, 'mp4');
    const pngPath = deps.store.getScenePath(input.runId, scene.index, 'png');
    const sceneWeight = alignedDurations[idx] ?? scene.durationSec;

    if (allowVideo && deps.store.exists(mp4Path)) {
      return {
        assetPath: mp4Path,
        assetType: 'video',
        cameraMotion: scene.cameraMotion,
        weight: sceneWeight,
      };
    }

    if (deps.store.exists(pngPath)) {
      const fgPath = deps.store.getSceneForegroundPath(input.runId, scene.index);
      return {
        assetPath: pngPath,
        assetType: 'image',
        ...(deps.store.exists(fgPath) ? { foregroundPath: fgPath } : {}),
        cameraMotion: scene.cameraMotion,
        weight: sceneWeight,
      };
    }

    throw new Error(
      `Missing visual asset for scene ${scene.index} of run "${input.runId}" (expected ${pngPath})`,
    );
  });

  const { filePath: musicPath, trackId: musicTrackUsed } = selectMusic(
    deps.musicDir,
    script.musicMood,
    input.musicTrackId,
    input.excludeTrackId,
  );

  const styleOpts = resolveCaptionStyleOptions(input.captionStyle);
  const assContent = generateAssSubtitles(captions.words, {
    ...styleOpts,
    ...(script.titleCard ? { titleCard: script.titleCard } : {}),
  });
  const assPath = path.join(deps.store.getRunDir(input.runId), 'captions.ass');
  await fs.promises.writeFile(assPath, assContent, 'utf8');

  const resolvedStyle = script.visualStyle ?? run.overridesJson?.visualStyle ?? '2d_cartoon';
  const retroPixelLook = resolvedStyle === '8bit_code';
  const allVideoScenes = resolvedScenes.every((s) => s.assetType === 'video');

  let overlayVideoPath: string | null = null;
  if (resolvedStyle === 'minimal_25d' && !allVideoScenes) {
    const puppetRenderer = deps.renderPuppetOverlay ?? renderPuppetMotionOverlay;
    const movPath = path.join(deps.store.getRunDir(input.runId), `puppet-overlay-v${version}.mov`);
    try {
      await puppetRenderer({
        scenes: sortedScenes,
        sceneDurationsSec: alignedDurations,
        captions,
        narrationPath,
        category: run.category,
        outputMovPath: movPath,
      });
      overlayVideoPath = movPath;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[render] Puppet overlay fallback (run=${input.runId}): ${msg}`);
    }
  }

  const outputPath = deps.store.getOutputVideoPath(input.runId, version);
  const renderer = deps.renderVideo ?? renderShortVideo;
  let rendered;
  try {
    rendered = await renderer({
      scenes: resolvedScenes,
      narrationPath,
      assPath,
      musicPath,
      ...(overlayVideoPath ? { overlayVideoPath } : {}),
      enableCutSfx: true,
      enableProceduralBedFallback: true,
      ...(retroPixelLook ? { retroPixelLook: true } : {}),
      outputPath,
    });
  } finally {
    if (overlayVideoPath) {
      await fs.promises.rm(overlayVideoPath, { force: true }).catch(() => undefined);
    }
  }

  if (version !== run.version) {
    deps.repo.updateRun(input.runId, { version });
  }

  return {
    videoPath: rendered.videoPath,
    durationSec: rendered.durationSec,
    sizeBytes: rendered.sizeBytes,
    musicTrackUsed,
    version,
  };
}
