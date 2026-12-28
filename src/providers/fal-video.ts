import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { withRetry } from '../utils/retry.js';

const FAL_QUEUE_BASE_URL = 'https://queue.fal.run';
const DEFAULT_FAL_MODEL = 'fal-ai/kling-video/v2.1/standard/image-to-video';

export type FalVideoResolution = '480P' | '768P' | '1080P';

export interface AnimateImageInput {
  imagePath: string;
  prompt: string;
  durationSec?: number;
  resolution?: FalVideoResolution;
  model?: string;
}

export interface VideoAnimationResult {
  buffer: Buffer;
  modelUsed?: string;
  estimatedCostUsd?: number;
  durationSec?: number;
}

export interface VideoAnimator {
  readonly name: string;
  readonly costTool?: 'fal_video' | 'modal_video';
  readonly defaultModel?: string;
  readonly defaultResolution?: FalVideoResolution;
  readonly defaultDurationSec?: number;
  animateImage(input: AnimateImageInput): Promise<Buffer>;
  animateImageWithMeta?(input: AnimateImageInput): Promise<VideoAnimationResult>;
}

export interface FalVideoAnimatorOptions {
  defaultModel?: string;
  defaultResolution?: FalVideoResolution;
  defaultDurationSec?: number;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  fetchImpl?: typeof fetch;
}

const submitResponseSchema = z.object({
  request_id: z.string().min(1),
  status_url: z.string().optional(),
  response_url: z.string().optional(),
});

const statusResponseSchema = z.object({
  status: z.string(),
  error: z.string().optional(),
});

const resultResponseSchema = z.object({
  video: z
    .object({
      url: z.string().url(),
    })
    .optional(),
  data: z
    .object({
      video: z
        .object({
          url: z.string().url(),
        })
        .optional(),
    })
    .optional(),
});

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function guessImageMimeType(imagePath: string): string {
  const ext = path.extname(imagePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') {
    return 'image/jpeg';
  }
  if (ext === '.webp') {
    return 'image/webp';
  }
  return 'image/png';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FalVideoAnimator implements VideoAnimator {
  readonly name = 'fal-video';
  readonly defaultModel: string;
  readonly defaultResolution: FalVideoResolution;
  readonly defaultDurationSec: number;
  private readonly apiKey: string;
  private readonly pollIntervalMs: number;
  private readonly maxWaitMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(apiKey?: string, opts: FalVideoAnimatorOptions = {}) {
    this.apiKey = apiKey?.trim() ?? '';
    this.defaultModel = opts.defaultModel ?? DEFAULT_FAL_MODEL;
    this.defaultResolution = opts.defaultResolution ?? '768P';
    this.defaultDurationSec =
      opts.defaultDurationSec !== undefined &&
      Number.isFinite(opts.defaultDurationSec) &&
      opts.defaultDurationSec > 0
        ? opts.defaultDurationSec
        : 3.5;
    this.pollIntervalMs = opts.pollIntervalMs ?? 2_500;
    this.maxWaitMs = opts.maxWaitMs ?? 240_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async requestJson<T>(
    url: string,
    init: RequestInit,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<T> {
    const data = await withRetry(async () => {
      const res = await this.fetchImpl(url, {
        ...init,
        headers: {
          Authorization: `Key ${this.apiKey}`,
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new HttpStatusError(res.status, `fal.ai HTTP ${res.status} (${url}): ${body}`);
      }
      return res.json();
    });
    return schema.parse(data);
  }

  async animateImage(input: AnimateImageInput): Promise<Buffer> {
    if (!this.apiKey) {
      throw new Error('FAL_API_KEY is not configured; cannot animate scene with fal.ai');
    }

    const model = input.model ?? this.defaultModel;
    const imageBytes = await fs.readFile(input.imagePath);
    const mimeType = guessImageMimeType(input.imagePath);
    const imageUrl = `data:${mimeType};base64,${imageBytes.toString('base64')}`;

    const isKling = /kling/i.test(model);
    const isH3Max = /h3-max/i.test(model);
    const isHappyWan = /happy-wan/i.test(model);
    const effectiveResolution = input.resolution ?? this.defaultResolution;
    const rawDuration =
      input.durationSec !== undefined && Number.isFinite(input.durationSec) && input.durationSec > 0
        ? input.durationSec
        : this.defaultDurationSec;
    const payload: Record<string, unknown> = {
      prompt: input.prompt,
      image_url: imageUrl,
    };
    if (isKling) {
      payload.duration = rawDuration >= 8 ? '10' : '5';
      payload.aspect_ratio = '9:16';
      payload.negative_prompt = 'blur, distort, low quality, text, watermark, morphing faces';
      payload.cfg_scale = 0.5;
    } else if (isH3Max) {
      payload.resolution = effectiveResolution;
      payload.duration = Number(Math.min(15, Math.max(1, rawDuration)).toFixed(2));
      payload.generate_audio = false;
    } else if (isHappyWan) {
      const wanRes =
        effectiveResolution === '480P' ? '480p' : effectiveResolution === '1080P' ? '1080p' : '720p';
      payload.resolution = wanRes;
      payload.duration = Math.round(Math.min(15, Math.max(2, rawDuration)));
      payload.aspect_ratio = '9:16';
      payload.audio = false;
    }

    const submitUrl = `${FAL_QUEUE_BASE_URL}/${model}`;
    const submitted = await this.requestJson(
      submitUrl,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      submitResponseSchema,
    );

    const statusUrl =
      submitted.status_url ?? `${FAL_QUEUE_BASE_URL}/${model}/requests/${submitted.request_id}/status`;
    const responseUrl =
      submitted.response_url ?? `${FAL_QUEUE_BASE_URL}/${model}/requests/${submitted.request_id}`;

    const deadline = Date.now() + this.maxWaitMs;
    while (true) {
      const status = await this.requestJson(statusUrl, { method: 'GET' }, statusResponseSchema);
      if (status.status === 'COMPLETED') {
        break;
      }
      if (status.status === 'FAILED' || status.status === 'CANCELLED') {
        throw new Error(
          `fal.ai job ${submitted.request_id} ended with status ${status.status}: ${status.error ?? 'unknown error'}`,
        );
      }
      if (Date.now() >= deadline) {
        throw new Error(`fal.ai job ${submitted.request_id} timed out after ${this.maxWaitMs}ms`);
      }
      await sleep(this.pollIntervalMs);
    }

    const result = await this.requestJson(responseUrl, { method: 'GET' }, resultResponseSchema);
    const videoUrl = result.video?.url ?? result.data?.video?.url;
    if (!videoUrl) {
      throw new Error(`fal.ai job ${submitted.request_id} completed without a video URL`);
    }

    return withRetry(async () => {
      const videoRes = await this.fetchImpl(videoUrl);
      if (!videoRes.ok) {
        throw new HttpStatusError(
          videoRes.status,
          `Failed to download fal.ai video (${videoUrl}): HTTP ${videoRes.status}`,
        );
      }
      return Buffer.from(await videoRes.arrayBuffer());
    });
  }
}
