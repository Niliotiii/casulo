import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Category, PixelExpression, PixelSceneTheme } from '../types.js';
import { resolveFfmpegBin } from './ffmpeg.js';

const CANVAS_W = 135;
const CANVAS_H = 240;
const PIXEL_FPS = 12;
const OUTPUT_W = 1080;
const OUTPUT_H = 1920;

type RGBA = readonly [number, number, number, number];

class PixelCanvas {
  readonly width = CANVAS_W;
  readonly height = CANVAS_H;
  readonly data = new Uint8Array(CANVAS_W * CANVAS_H * 4);

  setPixel(x: number, y: number, color: RGBA): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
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

  fillRect(x: number, y: number, w: number, h: number, color: RGBA): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.floor(x + w));
    const y1 = Math.min(this.height, Math.floor(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        this.setPixel(px, py, color);
      }
    }
  }

  drawRectOutline(x: number, y: number, w: number, h: number, color: RGBA): void {
    this.fillRect(x, y, w, 1, color);
    this.fillRect(x, y + h - 1, w, 1, color);
    this.fillRect(x, y, 1, h, color);
    this.fillRect(x + w - 1, y, 1, h, color);
  }

  fillCircle(cx: number, cy: number, r: number, color: RGBA): void {
    const r2 = r * r;
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + r));
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + r));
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

  fillEllipse(cx: number, cy: number, rx: number, ry: number, color: RGBA): void {
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(this.height - 1, Math.ceil(cy + ry));
    const x0 = Math.max(0, Math.floor(cx - rx));
    const x1 = Math.min(this.width - 1, Math.ceil(cx + rx));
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
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1, y2)));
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

  drawSkyBands(bands: readonly RGBA[], maxY = 155): void {
    const step = Math.ceil(maxY / bands.length);
    bands.forEach((col, i) => {
      this.fillRect(0, i * step, this.width, step + 1, col);
    });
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
}

function drawCloud(c: PixelCanvas, x: number, y: number, color: RGBA = [245, 248, 255, 255]): void {
  c.fillRect(x + 4, y + 3, 18, 6, color);
  c.fillRect(x + 7, y, 10, 4, color);
  c.fillRect(x, y + 5, 26, 4, color);
}

function drawDesertPyramids(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [52, 114, 206, 255],
    [84, 152, 224, 255],
    [138, 190, 232, 255],
    [232, 206, 152, 255],
  ]);
  // Sun
  c.fillCircle(108, 42, 12, [255, 226, 112, 255]);
  c.fillCircle(108, 42, 9, [255, 245, 178, 255]);
  // Drifting clouds
  drawCloud(c, Math.round(((t * 6) % 165) - 28), 32);
  drawCloud(c, Math.round((((t * 4) + 75) % 165) - 28), 58);

  // Far pyramid
  c.fillTriangle(86, 146, 134, 146, 110, 96, [212, 166, 88, 255]);
  c.fillTriangle(110, 96, 134, 146, 118, 146, [172, 126, 58, 255]);

  // Main pyramid with stone tiers
  c.fillTriangle(10, 154, 102, 154, 56, 78, [232, 184, 96, 255]);
  c.fillTriangle(56, 78, 102, 154, 70, 154, [182, 134, 62, 255]);
  for (let y = 92; y < 152; y += 8) {
    c.fillRect(16, y, 80, 1, [145, 102, 46, 95]);
  }

  // Sand dunes + foreground ground
  c.fillRect(0, 148, CANVAS_W, 92, [224, 182, 104, 255]);
  c.fillRect(0, 162, CANVAS_W, 78, [206, 160, 86, 255]);
  // Moving stone block on wooden sled
  const sledX = Math.round(14 + ((t * 14) % 40));
  c.fillRect(sledX, 148, 18, 10, [196, 174, 136, 255]);
  c.drawRectOutline(sledX, 148, 18, 10, [68, 52, 34, 255]);
  c.fillRect(sledX - 2, 158, 22, 2, [120, 78, 38, 255]);
}

