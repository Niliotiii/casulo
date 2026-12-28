import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import type { CaptionTrack, Category, ScenePlan } from '../types.js';
import { extractWavAmplitudeEnvelope } from './audio-envelope.js';
import { resolveFfmpegBin } from './ffmpeg.js';

const RENDER_W = 540;
const RENDER_H = 960;
const FPS = 30;

export type PuppetExpression =
  | 'neutral'
  | 'curious'
  | 'surprised'
  | 'shocked'
  | 'happy'
  | 'smug'
  | 'worried'
  | 'explaining';

export type PuppetFraming = 'wide' | 'medium' | 'closeup' | 'scene_only';
export type PuppetSide = 'center' | 'left' | 'right';
export type PuppetGesture = 'talk' | 'point_up' | 'hands_up' | 'chin_think';

export interface PuppetSceneCue {
  sceneIndex: number;
  startSec: number;
  endSec: number;
  expression: PuppetExpression;
  framing: PuppetFraming;
  side: PuppetSide;
  gesture: PuppetGesture;
  calloutBadge?: string;
  accentProp?: 'shock_lines' | 'question' | 'lightbulb' | 'arrow_up' | 'sparkle';
}

export interface RenderPuppetOverlayInput {
  scenes: ScenePlan[];
  sceneDurationsSec: number[];
  captions: CaptionTrack;
  narrationPath: string;
  category: Category;
  outputMovPath: string;
}

interface CostumeTheme {
  robeMain: string;
  robeShade: string;
  trim: string;
  hatStyle: 'royal_cap' | 'none' | 'beret' | 'glasses';
  hatColor: string;
  accentColor: string;
}

const COSTUME_BY_CATEGORY: Record<Category, CostumeTheme> = {
  historia: {
    robeMain: '#C8282B',
    robeShade: '#941A1D',
    trim: '#F0B93E',
    hatStyle: 'royal_cap',
    hatColor: '#23262E',
    accentColor: '#F4C144',
  },
  ciencia: {
    robeMain: '#F2F5FA',
    robeShade: '#CFD8E6',
    trim: '#2CA6E0',
    hatStyle: 'glasses',
    hatColor: '#222630',
    accentColor: '#35C8F2',
  },
  tecnologia: {
    robeMain: '#1E6F9F',
    robeShade: '#144D70',
    trim: '#3CE5B4',
    hatStyle: 'glasses',
    hatColor: '#1B2029',
    accentColor: '#3CE5B4',
  },
  financas: {
    robeMain: '#28364A',
    robeShade: '#1A2433',
    trim: '#F2B830',
    hatStyle: 'beret',
    hatColor: '#1C222E',
    accentColor: '#F5C542',
  },
};

