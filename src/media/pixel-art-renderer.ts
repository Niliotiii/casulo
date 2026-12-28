import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CameraMotion,
  Category,
  PixelAction,
  PixelExpression,
  PixelSceneTheme,
} from '../types.js';
import { resolveFfmpegBin } from './ffmpeg.js';

const CANVAS_W = 135;
const CANVAS_H = 240;
const PIXEL_FPS = 15;
const OUTPUT_W = 1080;
const OUTPUT_H = 1920;

type RGBA = readonly [number, number, number, number];

// Compact crisp 3x5 bitmap font (each row is 3 bits wide) for retro HUD badges
const FONT_3X5: Record<string, readonly string[]> = {
  A: ['010', '101', '111', '101', '101'],
  B: ['110', '101', '110', '101', '110'],
  C: ['011', '100', '100', '100', '011'],
  D: ['110', '101', '101', '101', '110'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  G: ['011', '100', '101', '101', '011'],
  H: ['101', '101', '111', '101', '101'],
  I: ['111', '010', '010', '010', '111'],
  J: ['001', '001', '001', '101', '010'],
  K: ['101', '101', '110', '101', '101'],
  L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '101', '101', '101'],
  N: ['111', '101', '101', '101', '101'],
  O: ['010', '101', '101', '101', '010'],
  P: ['110', '101', '110', '100', '100'],
  Q: ['010', '101', '101', '111', '011'],
  R: ['110', '101', '110', '101', '101'],
  S: ['011', '100', '010', '001', '110'],
  T: ['111', '010', '010', '010', '010'],
  U: ['101', '101', '101', '101', '111'],
  V: ['101', '101', '101', '101', '010'],
  W: ['101', '101', '111', '111', '101'],
  X: ['101', '101', '010', '101', '101'],
  Y: ['101', '101', '010', '010', '010'],
  Z: ['111', '001', '010', '100', '111'],
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['110', '001', '010', '100', '111'],
  '3': ['110', '001', '010', '001', '110'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '110', '001', '110'],
  '6': ['011', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '110'],
  '!': ['010', '010', '010', '000', '010'],
  '?': ['110', '001', '010', '000', '010'],
  '.': ['000', '000', '000', '000', '010'],
  ',': ['000', '000', '000', '010', '100'],
  ':': ['000', '010', '000', '010', '000'],
  '-': ['000', '000', '111', '000', '000'],
  '+': ['000', '010', '111', '010', '000'],
  '/': ['001', '001', '010', '100', '100'],
  '%': ['101', '001', '010', '100', '101'],
  $: ['011', '110', '010', '011', '110'],
  ' ': ['000', '000', '000', '000', '000'],
};

class PixelCanvas {
  readonly width = CANVAS_W;
  readonly height = CANVAS_H;
  readonly data = new Uint8Array(CANVAS_W * CANVAS_H * 4);
  offsetX = 0;
  offsetY = 0;

  setPixel(x: number, y: number, color: RGBA, ignoreOffset = false): void {
    const ix = Math.round(x + (ignoreOffset ? 0 : this.offsetX));
    const iy = Math.round(y + (ignoreOffset ? 0 : this.offsetY));
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height) {
      return;
    }
    const alpha = color[3] / 255;
    if (alpha <= 0) return;
    const idx = (iy * this.width + ix) * 4;
    if (alpha >= 1) {
      this.data[idx] = color[0];
      this.data[idx + 1] = color[1];
      this.data[idx + 2] = color[2];
      this.data[idx + 3] = 255;
      return;
    }
    const inv = 1 - alpha;
    this.data[idx] = Math.round(color[0] * alpha + this.data[idx]! * inv);
    this.data[idx + 1] = Math.round(color[1] * alpha + this.data[idx + 1]! * inv);
    this.data[idx + 2] = Math.round(color[2] * alpha + this.data[idx + 2]! * inv);
    this.data[idx + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, color: RGBA, ignoreOffset = false): void {
    const ox = ignoreOffset ? 0 : this.offsetX;
    const oy = ignoreOffset ? 0 : this.offsetY;
    const x0 = Math.max(0, Math.floor(x + ox));
    const y0 = Math.max(0, Math.floor(y + oy));
    const x1 = Math.min(this.width, Math.floor(x + w + ox));
    const y1 = Math.min(this.height, Math.floor(y + h + oy));
    const alpha = color[3] / 255;
    if (alpha <= 0) return;
    if (alpha >= 1) {
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * this.width + px) * 4;
          this.data[idx] = color[0];
          this.data[idx + 1] = color[1];
          this.data[idx + 2] = color[2];
          this.data[idx + 3] = 255;
        }
      }
      return;
    }
    const inv = 1 - alpha;
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const idx = (py * this.width + px) * 4;
        this.data[idx] = Math.round(color[0] * alpha + this.data[idx]! * inv);
        this.data[idx + 1] = Math.round(color[1] * alpha + this.data[idx + 1]! * inv);
        this.data[idx + 2] = Math.round(color[2] * alpha + this.data[idx + 2]! * inv);
        this.data[idx + 3] = 255;
      }
    }
  }

  drawRectOutline(x: number, y: number, w: number, h: number, color: RGBA, ignoreOffset = false): void {
    this.fillRect(x, y, w, 1, color, ignoreOffset);
    this.fillRect(x, y + h - 1, w, 1, color, ignoreOffset);
    this.fillRect(x, y, 1, h, color, ignoreOffset);
    this.fillRect(x + w - 1, y, 1, h, color, ignoreOffset);
  }

  drawLine(x0: number, y0: number, x1: number, y1: number, color: RGBA, thickness = 1): void {
    let ax = Math.round(x0);
    let ay = Math.round(y0);
    const bx = Math.round(x1);
    const by = Math.round(y1);
    const dx = Math.abs(bx - ax);
    const dy = -Math.abs(by - ay);
    const sx = ax < bx ? 1 : -1;
    const sy = ay < by ? 1 : -1;
    let err = dx + dy;
    const half = Math.floor(thickness / 2);

    while (true) {
      if (thickness <= 1) {
        this.setPixel(ax, ay, color);
      } else {
        this.fillRect(ax - half, ay - half, thickness, thickness, color);
      }
      if (ax === bx && ay === by) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        ax += sx;
      }
      if (e2 <= dx) {
        err += dx;
        ay += sy;
      }
    }
  }

  fillCircle(cx: number, cy: number, r: number, color: RGBA): void {
    const r2 = r * r;
    const y0 = Math.floor(cy - r);
    const y1 = Math.ceil(cy + r);
    const x0 = Math.floor(cx - r);
    const x1 = Math.ceil(cx + r);
    for (let py = y0; py <= y1; py += 1) {
      const dy = py - cy;
      for (let px = x0; px <= x1; px += 1) {
        const dx = px - cx;
        if (dx * dx + dy * dy <= r2) {
          this.setPixel(px, py, color);
        }
      }
    }
  }

  drawCircleOutline(cx: number, cy: number, r: number, color: RGBA, thickness = 1): void {
    const steps = Math.max(24, Math.round(r * 7));
    for (let i = 0; i < steps; i += 1) {
      const ang = (i / steps) * Math.PI * 2;
      const px = cx + Math.cos(ang) * r;
      const py = cy + Math.sin(ang) * r;
      if (thickness <= 1) {
        this.setPixel(px, py, color);
      } else {
        this.fillRect(px, py, thickness, thickness, color);
      }
    }
  }

  fillEllipse(cx: number, cy: number, rx: number, ry: number, color: RGBA): void {
    const y0 = Math.floor(cy - ry);
    const y1 = Math.ceil(cy + ry);
    const x0 = Math.floor(cx - rx);
    const x1 = Math.ceil(cx + rx);
    for (let py = y0; py <= y1; py += 1) {
      const ny = (py - cy) / ry;
      for (let px = x0; px <= x1; px += 1) {
        const nx = (px - cx) / rx;
        if (nx * nx + ny * ny <= 1) {
          this.setPixel(px, py, color);
        }
      }
    }
  }

  fillTriangle(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, color: RGBA): void {
    const minX = Math.floor(Math.min(x0, x1, x2));
    const maxX = Math.ceil(Math.max(x0, x1, x2));
    const minY = Math.floor(Math.min(y0, y1, y2));
    const maxY = Math.ceil(Math.max(y0, y1, y2));
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (area === 0) return;
    const sign = area > 0 ? 1 : -1;
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const w0 = ((x1 - x0) * (py - y0) - (px - x0) * (y1 - y0)) * sign;
        const w1 = ((x2 - x1) * (py - y1) - (px - x1) * (y2 - y1)) * sign;
        const w2 = ((x0 - x2) * (py - y2) - (px - x2) * (y0 - y2)) * sign;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
          this.setPixel(px, py, color);
        }
      }
    }
  }

  drawSkyBands(bands: readonly RGBA[], maxY = 165): void {
    const step = Math.ceil((maxY + 24) / bands.length);
    bands.forEach((col, i) => {
      this.fillRect(-16, -12 + i * step, this.width + 32, step + 1, col);
    });
  }

  drawText(text: string, x: number, y: number, color: RGBA, scale = 1, ignoreOffset = true): void {
    const clean = text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase();
    let cursorX = Math.round(x);
    for (const ch of clean) {
      const glyph = FONT_3X5[ch] ?? FONT_3X5[' ']!;
      for (let row = 0; row < 5; row += 1) {
        const bits = glyph[row]!;
        for (let col = 0; col < 3; col += 1) {
          if (bits[col] === '1') {
            this.fillRect(
              cursorX + col * scale,
              y + row * scale,
              scale,
              scale,
              color,
              ignoreOffset,
            );
          }
        }
      }
      cursorX += 4 * scale;
    }
  }

  applySubtleScanlines(): void {
    for (let y = 1; y < this.height; y += 2) {
      for (let x = 0; x < this.width; x += 1) {
        const idx = (y * this.width + x) * 4;
        this.data[idx] = Math.round(this.data[idx]! * 0.93);
        this.data[idx + 1] = Math.round(this.data[idx + 1]! * 0.93);
        this.data[idx + 2] = Math.round(this.data[idx + 2]! * 0.93);
      }
    }
  }

  applyWhiteFlash(intensity: number): void {
    if (intensity <= 0.01) return;
    const clamped = Math.min(0.65, intensity);
    const inv = 1 - clamped;
    for (let i = 0; i < this.data.length; i += 4) {
      this.data[i] = Math.round(this.data[i]! * inv + 255 * clamped);
      this.data[i + 1] = Math.round(this.data[i + 1]! * inv + 255 * clamped);
      this.data[i + 2] = Math.round(this.data[i + 2]! * inv + 255 * clamped);
    }
  }
}

