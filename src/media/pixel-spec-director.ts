import { z } from 'zod';
import type { GeminiProvider } from '../providers/gemini.js';
import type { CameraMotion, Category } from '../types.js';

export const PIXEL_LAYER_KINDS = [
  'rect',
  'circle',
  'ellipse',
  'triangle',
  'line',
  'starfield',
  'waves',
  'grid',
  'particles',
  'airplane',
  'window_square',
  'window_oval',
  'crack',
  'arrow',
  'water_tank',
  'person',
  'explosion',
  'gauge',
  'ship',
  'building',
  'planet',
  'computer',
  'pyramid',
  'coin',
  'lightning',
  'cloud',
  'volcano',
] as const;

export type PixelLayerKind = (typeof PIXEL_LAYER_KINDS)[number];

export interface PixelLayerSpec {
  kind: PixelLayerKind;
  x: number;
  y: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  x3?: number;
  y3?: number;
  r?: number;
  color: string;
  secondaryColor?: string;
  outlineColor?: string;
  alpha?: number;
  label?: string;
  dx?: number;
  dy?: number;
  bobAmp?: number;
  bobFreq?: number;
  pulseAmp?: number;
  pulseFreq?: number;
  blinkFreq?: number;
  appearAt?: number;
  growProgress?: boolean;
}

export interface PixelSceneSpec {
  skyColors: string[];
  groundColor?: string;
  groundHorizonY?: number;
  hudLabel?: string;
  screenShake?: boolean;
  screenShakeStart?: number;
  layers: PixelLayerSpec[];
}

// Intentionally lean JSON schema (no nested enums or array min/max bounds)
// so Gemini structured outputs never hit FSM state limits.
const llmLayerSchema = z.object({
  kind: z.string().min(1),
  x: z.number(),
  y: z.number(),
  w: z.number().optional(),
  h: z.number().optional(),
  x2: z.number().optional(),
  y2: z.number().optional(),
  x3: z.number().optional(),
  y3: z.number().optional(),
  r: z.number().optional(),
  color: z.string().min(1),
  secondaryColor: z.string().optional(),
  outlineColor: z.string().optional(),
  alpha: z.number().optional(),
  label: z.string().optional(),
  dx: z.number().optional(),
  dy: z.number().optional(),
  bobAmp: z.number().optional(),
  bobFreq: z.number().optional(),
  pulseAmp: z.number().optional(),
  pulseFreq: z.number().optional(),
  blinkFreq: z.number().optional(),
  appearAt: z.number().optional(),
  growProgress: z.boolean().optional(),
});

const llmPixelSceneSpecSchema = z.object({
  skyColors: z.array(z.string().min(1)),
  groundColor: z.string().optional(),
  groundHorizonY: z.number().optional(),
  hudLabel: z.string().optional(),
  screenShake: z.boolean().optional(),
  screenShakeStart: z.number().optional(),
  layers: z.array(llmLayerSchema),
});

const LAYER_KIND_SET = new Set<string>(PIXEL_LAYER_KINDS);

function isHexColor(value: string | undefined): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim());
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

