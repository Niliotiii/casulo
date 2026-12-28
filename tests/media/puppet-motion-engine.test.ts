import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildPuppetChoreography,
  inferPuppetExpression,
  renderPuppetMotionOverlay,
} from '../../src/media/puppet-motion-engine.js';
import { buildRenderFfmpegArgs, resolveFfmpegBin } from '../../src/media/ffmpeg.js';
import type { ScenePlan } from '../../src/types.js';

describe('2.5D Puppet + Audio Lip-Sync + Motion Graphics engine', () => {
  it('infers expressive emotions and dynamic camera framings from narration excerpts', () => {
    const scenes: ScenePlan[] = [
      {
        index: 1,
        durationSec: 3.5,
        narrationExcerpt: 'Como um rei resolveu o maior mistério do palácio?',
        visualPrompt: 'Ancient Korean palace courtyard in warm daylight',
        cameraMotion: 'zoom_in',
      },
      {
        index: 2,
        durationSec: 3.5,
        narrationExcerpt: 'Mas aí veio o choque que ninguém esperava!',
        visualPrompt: 'Palace stone steps at dusk',
        cameraMotion: 'pan_left',
        overlayEmphasis: 'REVIRAVOLTA',
      },
      {
        index: 3,
        durationSec: 3.5,
        narrationExcerpt: 'O segredo genial salvou o reino inteiro.',
        visualPrompt: 'Sunlit village market',
        cameraMotion: 'zoom_out',
        overlayEmphasis: 'SEGREDO GENIAL',
      },
    ];

    expect(inferPuppetExpression(scenes[0]!)).toBe('curious');
    expect(inferPuppetExpression(scenes[1]!)).toBe('shocked');
    expect(inferPuppetExpression(scenes[2]!)).toBe('smug');

    const cues = buildPuppetChoreography(scenes, [3.5, 3.5, 3.5]);
    expect(cues).toHaveLength(3);
    expect(cues[0]!.framing).toBe('medium');
    expect(cues[0]!.calloutBadge).toBeUndefined(); // avoids TitleCard overlap in first 2.2s
    expect(cues[1]!.calloutBadge).toBe('REVIRAVOLTA');
    expect(cues[1]!.accentProp).toBe('shock_lines');
    expect(cues[2]!.accentProp).toBe('lightbulb');
  });

  it('renders a valid RGBA qtrle .mov overlay with real audio lip-sync and wires cleanly into FFmpeg overlay', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-puppet-'));
    try {
      const wavPath = path.join(dir, 'narr.wav');
      execFileSync(resolveFfmpegBin(), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=2.0',
        '-ar',
        '16000',
        '-ac',
        '1',
        wavPath,
      ]);

      const movPath = path.join(dir, 'puppet.mov');
      const scenes: ScenePlan[] = [
        {
          index: 1,
          durationSec: 1.0,
          narrationExcerpt: 'Por que isso aconteceu?',
          visualPrompt: 'Warm palace courtyard',
          cameraMotion: 'zoom_in',
        },
        {
          index: 2,
          durationSec: 1.0,
          narrationExcerpt: 'Foi um choque histórico!',
          visualPrompt: 'Palace courtyard at sunset',
          cameraMotion: 'zoom_out',
          overlayEmphasis: '1791',
        },
      ];

      const res = await renderPuppetMotionOverlay({
        scenes,
        sceneDurationsSec: [1.0, 1.0],
        captions: {
          audioPath: wavPath,
          durationSec: 2.0,
          words: [
            { word: 'Por', startSec: 0.1, endSec: 0.3 },
            { word: 'que', startSec: 0.3, endSec: 0.5 },
            { word: 'choque!', startSec: 1.1, endSec: 1.6 },
          ],
        },
        narrationPath: wavPath,
        category: 'historia',
        outputMovPath: movPath,
      });

      expect(fs.existsSync(res.overlayMovPath)).toBe(true);
      expect(fs.statSync(res.overlayMovPath).size).toBeGreaterThan(5_000);
      expect(res.totalFrames).toBe(60);

      // Verify FFmpeg filtergraph overlays the puppet RGBA video before burning ASS subtitles
      const args = buildRenderFfmpegArgs(
        {
          scenes: [{ assetPath: '/tmp/s1.png', assetType: 'image', cameraMotion: 'zoom_in', weight: 2 }],
          narrationPath: wavPath,
          assPath: '/tmp/sub.ass',
          overlayVideoPath: movPath,
          outputPath: path.join(dir, 'out.mp4'),
        },
        2.0,
      );
      const fc = args[args.indexOf('-filter_complex') + 1]!;
      expect(fc).toContain('[vgraded][vpuppet]overlay=0:0:shortest=1,ass=filename=');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