function drawSkyAirplane(c: PixelCanvas, t: number): void {
  c.drawSkyBands(
    [
      [26, 62, 140, 255],
      [48, 106, 192, 255],
      [92, 158, 228, 255],
      [158, 206, 245, 255],
    ],
    240,
  );
  // Parallax clouds scrolling right-to-left
  for (let i = 0; i < 4; i += 1) {
    const cx = Math.round(CANVAS_W - (((t * (16 + i * 5) + i * 42) % 180) - 20));
    const cy = 28 + i * 46;
    drawCloud(c, cx, cy, [242, 248, 255, 235]);
  }
  // Contrail
  const bob = Math.round(Math.sin(t * 4) * 3);
  c.fillRect(0, 92 + bob, 42, 3, [255, 255, 255, 170]);
  c.fillRect(0, 96 + bob, 32, 2, [235, 245, 255, 130]);

  // Airplane fuselage + tail + wings
  const px = 30;
  const py = 82 + bob;
  c.fillTriangle(px, py + 4, px + 14, py + 12, px + 4, py - 10, [215, 58, 58, 255]); // tail
  c.fillRect(px + 6, py + 4, 68, 16, [238, 242, 248, 255]);
  c.fillEllipse(px + 74, py + 12, 10, 8, [238, 242, 248, 255]);
  c.fillRect(px + 6, py + 15, 70, 4, [186, 198, 214, 255]);
  // Cockpit + rounded windows glowing
  c.fillRect(px + 68, py + 7, 10, 5, [52, 86, 132, 255]);
  const blink = Math.floor(t * 4) % 2 === 0;
  for (let w = 0; w < 6; w += 1) {
    c.fillRect(px + 18 + w * 8, py + 8, 5, 5, [62, 138, 218, 255]);
    c.setPixel(px + 19 + w * 8, py + 9, [190, 236, 255, 255]);
  }
  // Wing
  c.fillTriangle(px + 28, py + 18, px + 56, py + 18, px + 18, py + 32, [196, 206, 222, 255]);
  // Warning light on wingtip
  c.fillCircle(px + 20, py + 31, 2, blink ? [255, 62, 62, 255] : [130, 32, 32, 255]);

  // Ground cabin floor deck for character
  c.fillRect(0, 178, CANVAS_W, 62, [44, 52, 68, 255]);
  c.fillRect(0, 178, CANVAS_W, 3, [90, 104, 128, 255]);
}

function drawOceanShip(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [34, 88, 162, 255],
    [64, 132, 204, 255],
    [122, 184, 228, 255],
    [224, 222, 194, 255],
  ]);
  c.fillCircle(26, 40, 10, [255, 232, 132, 255]);
  drawCloud(c, Math.round(((t * 5 + 30) % 165) - 28), 38);

  // Back ocean
  c.fillRect(0, 126, CANVAS_W, 114, [24, 96, 158, 255]);

  // Rocking ship
  const rock = Math.round(Math.sin(t * 3.2) * 2.5);
  const sx = 46;
  const sy = 112 + rock;
  c.fillRect(sx + 18, sy - 24, 2, 26, [110, 74, 42, 255]); // mast
  c.fillTriangle(sx + 20, sy - 22, sx + 20, sy - 2, sx + 42, sy - 4, [246, 240, 224, 255]); // sail
  c.fillTriangle(sx + 18, sy - 20, sx + 18, sy - 2, sx + 2, sy - 4, [232, 224, 206, 255]);
  c.fillRect(sx, sy, 46, 12, [132, 78, 42, 255]); // hull
  c.fillRect(sx + 4, sy + 12, 38, 4, [96, 54, 28, 255]);

  // Animated wave layers + subsea cable
  for (let layer = 0; layer < 3; layer += 1) {
    const baseY = 128 + layer * 16;
    const waveCol: RGBA =
      layer === 0 ? [34, 124, 186, 255] : layer === 1 ? [22, 92, 152, 255] : [16, 66, 118, 255];
    for (let x = 0; x < CANVAS_W; x += 2) {
      const wy = Math.round(baseY + Math.sin(x * 0.12 + t * (2.5 + layer) + layer * 2) * 3);
      c.fillRect(x, wy, 2, CANVAS_H - wy, waveCol);
      c.fillRect(x, wy, 2, 1, [168, 224, 250, 180]);
    }
  }
  // Glowing subsea cable pulse
  c.fillRect(0, 212, CANVAS_W, 4, [38, 48, 62, 255]);
  const pulseX = Math.round((t * 48) % CANVAS_W);
  c.fillRect(pulseX, 213, 14, 2, [76, 242, 255, 255]);
}