export function sanitizePixelSceneSpec(
  raw: z.infer<typeof llmPixelSceneSpecSchema>,
  fallbackHudLabel?: string,
): PixelSceneSpec | null {
  const skyColors = (raw.skyColors ?? [])
    .map((c) => c.trim())
    .filter((c) => isHexColor(c))
    .slice(0, 4);

  const layers: PixelLayerSpec[] = [];
  for (const item of raw.layers ?? []) {
    const normalizedKind = item.kind.trim().toLowerCase();
    if (!LAYER_KIND_SET.has(normalizedKind)) {
      continue;
    }
    const color = isHexColor(item.color) ? item.color.trim() : '#f0f4ff';
    layers.push({
      kind: normalizedKind as PixelLayerKind,
      x: clamp(item.x, -40, 175),
      y: clamp(item.y, -40, 260),
      ...(item.w !== undefined ? { w: clamp(item.w, 1, 160) } : {}),
      ...(item.h !== undefined ? { h: clamp(item.h, 1, 220) } : {}),
      ...(item.x2 !== undefined ? { x2: clamp(item.x2, -40, 175) } : {}),
      ...(item.y2 !== undefined ? { y2: clamp(item.y2, -40, 260) } : {}),
      ...(item.x3 !== undefined ? { x3: clamp(item.x3, -40, 175) } : {}),
      ...(item.y3 !== undefined ? { y3: clamp(item.y3, -40, 260) } : {}),
      ...(item.r !== undefined ? { r: clamp(item.r, 1, 75) } : {}),
      color,
      ...(isHexColor(item.secondaryColor) ? { secondaryColor: item.secondaryColor.trim() } : {}),
      ...(isHexColor(item.outlineColor) ? { outlineColor: item.outlineColor.trim() } : {}),
      ...(item.alpha !== undefined ? { alpha: clamp(item.alpha, 0.08, 1) } : {}),
      ...(item.label?.trim() ? { label: item.label.trim().slice(0, 24) } : {}),
      ...(item.dx !== undefined ? { dx: clamp(item.dx, -110, 110) } : {}),
      ...(item.dy !== undefined ? { dy: clamp(item.dy, -110, 110) } : {}),
      ...(item.bobAmp !== undefined ? { bobAmp: clamp(item.bobAmp, 0, 18) } : {}),
      ...(item.bobFreq !== undefined ? { bobFreq: clamp(item.bobFreq, 0.5, 16) } : {}),
      ...(item.pulseAmp !== undefined ? { pulseAmp: clamp(item.pulseAmp, 0, 16) } : {}),
      ...(item.pulseFreq !== undefined ? { pulseFreq: clamp(item.pulseFreq, 0.5, 16) } : {}),
      ...(item.blinkFreq !== undefined ? { blinkFreq: clamp(item.blinkFreq, 1, 16) } : {}),
      ...(item.appearAt !== undefined ? { appearAt: clamp(item.appearAt, 0, 0.85) } : {}),
      ...(item.growProgress ? { growProgress: true } : {}),
    });
    if (layers.length >= 26) break;
  }

  if (layers.length < 2) {
    return null;
  }

  const hud = (raw.hudLabel?.trim() || fallbackHudLabel?.trim() || '').slice(0, 28);

  return {
    skyColors: skyColors.length > 0 ? skyColors : ['#142042', '#26447a', '#4f7ec0'],
    ...(isHexColor(raw.groundColor) ? { groundColor: raw.groundColor.trim() } : {}),
    ...(raw.groundHorizonY !== undefined
      ? { groundHorizonY: clamp(raw.groundHorizonY, 120, 225) }
      : {}),
    ...(hud ? { hudLabel: hud } : {}),
    ...(raw.screenShake ? { screenShake: true } : {}),
    ...(raw.screenShakeStart !== undefined
      ? { screenShakeStart: clamp(raw.screenShakeStart, 0, 0.9) }
      : {}),
    layers,
  };
}

export interface DirectPixelSceneInput {
  topic: string;
  category: Category;
  sceneIndex: number;
  totalScenes?: number;
  narrationExcerpt?: string;
  visualPrompt: string;
  overlayEmphasis?: string;
  cameraMotion?: CameraMotion;
  llmModel?: string;
}