function normalizePt(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function inferPuppetExpression(scene: ScenePlan): PuppetExpression {
  const text = normalizePt(`${scene.narrationExcerpt ?? ''} ${scene.visualPrompt} ${scene.overlayEmphasis ?? ''}`);
  if (/(choque|chocante|explod|morreu|morte|desastr|catastrof|colaps|desintegr|abateu|rasg|impossivel|!)/.test(text)) {
    return 'shocked';
  }
  if (/(espere|mas ai|ninguem esperava|surpreend|revelac|descobri|detalhe oculto|bizarro)/.test(text)) {
    return 'surprised';
  }
  if (/(genial|truque|segredo|inteligent|solucao|esperto|virada)/.test(text)) {
    return 'smug';
  }
  if (/(salvou|milhoes|sucesso|revolucion|amor|casar|feliz|venceu|segura|perfeit)/.test(text)) {
    return 'happy';
  }
  if (/(problema|perigo|armadilha|falha|crise|erro|risco|pior|medo|tensa)/.test(text)) {
    return 'worried';
  }
  if (/(como |por que|misterio|sera que|e se|\?)/.test(text)) {
    return 'curious';
  }
  if (scene.pixelExpression === 'shocked') return 'shocked';
  if (scene.pixelExpression === 'curious') return 'curious';
  if (scene.pixelExpression === 'thinking') return 'worried';
  return 'explaining';
}

export function buildPuppetChoreography(
  scenes: ScenePlan[],
  sceneDurationsSec: number[],
): PuppetSceneCue[] {
  const cues: PuppetSceneCue[] = [];
  let cursorSec = 0;

  const framingCycle: PuppetFraming[] = ['medium', 'wide', 'closeup', 'medium', 'wide', 'closeup'];
  const sideCycle: PuppetSide[] = ['center', 'left', 'center', 'right', 'left', 'center'];

  for (let i = 0; i < scenes.length; i += 1) {
    const scene = scenes[i]!;
    const dur = Math.max(0.5, sceneDurationsSec[i] ?? scene.durationSec ?? 4);
    const startSec = cursorSec;
    const endSec = cursorSec + dur;
    cursorSec = endSec;

    const expression = inferPuppetExpression(scene);
    const vpLower = scene.visualPrompt.toLowerCase();
    const isDiagramOnly =
      i > 0 &&
      i < scenes.length - 1 &&
      /(close-up diagram|cross-section|blueprint|map only|scroll close-up)/.test(vpLower);

    let framing: PuppetFraming = isDiagramOnly
      ? 'scene_only'
      : expression === 'shocked' || expression === 'surprised'
        ? i % 2 === 0
          ? 'closeup'
          : 'medium'
        : framingCycle[i % framingCycle.length]!;

    // Always open strongly with the puppet visible in Scene 1
    if (i === 0) {
      framing = 'medium';
    }

    const side: PuppetSide =
      framing === 'closeup' ? 'center' : sideCycle[i % sideCycle.length]!;

    const gesture: PuppetGesture =
      expression === 'shocked' || expression === 'surprised'
        ? 'hands_up'
        : expression === 'curious' || expression === 'worried'
          ? 'chin_think'
          : expression === 'smug' || expression === 'happy'
            ? 'point_up'
            : 'talk';

    let accentProp: PuppetSceneCue['accentProp'];
    if (expression === 'shocked' || expression === 'surprised') {
      accentProp = 'shock_lines';
    } else if (expression === 'curious') {
      accentProp = 'question';
    } else if (expression === 'smug') {
      accentProp = 'lightbulb';
    } else if (expression === 'happy') {
      accentProp = 'sparkle';
    }

    const rawBadge = scene.overlayEmphasis?.trim();
    const calloutBadge =
      rawBadge && startSec >= 2.2 ? rawBadge.toUpperCase().slice(0, 26) : undefined;

    cues.push({
      sceneIndex: scene.index,
      startSec,
      endSec,
      expression,
      framing,
      side,
      gesture,
      ...(calloutBadge ? { calloutBadge } : {}),
      ...(accentProp ? { accentProp } : {}),
    });
  }

  return cues;
}

/** Damped spring curve [0..1] with slight playful overshoot for cartoon bounce */
function springOvershoot(elapsedSec: number, durationSec = 0.34): number {
  if (elapsedSec <= 0) return 0;
  if (elapsedSec >= durationSec) return 1;
  const p = elapsedSec / durationSec;
  return 1 - Math.exp(-7.5 * p) * Math.cos(p * Math.PI * 2.1);
}

function drawRoundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawMotionCalloutBadge(
  ctx: SKRSContext2D,
  text: string,
  elapsedSec: number,
  accentColor: string,
): void {
  const pop = springOvershoot(elapsedSec, 0.32);
  if (pop <= 0.02) return;

  ctx.save();
  ctx.font = 'bold 26px "DejaVu Sans", sans-serif';
  const measured = ctx.measureText(text);
  const padX = 22;
  const boxW = Math.min(RENDER_W - 64, Math.max(150, measured.width + padX * 2));
  const boxH = 52;
  const cx = RENDER_W / 2;
  const cy = 112;

  ctx.translate(cx, cy);
  ctx.scale(pop, pop);

  // Hard cartoon drop shadow (Me Conta / comic title card aesthetic)
  ctx.fillStyle = '#141418';
  drawRoundedRect(ctx, -boxW / 2 + 5, -boxH / 2 + 6, boxW, boxH, 14);
  ctx.fill();

  // Bright yellow/accent badge card with bold ink outline
  ctx.fillStyle = accentColor;
  drawRoundedRect(ctx, -boxW / 2, -boxH / 2, boxW, boxH, 14);
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#141418';
  ctx.stroke();

  ctx.fillStyle = '#141418';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 0, 2, boxW - 24);
  ctx.restore();
}