function drawCityBank(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [32, 46, 94, 255],
    [54, 78, 138, 255],
    [94, 124, 178, 255],
    [156, 176, 210, 255],
  ]);
  // City skyline
  const buildings = [
    [4, 76, 24, 80],
    [30, 56, 26, 100],
    [82, 64, 24, 92],
    [108, 80, 25, 76],
  ] as const;
  for (const [bx, by, bw, bh] of buildings) {
    c.fillRect(bx, by, bw, bh, [42, 52, 74, 255]);
    for (let wy = by + 6; wy < by + bh - 10; wy += 8) {
      for (let wx = bx + 4; wx < bx + bw - 5; wx += 6) {
        const lit = (wx + wy + Math.floor(t)) % 3 !== 0;
        c.fillRect(wx, wy, 3, 4, lit ? [252, 222, 114, 255] : [64, 76, 102, 255]);
      }
    }
  }

  // Central bank facade with columns
  c.fillRect(34, 86, 68, 70, [212, 206, 194, 255]);
  c.fillTriangle(28, 86, 108, 86, 68, 66, [186, 178, 166, 255]);
  for (let cx = 40; cx <= 90; cx += 12) {
    c.fillRect(cx, 92, 6, 56, [238, 234, 224, 255]);
  }
  c.fillRect(58, 116, 20, 38, [44, 54, 68, 255]); // vault doorway

  // Floating coins
  for (let i = 0; i < 4; i += 1) {
    const cy = Math.round(48 + ((i * 18 + t * 18) % 68));
    const cx = 18 + i * 32;
    c.fillCircle(cx, cy, 4, [246, 198, 44, 255]);
    c.fillCircle(cx, cy, 2, [255, 232, 128, 255]);
  }

  // Sidewalk
  c.fillRect(0, 156, CANVAS_W, 84, [118, 124, 136, 255]);
  c.fillRect(0, 156, CANVAS_W, 4, [154, 162, 174, 255]);
}

function drawSpaceCosmos(c: PixelCanvas, t: number): void {
  c.fillRect(0, 0, CANVAS_W, CANVAS_H, [12, 16, 38, 255]);
  // Twinkling stars
  for (let i = 0; i < 42; i += 1) {
    const sx = (i * 37 + 11) % CANVAS_W;
    const sy = (i * 53 + 7) % 185;
    const bright = (i + Math.floor(t * 3)) % 4 === 0;
    c.setPixel(sx, sy, bright ? [255, 250, 210, 255] : [136, 154, 204, 255]);
    if (bright && i % 3 === 0) {
      c.setPixel(sx + 1, sy, [196, 210, 255, 200]);
    }
  }
  // Planet Earth with atmosphere halo
  c.fillCircle(68, 86, 33, [72, 184, 255, 110]);
  c.fillCircle(68, 86, 29, [36, 116, 214, 255]);
  // Rotating continents
  const drift = Math.round(Math.sin(t * 1.4) * 8);
  c.fillEllipse(58 + drift, 78, 10, 7, [76, 184, 92, 255]);
  c.fillEllipse(76 + drift, 94, 9, 8, [64, 164, 82, 255]);
  c.fillEllipse(66 - drift, 68, 7, 4, [242, 248, 255, 200]);

  // Orbiting satellite
  const satX = Math.round(68 + Math.cos(t * 2.2) * 44);
  const satY = Math.round(86 + Math.sin(t * 2.2) * 18);
  c.fillRect(satX - 5, satY - 2, 10, 4, [212, 222, 236, 255]);
  c.fillRect(satX - 10, satY - 1, 4, 2, [68, 164, 246, 255]);
  c.fillRect(satX + 6, satY - 1, 4, 2, [68, 164, 246, 255]);

  // Space deck floor
  c.fillRect(0, 174, CANVAS_W, 66, [30, 38, 66, 255]);
  c.fillRect(0, 174, CANVAS_W, 3, [72, 92, 146, 255]);
}