function drawCloud(c: PixelCanvas, x: number, y: number, color: RGBA = [245, 248, 255, 235]): void {
  c.fillRect(x + 4, y + 3, 18, 6, color);
  c.fillRect(x + 7, y, 10, 4, color);
  c.fillRect(x, y + 5, 26, 4, color);
}

function drawGear(
  c: PixelCanvas,
  cx: number,
  cy: number,
  radius: number,
  angle: number,
  bodyCol: RGBA,
  rimCol: RGBA,
): void {
  const teeth = 8;
  for (let i = 0; i < teeth; i += 1) {
    const a = angle + (i / teeth) * Math.PI * 2;
    const tx = cx + Math.cos(a) * (radius + 2);
    const ty = cy + Math.sin(a) * (radius + 2);
    c.fillRect(tx - 2, ty - 2, 4, 4, rimCol);
  }
  c.fillCircle(cx, cy, radius, rimCol);
  c.fillCircle(cx, cy, Math.max(2, radius - 2), bodyCol);
  c.fillCircle(cx, cy, Math.max(1, Math.floor(radius * 0.35)), [20, 24, 34, 255]);
}

function drawDesertPyramids(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [42, 104, 198, 255],
    [78, 146, 220, 255],
    [138, 188, 232, 255],
    [234, 206, 148, 255],
  ]);
  c.fillCircle(108, 36, 11, [255, 224, 102, 255]);
  c.fillCircle(108, 36, 8, [255, 245, 178, 255]);
  drawCloud(c, Math.round(((t * 7) % 175) - 30), 26);
  drawCloud(c, Math.round((((t * 4.5) + 82) % 175) - 30), 50);

  c.fillTriangle(86, 152, 140, 152, 112, 100, [210, 162, 84, 255]);
  c.fillTriangle(112, 100, 140, 152, 122, 152, [168, 120, 56, 255]);
  c.fillTriangle(2, 160, 100, 160, 50, 82, [232, 184, 96, 255]);
  c.fillTriangle(50, 82, 100, 160, 68, 160, [178, 130, 58, 255]);
  for (let y = 96; y < 158; y += 8) {
    c.fillRect(10, y, 86, 1, [140, 96, 44, 80]);
  }
  c.fillRect(-16, 154, CANVAS_W + 32, 100, [224, 182, 104, 255]);
  c.fillRect(-16, 170, CANVAS_W + 32, 84, [202, 156, 82, 255]);
}

function drawSkyAirplane(c: PixelCanvas, t: number): void {
  c.drawSkyBands(
    [
      [22, 54, 128, 255],
      [44, 98, 186, 255],
      [86, 152, 224, 255],
      [152, 202, 244, 255],
    ],
    240,
  );
  for (let i = 0; i < 5; i += 1) {
    const cx = Math.round(CANVAS_W + 20 - (((t * (22 + i * 6) + i * 44) % 190) - 20));
    drawCloud(c, cx, 22 + i * 42, [242, 248, 255, 220]);
  }
  // Distant cruising jet silhouette in sky
  const jetX = Math.round(((t * 14) % 175) - 30);
  c.fillRect(jetX, 58, 22, 5, [232, 238, 248, 210]);
  c.fillTriangle(jetX, 58, jetX + 6, 58, jetX, 52, [215, 62, 62, 210]);
  c.fillRect(jetX - 18, 60, 16, 2, [255, 255, 255, 130]);

  c.fillRect(-16, 176, CANVAS_W + 32, 78, [38, 46, 62, 255]);
  c.fillRect(-16, 176, CANVAS_W + 32, 3, [86, 102, 130, 255]);
}

function drawOceanShip(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [28, 82, 156, 255],
    [58, 126, 198, 255],
    [118, 180, 226, 255],
    [224, 222, 194, 255],
  ]);
  c.fillCircle(24, 34, 9, [255, 232, 132, 255]);
  drawCloud(c, Math.round(((t * 6 + 34) % 175) - 30), 34);
  c.fillRect(-16, 132, CANVAS_W + 32, 122, [20, 86, 146, 255]);

  for (let layer = 0; layer < 3; layer += 1) {
    const baseY = 136 + layer * 16;
    const waveCol: RGBA =
      layer === 0 ? [32, 118, 182, 255] : layer === 1 ? [20, 86, 144, 255] : [14, 58, 108, 255];
    for (let x = -16; x < CANVAS_W + 16; x += 2) {
      const wy = Math.round(baseY + Math.sin(x * 0.12 + t * (3.2 + layer) + layer * 2) * 3);
      c.fillRect(x, wy, 2, CANVAS_H + 16 - wy, waveCol);
      c.fillRect(x, wy, 2, 1, [168, 224, 250, 175]);
    }
  }
}

