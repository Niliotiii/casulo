import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { resolveFfmpegBin } from '../media/ffmpeg.js';
import { withRetry } from '../utils/retry.js';

const execFileAsync = promisify(execFile);

const FAL_SYNC_BASE_URL = 'https://fal.run';
const DEFAULT_CUTOUT_MODEL = 'fal-ai/birefnet/v2';
export const DEFAULT_MIN_ALPHA_COVERAGE = 0.08;
export const DEFAULT_MAX_ALPHA_COVERAGE = 0.62;

const cutoutResponseSchema = z.object({
  image: z
    .object({
      url: z.string().min(1),
    })
    .optional(),
  data: z
    .object({
      image: z
        .object({
          url: z.string().min(1),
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

export interface ExtractForegroundResult {
  foregroundPath: string | null;
  coverage: number;
  skippedReason?: string;
}

export interface ForegroundCutoutProvider {
  readonly name: string;
  readonly model: string;
  extractForeground(imagePath: string, outputPath: string): Promise<ExtractForegroundResult>;
}

export interface FalCutoutProviderOptions {
  model?: string;
  minCoverage?: number;
  maxCoverage?: number;
  fetchImpl?: typeof fetch;
  measureCoverage?: (pngPath: string) => Promise<number>;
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

export async function measureAlphaCoverage(pngPath: string): Promise<number> {
  const { stdout } = await execFileAsync(
    resolveFfmpegBin(),
    [
      '-v',
      'error',
      '-i',
      pngPath,
      '-vf',
      'format=rgba,alphaextract,scale=64:114:flags=area,format=gray',
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 },
  );

  const pixels = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  if (pixels.length === 0) {
    return 0;
  }
  let opaque = 0;
  for (let i = 0; i < pixels.length; i += 1) {
    if (pixels[i]! >= 128) {
      opaque += 1;
    }
  }
  return Number((opaque / pixels.length).toFixed(4));
}

function decodeDataUriBuffer(dataUri: string): Buffer | null {
  const match = /^data:[^;]+;base64,(.+)$/s.exec(dataUri);
  if (!match || !match[1]) {
    return null;
  }
  return Buffer.from(match[1], 'base64');
}

export class FalCutoutProvider implements ForegroundCutoutProvider {
  readonly name = 'fal-cutout';
  readonly model: string;
  private readonly apiKey: string;
  private readonly minCoverage: number;
  private readonly maxCoverage: number;
  private readonly fetchImpl: typeof fetch;
  private readonly measureCoverageImpl: (pngPath: string) => Promise<number>;

  constructor(apiKey?: string, opts: FalCutoutProviderOptions = {}) {
    this.apiKey = apiKey?.trim() ?? '';
    this.model = opts.model ?? DEFAULT_CUTOUT_MODEL;
    this.minCoverage = opts.minCoverage ?? DEFAULT_MIN_ALPHA_COVERAGE;
    this.maxCoverage = opts.maxCoverage ?? DEFAULT_MAX_ALPHA_COVERAGE;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.measureCoverageImpl = opts.measureCoverage ?? measureAlphaCoverage;
  }

  async extractForeground(imagePath: string, outputPath: string): Promise<ExtractForegroundResult> {
    if (!this.apiKey) {
      throw new Error('FAL_API_KEY is not configured; cannot extract 2.5D foreground');
    }

    const imageBytes = await fs.readFile(imagePath);
    const mimeType = guessImageMimeType(imagePath);
    const imageUrl = `data:${mimeType};base64,${imageBytes.toString('base64')}`;
    const endpointUrl = `${FAL_SYNC_BASE_URL}/${this.model}`;

    const rawResponse = await withRetry(async () => {
      const res = await this.fetchImpl(endpointUrl, {
        method: 'POST',
        headers: {
          Authorization: `Key ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          image_url: imageUrl,
          model: 'General Use (Light)',
          refine_foreground: true,
          output_format: 'png',
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new HttpStatusError(res.status, `fal.ai cutout HTTP ${res.status}: ${body}`);
      }
      return res.json();
    });

    const parsed = cutoutResponseSchema.parse(rawResponse);
    const resultUrl = parsed.image?.url ?? parsed.data?.image?.url;
    if (!resultUrl) {
      throw new Error(`fal.ai cutout (${this.model}) completed without an image URL`);
    }

    const inlineBuf = decodeDataUriBuffer(resultUrl);
    const pngBuffer =
      inlineBuf ??
      (await withRetry(async () => {
        const imgRes = await this.fetchImpl(resultUrl, { signal: AbortSignal.timeout(30_000) });
        if (!imgRes.ok) {
          throw new HttpStatusError(
            imgRes.status,
            `Failed to download fal.ai cutout (${resultUrl}): HTTP ${imgRes.status}`,
          );
        }
        return Buffer.from(await imgRes.arrayBuffer());
      }));

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, pngBuffer);

    const coverage = await this.measureCoverageImpl(outputPath);
    if (coverage < this.minCoverage || coverage > this.maxCoverage) {
      await fs.rm(outputPath, { force: true });
      const reason =
        coverage < this.minCoverage
          ? `foreground coverage too small (${(coverage * 100).toFixed(1)}% < ${(this.minCoverage * 100).toFixed(0)}%)`
          : `foreground coverage too large (${(coverage * 100).toFixed(1)}% > ${(this.maxCoverage * 100).toFixed(0)}%)`;
      return {
        foregroundPath: null,
        coverage,
        skippedReason: reason,
      };
    }

    return {
      foregroundPath: outputPath,
      coverage,
    };
  }
}