function drawLabScience(c: PixelCanvas, t: number): void {
  c.fillRect(0, 0, CANVAS_W, 162, [218, 230, 226, 255]);
  c.fillRect(0, 0, CANVAS_W, 18, [186, 202, 198, 255]);
  // Wall oscilloscope monitor
  c.fillRect(16, 36, 102, 54, [34, 42, 48, 255]);
  c.fillRect(20, 40, 94, 46, [18, 46, 36, 255]);
  for (let x = 22; x < 112; x += 2) {
    const wy = Math.round(63 + Math.sin(x * 0.18 + t * 5) * 12);
    c.fillRect(x, wy, 2, 2, [74, 246, 152, 255]);
  }
  // Wooden bench
  c.fillRect(0, 152, CANVAS_W, 88, [148, 104, 64, 255]);
  c.fillRect(0, 152, CANVAS_W, 5, [182, 134, 86, 255]);
  // Glowing flask with rising bubbles
  c.fillRect(98, 114, 10, 16, [212, 238, 246, 255]);
  c.fillTriangle(90, 150, 116, 150, 103, 122, [212, 238, 246, 255]);
  c.fillTriangle(93, 149, 113, 149, 103, 132, [92, 236, 132, 255]);
  const bY = Math.round(146 - ((t * 18) % 24));
  c.fillCircle(103, bY, 2, [202, 255, 214, 255]);
}

function drawTechServer(c: PixelCanvas, t: number): void {
  c.fillRect(0, 0, CANVAS_W, 166, [22, 28, 44, 255]);
  // 3 server racks with blinking LEDs
  for (let r = 0; r < 3; r += 1) {
    const rx = 10 + r * 40;
    c.fillRect(rx, 30, 34, 128, [38, 46, 66, 255]);
    c.drawRectOutline(rx, 30, 34, 128, [68, 82, 112, 255]);
    for (let slot = 0; slot < 8; slot += 1) {
      const sy = 38 + slot * 14;
      c.fillRect(rx + 4, sy, 26, 9, [24, 30, 44, 255]);
      const ledOn = (r * 7 + slot * 3 + Math.floor(t * 4)) % 3 !== 0;
      const ledCol: RGBA =
        (r + slot) % 5 === 0
          ? [255, 92, 92, 255]
          : ledOn
            ? [62, 236, 178, 255]
            : [54, 72, 96, 255];
      c.fillRect(rx + 6, sy + 3, 3, 3, ledCol);
      c.fillRect(rx + 12, sy + 4, 14, 1, [66, 120, 186, 255]);
    }
  }
  // Floor with animated data lines
  c.fillRect(0, 164, CANVAS_W, 76, [30, 38, 56, 255]);
  c.fillRect(0, 164, CANVAS_W, 3, [64, 214, 246, 255]);
  const pktX = Math.round((t * 56) % CANVAS_W);
  c.fillRect(pktX, 165, 16, 2, [255, 255, 255, 255]);
}

