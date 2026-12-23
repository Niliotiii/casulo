import fs from 'node:fs';
import { z } from 'zod';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { GeminiProvider } from '../../providers/gemini.js';
import type { VideoAnimator } from '../../providers/fal-video.js';
import { estimateCostUsd } from '../../utils/cost.js';
import { ensureRunRecord } from './ensure-run.js';

export const generateSceneVisualInputSchema = z.object({
  runId: z.string().min(1),
  sceneIndex: z.number().int().positive(),
  visualPrompt: z.string().min(1),
  motionPrompt: z.string().optional(),
  aspectRatio: z.string().min(1).default('9:16'),
  imageModel: z.string().optional(),
  animateAi: z.boolean().optional().default(false),
  videoModel: z.string().optional(),
  durationSec: z.number().positive().optional(),
});

export type GenerateSceneVisualInput = z.input<typeof generateSceneVisualInputSchema>;

export interface GenerateSceneVisualOutput {
  sceneIndex: number;
  assetPath: string;
  imagePath: string;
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
  const imageBuffer = await deps.gemini.generateImage1k({
    prompt: input.visualPrompt,
    aspectRatio: input.aspectRatio,
    ...(input.imageModel ? { model: input.imageModel } : {}),
  });
  await fs.promises.writeFile(imagePath, imageBuffer);

  const isHdImage = Boolean(input.imageModel && /(hd|2k|4k)/i.test(input.imageModel));
  let estimatedCostUsd = estimateCostUsd(isHdImage ? 'nano_banana_hd' : 'nano_banana_1k');

  if (input.animateAi) {
    const videoBuffer = await deps.videoAnimator!.animateImage({
      imagePath,
      prompt: input.motionPrompt?.trim() || input.visualPrompt,
      ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
      ...(input.videoModel ? { model: input.videoModel } : {}),
    });

    const videoPath = deps.store.getScenePath(input.runId, input.sceneIndex, 'mp4');
    await fs.promises.writeFile(videoPath, videoBuffer);

    estimatedCostUsd = Number((estimatedCostUsd + estimateCostUsd('fal_video_clip')).toFixed(6));
    deps.repo.addCost(input.runId, estimatedCostUsd);

    return {
      sceneIndex: input.sceneIndex,
      assetPath: videoPath,
      imagePath,
      videoPath,
      assetType: 'video',
      modelUsed: input.videoModel ?? deps.videoAnimator!.name,
      estimatedCostUsd,
    };
  }

  const videoPath = deps.store.getScenePath(input.runId, input.sceneIndex, 'mp4');
  await fs.promises.rm(videoPath, { force: true });

  deps.repo.addCost(input.runId, estimatedCostUsd);

  return {
    sceneIndex: input.sceneIndex,
    assetPath: imagePath,
    imagePath,
    assetType: 'image',
    modelUsed: input.imageModel ?? 'gemini-2.5-flash-image',
    estimatedCostUsd,
  };
}