function drawCityBank(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [26, 38, 84, 255],
    [48, 70, 128, 255],
    [88, 118, 174, 255],
    [152, 172, 206, 255],
  ]);
  const buildings = [
    [-4, 72, 26, 94],
    [24, 52, 28, 114],
    [84, 60, 26, 106],
    [112, 78, 28, 88],
  ] as const;
  for (const [bx, by, bw, bh] of buildings) {
    c.fillRect(bx, by, bw, bh, [36, 46, 68, 255]);
    for (let wy = by + 6; wy < by + bh - 10; wy += 8) {
      for (let wx = bx + 4; wx < bx + bw - 5; wx += 6) {
        const lit = (wx + wy + Math.floor(t * 2)) % 3 !== 0;
        c.fillRect(wx, wy, 3, 4, lit ? [252, 222, 114, 255] : [58, 70, 96, 255]);
      }
    }
  }
  c.fillRect(-16, 162, CANVAS_W + 32, 92, [96, 104, 118, 255]);
  c.fillRect(-16, 162, CANVAS_W + 32, 3, [148, 158, 172, 255]);
}

function drawSpaceCosmos(c: PixelCanvas, t: number): void {
  c.fillRect(-16, -16, CANVAS_W + 32, CANVAS_H + 32, [10, 14, 34, 255]);
  // Soft pixel nebula bands
  c.fillEllipse(95, 70, 44, 22, [48, 26, 86, 85]);
  c.fillEllipse(34, 128, 38, 18, [22, 68, 108, 75]);
  for (let i = 0; i < 48; i += 1) {
    const sx = (i * 37 + 11) % CANVAS_W;
    const sy = (i * 53 + 7) % 190;
    const bright = (i + Math.floor(t * 4)) % 4 === 0;
    c.setPixel(sx, sy, bright ? [255, 250, 210, 255] : [132, 152, 204, 220]);
  }
  // Shooting star periodically
  const meteorPhase = (t * 0.9) % 1;
  if (meteorPhase < 0.35) {
    const mx = Math.round(120 - meteorPhase * 280);
    const my = Math.round(20 + meteorPhase * 120);
    c.drawLine(mx, my, mx + 12, my - 5, [255, 250, 220, 220]);
  }
  c.fillRect(-16, 176, CANVAS_W + 32, 78, [26, 34, 62, 255]);
  c.fillRect(-16, 176, CANVAS_W + 32, 3, [68, 92, 148, 255]);
}

function drawLabScience(c: PixelCanvas, t: number): void {
  c.fillRect(-16, -16, CANVAS_W + 32, 182, [28, 40, 48, 255]);
  // Subtle blueprint grid on lab wall
  for (let gx = 0; gx < CANVAS_W; gx += 12) {
    c.fillRect(gx, 0, 1, 166, [44, 68, 82, 140]);
  }
  for (let gy = 0; gy < 166; gy += 12) {
    c.fillRect(0, gy, CANVAS_W, 1, [44, 68, 82, 140]);
  }
  // Background blinking indicator strip
  for (let i = 0; i < 8; i += 1) {
    const on = (i + Math.floor(t * 5)) % 3 === 0;
    c.fillRect(10 + i * 15, 16, 6, 3, on ? [74, 246, 162, 255] : [48, 72, 80, 255]);
  }
  c.fillRect(-16, 164, CANVAS_W + 32, 90, [112, 78, 48, 255]);
  c.fillRect(-16, 164, CANVAS_W + 32, 4, [156, 114, 72, 255]);
}

function drawTechServer(c: PixelCanvas, t: number): void {
  c.fillRect(-16, -16, CANVAS_W + 32, 186, [16, 22, 36, 255]);
  for (let r = 0; r < 4; r += 1) {
    const rx = 4 + r * 33;
    c.fillRect(rx, 24, 28, 140, [28, 36, 54, 255]);
    c.drawRectOutline(rx, 24, 28, 140, [52, 68, 98, 255]);
    for (let slot = 0; slot < 8; slot += 1) {
      const sy = 32 + slot * 15;
      const ledOn = (r * 5 + slot * 3 + Math.floor(t * 6)) % 3 !== 0;
      c.fillRect(rx + 4, sy, 3, 3, ledOn ? [62, 236, 178, 255] : [46, 60, 82, 255]);
      c.fillRect(rx + 10, sy + 1, 14, 1, [54, 96, 152, 190]);
    }
  }
  c.fillRect(-16, 166, CANVAS_W + 32, 88, [24, 32, 48, 255]);
  c.fillRect(-16, 166, CANVAS_W + 32, 3, [58, 198, 244, 255]);
}

function drawHistoryCastle(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [72, 46, 102, 255],
    [142, 78, 110, 255],
    [214, 130, 92, 255],
    [244, 188, 124, 255],
  ]);
  c.fillRect(6, 86, 124, 80, [118, 112, 108, 255]);
  for (let x = 6; x < 126; x += 12) {
    c.fillRect(x, 76, 8, 12, [136, 130, 124, 255]);
  }
  const flick = Math.floor(t * 9) % 2;
  for (const tx of [22, 110]) {
    c.fillRect(tx, 106, 4, 14, [88, 56, 30, 255]);
    c.fillCircle(tx + 2, 103 - flick, 5, [255, 126, 32, 255]);
    c.fillCircle(tx + 2, 103, 3, [255, 234, 112, 255]);
  }
  c.fillRect(-16, 164, CANVAS_W + 32, 90, [104, 94, 84, 255]);
  c.fillRect(-16, 164, CANVAS_W + 32, 4, [144, 134, 120, 255]);
}

function drawSceneBackground(c: PixelCanvas, theme: PixelSceneTheme, t: number): void {
  switch (theme) {
    case 'desert_pyramids':
      drawDesertPyramids(c, t);
      break;
    case 'sky_airplane':
      drawSkyAirplane(c, t);
      break;
    case 'ocean_ship':
      drawOceanShip(c, t);
      break;
    case 'city_bank':
      drawCityBank(c, t);
      break;
    case 'space_cosmos':
      drawSpaceCosmos(c, t);
      break;
    case 'lab_science':
      drawLabScience(c, t);
      break;
    case 'tech_server':
      drawTechServer(c, t);
      break;
    case 'history_castle':
      drawHistoryCastle(c, t);
      break;
  }
}

// ---------- 9 Interactive Center-Stage Animations ----------