function drawHistoryCastle(c: PixelCanvas, t: number): void {
  c.drawSkyBands([
    [82, 54, 112, 255],
    [148, 84, 116, 255],
    [218, 134, 96, 255],
    [244, 188, 124, 255],
  ]);
  // Castle wall + battlements
  c.fillRect(14, 78, 108, 84, [132, 126, 122, 255]);
  for (let x = 14; x < 120; x += 12) {
    c.fillRect(x, 68, 8, 12, [148, 142, 136, 255]);
  }
  // Archway
  c.fillRect(54, 112, 28, 50, [48, 42, 46, 255]);
  c.fillCircle(68, 112, 14, [48, 42, 46, 255]);
  // Animated torches
  const flick = Math.floor(t * 8) % 2;
  for (const tx of [38, 96]) {
    c.fillRect(tx, 106, 4, 14, [96, 62, 34, 255]);
    c.fillCircle(tx + 2, 103 - flick, 5, [255, 132, 34, 255]);
    c.fillCircle(tx + 2, 103, 3, [255, 232, 112, 255]);
  }
  // Cobblestone ground
  c.fillRect(0, 160, CANVAS_W, 80, [112, 102, 92, 255]);
  c.fillRect(0, 160, CANVAS_W, 4, [150, 140, 126, 255]);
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

const SHIRT_BY_CATEGORY: Record<Category, RGBA> = {
  financas: [46, 148, 104, 255],
  tecnologia: [44, 132, 224, 255],
  ciencia: [236, 240, 246, 255],
  historia: [188, 96, 56, 255],
};

function drawPixelCharacter(
  c: PixelCanvas,
  category: Category,
  expression: PixelExpression,
  t: number,
): void {
  const outline: RGBA = [20, 22, 32, 255];
  const skin: RGBA = [248, 206, 172, 255];
  const hair: RGBA = [56, 38, 28, 255];
  const shirt = SHIRT_BY_CATEGORY[category];
  const pants: RGBA = [48, 62, 88, 255];
  const shoes: RGBA = [32, 34, 42, 255];

  const breath = Math.round(Math.sin(t * 4.2) * 1.5);
  const cx = 67;
  const baseY = 186 + breath;

  // Ground shadow
  c.fillEllipse(cx, 192, 18, 5, [14, 16, 24, 110]);

  // Legs + shoes
  c.fillRect(cx - 10, baseY - 14, 8, 16, pants);
  c.fillRect(cx + 2, baseY - 14, 8, 16, pants);
  c.drawRectOutline(cx - 10, baseY - 14, 8, 16, outline);
  c.drawRectOutline(cx + 2, baseY - 14, 8, 16, outline);
  c.fillRect(cx - 11, baseY, 10, 4, shoes);
  c.fillRect(cx + 1, baseY, 10, 4, shoes);

  // Torso
  c.fillRect(cx - 13, baseY - 38, 26, 26, shirt);
  c.drawRectOutline(cx - 13, baseY - 38, 26, 26, outline);

  // Arms (animated according to expression)
  const wave = Math.round(Math.sin(t * 7) * 3);
  if (expression === 'shocked') {
    c.fillRect(cx - 20, baseY - 46 + wave, 7, 16, shirt);
    c.drawRectOutline(cx - 20, baseY - 46 + wave, 7, 16, outline);
    c.fillRect(cx + 13, baseY - 46 - wave, 7, 16, shirt);
    c.drawRectOutline(cx + 13, baseY - 46 - wave, 7, 16, outline);
  } else if (expression === 'explaining') {
    c.fillRect(cx - 19, baseY - 36, 6, 18, shirt);
    c.drawRectOutline(cx - 19, baseY - 36, 6, 18, outline);
    c.fillRect(cx + 13, baseY - 42 + wave, 8, 14, shirt);
    c.drawRectOutline(cx + 13, baseY - 42 + wave, 8, 14, outline);
  } else {
    c.fillRect(cx - 19, baseY - 36, 6, 18, shirt);
    c.drawRectOutline(cx - 19, baseY - 36, 6, 18, outline);
    c.fillRect(cx + 13, baseY - 36, 6, 18, shirt);
    c.drawRectOutline(cx + 13, baseY - 36, 6, 18, outline);
  }

  // Head
  const headX = cx - 14;
  const headY = baseY - 64;
  c.fillRect(headX, headY, 28, 26, skin);
  c.drawRectOutline(headX, headY, 28, 26, outline);

  // Hair cap
  c.fillRect(headX - 1, headY - 4, 30, 10, hair);
  c.fillRect(headX - 1, headY + 4, 4, 6, hair);
  c.fillRect(headX + 25, headY + 4, 4, 6, hair);

  // Eyes (with periodic blink)
  const blinking = Math.floor(t * 2.5) % 7 === 0 && t % 0.4 < 0.14;
  const eyeY = headY + 11;
  if (blinking) {
    c.fillRect(cx - 8, eyeY + 2, 5, 1, outline);
    c.fillRect(cx + 3, eyeY + 2, 5, 1, outline);
  } else if (expression === 'shocked') {
    c.fillRect(cx - 9, eyeY - 1, 6, 6, [255, 255, 255, 255]);
    c.fillRect(cx + 3, eyeY - 1, 6, 6, [255, 255, 255, 255]);
    c.fillRect(cx - 7, eyeY + 1, 2, 2, outline);
    c.fillRect(cx + 5, eyeY + 1, 2, 2, outline);
  } else {
    c.fillRect(cx - 8, eyeY, 5, 5, [255, 255, 255, 255]);
    c.fillRect(cx + 3, eyeY, 5, 5, [255, 255, 255, 255]);
    c.fillRect(cx - 6, eyeY + 1, 2, 3, outline);
    c.fillRect(cx + 5, eyeY + 1, 2, 3, outline);
  }

  // Mouth (animated talking / shocked)
  const talking = Math.floor(t * 8) % 2 === 0;
  const mouthY = headY + 19;
  if (expression === 'shocked') {
    c.fillRect(cx - 4, mouthY - 1, 8, 5, outline);
    c.fillRect(cx - 2, mouthY + 1, 4, 2, [218, 92, 92, 255]);
  } else if (talking) {
    c.fillRect(cx - 4, mouthY, 8, 3, outline);
  } else {
    c.fillRect(cx - 4, mouthY + 1, 8, 2, outline);
  }

  // Floating pixel reaction badge (icon-only, no words)
  const badgeY = headY - 16 + Math.round(Math.sin(t * 5) * 2);
  const badgeX = cx + 18;
  c.fillRect(badgeX, badgeY, 14, 14, [255, 252, 238, 255]);
  c.drawRectOutline(badgeX, badgeY, 14, 14, outline);
  if (expression === 'shocked') {
    c.fillRect(badgeX + 6, badgeY + 2, 2, 6, [224, 52, 52, 255]);
    c.fillRect(badgeX + 6, badgeY + 10, 2, 2, [224, 52, 52, 255]);
  } else if (expression === 'curious' || expression === 'thinking') {
    c.fillRect(badgeX + 4, badgeY + 3, 6, 2, [44, 118, 214, 255]);
    c.fillRect(badgeX + 8, badgeY + 5, 2, 2, [44, 118, 214, 255]);
    c.fillRect(badgeX + 6, badgeY + 7, 2, 2, [44, 118, 214, 255]);
    c.fillRect(badgeX + 6, badgeY + 10, 2, 2, [44, 118, 214, 255]);
  } else {
    c.fillCircle(badgeX + 7, badgeY + 6, 3, [246, 198, 44, 255]);
    c.fillRect(badgeX + 6, badgeY + 10, 2, 2, [132, 138, 152, 255]);
  }
}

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
  if (/server|data|internet|computer|code|chip|cyber|network|circuit|ai/.test(text)) return 'tech_server';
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
  pixelScene?: PixelSceneTheme;
  pixelExpression?: PixelExpression;
}

export interface RenderPixelArtSceneOutput {
  videoPath: string;
  imagePath: string;
  theme: PixelSceneTheme;
  expression: PixelExpression;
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
  const totalFrames = Math.max(12, Math.ceil(durationSec * PIXEL_FPS));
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

  let representativeFrame: Uint8Array | null = null;
  const previewFrameIdx = Math.floor(totalFrames * 0.25);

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
    `scale=${OUTPUT_W}:${OUTPUT_H}:flags=neighbor,fps=30,format=yuv420p`,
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
      const canvas = new PixelCanvas();
      drawSceneBackground(canvas, theme, t);
      drawPixelCharacter(canvas, input.category, expression, t);
      canvas.applySubtleScanlines();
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
  };
}
