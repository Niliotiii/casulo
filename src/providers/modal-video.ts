import fs from 'node:fs/promises';
import { z } from 'zod';
import { withRetry } from '../utils/retry.js';
import type {
  AnimateImageInput,
  FalVideoResolution,
  VideoAnimationResult,
  VideoAnimator,
} from './fal-video.js';

const DEFAULT_MODAL_MODEL = 'Wan-AI/Wan2.2-TI2V-5B-Diffusers';

export interface ModalVideoAnimatorOptions {
  baseUrl: string;
  apiToken: string;
  defaultModel?: string;
  defaultDurationSec?: number;
  defaultResolution?: FalVideoResolution;
  defaultSteps?: number;
  defaultFps?: number;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  fetchImpl?: typeof fetch;
}

const submitResponseSchema = z.object({
  callId: z.string().min(1),
  status: z.string().optional(),
});

const statusResponseSchema = z.object({
  callId: z.string().optional(),
  status: z.enum(['queued', 'running', 'completed', 'failed']),
  error: z.string().optional(),
  result: z
    .object({
      videoBase64: z.string().min(1),
      model: z.string().optional(),
      gpuName: z.string().optional(),
      durationSec: z.number().optional(),
      inferSec: z.number().optional(),
      estimatedCostUsd: z.number().optional(),
    })
    .optional(),
});

class ModalHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function durationToWanFrames(durationSec: number, fps: number): number {
  const raw = Math.round(durationSec * fps) + 1;
  const clamped = Math.max(49, Math.min(97, raw));
  return Math.floor((clamped - 1) / 4) * 4 + 1;
}

export class ModalVideoAnimator implements VideoAnimator {
  readonly name = 'modal-video';
  readonly costTool = 'modal_video' as const;
  readonly defaultModel: string;
  readonly defaultResolution: FalVideoResolution;
  readonly defaultDurationSec: number;

  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly defaultSteps: number;
  private readonly defaultFps: number;
  private readonly pollIntervalMs: number;
  private readonly maxWaitMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: ModalVideoAnimatorOptions) {
    this.baseUrl = opts.baseUrl.trim().replace(/\/+$/, '');
    this.apiToken = opts.apiToken.trim();
    this.defaultModel = opts.defaultModel ?? DEFAULT_MODAL_MODEL;
    this.defaultResolution = opts.defaultResolution ?? '768P';
    this.defaultDurationSec =
      opts.defaultDurationSec !== undefined &&
      Number.isFinite(opts.defaultDurationSec) &&
      opts.defaultDurationSec > 0
        ? opts.defaultDurationSec
        : 3.4;
    this.defaultSteps = opts.defaultSteps ?? 22;
    this.defaultFps = opts.defaultFps ?? 24;
    this.pollIntervalMs = opts.pollIntervalMs ?? 4_000;
    this.maxWaitMs = opts.maxWaitMs ?? 480_000;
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
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new ModalHttpError(res.status, `Modal HTTP ${res.status} (${url}): ${body}`);
      }
      return res.json();
    });
    return schema.parse(data);
  }

  async animateImageWithMeta(input: AnimateImageInput): Promise<VideoAnimationResult> {
    if (!this.baseUrl || !this.apiToken) {
      throw new Error('MODAL_VIDEO_URL and MODAL_API_TOKEN are required for Modal video animation');
    }

    const imageBytes = await fs.readFile(input.imagePath);
    const targetDur =
      input.durationSec !== undefined && Number.isFinite(input.durationSec) && input.durationSec > 0
        ? input.durationSec
        : this.defaultDurationSec;
    const numFrames = durationToWanFrames(targetDur, this.defaultFps);

    const submitted = await this.requestJson(
      `${this.baseUrl}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          imageBase64: imageBytes.toString('base64'),
          motionPrompt: input.prompt,
          numFrames,
          fps: this.defaultFps,
          steps: this.defaultSteps,
          guidanceScale: 5.0,
          maxArea: this.defaultResolution === '480P' ? 480 * 832 : 640 * 1152,
        }),
      },
      submitResponseSchema,
    );

    const statusUrl = `${this.baseUrl}/status/${encodeURIComponent(submitted.callId)}`;
    const deadline = Date.now() + this.maxWaitMs;

    while (true) {
      const status = await this.requestJson(statusUrl, { method: 'GET' }, statusResponseSchema);
      if (status.status === 'completed' && status.result) {
        return {
          buffer: Buffer.from(status.result.videoBase64, 'base64'),
          modelUsed: status.result.model ?? this.defaultModel,
          estimatedCostUsd: status.result.estimatedCostUsd,
          durationSec: status.result.durationSec ?? targetDur,
        };
      }
      if (status.status === 'failed') {
        throw new Error(
          `Modal Wan job ${submitted.callId} failed: ${status.error ?? 'unknown error'}`,
        );
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Modal Wan job ${submitted.callId} timed out after ${this.maxWaitMs}ms (last status: ${status.status})`,
        );
      }
      await sleep(this.pollIntervalMs);
    }
  }

  async animateImage(input: AnimateImageInput): Promise<Buffer> {
    const res = await this.animateImageWithMeta(input);
    return res.buffer;
  }
}