function buildPixelDirectorPrompt(input: DirectPixelSceneInput): string {
  return [
    'You are an 8-bit pixel-art animation director for vertical 9:16 YouTube Shorts.',
    'Design a CUSTOM animated 8-bit scene that LITERALLY illustrates what is being narrated in THIS exact scene.',
    'NEVER include unrelated props (no medieval castles for aviation, no pyramids for software, no celebrating charts for tragedies).',
    '',
    `Video topic: ${input.topic}`,
    `Category: ${input.category}`,
    `Scene #${input.sceneIndex}${input.totalScenes ? ` of ${input.totalScenes}` : ''}`,
    input.narrationExcerpt ? `Exact narration spoken during this scene: "${input.narrationExcerpt}"` : undefined,
    `Visual concept: ${input.visualPrompt}`,
    input.overlayEmphasis ? `HUD callout text: "${input.overlayEmphasis}"` : undefined,
    '',
    'Canvas coordinate system (STRICT):',
    '- Width: 0..135, Height: 0..240 (vertical 9:16 retro pixel art).',
    '- Top zone (y = 24..54): reserved for HUD banner.',
    '- MAIN STAGE (y = 58..190, x = 8..127): draw the main animated action clearly and large here!',
    '- Bottom zone (y = 194..240): reserved for burned-in subtitles — keep only background/ground there, no important details.',
    '',
    'Available layer kinds (combine 6 to 16 layers back-to-front so the scene tells a mini-story over time):',
    '- Primitives: "rect" (x,y,w,h), "circle" (x,y,r), "ellipse" (x,y,w,h), "triangle" (x,y,x2,y2,x3,y3), "line" (x,y,x2,y2,w=thickness)',
    '- Atmosphere: "starfield" (x=0,y=0,w=135,h=170), "waves" (x=0,y=horizonY,w=135,h=80), "grid" (x,y,w,h), "cloud" (x,y,w), "particles" (x,y,r=spreadRadius)',
    '- Detailed pixel sprites (all scaled by w,h or r, using color + secondaryColor):',
    '  * "airplane" (x,y,w,h — side-view commercial jet; animate with dx/dy/bobAmp)',
    '  * "window_square" (x,y,w,h — sharp-corner aircraft/building window; great for stress/cracks)',
    '  * "window_oval" (x,y,w,h — smooth rounded aircraft window; great for safe force distribution)',
    '  * "crack" (x,y,x2,y2,w=2 — jagged fracture line; set growProgress:true and appearAt:0.35)',
    '  * "arrow" (x,y,x2,y2 — force/direction vector arrow; set growProgress:true)',
    '  * "water_tank" (x,y,w,h — lab glass tank filled with animated water & bubbles)',
    '  * "person" (x,y,w,h, label="shocked"|"curious"|"explaining"|"thinking" — 8-bit character)',
    '  * "explosion" (x,y,r — expanding shockwave + flash; set appearAt:0.45 + screenShake:true)',
    '  * "gauge" (x,y,w,h — animated pressure/metric meter bar filling up)',
    '  * "ship" (x,y,w,h — ocean vessel), "building" (x,y,w,h), "planet" (x,y,r), "computer" (x,y,w,h — retro mainframe/panels with blinking lights), "pyramid" (x,y,w,h), "coin" (x,y,r), "lightning" (x,y,x2,y2), "volcano" (x,y,w,h — smoking/erupting island volcano)',
    '',
    'Animation rules (CRITICAL for lively storytelling):',
    '- Use valid #RRGGBB hex colors with strong contrast against the sky/background.',
    '- Tell a 3-beat visual progression inside the scene using "appearAt" (0.0 -> 0.35 -> 0.65), "dx"/"dy" motion, "bobAmp", "pulseAmp", "blinkFreq", and "growProgress: true".',
    '- Example for a plane cracking at altitude: sky + clouds (dx:-35) + airplane (dx:28, bobAmp:2) + crack (appearAt:0.4, growProgress:true, color:"#ff3b3b") + explosion (appearAt:0.65, screenShake:true).',
    '- Example for square window stress: dark lab grid + big window_square (x:38,y:86,w:58,h:58, pulseAmp:3) + 4 red arrows pointing to corners (appearAt:0.2, growProgress:true) + cracks growing from corners (appearAt:0.45, growProgress:true).',
    '- Only set screenShake:true for actual impacts, crashes, stress failures, or dramatic shocks.',
    '- Set hudLabel to a very short pt-BR callout (2–4 words, ALL CAPS, matching the spoken fact, e.g. "VOO 781", "3.057 CICLOS", "CANTOS VIVOS").',
    '',
    'Return ONLY valid JSON matching: { skyColors, groundColor?, groundHorizonY?, hudLabel?, screenShake?, screenShakeStart?, layers }',
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n');
}

export async function directPixelSceneWithLlm(
  gemini: GeminiProvider,
  input: DirectPixelSceneInput,
): Promise<PixelSceneSpec | null> {
  const raw = await gemini.generateStructuredJson({
    prompt: buildPixelDirectorPrompt(input),
    schema: llmPixelSceneSpecSchema,
    model: input.llmModel,
    temperature: 0.55,
  });
  return sanitizePixelSceneSpec(raw, input.overlayEmphasis);
}