function drawAccentProp(
  ctx: SKRSContext2D,
  prop: NonNullable<PuppetSceneCue['accentProp']>,
  headX: number,
  headY: number,
  headR: number,
  t: number,
  elapsedSec: number,
): void {
  const pop = springOvershoot(elapsedSec - 0.08, 0.28);
  if (pop <= 0.05) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (prop === 'shock_lines') {
    const pulse = 1 + 0.08 * Math.sin(t * 22);
    ctx.strokeStyle = '#FFDF40';
    ctx.lineWidth = 5;
    const angles = [-Math.PI * 0.92, -Math.PI * 0.78, -Math.PI * 0.65, -Math.PI * 0.35, -Math.PI * 0.22, -Math.PI * 0.08];
    for (const ang of angles) {
      const r1 = headR * 1.36 * pulse;
      const r2 = headR * 1.68 * pulse;
      ctx.beginPath();
      ctx.moveTo(headX + Math.cos(ang) * r1, headY + Math.sin(ang) * r1);
      ctx.lineTo(headX + Math.cos(ang) * r2, headY + Math.sin(ang) * r2);
      ctx.stroke();
    }
  } else if (prop === 'question') {
    const bx = headX + headR * 1.38;
    const by = headY - headR * 0.92 + Math.sin(t * 5) * 4;
    ctx.translate(bx, by);
    ctx.scale(pop, pop);
    ctx.font = 'bold 54px "DejaVu Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#141418';
    ctx.strokeText('?', 0, 0);
    ctx.fillStyle = '#FFDF40';
    ctx.fillText('?', 0, 0);
  } else if (prop === 'lightbulb') {
    const bx = headX + headR * 1.4;
    const by = headY - headR * 0.96 + Math.sin(t * 6) * 3;
    ctx.translate(bx, by);
    ctx.scale(pop, pop);
    ctx.fillStyle = '#FFE45E';
    ctx.strokeStyle = '#141418';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(0, -4, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#9BA4B5';
    drawRoundedRect(ctx, -9, 12, 18, 10, 3);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#FFE45E';
    ctx.lineWidth = 3.5;
    for (let i = 0; i < 5; i += 1) {
      const a = -Math.PI * 0.9 + (i / 4) * Math.PI * 0.8;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 24, -4 + Math.sin(a) * 24);
      ctx.lineTo(Math.cos(a) * 33, -4 + Math.sin(a) * 33);
      ctx.stroke();
    }
  } else if (prop === 'sparkle') {
    const rot = t * 2.4;
    for (const [dx, dy, sz] of [
      [-headR * 1.15, -headR * 0.7, 15],
      [headR * 1.15, -headR * 0.55, 19],
    ] as const) {
      ctx.save();
      ctx.translate(headX + dx, headY + dy);
      ctx.rotate(rot);
      ctx.scale(pop, pop);
      ctx.fillStyle = '#FFF07A';
      ctx.strokeStyle = '#141418';
      ctx.lineWidth = 3;
      ctx.beginPath();
      for (let k = 0; k < 8; k += 1) {
        const rr = k % 2 === 0 ? sz : sz * 0.35;
        const a = (k * Math.PI) / 4;
        if (k === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
}

function drawPuppetCharacter(
  ctx: SKRSContext2D,
  params: {
    cue: PuppetSceneCue;
    theme: CostumeTheme;
    t: number;
    elapsedSec: number;
    speechAmp: number;
  },
): void {
  const { cue, theme, t, elapsedSec, speechAmp } = params;
  if (cue.framing === 'scene_only') {
    return;
  }

  const ink = '#141418';
  const skin = '#FAD8B4';
  const skinShade = '#E8BE96';

  const enterPop = springOvershoot(elapsedSec, 0.36);
  const scaleByFraming =
    cue.framing === 'closeup' ? 1.48 : cue.framing === 'wide' ? 0.74 : 1.02;

  const anchorX =
    cue.side === 'left' ? RENDER_W * 0.31 : cue.side === 'right' ? RENDER_W * 0.69 : RENDER_W * 0.5;
  // Keep puppet comfortably above the bottom ASS subtitle zone (marginV=380 @ 1920 => y <= 760 @ 960)
  const baseGroundY = cue.framing === 'closeup' ? 830 : cue.framing === 'wide' ? 730 : 755;

  // Playful Paper-Mario walk-hop entry + subtle speech bounce
  const hopEntryY = (1 - Math.min(1, enterPop)) * 120;
  const walkBounce =
    elapsedSec < 0.55 ? Math.abs(Math.sin(elapsedSec * Math.PI * 5.5)) * 14 * (1 - elapsedSec / 0.55) : 0;
  const talkBounce = speechAmp > 0.14 ? Math.sin(t * 20) * 3.2 * speechAmp : Math.sin(t * 2.8) * 2.2;
  const squashX = 1 + (speechAmp > 0.2 ? Math.sin(t * 20) * 0.025 * speechAmp : 0);
  const squashY = 1 / squashX;

  ctx.save();
  ctx.translate(anchorX, baseGroundY + hopEntryY);
  ctx.scale(scaleByFraming * squashX, scaleByFraming * squashY);

  // Soft contact shadow on ground
  if (cue.framing !== 'closeup') {
    ctx.fillStyle = 'rgba(12, 14, 22, 0.30)';
    ctx.beginPath();
    ctx.ellipse(0, 6, 72, 16, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.translate(0, -(walkBounce + Math.max(0, talkBounce)));

  // 1. Feet (little round comic shoes bouncing when walking)
  if (cue.framing !== 'closeup') {
    const footSwing = elapsedSec < 0.55 ? Math.sin(elapsedSec * 24) * 8 : 0;
    ctx.fillStyle = '#24262E';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5;
    for (const [fx, fy] of [
      [-24, -6 + footSwing],
      [24, -6 - footSwing],
    ] as const) {
      ctx.beginPath();
      ctx.ellipse(fx, fy, 18, 10, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // 2. Torso / Stylized Robe (clean silhouette with subtle cel shade)
  const torsoTopY = -170;
  const torsoBotY = -12;
  ctx.fillStyle = theme.robeMain;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-46, torsoTopY + 14);
  ctx.quadraticCurveTo(-66, -85, -62, torsoBotY);
  ctx.lineTo(62, torsoBotY);
  ctx.quadraticCurveTo(66, -85, 46, torsoTopY + 14);
  ctx.quadraticCurveTo(0, torsoTopY - 4, -46, torsoTopY + 14);
  ctx.closePath();
  ctx.fill();

  // Cel shadow on right side of robe
  ctx.save();
  ctx.clip();
  ctx.fillStyle = theme.robeShade;
  ctx.fillRect(16, torsoTopY - 10, 60, 180);
  // Center trim / tie / emblem
  ctx.fillStyle = theme.trim;
  drawRoundedRect(ctx, -10, torsoTopY + 14, 20, 96, 8);
  ctx.fill();
  ctx.restore();

  // Re-stroke torso outline crisply over clipped layers
  ctx.stroke();

  // 3. Articulated Arms (react to speech & gesture)
  const talkWave = Math.sin(t * 11) * (8 + speechAmp * 16);
  const drawArm = (side: -1 | 1, elbowX: number, elbowY: number, handX: number, handY: number): void => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 22;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(side * 46, torsoTopY + 34);
    ctx.quadraticCurveTo(elbowX, elbowY, handX, handY);
    ctx.stroke();

    ctx.strokeStyle = theme.robeMain;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(side * 46, torsoTopY + 34);
    ctx.quadraticCurveTo(elbowX, elbowY, handX, handY);
    ctx.stroke();

    // Cute rounded hand
    ctx.fillStyle = skin;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.arc(handX, handY, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  if (cue.gesture === 'hands_up') {
    drawArm(-1, -78, -155, -86, -210 + talkWave * 0.4);
    drawArm(1, 78, -155, 86, -210 - talkWave * 0.4);
  } else if (cue.gesture === 'point_up') {
    drawArm(-1, -68, -110, -56, -78);
    drawArm(1, 78, -148, 84, -206 + talkWave * 0.45);
  } else if (cue.gesture === 'chin_think') {
    drawArm(-1, -68, -112, -52, -76);
    drawArm(1, 72, -135, 32, -162 + talkWave * 0.15);
  } else {
    drawArm(-1, -74, -120, -68, -90 - talkWave * 0.5);
    drawArm(1, 74, -122, 72, -96 + talkWave * 0.65);
  }

  // 4. Head (iconic round Paper-Mario / Me Conta, Rall silhouette with gentle tilt)
  const headY = -238;
  const headR = 72;
  const headTilt =
    Math.sin(t * 3.1) * 0.04 +
    (speechAmp > 0.2 ? Math.sin(t * 14) * 0.035 * speechAmp : 0) +
    (cue.expression === 'curious' ? 0.09 : 0);

  ctx.save();
  ctx.translate(0, headY);
  ctx.rotate(headTilt);

  // Head circle + cel shade + crisp ink outline
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(0, 0, headR, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.clip();
  ctx.fillStyle = skinShade;
  ctx.beginPath();
  ctx.arc(18, 12, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(-8, -8, headR * 0.94, 0, Math.PI * 2);
  ctx.fill();
  // Soft warm cheeks
  ctx.fillStyle = 'rgba(235, 118, 108, 0.28)';
  ctx.beginPath();
  ctx.ellipse(-36, 16, 13, 7, 0, 0, Math.PI * 2);
  ctx.ellipse(36, 16, 13, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = 6.5;
  ctx.strokeStyle = ink;
  ctx.beginPath();
  ctx.arc(0, 0, headR, 0, Math.PI * 2);
  ctx.stroke();

  // 5. Eyes + Blink + Eyebrows (expressive 2D cartoon face)
  const blinkPhase = t % 3.3;
  const isBlinking = blinkPhase > 3.16 && cue.expression !== 'shocked';
  const eyeY = -6;
  const eyeDX = 24;

  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineCap = 'round';

  if (isBlinking || cue.expression === 'happy') {
    ctx.lineWidth = 5.5;
    for (const ex of [-eyeDX, eyeDX]) {
      ctx.beginPath();
      if (cue.expression === 'happy' && !isBlinking) {
        ctx.arc(ex, eyeY + 3, 10, Math.PI * 1.12, Math.PI * 1.88);
      } else {
        ctx.moveTo(ex - 9, eyeY);
        ctx.lineTo(ex + 9, eyeY);
      }
      ctx.stroke();
    }
  } else if (cue.expression === 'shocked' || cue.expression === 'surprised') {
    for (const ex of [-eyeDX, eyeDX]) {
      ctx.fillStyle = '#FFFFFF';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(ex, eyeY, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(ex, eyeY, 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Classic Me Conta / Oversimplified dot-oval eyes with white catchlight
    const eyeH = cue.expression === 'smug' ? 7 : 11;
    for (const ex of [-eyeDX, eyeDX]) {
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.ellipse(ex, eyeY, 7, eyeH, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(ex - 2, eyeY - 3, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Expressive eyebrows
  ctx.strokeStyle = ink;
  ctx.lineWidth = 5;
  if (cue.expression === 'curious') {
    ctx.beginPath();
    ctx.moveTo(-eyeDX - 11, eyeY - 19);
    ctx.lineTo(-eyeDX + 9, eyeY - 17);
    ctx.moveTo(eyeDX - 9, eyeY - 26);
    ctx.quadraticCurveTo(eyeDX, eyeY - 32, eyeDX + 12, eyeY - 23);
    ctx.stroke();
  } else if (cue.expression === 'worried') {
    ctx.beginPath();
    ctx.moveTo(-eyeDX - 11, eyeY - 16);
    ctx.lineTo(-eyeDX + 9, eyeY - 24);
    ctx.moveTo(eyeDX - 9, eyeY - 24);
    ctx.lineTo(eyeDX + 11, eyeY - 16);
    ctx.stroke();
  } else if (cue.expression === 'smug') {
    ctx.beginPath();
    ctx.moveTo(-eyeDX - 12, eyeY - 16);
    ctx.lineTo(-eyeDX + 10, eyeY - 12);
    ctx.moveTo(eyeDX - 10, eyeY - 18);
    ctx.lineTo(eyeDX + 12, eyeY - 24);
    ctx.stroke();
  } else if (cue.expression === 'shocked' || cue.expression === 'surprised') {
    ctx.beginPath();
    ctx.arc(-eyeDX, eyeY - 18, 12, Math.PI * 1.18, Math.PI * 1.82);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(eyeDX, eyeY - 18, 12, Math.PI * 1.18, Math.PI * 1.82);
    ctx.stroke();
  }

  // Optional round glasses for ciencia / tecnologia
  if (theme.hatStyle === 'glasses') {
    ctx.strokeStyle = theme.hatColor;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(-eyeDX, eyeY, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(eyeDX, eyeY, 17, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-eyeDX + 17, eyeY);
    ctx.lineTo(eyeDX - 17, eyeY);
    ctx.stroke();
  }

  // 6. REAL AUDIO-DRIVEN LIP-SYNC MOUTH (4 dynamic visemes driven by narration.wav RMS!)
  const mouthY = 26;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 5;

  if (speechAmp < 0.09) {
    // Closed resting mouth matched to current emotion
    ctx.beginPath();
    if (cue.expression === 'happy' || cue.expression === 'smug') {
      ctx.arc(0, mouthY - 5, 16, 0.15 * Math.PI, 0.85 * Math.PI);
    } else if (cue.expression === 'worried') {
      ctx.arc(0, mouthY + 10, 14, 1.2 * Math.PI, 1.8 * Math.PI);
    } else if (cue.expression === 'shocked') {
      ctx.fillStyle = '#541B22';
      ctx.ellipse(0, mouthY + 2, 10, 13, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.moveTo(-13, mouthY);
      ctx.lineTo(13, mouthY);
    }
    ctx.stroke();
  } else {
    // Open animated talking mouth scaling smoothly with real voice amplitude + syllable modulation
    const syll = 0.8 + 0.2 * Math.sin(t * 26);
    const openH = Math.min(22, Math.max(6, speechAmp * 23 * syll));
    const openW = Math.min(20, Math.max(9, 10 + speechAmp * 11));

    ctx.fillStyle = '#4E161E';
    ctx.beginPath();
    ctx.ellipse(0, mouthY + openH * 0.12, openW, openH, 0, 0, Math.PI * 2);
    ctx.fill();

    // Subtle coral tongue on louder vowels
    if (openH > 12) {
      ctx.save();
      ctx.clip();
      ctx.fillStyle = '#E06878';
      ctx.beginPath();
      ctx.ellipse(0, mouthY + openH * 0.85, openW * 0.72, openH * 0.45, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.stroke();
  }

  // 7. Hat / Hair Silhouette
  if (theme.hatStyle === 'royal_cap') {
    ctx.fillStyle = theme.hatColor;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5.5;
    // Brim
    drawRoundedRect(ctx, -84, -68, 168, 20, 9);
    ctx.fill();
    ctx.stroke();
    // Crown
    drawRoundedRect(ctx, -44, -108, 88, 46, 16);
    ctx.fill();
    ctx.stroke();
    // Gold emblem
    ctx.fillStyle = theme.trim;
    drawRoundedRect(ctx, -12, -80, 24, 14, 4);
    ctx.fill();
    ctx.stroke();
  } else if (theme.hatStyle === 'beret') {
    ctx.fillStyle = theme.hatColor;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.ellipse(4, -64, 68, 22, -0.08, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    // Clean stylized cartoon hair cap
    ctx.fillStyle = '#2B211B';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.arc(0, -10, headR + 2, Math.PI * 1.06, Math.PI * 1.94);
    ctx.quadraticCurveTo(32, -48, 0, -54);
    ctx.quadraticCurveTo(-36, -46, -headR, -24);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  ctx.restore(); // end head transform

  // 8. Animated reaction props around head (?, !, lightbulb, sparkles)
  if (cue.accentProp) {
    drawAccentProp(ctx, cue.accentProp, 0, headY, headR, t, elapsedSec);
  }

  ctx.restore();
}

function runFfmpegRgbaToMov(
  outputMovPath: string,
  writeFrames: (stdin: NodeJS.WritableStream) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      '-y',
      '-nostdin',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      `${RENDER_W}x${RENDER_H}`,
      '-framerate',
      String(FPS),
      '-i',
      'pipe:0',
      '-c:v',
      'qtrle',
      '-pix_fmt',
      'argb',
      outputMovPath,
    ];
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
            `FFmpeg puppet overlay encode failed (exit ${code}): ${Buffer.concat(stderrChunks).toString('utf8').slice(-800)}`,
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

/**
 * Renders an RGBA transparent 30fps animated 2.5D Puppet + Lip-Sync + Motion Graphics overlay
 * synchronized to the narration WAV amplitude and Whisper scene timestamps.
 */
export async function renderPuppetMotionOverlay(
  input: RenderPuppetOverlayInput,
): Promise<{ overlayMovPath: string; cues: PuppetSceneCue[]; totalFrames: number }> {
  await fs.mkdir(path.dirname(input.outputMovPath), { recursive: true });

  const totalDurationSec = Math.max(
    0.5,
    input.captions.durationSec || input.sceneDurationsSec.reduce((a, b) => a + b, 0),
  );
  const totalFrames = Math.max(15, Math.ceil(totalDurationSec * FPS));
  const envelope = await extractWavAmplitudeEnvelope(
    input.narrationPath,
    FPS,
    totalDurationSec,
    input.captions.words,
  );
  const cues = buildPuppetChoreography(input.scenes, input.sceneDurationsSec);
  const theme = COSTUME_BY_CATEGORY[input.category] ?? COSTUME_BY_CATEGORY.historia;

  const canvas = createCanvas(RENDER_W, RENDER_H);
  const ctx = canvas.getContext('2d');

  await runFfmpegRgbaToMov(input.outputMovPath, (stdin) => {
    let cueIdx = 0;
    for (let frame = 0; frame < totalFrames; frame += 1) {
      const t = frame / FPS;
      while (cueIdx < cues.length - 1 && t >= cues[cueIdx]!.endSec) {
        cueIdx += 1;
      }
      const cue = cues[cueIdx]!;
      const elapsedSec = Math.max(0, t - cue.startSec);
      const speechAmp = envelope[frame] ?? 0;

      ctx.clearRect(0, 0, RENDER_W, RENDER_H);

      drawPuppetCharacter(ctx, {
        cue,
        theme,
        t,
        elapsedSec,
        speechAmp,
      });

      if (cue.calloutBadge) {
        drawMotionCalloutBadge(ctx, cue.calloutBadge, elapsedSec, theme.accentColor);
      }

      stdin.write(canvas.data());
    }
  });

  return {
    overlayMovPath: input.outputMovPath,
    cues,
    totalFrames,
  };
}