function drawActionPressureStress(c: PixelCanvas, t: number, p: number): void {
  // Pulsing pressurized chamber/fuselage that swells, stresses corners red, and cracks live
  const pulse = Math.sin(t * 5.2) * 5;
  const stress = Math.min(1, p * 1.15);
  const w = Math.round(68 + pulse);
  const h = Math.round(44 + pulse * 0.7);
  const x = Math.round(67 - w / 2);
  const y = Math.round(112 - h / 2);

  // Dark stage frame
  c.fillRect(10, 68, 115, 86, [18, 22, 34, 200]);
  c.drawRectOutline(10, 68, 115, 86, [92, 118, 158, 255]);

  // Pressurized body
  c.fillRect(x, y, w, h, [196, 208, 224, 255]);
  c.drawRectOutline(x, y, w, h, [26, 30, 42, 255]);

  // Inner sharp window getting red stress glow at corners
  const wx = x + Math.floor(w * 0.28);
  const wy = y + Math.floor(h * 0.24);
  const ww = Math.floor(w * 0.44);
  const wh = Math.floor(h * 0.52);
  c.fillRect(wx, wy, ww, wh, [42, 108, 184, 255]);
  c.drawRectOutline(wx, wy, ww, wh, [255, 72, 72, Math.round(120 + 135 * stress)]);

  // Stress heat spots on corners + growing fracture cracks
  const corners = [
    [wx, wy, -1, -1],
    [wx + ww, wy, 1, -1],
    [wx, wy + wh, -1, 1],
    [wx + ww, wy + wh, 1, 1],
  ] as const;
  const crackLen = Math.round(4 + stress * 16);
  for (const [cx, cy, dx, dy] of corners) {
    c.fillCircle(cx, cy, 3 + Math.round(stress * 2), [255, 64, 64, 210]);
    c.drawLine(cx, cy, cx + dx * crackLen, cy + dy * crackLen, [28, 18, 22, 255], 2);
    c.drawLine(
      cx + dx * Math.floor(crackLen * 0.6),
      cy + dy * Math.floor(crackLen * 0.6),
      cx + dx * crackLen,
      cy + dy * Math.floor(crackLen * 0.25),
      [255, 220, 92, 255],
    );
  }

  // Right-side vertical pressure gauge rising into red zone
  c.fillRect(114, 76, 7, 70, [24, 30, 42, 255]);
  c.drawRectOutline(114, 76, 7, 70, [160, 176, 200, 255]);
  const fillH = Math.round(14 + stress * 54);
  const gaugeCol: RGBA = stress > 0.65 ? [255, 62, 62, 255] : [250, 198, 52, 255];
  c.fillRect(115, 145 - fillH, 5, fillH, gaugeCol);
}

function drawActionWaterTankTest(c: PixelCanvas, t: number, p: number): void {
  // Glass tank with object sinking into animated water + rising bubbles
  c.fillRect(16, 72, 103, 82, [22, 34, 52, 215]);
  c.drawRectOutline(16, 72, 103, 82, [146, 208, 242, 255]);

  // Water volume with surface wave
  for (let x = 18; x < 118; x += 2) {
    const wy = Math.round(92 + Math.sin(x * 0.16 + t * 5) * 2.5);
    c.fillRect(x, wy, 2, 153 - wy, [34, 134, 204, 190]);
    c.fillRect(x, wy, 2, 2, [196, 242, 255, 235]);
  }

  // Sinking capsule / fuselage lowered by crane cable
  const sinkY = Math.round(78 + Math.min(1, p * 1.4) * 44 + Math.sin(t * 4) * 1.5);
  c.drawLine(67, 62, 67, sinkY, [212, 220, 232, 255]);
  c.fillRect(42, sinkY, 50, 18, [226, 232, 242, 255]);
  c.drawRectOutline(42, sinkY, 50, 18, [24, 30, 44, 255]);
  for (let i = 0; i < 4; i += 1) {
    c.fillRect(48 + i * 10, sinkY + 5, 6, 6, [52, 118, 196, 255]);
  }

  // Rising bubbles
  for (let b = 0; b < 8; b += 1) {
    const bx = 30 + ((b * 17 + Math.round(Math.sin(t * 3 + b) * 3)) % 76);
    const by = Math.round(148 - ((t * 28 + b * 14) % 54));
    c.fillCircle(bx, by, b % 2 === 0 ? 2 : 1, [216, 248, 255, 235]);
  }
}

function drawActionDominoCollapse(c: PixelCanvas, t: number, p: number): void {
  // Chain reaction: 6 standing slabs falling sequentially left-to-right with dust puffs
  c.fillRect(8, 70, 119, 84, [18, 24, 36, 185]);
  c.drawRectOutline(8, 70, 119, 84, [104, 120, 150, 255]);
  c.fillRect(10, 142, 115, 10, [68, 78, 98, 255]);

  const count = 6;
  for (let i = 0; i < count; i += 1) {
    const startP = i * 0.13;
    const fall = Math.max(0, Math.min(1, (p - startP) / 0.18));
    const pivotX = 22 + i * 18;
    const pivotY = 142;
    const angle = fall * 1.18; // ~68 degrees tilt
    const topX = pivotX + Math.sin(angle) * 42;
    const topY = pivotY - Math.cos(angle) * 42;
    const col: RGBA =
      i === count - 1 && fall > 0.7
        ? [255, 76, 76, 255]
        : i % 2 === 0
          ? [248, 202, 74, 255]
          : [82, 196, 246, 255];

    c.drawLine(pivotX, pivotY, topX, topY, col, 6);
    c.drawLine(pivotX, pivotY, topX, topY, [24, 28, 40, 255], 1);

    // Impact dust burst right when slab hits next one
    if (fall > 0.65 && fall < 1) {
      const dustR = Math.round((fall - 0.65) * 20);
      c.fillCircle(topX + 4, topY + 2, Math.max(2, dustR), [245, 245, 255, 190]);
    }
  }
  // Warning spark on final chain tip
  if (p > 0.72 && Math.floor(t * 10) % 2 === 0) {
    c.fillCircle(114, 118, 7, [255, 112, 52, 220]);
    c.fillCircle(114, 118, 4, [255, 240, 148, 255]);
  }
}

function drawActionChartSpike(c: PixelCanvas, t: number, p: number): void {
  // Animated retro CRT finance/science chart with rising bars + glowing trend line
  c.fillRect(10, 68, 115, 86, [16, 30, 32, 235]);
  c.drawRectOutline(10, 68, 115, 86, [72, 236, 174, 255]);
  for (let gy = 84; gy <= 140; gy += 14) {
    c.fillRect(14, gy, 107, 1, [34, 72, 68, 180]);
  }

  const bars = [14, 24, 20, 36, 48, 64];
  const revealed = Math.min(bars.length, Math.max(1, Math.ceil(p * (bars.length + 1))));
  let prevX = 20;
  let prevY = 144;
  for (let i = 0; i < revealed; i += 1) {
    const localGrow = Math.min(1, Math.max(0.15, (p * (bars.length + 1) - i)));
    const bh = Math.round(bars[i]! * localGrow);
    const bx = 18 + i * 17;
    const by = 146 - bh;
    const barCol: RGBA = i === bars.length - 1 ? [255, 212, 68, 255] : [54, 224, 156, 255];
    c.fillRect(bx, by, 11, bh, barCol);
    c.drawRectOutline(bx, by, 11, bh, [16, 48, 40, 255]);

    const cx = bx + 5;
    const cy = by - 3;
    if (i > 0) {
      c.drawLine(prevX, prevY, cx, cy, [255, 242, 130, 255], 2);
    }
    c.fillCircle(cx, cy, 2, [255, 255, 255, 255]);
    prevX = cx;
    prevY = cy;
  }

  // Jumping golden sparks at the live peak
  for (let s = 0; s < 3; s += 1) {
    const sy = prevY - 4 - Math.round(((t * 24 + s * 9) % 18));
    c.fillCircle(prevX - 4 + s * 4, sy, 1, [255, 232, 102, 255]);
  }
}

