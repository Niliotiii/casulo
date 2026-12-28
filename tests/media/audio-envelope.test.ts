import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  extractWavAmplitudeEnvelope,
  parseWavHeader,
} from '../../src/media/audio-envelope.js';

function createTestWav(sampleRate: number, durationSec: number, loudStartSec: number, loudEndSec: number): Buffer {
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const amp = t >= loudStartSec && t <= loudEndSec ? 16000 * Math.sin(2 * Math.PI * 440 * t) : 0;
    buf.writeInt16LE(Math.round(amp), 44 + i * 2);
  }
  return buf;
}

describe('WAV amplitude envelope for lip-sync', () => {
  it('parses PCM WAV headers and outputs high energy during speech and 0 during silence', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-env-'));
    try {
      const wavPath = path.join(dir, 'speech.wav');
      const wav = createTestWav(16000, 2.0, 0.5, 1.4);
      fs.writeFileSync(wavPath, wav);

      const header = parseWavHeader(wav);
      expect(header).toMatchObject({ audioFormat: 1, numChannels: 1, sampleRate: 16000, bitsPerSample: 16 });

      const env = await extractWavAmplitudeEnvelope(wavPath, 30, 2.0);
      expect(env).toHaveLength(60);
      // Frames 0..10 (0.0..0.33s) are silent
      expect(env[3]).toBe(0);
      // Frames 20..35 (0.66..1.16s) are loud speech
      expect(env[25]).toBeGreaterThan(0.7);
      // Frames 52..59 (1.73..1.96s) drop back to silence
      expect(env[56]).toBeLessThan(0.1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
