import fs from 'node:fs';
import { z } from 'zod';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { GeminiProvider } from '../../providers/gemini.js';
import type { ForegroundCutoutProvider } from '../../providers/fal-cutout.js';
import type { VideoAnimator } from '../../providers/fal-video.js';
import {
  estimateCostUsd,
  estimateFalVideoCostUsd,
  estimateImageCostUsd,
  resolveFalBilledDurationSec,
} from '../../utils/cost.js';
import { ensureRunRecord } from './ensure-run.js';

export const generateSceneVisualInputSchema = z.object({
  runId: z.string().min(1),
  sceneIndex: z.number().int().positive(),
  visualPrompt: z.string().min(1),
  motionPrompt: z.string().optional(),
  aspectRatio: z.string().min(1).default('9:16'),
  imageModel: z.string().optional(),
  animateAi: z.boolean().optional().default(false),
  reuseExistingImage: z.boolean().optional().default(false),
  videoModel: z.string().optional(),
  durationSec: z.number().positive().optional(),
});

export type GenerateSceneVisualInput = z.input<typeof generateSceneVisualInputSchema>;

export interface GenerateSceneVisualOutput {
  sceneIndex: number;
  assetPath: string;
  imagePath: string;
  foregroundPath?: string;
  videoPath?: string;
  assetType: 'image' | 'video';
  modelUsed: string;
  estimatedCostUsd: number;
}

export interface GenerateSceneVisualDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  gemini: GeminiProvider;
  videoAnimator?: VideoAnimator | null;
  cutoutProvider?: ForegroundCutoutProvider | null;
  enable25dParallax?: boolean;
}

const HAND_DRAWN_2D_STYLE_GUARDRAIL =
  '2D hand-drawn cartoon animation frame by a human illustrator, clean uniform black ink outlines, flat solid matte cel colors with crisp simple 2-tone shadows, subtle crisp 2D rim light separating subject from background, rich cohesive vibrant daylight palette, clear contextual storytelling environment (never an empty grey floor or blank studio void), uncluttered composition with maximum 1 to 3 clear foreground characters or objects. Strictly no text, no letters, no numbers, no signs, no watermarks, no crowds, no 3D render, no neon glow, no airbrush gradients, no film grain, no floating dust particles.';

function buildStyledVisualPrompt(rawPrompt: string): string {
  const trimmed = rawPrompt.trim();
  if (/hand-drawn cartoon/i.test(trimmed) && /no text/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}. Style: ${HAND_DRAWN_2D_STYLE_GUARDRAIL}`;
}

export async function generateSceneVisual(
  deps: GenerateSceneVisualDeps,
  rawInput: GenerateSceneVisualInput,
): Promise<GenerateSceneVisualOutput> {
  const input = generateSceneVisualInputSchema.parse(rawInput);

  if (input.animateAi && !deps.videoAnimator) {
    throw new Error(
      'animateAi=true requires a configured videoAnimator (set FAL_API_KEY to enable fal.ai video animation)',
    );
  }

  ensureRunRecord(deps.repo, input.runId, { status: 'PRODUCING' });
  await deps.store.ensureRunDir(input.runId);

  const imagePath = deps.store.getScenePath(input.runId, input.sceneIndex, 'png');
  const fgPath = deps.store.getSceneForegroundPath(input.runId, input.sceneIndex);
  const resolvedImageModel =
    input.imageModel ?? deps.gemini.defaultImageModel ?? 'gemini-2.5-flash-image';

  let imageCostUsd = 0;
  const reusedImage = input.reuseExistingImage && deps.store.exists(imagePath);
  if (!reusedImage) {
    const imageBuffer = await deps.gemini.generateImage1k({
      prompt: buildStyledVisualPrompt(input.visualPrompt),
      aspectRatio: input.aspectRatio,
      ...(input.imageModel ? { model: input.imageModel } : {}),
    });
    await fs.promises.writeFile(imagePath, imageBuffer);
    imageCostUsd = estimateImageCostUsd(resolvedImageModel, 1);
  }

  let estimatedCostUsd = imageCostUsd;

  if (input.animateAi) {
    const resolvedVideoModel = input.videoModel ?? deps.videoAnimator!.defaultModel;
    const billedDurationSec = resolveFalBilledDurationSec(
      resolvedVideoModel,
      input.durationSec,
      deps.videoAnimator!.defaultDurationSec,
    );
    const videoBuffer = await deps.videoAnimator!.animateImage({
      imagePath,
      prompt: input.motionPrompt?.trim() || input.visualPrompt,
      ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
      ...(input.videoModel ? { model: input.videoModel } : {}),
    });

    const videoPath = deps.store.getScenePath(input.runId, input.sceneIndex, 'mp4');
    await fs.promises.writeFile(videoPath, videoBuffer);
    await fs.promises.rm(fgPath, { force: true });

    const videoModelLabel = resolvedVideoModel ?? deps.videoAnimator!.name;
    const videoCostUsd = estimateFalVideoCostUsd(
      videoModelLabel,
      billedDurationSec,
      deps.videoAnimator!.defaultResolution,
    );
    estimatedCostUsd = Number((imageCostUsd + videoCostUsd).toFixed(6));
    if (!reusedImage) {
      deps.repo.recordCostEvent({
        runId: input.runId,
        stage: 'imagens',
        tool: 'gemini_image',
        model: resolvedImageModel,
        amountUsd: imageCostUsd,
      });
    }
    deps.repo.recordCostEvent({
      runId: input.runId,
      stage: 'animacao_ia',
      tool: 'fal_video',
      model: videoModelLabel,
      amountUsd: videoCostUsd,
    });

    return {
      sceneIndex: input.sceneIndex,
      assetPath: videoPath,
      imagePath,
      videoPath,
      assetType: 'video',
      modelUsed: videoModelLabel,
      estimatedCostUsd,
    };
  }

  const videoPath = deps.store.getScenePath(input.runId, input.sceneIndex, 'mp4');
  await fs.promises.rm(videoPath, { force: true });

  if (!reusedImage) {
    deps.repo.recordCostEvent({
      runId: input.runId,
      stage: 'imagens',
      tool: 'gemini_image',
      model: resolvedImageModel,
      amountUsd: imageCostUsd,
    });
  }

  let foregroundPath: string | undefined;
  const shouldExtractCutout = deps.enable25dParallax !== false && Boolean(deps.cutoutProvider);
  if (shouldExtractCutout) {
    try {
      const cutout = await deps.cutoutProvider!.extractForeground(imagePath, fgPath);
      const cutoutCostUsd = estimateCostUsd('fal_cutout_25d', 1);
      estimatedCostUsd = Number((estimatedCostUsd + cutoutCostUsd).toFixed(6));
      deps.repo.recordCostEvent({
        runId: input.runId,
        stage: 'recorte_25d',
        tool: 'fal_cutout',
        model: deps.cutoutProvider!.model,
        amountUsd: cutoutCostUsd,
      });
      if (cutout.foregroundPath) {
        foregroundPath = cutout.foregroundPath;
      }
    } catch (err) {
      await fs.promises.rm(fgPath, { force: true });
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[scene] 2.5D cutout fallback (run=${input.runId}, scene=${input.sceneIndex}): ${msg}`,
      );
    }
  } else {
    await fs.promises.rm(fgPath, { force: true });
  }

  return {
    sceneIndex: input.sceneIndex,
    assetPath: imagePath,
    imagePath,
    ...(foregroundPath ? { foregroundPath } : {}),
    assetType: 'image',
    modelUsed: resolvedImageModel,
    estimatedCostUsd,
  };
}
