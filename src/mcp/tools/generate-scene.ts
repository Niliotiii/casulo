import fs from 'node:fs';
import { z } from 'zod';
import {
  CATEGORIES,
  PIXEL_ACTIONS,
  PIXEL_EXPRESSIONS,
  PIXEL_SCENE_THEMES,
  VISUAL_STYLES,
} from '../../types.js';
import type { CasuloRepository } from '../../db/repository.js';
import type { ArtifactStore } from '../../storage/artifacts.js';
import type { GeminiProvider } from '../../providers/gemini.js';
import type { ForegroundCutoutProvider } from '../../providers/fal-cutout.js';
import type { VideoAnimator } from '../../providers/fal-video.js';
import type { VisualStyle } from '../../types.js';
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
  visualStyle: z.enum(VISUAL_STYLES).optional(),
  category: z.enum(CATEGORIES).optional(),
  topic: z.string().optional(),
  narrationExcerpt: z.string().optional(),
  cameraMotion: z.enum(['zoom_in', 'zoom_out', 'pan_left', 'pan_right', 'diagonal_drift']).optional(),
  overlayEmphasis: z.string().optional(),
  pixelScene: z.enum(PIXEL_SCENE_THEMES).optional(),
  pixelExpression: z.enum(PIXEL_EXPRESSIONS).optional(),
  pixelAction: z.enum(PIXEL_ACTIONS).optional(),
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

const PIXEL_ART_8BIT_STYLE_GUARDRAIL =
  'Authentic 16-bit / 8-bit retro pixel art illustration by a master indie game artist (SNES / GBA / Celeste aesthetic), crisp visible square pixel grid with clean dark pixel outlines, rich limited retro color palette with deliberate pixel shading and subtle dithering, expressive pixel-art characters and detailed contextual pixel-art environment (never an empty grey floor or blank void), dramatic vertical 9:16 framing with 1 to 3 clear focal subjects strictly matching the described scene (never add unmentioned explosions, fire, or shockwaves). Strictly no text, no letters, no numbers, no HUD overlays, no UI bars, no watermarks, no blurry anti-aliasing, no 3D render, no photorealism.';

const MINIMAL_25D_STYLE_GUARDRAIL =
  'Stylized 2.5D storybook diorama environment (Oversimplified / Paper Mario / Me Conta Rall aesthetic): charming architectural, historical, or everyday scenery rendered with warm matte flat colors, crisp uniform dark ink outlines, clean depth layering, and soft ambient daylight. Leave clear uncluttered foreground stage space in the lower-center for an animated narrator character (do NOT place a large character staring at the camera in the center foreground; focus on expressive settings, landmarks, and storytelling props strictly matching the scene, never adding unmentioned explosions or fire). Strictly no text, no letters, no numbers, no speech bubbles, no watermarks, no realistic human faces, no photographic textures, no neon glow.';

const CUTAWAY_3D_STYLE_GUARDRAIL =
  'Clean stylized 3D matte engineering explainer render (Blender Cycles / cutaway miniature diorama aesthetic): smooth matte clay-like materials with soft even studio lighting, ultra-clean uncluttered pastel or deep-navy technical backdrop, crisp architectural or mechanical cross-section cutaway cleanly revealing internal chambers, gears, pipes, airflow, or fluid paths with clear color-coded contrast (amber, cyan, coral red, teal), dramatic vertical 9:16 framing focused on 1 clear mechanical or structural subject with zero visual clutter (never add unmentioned explosions or fire). Strictly no text, no letters, no numbers, no labels, no callout tags, no watermarks, no photorealistic grunge, no lens flare.';