function drawActionMechanismGears(c: PixelCanvas, t: number, p: number): void {
  // Interlocking spinning gears + cascading glowing vacuum tubes / valves + charge bar
  c.fillRect(10, 68, 115, 86, [20, 26, 40, 220]);
  c.drawRectOutline(10, 68, 115, 86, [98, 136, 188, 255]);

  // 2 interlocking gears spinning opposite directions
  drawGear(c, 40, 102, 14, t * 2.4, [238, 186, 62, 255], [166, 116, 30, 255]);
  drawGear(c, 64, 116, 11, -t * 3.1 + 0.4, [96, 198, 246, 255], [46, 118, 178, 255]);

  // 4 vacuum tubes / relays lighting up sequentially
  for (let i = 0; i < 4; i += 1) {
    const vx = 84 + (i % 2) * 18;
    const vy = 76 + Math.floor(i / 2) * 30;
    const active = Math.floor(t * 7 + i) % 2 === 0 || p > 0.7;
    c.fillRect(vx, vy, 12, 22, [44, 54, 72, 255]);
    c.drawRectOutline(vx, vy, 12, 22, [176, 198, 224, 255]);
    c.fillRect(
      vx + 3,
      vy + 4,
      6,
      14,
      active ? [255, 168, 52, 255] : [86, 64, 48, 255],
    );
    if (active) {
      c.fillRect(vx + 5, vy + 6, 2, 10, [255, 246, 182, 255]);
    }
  }

  // Bottom live energy bar
  c.fillRect(18, 140, 98, 8, [14, 18, 28, 255]);
  c.drawRectOutline(18, 140, 98, 8, [140, 166, 206, 255]);
  const barW = Math.round(12 + Math.min(1, p * 1.1) * 82);
  c.fillRect(20, 142, barW, 4, [78, 244, 168, 255]);
}

function drawActionSignalBeam(c: PixelCanvas, t: number, p: number): void {
  // Patchbay panels / nodes connecting live with glowing traveling data pulses + radar rings
  c.fillRect(10, 68, 115, 86, [14, 22, 38, 225]);
  c.drawRectOutline(10, 68, 115, 86, [66, 208, 248, 255]);

  // Left & right node panels
  c.fillRect(16, 78, 22, 66, [44, 56, 78, 255]);
  c.drawRectOutline(16, 78, 22, 66, [140, 166, 208, 255]);
  c.fillRect(97, 78, 22, 66, [44, 56, 78, 255]);
  c.drawRectOutline(97, 78, 22, 66, [140, 166, 208, 255]);

  const cableColors: RGBA[] = [
    [255, 92, 92, 255],
    [255, 214, 72, 255],
    [76, 242, 174, 255],
    [82, 192, 255, 255],
  ];

  // Cables plug in progressively and carry bright data packets
  for (let i = 0; i < 4; i += 1) {
    const yL = 86 + i * 15;
    const yR = 86 + ((i + 1) % 4) * 15;
    c.fillCircle(34, yL, 2, cableColors[i]!);
    c.fillCircle(101, yR, 2, cableColors[i]!);

    const connProg = Math.max(0, Math.min(1, (p * 4.2) - i * 0.55));
    if (connProg > 0) {
      const midX = 34 + (101 - 34) * connProg;
      const midY = yL + (yR - yL) * connProg;
      c.drawLine(34, yL, midX, midY, cableColors[i]!, 2);
      if (connProg >= 0.99) {
        const pkt = (t * 1.9 + i * 0.25) % 1;
        const px = 34 + (101 - 34) * pkt;
        const py = yL + (yR - yL) * pkt;
        c.fillCircle(px, py, 3, [255, 255, 255, 255]);
      }
    }
  }

  // Pulsing radar wave at right receiver
  const ringR = Math.round(4 + ((t * 18) % 14));
  c.drawCircleOutline(108, 110, ringR, [76, 242, 255, 190]);
}

function drawActionTimelineBuild(c: PixelCanvas, t: number, p: number): void {
  // Progressive layer-by-layer construction with crane + snap sparkles
  c.fillRect(10, 68, 115, 86, [20, 24, 36, 195]);
  c.drawRectOutline(10, 68, 115, 86, [228, 186, 98, 255]);
  c.fillRect(12, 146, 111, 6, [142, 112, 74, 255]);

  const totalBlocks = 15; // 5 + 4 + 3 + 2 + 1 pyramid / modular stack
  const placed = Math.min(totalBlocks, Math.max(1, Math.floor(p * (totalBlocks + 2))));
  let idx = 0;
  let lastX = 67;
  let lastY = 140;

  for (let row = 0; row < 5; row += 1) {
    const cols = 5 - row;
    const startX = Math.round(67 - (cols * 16) / 2);
    const by = 136 - row * 11;
    for (let col = 0; col < cols; col += 1) {
      idx += 1;
      if (idx > placed) break;
      const bx = startX + col * 16;
      const isNewest = idx === placed;
      const dropOffset = isNewest ? Math.max(0, Math.round((1 - ((p * (totalBlocks + 2)) % 1)) * 14)) : 0;
      c.fillRect(bx, by - dropOffset, 15, 10, row % 2 === 0 ? [232, 186, 96, 255] : [214, 166, 80, 255]);
      c.drawRectOutline(bx, by - dropOffset, 15, 10, [74, 52, 28, 255]);
      lastX = bx + 7;
      lastY = by - dropOffset;
    }
  }

  // Crane line + snap sparkle on newest block
  c.drawLine(lastX, 68, lastX, lastY, [224, 230, 240, 210]);
  if (Math.floor(t * 10) % 2 === 0) {
    c.fillCircle(lastX, lastY, 3, [255, 248, 178, 255]);
  }
}

function drawActionExplosionShockwave(c: PixelCanvas, t: number, p: number): void {
  // Energy buildup -> shockwave burst + radial particles
  const cx = 67;
  const cy = 112;
  const burstP = (p * 1.45) % 1;

  if (burstP < 0.35) {
    const r = Math.round(6 + burstP * 28);
    c.fillCircle(cx, cy, r, [255, 128, 42, 220]);
    c.fillCircle(cx, cy, Math.max(3, r - 4), [255, 246, 172, 255]);
  } else {
    const wave = (burstP - 0.35) / 0.65;
    const r1 = Math.round(12 + wave * 48);
    const r2 = Math.round(6 + wave * 34);
    c.drawCircleOutline(cx, cy, r1, [255, 224, 112, 255], 2);
    c.drawCircleOutline(cx, cy, r2, [255, 92, 62, 230], 2);
    c.fillCircle(cx, cy, Math.max(2, Math.round(14 * (1 - wave))), [255, 255, 255, 230]);

    for (let i = 0; i < 12; i += 1) {
      const ang = (i / 12) * Math.PI * 2 + t * 0.4;
      const dist = 8 + wave * 52;
      const px = cx + Math.cos(ang) * dist;
      const py = cy + Math.sin(ang) * dist;
      c.fillRect(px - 1, py - 1, 3, 3, i % 2 === 0 ? [255, 232, 92, 255] : [255, 96, 62, 255]);
    }
  }
}

