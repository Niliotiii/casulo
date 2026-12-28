import fs from 'node:fs/promises';
import type { WordTimestamp } from '../types.js';

export interface WavHeaderInfo {
  audioFormat: number;
  numChannels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
}

export function parseWavHeader(buf: Buffer): WavHeaderInfo | null {
  if (buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return null;
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 24_000;
  let bitsPerSample = 16;
  let foundFmt = false;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      numChannels = Math.max(1, buf.readUInt16LE(bodyStart + 2));
      sampleRate = Math.max(8_000, buf.readUInt32LE(bodyStart + 4));
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
      foundFmt = true;
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, buf.length - bodyStart);
      break;
    }

    // WAV chunks are word-aligned (padded to even byte boundary)
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (!foundFmt || dataOffset < 0 || dataSize <= 0) {
    return null;
  }

  return {
    audioFormat,
    numChannels,
    sampleRate,
    bitsPerSample,
    dataOffset,
    dataSize,
  };
}

/**
 * Extracts a normalized [0..1] per-frame speech energy envelope from a PCM WAV file
 * for driving real-time character lip-sync at `fps`.
 */
export async function extractWavAmplitudeEnvelope(
  wavPath: string,
  fps: number,
  durationSec: number,
  fallbackWords?: WordTimestamp[],
): Promise<number[]> {
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));

  try {
    const buf = await fs.readFile(wavPath);
    const info = parseWavHeader(buf);
    if (info && info.audioFormat === 1 && info.bitsPerSample === 16) {
      const bytesPerSample = 2;
      const frameStride = bytesPerSample * info.numChannels;
      const totalPcmSamples = Math.floor(info.dataSize / frameStride);
      const samplesPerVideoFrame = Math.max(1, Math.floor(info.sampleRate / fps));

      const rawRms: number[] = new Array(totalFrames).fill(0);
      for (let f = 0; f < totalFrames; f += 1) {
        const startSample = Math.floor((f / fps) * info.sampleRate);
        const endSample = Math.min(totalPcmSamples, startSample + samplesPerVideoFrame);
        if (startSample >= endSample) {
          rawRms[f] = 0;
          continue;
        }
        let sumSq = 0;
        let count = 0;
        for (let s = startSample; s < endSample; s += 1) {
          const bytePos = info.dataOffset + s * frameStride;
          if (bytePos + 2 > buf.length) break;
          const sample = buf.readInt16LE(bytePos) / 32768;
          sumSq += sample * sample;
          count += 1;
        }
        rawRms[f] = count > 0 ? Math.sqrt(sumSq / count) : 0;
      }

      // Percentile-based normalization (p95) keeps lip-sync lively across any TTS loudness
      const sorted = [...rawRms].filter((v) => v > 0.004).sort((a, b) => a - b);
      const refPeak =
        sorted.length > 0 ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]! : 0.1;
      const normDenom = Math.max(0.025, refPeak);

      const smoothed: number[] = new Array(totalFrames).fill(0);
      let prev = 0;
      for (let f = 0; f < totalFrames; f += 1) {
        const target = Math.min(1, rawRms[f]! / normDenom);
        // Fast attack (0.65), gentle release (0.35) so mouth opens crisply and closes naturally
        const alpha = target > prev ? 0.65 : 0.35;
        prev = prev + (target - prev) * alpha;
        smoothed[f] = prev < 0.04 ? 0 : Number(prev.toFixed(4));
      }
      return smoothed;
    }
  } catch {
    // Fall back to word-timestamp speech envelope below
  }

  return buildFallbackEnvelopeFromWords(totalFrames, fps, fallbackWords ?? []);
}

export function buildFallbackEnvelopeFromWords(
  totalFrames: number,
  fps: number,
  words: WordTimestamp[],
): number[] {
  const env = new Array<number>(totalFrames).fill(0);
  for (const w of words) {
    const startF = Math.max(0, Math.floor(w.startSec * fps));
    const endF = Math.min(totalFrames - 1, Math.ceil(w.endSec * fps));
    const span = Math.max(1, endF - startF + 1);
    for (let f = startF; f <= endF; f += 1) {
      const p = (f - startF) / span;
      const syllablePulse = 0.45 + 0.55 * Math.abs(Math.sin(p * Math.PI * 2.2));
      env[f] = Math.max(env[f]!, Number(syllablePulse.toFixed(4)));
    }
  }
  return env;
}
