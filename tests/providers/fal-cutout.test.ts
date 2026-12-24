import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveFfmpegBin } from '../../src/media/ffmpeg.js';
import { FalCutoutProvider, measureAlphaCoverage } from '../../src/providers/fal-cutout.js';

const tmpDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('FalCutoutProvider & measureAlphaCoverage', () => {
  it('measures real PNG alpha coverage accurately via FFmpeg', async () => {
    const dir = createTempDir('casulo-alpha-');
    const pngPath = path.join(dir, 'half-alpha.png');
    // Generate a 100x200 RGBA PNG where left half (x < 50) is opaque and right half is transparent (~50% coverage)
    execFileSync(
      resolveFfmpegBin(),
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=red:s=100x200:d=0.04,format=rgba,geq=r=255:g=0:b=0:a=if(lt(X\\,50)\\,255\\,0)',
        '-frames:v',
        '1',
        pngPath,
      ],
      { stdio: 'ignore' },
    );

    const coverage = await measureAlphaCoverage(pngPath);
    expect(coverage).toBeGreaterThan(0.45);
    expect(coverage).toBeLessThan(0.55);

    // Opaque RGB PNG without an alpha channel must not throw — evaluates to 1.0 (100% opaque)
    const opaquePath = path.join(dir, 'opaque-rgb.png');
    execFileSync(
      resolveFfmpegBin(),
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=100x200:d=0.04,format=rgb24',
        '-frames:v',
        '1',
        opaquePath,
      ],
      { stdio: 'ignore' },
    );
    expect(await measureAlphaCoverage(opaquePath)).toBe(1);
  });

  it('extracts foreground PNG when alpha coverage is within [0.08, 0.62]', async () => {
    const dir = createTempDir('casulo-cutout-ok-');
    const inputPath = path.join(dir, 'scene-1.png');
    const outputPath = path.join(dir, 'scene-1-fg.png');
    fs.writeFileSync(inputPath, Buffer.from('source-png'));

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ image: { url: 'https://cdn.fal.ai/fg.png' } }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(Buffer.from('cutout-rgba-png'), { status: 200 }));

    const provider = new FalCutoutProvider('fal-key', {
      fetchImpl: mockFetch as unknown as typeof fetch,
      measureCoverage: vi.fn().mockResolvedValue(0.32),
    });

    const result = await provider.extractForeground(inputPath, outputPath);
    expect(result.foregroundPath).toBe(outputPath);
    expect(result.coverage).toBe(0.32);
    expect(result.skippedReason).toBeUndefined();
    expect(fs.readFileSync(outputPath, 'utf8')).toBe('cutout-rgba-png');

    const sentBody = JSON.parse(String(mockFetch.mock.calls[0]?.[1]?.body));
    expect(sentBody).toMatchObject({
      model: 'General Use (Light)',
      refine_foreground: true,
      output_format: 'png',
    });
  });

  it('discards foreground PNG and returns null when coverage is outside [0.08, 0.62]', async () => {
    const dir = createTempDir('casulo-cutout-skip-');
    const inputPath = path.join(dir, 'scene-2.png');
    const outputPath = path.join(dir, 'scene-2-fg.png');
    fs.writeFileSync(inputPath, Buffer.from('landscape-png'));

    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ image: { url: 'data:image/png;base64,ZmFrZQ==' } }), {
          status: 200,
        }),
      );

    const provider = new FalCutoutProvider('fal-key', {
      fetchImpl: mockFetch as unknown as typeof fetch,
      measureCoverage: vi.fn().mockResolvedValue(0.84),
    });

    const result = await provider.extractForeground(inputPath, outputPath);
    expect(result.foregroundPath).toBeNull();
    expect(result.coverage).toBe(0.84);
    expect(result.skippedReason).toMatch(/too large/i);
    expect(fs.existsSync(outputPath)).toBe(false);
  });

  it('throws when FAL_API_KEY is missing', async () => {
    const provider = new FalCutoutProvider(undefined);
    await expect(provider.extractForeground('/tmp/a.png', '/tmp/b.png')).rejects.toThrow(
      /FAL_API_KEY/,
    );
  });
});