function drawActionZoomCompare(c: PixelCanvas, t: number, p: number): void {
  // Split-screen comparison: Left FAIL (red shaking) vs Right PASS (green stable glow)
  const blink = Math.floor(t * 6) % 2 === 0;
  const jitter = Math.round(Math.sin(t * 28) * 1.5);

  // Left card (FAIL / Problem)
  c.fillRect(8, 70, 56, 82, [58, 20, 26, 230]);
  c.drawRectOutline(8, 70, 56, 82, [255, 78, 78, 255]);
  c.fillRect(20 + jitter, 90, 32, 32, [196, 206, 222, 255]);
  c.drawRectOutline(20 + jitter, 90, 32, 32, [255, 62, 62, 255]);
  // Growing red crack on square corner
  const crack = Math.round(4 + Math.min(1, p * 1.3) * 14);
  c.drawLine(20 + jitter, 90, 20 + jitter + crack, 90 + crack, [255, 42, 42, 255], 2);
  // Red X badge
  if (blink || p > 0.3) {
    c.drawLine(30, 132, 42, 144, [255, 78, 78, 255], 2);
    c.drawLine(42, 132, 30, 144, [255, 78, 78, 255], 2);
  }

  // Right card (PASS / Solution)
  c.fillRect(71, 70, 56, 82, [18, 52, 38, 230]);
  c.drawRectOutline(71, 70, 56, 82, [74, 242, 160, 255]);
  // Rounded stable glowing shape
  c.fillCircle(99, 106, 16, [196, 232, 248, 255]);
  c.drawCircleOutline(99, 106, 16, [74, 242, 160, 255], 2);
  c.fillCircle(99, 106, 11, [66, 162, 232, 255]);
  // Green checkmark
  c.drawLine(91, 138, 97, 144, [74, 242, 160, 255], 2);
  c.drawLine(97, 144, 109, 132, [74, 242, 160, 255], 2);
}

function drawCenterAction(c: PixelCanvas, action: PixelAction, t: number, p: number): void {
  switch (action) {
    case 'pressure_stress':
      drawActionPressureStress(c, t, p);
      break;
    case 'water_tank_test':
      drawActionWaterTankTest(c, t, p);
      break;
    case 'domino_collapse':
      drawActionDominoCollapse(c, t, p);
      break;
    case 'chart_spike':
      drawActionChartSpike(c, t, p);
      break;
    case 'mechanism_gears':
      drawActionMechanismGears(c, t, p);
      break;
    case 'signal_beam':
      drawActionSignalBeam(c, t, p);
      break;
    case 'timeline_build':
      drawActionTimelineBuild(c, t, p);
      break;
    case 'explosion_shockwave':
      drawActionExplosionShockwave(c, t, p);
      break;
    case 'zoom_compare':
      drawActionZoomCompare(c, t, p);
      break;
  }
}

// ---------- Dynamic Character Modes (RPG Portrait vs Active Walking Character) ----------

const SHIRT_BY_CATEGORY: Record<Category, RGBA> = {
  financas: [46, 148, 104, 255],
  tecnologia: [44, 132, 224, 255],
  ciencia: [236, 240, 246, 255],
  historia: [188, 96, 56, 255],
};

function drawRpgPortraitHud(
  c: PixelCanvas,
  category: Category,
  expression: PixelExpression,
  t: number,
): void {
  // Compact RPG-style live animated portrait box in lower-left (leaves center stage 100% open!)
  const bx = 8;
  const by = 158;
  const bw = 32;
  const bh = 32;
  const outline: RGBA = [16, 18, 28, 255];
  const skin: RGBA = [248, 206, 172, 255];
  const hair: RGBA = [54, 36, 26, 255];
  const shirt = SHIRT_BY_CATEGORY[category];

  c.fillRect(bx, by, bw, bh, [22, 28, 44, 235], true);
  c.drawRectOutline(bx, by, bw, bh, [248, 212, 82, 255], true);
  c.drawRectOutline(bx + 1, by + 1, bw - 2, bh - 2, outline, true);

  const bob = Math.round(Math.sin(t * 5) * 1);
  // Shoulders
  c.fillRect(bx + 6, by + 23 + bob, 20, 7, shirt, true);
  // Face
  c.fillRect(bx + 8, by + 7 + bob, 16, 16, skin, true);
  c.drawRectOutline(bx + 8, by + 7 + bob, 16, 16, outline, true);
  // Hair
  c.fillRect(bx + 7, by + 4 + bob, 18, 6, hair, true);
  // Eyes
  const blink = Math.floor(t * 2.5) % 6 === 0 && t % 0.4 < 0.12;
  if (blink) {
    c.fillRect(bx + 11, by + 14 + bob, 3, 1, outline, true);
    c.fillRect(bx + 18, by + 14 + bob, 3, 1, outline, true);
  } else {
    c.fillRect(bx + 11, by + 12 + bob, 3, 4, [255, 255, 255, 255], true);
    c.fillRect(bx + 18, by + 12 + bob, 3, 4, [255, 255, 255, 255], true);
    c.fillRect(bx + 12, by + 13 + bob, 2, 2, outline, true);
    c.fillRect(bx + 19, by + 13 + bob, 2, 2, outline, true);
  }
  // Mouth
  const talking = Math.floor(t * 9) % 2 === 0;
  if (expression === 'shocked') {
    c.fillRect(bx + 14, by + 18 + bob, 4, 3, outline, true);
  } else if (talking) {
    c.fillRect(bx + 13, by + 19 + bob, 6, 2, outline, true);
  } else {
    c.fillRect(bx + 14, by + 19 + bob, 4, 1, outline, true);
  }

  // Animated voice equalizer bar beside portrait (adds lively audio-visual rhythm)
  c.fillRect(bx + 36, by + 10, 44, 14, [18, 24, 38, 215], true);
  c.drawRectOutline(bx + 36, by + 10, 44, 14, [82, 196, 246, 255], true);
  for (let bar = 0; bar < 8; bar += 1) {
    const h = 2 + Math.round((Math.sin(t * 11 + bar * 1.4) * 0.5 + 0.5) * 8);
    c.fillRect(bx + 40 + bar * 5, by + 22 - h, 3, h, [78, 244, 174, 255], true);
  }
}

function drawActiveWalkingCharacter(
  c: PixelCanvas,
  category: Category,
  expression: PixelExpression,
  t: number,
  side: 'left' | 'right',
): void {
  const outline: RGBA = [20, 22, 32, 255];
  const skin: RGBA = [248, 206, 172, 255];
  const hair: RGBA = [56, 38, 28, 255];
  const shirt = SHIRT_BY_CATEGORY[category];
  const pants: RGBA = [48, 62, 88, 255];

  // Walks smoothly into scene during first 0.7s, then reacts actively
  const walkProg = Math.min(1, t / 0.7);
  const ease = 1 - (1 - walkProg) * (1 - walkProg);
  const startX = side === 'left' ? -14 : CANVAS_W + 14;
  const targetX = side === 'left' ? 26 : 109;
  const cx = Math.round(startX + (targetX - startX) * ease);
  const isWalking = walkProg < 0.98;
  const jump = !isWalking && expression === 'shocked' ? Math.round(Math.abs(Math.sin(t * 7)) * 4) : 0;
  const baseY = 188 - jump;
  const legStride = isWalking ? Math.round(Math.sin(t * 18) * 3) : 0;

  // Shadow
  c.fillEllipse(cx, 192, 12, 3, [14, 16, 24, 120]);

  // Legs
  c.fillRect(cx - 6 + legStride, baseY - 10, 5, 11, pants);
  c.fillRect(cx + 1 - legStride, baseY - 10, 5, 11, pants);

  // Body
  c.fillRect(cx - 8, baseY - 26, 16, 17, shirt);
  c.drawRectOutline(cx - 8, baseY - 26, 16, 17, outline);

  // Pointing/gesturing arm toward center action
  const wave = Math.round(Math.sin(t * 8) * 2);
  if (side === 'left') {
    c.fillRect(cx + 8, baseY - 25 + wave, 8, 5, shirt);
    c.drawRectOutline(cx + 8, baseY - 25 + wave, 8, 5, outline);
  } else {
    c.fillRect(cx - 16, baseY - 25 + wave, 8, 5, shirt);
    c.drawRectOutline(cx - 16, baseY - 25 + wave, 8, 5, outline);
  }

  // Head
  const hx = cx - 9;
  const hy = baseY - 43;
  c.fillRect(hx, hy, 18, 17, skin);
  c.drawRectOutline(hx, hy, 18, 17, outline);
  c.fillRect(hx - 1, hy - 3, 20, 6, hair);

  // Eyes + mouth
  const eyeY = hy + 7;
  c.fillRect(cx - 5, eyeY, 3, 3, [255, 255, 255, 255]);
  c.fillRect(cx + 2, eyeY, 3, 3, [255, 255, 255, 255]);
  c.fillRect(cx - 4, eyeY + 1, 2, 2, outline);
  c.fillRect(cx + 3, eyeY + 1, 2, 2, outline);

  const talking = Math.floor(t * 9) % 2 === 0;
  c.fillRect(cx - 3, hy + 12, 6, talking || expression === 'shocked' ? 3 : 1, outline);

  // Arcade impact lines when shocked
  if (expression === 'shocked' && !isWalking) {
    c.drawLine(cx - 12, hy - 5, cx - 8, hy - 2, [255, 232, 82, 255]);
    c.drawLine(cx + 12, hy - 5, cx + 8, hy - 2, [255, 232, 82, 255]);
    c.drawLine(cx, hy - 9, cx, hy - 5, [255, 92, 72, 255]);
  }
}