function buildStyledVisualPrompt(rawPrompt: string, visualStyle?: VisualStyle): string {
  const trimmed = rawPrompt.trim();
  if (visualStyle === '8bit_code') {
    if (/pixel art/i.test(trimmed) && /no text/i.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed}. Style: ${PIXEL_ART_8BIT_STYLE_GUARDRAIL}`;
  }
  if (visualStyle === 'minimal_25d') {
    if (/storybook diorama/i.test(trimmed) && /no text/i.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed}. Style: ${MINIMAL_25D_STYLE_GUARDRAIL}`;
  }
  if (visualStyle === 'cutaway_3d') {
    if (/cutaway/i.test(trimmed) && /3d matte/i.test(trimmed) && /no text/i.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed}. Style: ${CUTAWAY_3D_STYLE_GUARDRAIL}`;
  }
  if (/hand-drawn cartoon/i.test(trimmed) && /no text/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}. Style: ${HAND_DRAWN_2D_STYLE_GUARDRAIL}`;
}

const CONTINUITY_REFERENCE_PREFIX =
  'VISUAL CONTINUITY ANCHOR: Use the attached reference frame(s) ONLY as the master visual style bible, color palette, lighting, and recurring subject/object design so this Short looks like one seamless animated film. You MUST create a noticeably DIFFERENT camera angle, zoom scale, composition, or action matching THIS new scene (NEVER repeat the same static framing as the reference image). New scene: ';

async function loadContinuityReferenceImages(
  store: ArtifactStore,
  runId: string,
  sceneIndex: number,
): Promise<Array<{ data: Buffer; mimeType: string }>> {
  if (sceneIndex <= 1) {
    return [];
  }
  const candidateIndices = Array.from(new Set([1, sceneIndex - 1])).filter(
    (idx) => idx >= 1 && idx < sceneIndex,
  );
  const refs: Array<{ data: Buffer; mimeType: string }> = [];
  for (const idx of candidateIndices) {
    const refPath = store.getScenePath(runId, idx, 'png');
    if (!store.exists(refPath)) continue;
    try {
      const data = await fs.promises.readFile(refPath);
      if (data.length > 0) {
        refs.push({ data, mimeType: 'image/png' });
      }
    } catch {
      // Ignore unreadable sibling anchor and continue cleanly
    }
  }
  return refs;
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

  const runRecord = ensureRunRecord(deps.repo, input.runId, { status: 'PRODUCING' });
  await deps.store.ensureRunDir(input.runId);

  const imagePath = deps.store.getScenePath(input.runId, input.sceneIndex, 'png');
  const fgPath = deps.store.getSceneForegroundPath(input.runId, input.sceneIndex);
  const resolvedVisualStyle = input.visualStyle ?? runRecord.overridesJson?.visualStyle;

  const resolvedImageModel =
    input.imageModel ?? deps.gemini.defaultImageModel ?? 'gemini-2.5-flash-image';

  let imageCostUsd = 0;
  const reusedImage = input.reuseExistingImage && deps.store.exists(imagePath);
  if (!reusedImage) {
    const referenceImages = await loadContinuityReferenceImages(
      deps.store,
      input.runId,
      input.sceneIndex,
    );
    const styledPrompt = buildStyledVisualPrompt(input.visualPrompt, resolvedVisualStyle);
    const finalPrompt =
      referenceImages.length > 0 ? `${CONTINUITY_REFERENCE_PREFIX}${styledPrompt}` : styledPrompt;
    const imageBuffer = await deps.gemini.generateImage1k({
      prompt: finalPrompt,
      aspectRatio: input.aspectRatio,
      ...(input.imageModel ? { model: input.imageModel } : {}),
      ...(referenceImages.length > 0 ? { referenceImages } : {}),
    });
    await fs.promises.writeFile(imagePath, imageBuffer);
    imageCostUsd = estimateImageCostUsd(resolvedImageModel, 1);
  }

  let estimatedCostUsd = imageCostUsd;

  if (input.animateAi) {
    const animator = deps.videoAnimator!;
    const resolvedVideoModel = input.videoModel ?? animator.defaultModel;
    const billedDurationSec = resolveFalBilledDurationSec(
      resolvedVideoModel,
      input.durationSec,
      animator.defaultDurationSec,
    );
    const animateReq = {
      imagePath,
      prompt: input.motionPrompt?.trim() || input.visualPrompt,
      ...(input.durationSec !== undefined ? { durationSec: input.durationSec } : {}),
      ...(input.videoModel ? { model: input.videoModel } : {}),
    };
    const metaResult = animator.animateImageWithMeta
      ? await animator.animateImageWithMeta(animateReq)
      : { buffer: await animator.animateImage(animateReq) };

    const videoPath = deps.store.getScenePath(input.runId, input.sceneIndex, 'mp4');
    await fs.promises.writeFile(videoPath, metaResult.buffer);
    await fs.promises.rm(fgPath, { force: true });

    const videoModelLabel = metaResult.modelUsed ?? resolvedVideoModel ?? animator.name;
    const videoTool = animator.costTool ?? 'fal_video';
    const videoCostUsd =
      metaResult.estimatedCostUsd !== undefined && Number.isFinite(metaResult.estimatedCostUsd)
        ? metaResult.estimatedCostUsd
        : videoTool === 'modal_video'
          ? estimateCostUsd('modal_video_clip', 1)
          : estimateFalVideoCostUsd(
              videoModelLabel,
              billedDurationSec,
              animator.defaultResolution,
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
      tool: videoTool,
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
