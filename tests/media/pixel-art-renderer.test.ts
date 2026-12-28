import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  inferPixelAction,
  inferPixelExpression,
  inferPixelSceneTheme,
  renderPixelArtScene,
} from '../../src/media/pixel-art-renderer.js';
import { resolveFfprobeBin } from '../../src/media/ffmpeg.js';

describe('8-bit procedural pixel-art renderer', () => {
  it('infers themes and expressions from visual prompt and category', () => {
    expect(inferPixelSceneTheme('Great pyramids of Egypt in golden desert', 'historia', 1)).toBe(
      'desert_pyramids',
    );
    expect(inferPixelSceneTheme('Airplane jet windows flying above clouds', 'tecnologia', 2)).toBe(
      'sky_airplane',
    );
    expect(inferPixelSceneTheme('Submarine fiber cables on ocean floor', 'tecnologia', 3)).toBe(
      'ocean_ship',
    );
    expect(inferPixelSceneTheme('Generic abstract scene', 'financas', 1)).toBe('city_bank');
    expect(inferPixelSceneTheme('Generic abstract scene', 'ciencia', 2)).toBe('space_cosmos');

    expect(inferPixelExpression('Pilot looks shocked at flashing warning', 2)).toBe('shocked');
    expect(inferPixelExpression('A strange puzzle mystery box', 2)).toBe('thinking');
    expect(inferPixelExpression('Calm opening hook', 1)).toBe('shocked');

    expect(inferPixelAction('Giant digital machine filling room', 1)).toBe('explosion_shockwave');
    expect(inferPixelAction('Fuselage cracks under pressure at sharp window corners', 2)).toBe(
      'pressure_stress',
    );
    expect(inferPixelAction('Sinking jet fuselage inside huge water tank', 3)).toBe(
      'water_tank_test',
    );
    expect(inferPixelAction('Control panels with zero keyboards', 4)).toBe('zoom_compare');
    expect(inferPixelAction('Operators plugging cables into 40 panels', 5)).toBe('signal_beam');
  });

  it('renders a valid 1080x1920 H.264 MP4 clip and PNG preview purely from code', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-pixel-'));
    try {
      const mp4Path = path.join(tmpDir, 'scene-1.mp4');
      const pngPath = path.join(tmpDir, 'scene-1.png');

      const out = await renderPixelArtScene({
        outputMp4Path: mp4Path,
        previewPngPath: pngPath,
        durationSec: 1.5,
        visualPrompt: 'Airplane jet flying high above clouds with rounded windows',
        category: 'tecnologia',
        sceneIndex: 1,
        cameraMotion: 'zoom_in',
        overlayEmphasis: 'JANELAS REDONDAS',
      });

      expect(out.theme).toBe('sky_airplane');
      expect(out.action).toBe('pressure_stress');
      expect(fs.existsSync(mp4Path)).toBe(true);
      expect(fs.existsSync(pngPath)).toBe(true);
      expect(fs.statSync(mp4Path).size).toBeGreaterThan(2_000);
      expect(fs.statSync(pngPath).size).toBeGreaterThan(1_000);

      const dims = execFileSync(resolveFfprobeBin(), [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=p=0',
        mp4Path,
      ]).toString('utf8');
      expect(dims.trim()).toBe('1080,1920');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 15_000);
});