// ---------- Animated Retro HUD Banner with Typewriter Effect ----------

function wrapHudLines(raw: string, maxChars = 24): string[] {
  const words = raw.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word.slice(0, maxChars);
    } else if (current.length + 1 + word.length <= maxChars) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word.slice(0, maxChars);
      if (lines.length === 1) break;
    }
  }
  if (current && lines.length < 2) {
    lines.push(current);
  }
  return lines;
}

function drawRetroHudBanner(c: PixelCanvas, label: string | undefined, t: number, p: number): void {
  const trimmed = label?.trim();
  if (!trimmed) return;

  const isCompactSingle = trimmed.length <= 13;
  const scale = isCompactSingle ? 2 : 1;
  const lines = isCompactSingle ? [trimmed] : wrapHudLines(trimmed, 24);
  if (lines.length === 0) return;

  // Slide-in bounce over first 0.35s
  const slide = Math.min(1, t / 0.35);
  const ease = 1 - (1 - slide) * (1 - slide) * (1 - slide);
  const boxH = scale === 2 ? 22 : lines.length === 2 ? 24 : 16;
  const targetY = 30;
  const boxY = Math.round(targetY - (1 - ease) * 28);

  c.fillRect(6, boxY, CANVAS_W - 12, boxH, [14, 18, 30, 230], true);
  c.drawRectOutline(6, boxY, CANVAS_W - 12, boxH, [255, 214, 72, 255], true);

  // Typewriter reveal
  const totalChars = lines.reduce((acc, l) => acc + l.length, 0);
  const visibleChars = Math.min(totalChars, Math.max(1, Math.floor(t * 28)));
  let remaining = visibleChars;

  lines.forEach((line, idx) => {
    const shown = line.slice(0, Math.max(0, remaining));
    remaining -= line.length;
    if (!shown) return;
    const textW = line.length * 4 * scale - scale;
    const tx = Math.round((CANVAS_W - textW) / 2);
    const ty = boxY + (scale === 2 ? 5 : 4 + idx * 8);
    c.drawText(shown, tx + 1, ty + 1, [0, 0, 0, 220], scale, true);
    c.drawText(
      shown,
      tx,
      ty,
      idx === 0 ? [255, 246, 192, 255] : [132, 236, 255, 255],
      scale,
      true,
    );
  });

  // Mini progress bar at bottom of HUD box
  const barW = Math.round((CANVAS_W - 18) * Math.min(1, p));
  c.fillRect(9, boxY + boxH - 3, barW, 2, [74, 244, 174, 255], true);
}

// ---------- Theme / Action / Expression Inference ----------

export function inferPixelSceneTheme(
  visualPrompt: string,
  category: Category,
  sceneIndex: number,
  explicit?: PixelSceneTheme,
): PixelSceneTheme {
  if (explicit) {
    return explicit;
  }
  const text = visualPrompt.toLowerCase();
  if (/pyramid|egypt|desert|sand|pharaoh|dune|sphinx/.test(text)) return 'desert_pyramids';
  if (/airplane|plane|jet|cockpit|pilot|flight|airport|wing|sky|cloud/.test(text)) return 'sky_airplane';
  if (/ocean|sea|ship|boat|sail|submarine|cable|lighthouse|wave|island/.test(text)) return 'ocean_ship';
  if (/bank|vault|money|coin|dollar|gold|wall street|market|city|credit card/.test(text)) return 'city_bank';
  if (/space|earth|moon|planet|star|orbit|satellite|rocket|sun|cosmos|gravity/.test(text)) return 'space_cosmos';
  if (/server|data|internet|computer|code|chip|cyber|network|circuit|ai|tube|panel/.test(text)) return 'tech_server';
  if (/lab|scientist|microscope|flask|dna|atom|cell|brain|experiment|physics/.test(text)) return 'lab_science';
  if (/castle|roman|empire|ancient|medieval|king|battle|temple|library|column/.test(text)) return 'history_castle';

  const byCategory: Record<Category, PixelSceneTheme[]> = {
    financas: ['city_bank', 'tech_server', 'ocean_ship'],
    tecnologia: ['tech_server', 'sky_airplane', 'space_cosmos'],
    ciencia: ['lab_science', 'space_cosmos', 'ocean_ship'],
    historia: ['desert_pyramids', 'history_castle', 'ocean_ship'],
  };
  const choices = byCategory[category];
  return choices[(Math.max(1, sceneIndex) - 1) % choices.length]!;
}

export function inferPixelAction(
  visualPrompt: string,
  sceneIndex: number,
  explicit?: PixelAction,
): PixelAction {
  if (explicit) {
    return explicit;
  }
  const text = visualPrompt.toLowerCase();
  if (/water|tank|sink|submerge|ocean|submarine/.test(text)) return 'water_tank_test';
  if (/pressure|crack|stress|corner|balloon|swell|fatigue|window/.test(text)) return 'pressure_stress';
  if (/compare|versus|\bvs\b|difference|no keyboard|zero keyboard|without|instead/.test(text)) return 'zoom_compare';
  if (/dollar|cost|price|chart|money|bank|market|\bdigits?\b|\bnumbers?\b|5\.?000|calculation|speed/.test(text)) return 'chart_spike';
  if (/cable|wire|patch|panel|signal|network|data|connect|internet|radio/.test(text)) return 'signal_beam';
  if (/build|pyramid|construct|block|layout|floor|factory|1943|calendar|timeline/.test(text)) return 'timeline_build';
  if (/domino|collapse|crash|fall|ground|ban|chain/.test(text)) return 'domino_collapse';
  if (/explod|boom|shock|monster|giant|impact|heat|fire|blast/.test(text)) return 'explosion_shockwave';
  if (/valve|tube|switch|gear|engine|machine|clock|circuit/.test(text)) return 'mechanism_gears';

  const cycle: PixelAction[] = [
    'explosion_shockwave',
    'mechanism_gears',
    'timeline_build',
    'signal_beam',
    'chart_spike',
    'zoom_compare',
    'pressure_stress',
    'domino_collapse',
    'water_tank_test',
  ];
  return cycle[(Math.max(1, sceneIndex) - 1) % cycle.length]!;
}

