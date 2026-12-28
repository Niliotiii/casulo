import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  renderShortVideo,
  probeMediaDuration,
  buildRenderFfmpegArgs,
  escapeAssFilterPath,
  extractVideoThumbnail,
  hasAssFilter,
  resolveFfmpegBin,
  resolveFfprobeBin,
} from '../../src/media/ffmpeg.js';

const SAMPLE_ASS = [
  '[Script Info]',
  'ScriptType: v4.00+',
  'PlayResX: 1080',
  'PlayResY: 1920',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,DejaVu Sans,72,&H00FFFFFF,&H0000FFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,2,2,80,120,380,1',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,Teste ação!',
  '',
].join('\n');

describe('FFmpeg short renderer', () => {
  const tmpDirs: string[] = [];
  const ffmpegBin = resolveFfmpegBin();
  const ffprobeBin = resolveFfprobeBin();

  afterEach(() => {
    for (const d of tmpDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function createSyntheticAssets(dir: string) {
    const img1 = path.join(dir, 's1.png');
    const img2 = path.join(dir, 's2.png');
    const vid1 = path.join(dir, 'v1.mp4');
    const wav = path.join(dir, 'voice.wav');
    const music = path.join(dir, 'music.wav');
    const ass = path.join(dir, 'subs.ass');

    execFileSync(
      ffmpegBin,
      ['-y', '-f', 'lavfi', '-i', 'color=c=navy:s=540x960:d=0.1', '-frames:v', '1', img1],
      { stdio: 'ignore' },
    );
    execFileSync(
      ffmpegBin,
      ['-y', '-f', 'lavfi', '-i', 'color=c=darkred:s=540x960:d=0.1', '-frames:v', '1', img2],
      { stdio: 'ignore' },
    );
    execFileSync(
      ffmpegBin,
      ['-y', '-f', 'lavfi', '-i', 'color=c=purple:s=640x480:d=0.8', '-r', '24', '-pix_fmt', 'yuv420p', vid1],
      { stdio: 'ignore' },
    );
    execFileSync(
      ffmpegBin,
      ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5', '-ar', '24000', '-ac', '1', wav],
      { stdio: 'ignore' },
    );
    execFileSync(
      ffmpegBin,
      ['-y', '-f', 'lavfi', '-i', 'sine=frequency=180:duration=1.0', '-ar', '44100', '-ac', '2', music],
      { stdio: 'ignore' },
    );
    fs.writeFileSync(ass, SAMPLE_ASS, 'utf8');

    return { img1, img2, vid1, wav, music, ass };
  }

  it('renders a 1080x1920 H.264/AAC MP4 under 50MB from PNG scenes + WAV audio + crossfade', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ffmpeg-'));
    tmpDirs.push(dir);
    const { img1, img2, wav } = createSyntheticAssets(dir);
    const out = path.join(dir, 'out.mp4');

    const res = await renderShortVideo({
      scenes: [
        { assetPath: img1, assetType: 'image', cameraMotion: 'zoom_in', weight: 1 },
        { assetPath: img2, assetType: 'image', cameraMotion: 'pan_left', weight: 1 },
      ],
      narrationPath: wav,
      assPath: null,
      musicPath: null,
      outputPath: out,
    });

    expect(fs.existsSync(res.videoPath)).toBe(true);
    expect(res.sizeBytes).toBeLessThan(50 * 1024 * 1024);
    expect(res.durationSec).toBeGreaterThan(2.0);
    const probe = JSON.parse(
      execFileSync(
        ffprobeBin,
        ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,codec_name', '-of', 'json', out],
        { encoding: 'utf8' },
      ),
    );
    const vStream = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const aStream = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
    expect(vStream).toMatchObject({ width: 1080, height: 1920, codec_name: 'h264' });
    expect(aStream).toMatchObject({ codec_name: 'aac' });
    expect(await probeMediaDuration(out)).toBeGreaterThan(2.0);
  }, 30000);

  it.runIf(hasAssFilter())(
    'burns UTF-8 ASS captions into a 1080x1920 H.264/AAC MP4 when libass is available',
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ffmpeg-ass-'));
      tmpDirs.push(dir);
      const { img1, img2, wav, ass } = createSyntheticAssets(dir);
      const out = path.join(dir, 'out-ass.mp4');

      const res = await renderShortVideo({
        scenes: [
          { assetPath: img1, assetType: 'image', cameraMotion: 'zoom_in', weight: 1 },
          { assetPath: img2, assetType: 'image', cameraMotion: 'pan_left', weight: 1 },
        ],
        narrationPath: wav,
        assPath: ass,
        musicPath: null,
        outputPath: out,
      });

      expect(fs.existsSync(res.videoPath)).toBe(true);
      expect(res.sizeBytes).toBeLessThan(50 * 1024 * 1024);
      expect(res.durationSec).toBeGreaterThan(2.0);
      const probe = JSON.parse(
        execFileSync(
          ffprobeBin,
          ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', out],
          { encoding: 'utf8' },
        ),
      );
      expect(probe.streams[0]).toMatchObject({ width: 1080, height: 1920, codec_name: 'h264' });
    },
    30000,
  );

  it.runIf(!hasAssFilter())(
    'throws an actionable libass error when assPath is requested without the ass filter',
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ffmpeg-noass-'));
      tmpDirs.push(dir);
      const { img1, wav, ass } = createSyntheticAssets(dir);

      await expect(
        renderShortVideo({
          scenes: [{ assetPath: img1, assetType: 'image', cameraMotion: 'zoom_in', weight: 1 }],
          narrationPath: wav,
          assPath: ass,
          musicPath: null,
          outputPath: path.join(dir, 'out.mp4'),
        }),
      ).rejects.toThrow(/libass.*Docker.*ffmpeg-full/i);
    },
    15000,
  );

  it('exercises video scenes, single-scene mode, all Ken Burns motions, and ducked music mixing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ffmpeg-music-'));
    tmpDirs.push(dir);
    const { img1, vid1, wav, music } = createSyntheticAssets(dir);
    const outMix = path.join(dir, 'mix.mp4');
    const outSingle = path.join(dir, 'single.mp4');

    const single = await renderShortVideo({
      scenes: [{ assetPath: img1, assetType: 'image', cameraMotion: 'diagonal_drift', weight: 1 }],
      narrationPath: wav,
      assPath: null,
      musicPath: null,
      outputPath: outSingle,
    });
    expect(single.durationSec).toBeGreaterThan(2.0);
    expect(single.sizeBytes).toBeLessThan(50 * 1024 * 1024);

    const mixed = await renderShortVideo({
      scenes: [
        { assetPath: img1, assetType: 'image', cameraMotion: 'zoom_out', weight: 1 },
        { assetPath: img1, assetType: 'image', cameraMotion: 'pan_right', weight: 1 },
        { assetPath: vid1, assetType: 'video', cameraMotion: 'zoom_in', weight: 1 },
      ],
      narrationPath: wav,
      assPath: null,
      musicPath: music,
      outputPath: outMix,
    });
    expect(mixed.durationSec).toBeGreaterThan(2.0);
    expect(mixed.sizeBytes).toBeLessThan(50 * 1024 * 1024);

    const probe = JSON.parse(
      execFileSync(
        ffprobeBin,
        ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height', '-of', 'json', outMix],
        { encoding: 'utf8' },
      ),
    );
    const vStream = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const aStream = probe.streams.find((s: { codec_type: string }) => s.codec_type === 'audio');
    expect(vStream).toMatchObject({ width: 1080, height: 1920, codec_name: 'h264' });
    expect(aStream).toMatchObject({ codec_name: 'aac' });
  }, 60000);

  it('builds FFmpeg filter args with exact ass escaping after xfade + vignette, ducking, and H.264/AAC flags', () => {
    const assPath = String.raw`C:\dir:1\sub's,v1;a[b].ass`;
    const expectedEscaped = String.raw`C\\:\\\\dir\\:1\\\\sub\\\'s\,v1\;a\[b\].ass`;
    expect(escapeAssFilterPath(assPath)).toBe(expectedEscaped);

    const args = buildRenderFfmpegArgs(
      {
        scenes: [
          { assetPath: '/tmp/a.png', assetType: 'image', cameraMotion: 'zoom_in', weight: 1 },
          { assetPath: '/tmp/b.mp4', assetType: 'video', cameraMotion: 'pan_left', weight: 2 },
        ],
        narrationPath: '/tmp/voice.wav',
        assPath,
        musicPath: '/tmp/music.mp3',
        outputPath: '/tmp/out.mp4',
      },
      6.0,
    );
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    const xfadeIdx = fc.indexOf('xfade=transition=slideleft:duration=0.1800:');
    const vignetteIdx = fc.indexOf('vignette=angle=PI/5');
    const assIdx = fc.indexOf(`ass=filename=${expectedEscaped}`);

    expect(xfadeIdx).toBeGreaterThanOrEqual(0);
    expect(vignetteIdx).toBeGreaterThan(xfadeIdx);
    expect(assIdx).toBeGreaterThan(vignetteIdx);
    // Cubic ease-out + entrance punch on single-layer image scene
    expect(fc).toContain('exp(-on/4.5)');
    expect(fc).toContain('volume=-18dB');
    expect(fc).toContain('sidechaincompress=');
    expect(fc).toContain('afade=t=out:st=4.8000:d=1.2000');
    expect(fc).toContain('anoisesrc=d=0.16:c=pink');
    expect(fc).toContain('normalize=0');
    expect(args).toContain('yuv420p');
    expect(args).toContain('23');
    expect(args).toContain('+faststart');
    expect(args).toContain('128k');
  });

  it('never loops AI video clips and caps video scene duration to sourceDurationSec when image scenes exist', () => {
    const args = buildRenderFfmpegArgs(
      {
        scenes: [
          {
            assetPath: '/tmp/ai.mp4',
            assetType: 'video',
            cameraMotion: 'zoom_in',
            weight: 6,
            sourceDurationSec: 5.0,
          },
          {
            assetPath: '/tmp/static.png',
            assetType: 'image',
            cameraMotion: 'pan_left',
            weight: 4,
          },
        ],
        narrationPath: '/tmp/voice.wav',
        outputPath: '/tmp/out.mp4',
      },
      12.0,
    );

    // No -stream_loop for video inputs (only music uses -stream_loop)
    expect(args).not.toContain('-stream_loop');
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    // Video scene 0 capped at 5.0 - 0.18 = 4.8200 base duration so clip (4.82 + 0.18 = 5.00) never loops
    expect(fc).toContain('offset=4.8200');
    expect(fc).toContain('tpad=stop_mode=clone');
    // Long static scene (>= 4.2s) gets rhythmic cut-in zoom punch
    expect(fc).toContain('+0.12/(1+exp(-(on-');
  });

  it('renders 2-layer 2.5D parallax scene with RGBA foreground overlay + blurred background + dynamic xfade', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ffmpeg-25d-'));
    tmpDirs.push(dir);
    const { img1, img2, wav } = createSyntheticAssets(dir);
    const fg1 = path.join(dir, 's1-fg.png');
    execFileSync(
      ffmpegBin,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=yellow:s=540x960:d=0.04,format=rgba,geq=r=255:g=220:b=0:a=if(between(X\\,150\\,390)*between(Y\\,200\\,760)\\,255\\,0)',
        '-frames:v',
        '1',
        fg1,
      ],
      { stdio: 'ignore' },
    );

    const out = path.join(dir, 'out-25d.mp4');
    const args = buildRenderFfmpegArgs(
      {
        scenes: [
          {
            assetPath: img1,
            assetType: 'image',
            foregroundPath: fg1,
            cameraMotion: 'zoom_in',
            weight: 1,
          },
          {
            assetPath: img2,
            assetType: 'image',
            cameraMotion: 'pan_right',
            weight: 1,
          },
        ],
        narrationPath: wav,
        assPath: null,
        musicPath: null,
        outputPath: out,
      },
      2.5,
    );
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).toContain('gblur=sigma=8');
    expect(fc).toContain('overlay=x=');
    expect(fc).toContain('xfade=transition=slideleft:');

    const retroArgs = buildRenderFfmpegArgs(
      {
        scenes: [{ assetPath: img1, assetType: 'image', cameraMotion: 'zoom_in', weight: 2 }],
        narrationPath: wav,
        assPath: '/tmp/sub.ass',
        musicPath: null,
        retroPixelLook: true,
        outputPath: out,
      },
      2.5,
    );
    const retroFc = retroArgs[retroArgs.indexOf('-filter_complex') + 1]!;
    expect(retroFc).toContain('drawgrid=w=0:h=6:t=1:c=black@0.12');
    expect(retroFc.indexOf('drawgrid=')).toBeLessThan(retroFc.indexOf('ass=filename='));

    const res = await renderShortVideo({
      scenes: [
        {
          assetPath: img1,
          assetType: 'image',
          foregroundPath: fg1,
          cameraMotion: 'zoom_in',
          weight: 1,
        },
        {
          assetPath: img2,
          assetType: 'image',
          cameraMotion: 'pan_right',
          weight: 1,
        },
      ],
      narrationPath: wav,
      assPath: null,
      musicPath: null,
      outputPath: out,
    });
    expect(fs.existsSync(res.videoPath)).toBe(true);
    expect(res.durationSec).toBeGreaterThan(2.0);
  }, 30000);

  it('extracts a < 2MB JPEG thumbnail frame from an MP4 video', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-thumb-'));
    tmpDirs.push(dir);
    const mp4Path = path.join(dir, 'sample.mp4');
    const thumbPath = path.join(dir, 'thumbnail.jpg');

    execFileSync(ffmpegBin, [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1e3a8a:s=540x960:d=1.2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      mp4Path,
    ]);

    const out = await extractVideoThumbnail(mp4Path, thumbPath, 0.5);
    expect(out).toBe(thumbPath);
    const stat = fs.statSync(thumbPath);
    expect(stat.size).toBeGreaterThan(500);
    expect(stat.size).toBeLessThan(2_000_000);
    const magic = fs.readFileSync(thumbPath).subarray(0, 2);
    expect(magic[0]).toBe(0xff);
    expect(magic[1]).toBe(0xd8);
  });

  it('falls back to t=0 on short videos, re-encodes with lower quality when oversized, and rejects missing video', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-thumb-edge-'));
    tmpDirs.push(dir);
    const shortMp4 = path.join(dir, 'short.mp4');
    const thumbPath = path.join(dir, 'thumb.jpg');

    // Very short (0.2s) detailed video so seeking to 1.5s falls back to t=0 and q=2 > q=6 size
    execFileSync(ffmpegBin, [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=540x960:d=0.2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      shortMp4,
    ]);

    // First extract at normal 2MB cap using ts=1.5 (> 0.2s duration => falls back to t=0)
    await extractVideoThumbnail(shortMp4, thumbPath, 1.5);
    const highQualitySize = fs.statSync(thumbPath).size;
    expect(highQualitySize).toBeGreaterThan(20_000);

    // Trigger re-encode at -q:v 6 by setting maxBytes below highQualitySize (must also use t=0, not 1.5!)
    await extractVideoThumbnail(shortMp4, thumbPath, 1.5, highQualitySize - 1);
    const lowerQualitySize = fs.statSync(thumbPath).size;
    expect(lowerQualitySize).toBeGreaterThan(500);
    expect(lowerQualitySize).toBeLessThan(highQualitySize);

    await expect(
      extractVideoThumbnail(path.join(dir, 'missing.mp4'), thumbPath, 0.5),
    ).rejects.toThrow(/not found/i);
  });
});
