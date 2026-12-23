import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { WordTimestamp } from '../types.js';
import { withRetry } from '../utils/retry.js';

const GROQ_TRANSCRIPTIONS_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

const groqResponseSchema = z.object({
  words: z
    .array(
      z.object({
        word: z.string(),
        start: z.number(),
        end: z.number(),
      }),
    )
    .optional()
    .default([]),
});

export interface TranscribeWordsResult {
  words: WordTimestamp[];
  source: 'groq' | 'fallback';
}

export function buildProportionalWordTimestamps(
  text: string,
  durationSec: number,
): WordTimestamp[] {
  const tokens = text
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) {
    return [];
  }

  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : tokens.length * 0.35;
  const weights = tokens.map((token) => Math.max(1, token.length));
  const totalWeight = weights.reduce((acc, weight) => acc + weight, 0);

  let cursor = 0;
  return tokens.map((word, index) => {
    const startSec = cursor;
    const isLast = index === tokens.length - 1;
    const endSec = isLast
      ? safeDuration
      : startSec + (weights[index]! / totalWeight) * safeDuration;
    cursor = endSec;
    return {
      word,
      startSec: Number(startSec.toFixed(4)),
      endSec: Number(endSec.toFixed(4)),
    };
  });
}

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, body: string) {
    super(`Groq Whisper HTTP ${status}: ${body}`);
    this.status = status;
  }
}

export async function transcribeWordTimestamps(
  audioPath: string,
  fallbackText: string,
  durationSec: number,
  groqApiKey?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TranscribeWordsResult> {
  const key = groqApiKey?.trim();
  if (!key) {
    return {
      words: buildProportionalWordTimestamps(fallbackText, durationSec),
      source: 'fallback',
    };
  }

  try {
    const audioBytes = await fs.readFile(audioPath);
    const words = await withRetry(async () => {
      const form = new FormData();
      form.append('file', new Blob([audioBytes], { type: 'audio/wav' }), path.basename(audioPath));
      form.append('model', 'whisper-large-v3-turbo');
      form.append('language', 'pt');
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'word');

      const response = await fetchImpl(GROQ_TRANSCRIPTIONS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
        },
        body: form,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new HttpStatusError(response.status, body);
      }

      const json = await response.json();
      const parsed = groqResponseSchema.parse(json);
      const mapped: WordTimestamp[] = parsed.words
        .map((item) => {
          const startSec = Math.max(0, item.start);
          const endSec = Math.max(startSec, item.end);
          return {
            word: item.word.trim(),
            startSec,
            endSec,
          };
        })
        .filter((item) => item.word.length > 0);

      if (mapped.length === 0) {
        throw new Error('Groq Whisper returned zero word timestamps');
      }
      return mapped;
    });

    return { words, source: 'groq' };
  } catch {
    return {
      words: buildProportionalWordTimestamps(fallbackText, durationSec),
      source: 'fallback',
    };
  }
}