export function inferPixelExpression(
  visualPrompt: string,
  sceneIndex: number,
  explicit?: PixelExpression,
): PixelExpression {
  if (explicit) {
    return explicit;
  }
  const text = visualPrompt.toLowerCase();
  if (/shock|startled|wide eyes|panic|alarm|warning|crash|collapse|explode/.test(text)) {
    return 'shocked';
  }
  if (/think|puzzle|mystery|question|wonder|secret/.test(text)) {
    return 'thinking';
  }
  if (sceneIndex === 1) {
    return 'shocked';
  }
  const cycle: PixelExpression[] = ['curious', 'explaining', 'thinking', 'shocked'];
  return cycle[(Math.max(1, sceneIndex) - 1) % cycle.length]!;
}

export interface RenderPixelArtSceneInput {
  outputMp4Path: string;
  previewPngPath: string;
  durationSec: number;
  visualPrompt: string;
  category: Category;
  sceneIndex: number;
  cameraMotion?: CameraMotion;
  overlayEmphasis?: string;
  pixelScene?: PixelSceneTheme;
  pixelExpression?: PixelExpression;
  pixelAction?: PixelAction;
}

export interface RenderPixelArtSceneOutput {
  videoPath: string;
  imagePath: string;
  theme: PixelSceneTheme;
  expression: PixelExpression;
  action: PixelAction;
}

function computeCameraOffsets(
  motion: CameraMotion,
  action: PixelAction,
  t: number,
  p: number,
): { ox: number; oy: number } {
  const ease = 1 - (1 - p) * (1 - p) * (1 - p);
  let ox = 0;
  let oy = 0;

  switch (motion) {
    case 'pan_left':
      ox = Math.round(6 - 12 * ease);
      break;
    case 'pan_right':
      ox = Math.round(-6 + 12 * ease);
      break;
    case 'diagonal_drift':
      ox = Math.round(-5 + 10 * ease);
      oy = Math.round(-4 + 8 * ease);
      break;
    case 'zoom_in':
      oy = Math.round(3 - 6 * ease);
      break;
    case 'zoom_out':
      oy = Math.round(-3 + 6 * ease);
      break;
  }

  // Add subtle camera shake on impact-heavy actions
  if (
    (action === 'explosion_shockwave' && ((p * 1.45) % 1) > 0.35 && ((p * 1.45) % 1) < 0.55) ||
    (action === 'pressure_stress' && p > 0.65)
  ) {
    ox += Math.round(Math.sin(t * 45) * 2);
    oy += Math.round(Math.cos(t * 53) * 2);
  }

  return { ox, oy };
}

function runFfmpegStdin(args: string[], writeFrames: (stdin: NodeJS.WritableStream) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveFfmpegBin(), args, { stdio: ['pipe', 'ignore', 'pipe'] });
    const stderrChunks: Buffer[] = [];
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `FFmpeg pixel-art render failed (exit ${code}): ${Buffer.concat(stderrChunks).toString('utf8').slice(-800)}`,
          ),
        );
      }
    });

    try {
      writeFrames(child.stdin);
      child.stdin.end();
    } catch (err) {
      child.kill('SIGKILL');
      reject(err);
    }
  });
}

export async function renderPixelArtScene(
  input: RenderPixelArtSceneInput,
): Promise<RenderPixelArtSceneOutput> {
  await fs.promises.mkdir(path.dirname(input.outputMp4Path), { recursive: true });
  await fs.promises.mkdir(path.dirname(input.previewPngPath), { recursive: true });

  const durationSec = Math.max(1.5, Math.min(12, input.durationSec));
  const totalFrames = Math.max(15, Math.ceil(durationSec * PIXEL_FPS));
  const theme = inferPixelSceneTheme(
    input.visualPrompt,
    input.category,
    input.sceneIndex,
    input.pixelScene,
  );
  const expression = inferPixelExpression(
    input.visualPrompt,
    input.sceneIndex,
    input.pixelExpression,
  );
  const action = inferPixelAction(input.visualPrompt, input.sceneIndex, input.pixelAction);
  const motion: CameraMotion = input.cameraMotion ?? 'zoom_in';

  // Alternate 50/50 between RPG portrait and active walking character so scenes feel lively and varied
  const useRpgPortrait = input.sceneIndex % 2 === 0;
  const walkSide: 'left' | 'right' = input.sceneIndex % 4 === 1 ? 'left' : 'right';

  let representativeFrame: Uint8Array | null = null;
  const previewFrameIdx = Math.floor(totalFrames * 0.55);

  // Subtle crisp pixel-perfect zoom on zoom_in/zoom_out via scale+crop after nearest-neighbor upscale
  const cropScaleFilter =
    motion === 'zoom_in'
      ? `scale=${OUTPUT_W}:${OUTPUT_H}:flags=neighbor,scale='round(iw*(1+0.07*t/${durationSec.toFixed(2)}))':'round(ih*(1+0.07*t/${durationSec.toFixed(2)}))':eval=frame:flags=neighbor,crop=${OUTPUT_W}:${OUTPUT_H},fps=30,format=yuv420p`
      : motion === 'zoom_out'
        ? `scale=${OUTPUT_W}:${OUTPUT_H}:flags=neighbor,scale='round(iw*(1.07-0.07*t/${durationSec.toFixed(2)}))':'round(ih*(1.07-0.07*t/${durationSec.toFixed(2)}))':eval=frame:flags=neighbor,crop=${OUTPUT_W}:${OUTPUT_H},fps=30,format=yuv420p`
        : `scale=${OUTPUT_W}:${OUTPUT_H}:flags=neighbor,fps=30,format=yuv420p`;

  const mp4Args = [
    '-y',
    '-nostdin',
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    `${CANVAS_W}x${CANVAS_H}`,
    '-framerate',
    String(PIXEL_FPS),
    '-i',
    'pipe:0',
    '-vf',
    cropScaleFilter,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-movflags',
    '+faststart',
    input.outputMp4Path,
  ];

  await runFfmpegStdin(mp4Args, (stdin) => {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      const t = frame / PIXEL_FPS;
      const p = frame / Math.max(1, totalFrames - 1);
      const canvas = new PixelCanvas();
      const { ox, oy } = computeCameraOffsets(motion, action, t, p);
      canvas.offsetX = ox;
      canvas.offsetY = oy;

      drawSceneBackground(canvas, theme, t);
      drawCenterAction(canvas, action, t, p);

      if (useRpgPortrait) {
        drawRpgPortraitHud(canvas, input.category, expression, t);
      } else {
        drawActiveWalkingCharacter(canvas, input.category, expression, t, walkSide);
      }

      drawRetroHudBanner(canvas, input.overlayEmphasis, t, p);
      canvas.applySubtleScanlines();

      // Subtle white cut flash on first 2 frames for snappy scene entry
      if (frame < 2) {
        canvas.applyWhiteFlash(0.28 * (1 - frame / 2));
      }

      if (frame === previewFrameIdx) {
        representativeFrame = new Uint8Array(canvas.data);
      }
      stdin.write(canvas.data);
    }
  });

  if (representativeFrame) {
    const pngArgs = [
      '-y',
      '-nostdin',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      `${CANVAS_W}x${CANVAS_H}`,
      '-i',
      'pipe:0',
      '-vf',
      `scale=${OUTPUT_W}:${OUTPUT_H}:flags=neighbor`,
      '-frames:v',
      '1',
      input.previewPngPath,
    ];
    await runFfmpegStdin(pngArgs, (stdin) => {
      stdin.write(representativeFrame!);
    });
  }

  return {
    videoPath: input.outputMp4Path,
    imagePath: input.previewPngPath,
    theme,
    expression,
    action,
  };
}
