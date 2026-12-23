import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { transcribeWordTimestamps } from '../../src/providers/groq-whisper.js';

describe('Groq Whisper timestamps with fallback', () => {
  it('parses word-level timestamps from Groq verbose_json response', async () => {
    const tmpFile = path.join(os.tmpdir(), `whisper-test-${Date.now()}.wav`);
    fs.writeFileSync(tmpFile, Buffer.from('RIFF0000WAVE'));
    const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      words: [
        { word: 'E', start: 0.0, end: 0.2 },
        { word: 'se', start: 0.2, end: 0.5 },
      ],
    }), { status: 200 }));

    const res = await transcribeWordTimestamps(tmpFile, 'E se', 1.0, 'groq-key', mockFetch as unknown as typeof fetch);
    expect(res.source).toBe('groq');
    expect(res.words).toHaveLength(2);
    expect(res.words[0]).toEqual({ word: 'E', startSec: 0.0, endSec: 0.2 });
    expect(res.words[1]).toEqual({ word: 'se', startSec: 0.2, endSec: 0.5 });
    fs.unlinkSync(tmpFile);
  });

  it('falls back to proportional word timestamps when Groq fails or key is omitted', async () => {
    const mockFetch = vi.fn().mockResolvedValue(new Response('error', { status: 500 }));
    const tmpFile = path.join(os.tmpdir(), `whisper-fb-${Date.now()}.wav`);
    fs.writeFileSync(tmpFile, Buffer.from('RIFF0000WAVE'));

    const res = await transcribeWordTimestamps(tmpFile, 'E se o ouro sumisse', 5.0, 'groq-key', mockFetch as unknown as typeof fetch);
    expect(res.source).toBe('fallback');
    expect(res.words).toHaveLength(5);
    expect(res.words[0].startSec).toBeCloseTo(0, 2);
    expect(res.words[4].endSec).toBeCloseTo(5.0, 2);
    fs.unlinkSync(tmpFile);
  });

  it('uses proportional fallback immediately when groqApiKey is omitted', async () => {
    const mockFetch = vi.fn();
    const tmpFile = path.join(os.tmpdir(), `whisper-nokey-${Date.now()}.wav`);
    fs.writeFileSync(tmpFile, Buffer.from('RIFF0000WAVE'));

    const res = await transcribeWordTimestamps(tmpFile, 'Brasil futuro', 3.0, undefined, mockFetch as unknown as typeof fetch);
    expect(res.source).toBe('fallback');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(res.words).toHaveLength(2);
    expect(res.words[0].startSec).toBeCloseTo(0, 4);
    expect(res.words[0].endSec).toBeCloseTo(res.words[1].startSec, 4);
    expect(res.words[1].endSec).toBeCloseTo(3.0, 4);
    fs.unlinkSync(tmpFile);
  });

  it('clamps negative start and end timestamps so endSec is never less than startSec or zero', async () => {
    const tmpFile = path.join(os.tmpdir(), `whisper-neg-${Date.now()}.wav`);
    fs.writeFileSync(tmpFile, Buffer.from('RIFF0000WAVE'));
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          words: [{ word: 'Oi', start: -0.5, end: -0.2 }],
        }),
        { status: 200 },
      ),
    );

    const res = await transcribeWordTimestamps(
      tmpFile,
      'Oi',
      1.0,
      'groq-key',
      mockFetch as unknown as typeof fetch,
    );
    expect(res.source).toBe('groq');
    expect(res.words).toEqual([{ word: 'Oi', startSec: 0, endSec: 0 }]);
    fs.unlinkSync(tmpFile);
  });
});
