import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { CameraMotion } from '../types.js';

const execFileAsync = promisify(execFile);

const HOMEBREW_FFMPEG_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';
const HOMEBREW_FFPROBE_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffprobe';

const assFilterCache = new Map<string, boolean>();

function resolveBinary(envVar: string, homebrewFullPath: string, fallback: string): string {
  const configured = process.env[envVar]?.trim();
  if (configured) {
    return configured;
  }
  if (fs.existsSync(homebrewFullPath)) {
    return homebrewFullPath;
  }
  return fallback;
}

export function resolveFfmpegBin(): string {
  return resolveBinary('FFMPEG_BIN', HOMEBREW_FFMPEG_FULL, 'ffmpeg');
}

export function resolveFfprobeBin(): string {
  return resolveBinary('FFPROBE_BIN', HOMEBREW_FFPROBE_FULL, 'ffprobe');
}

export function hasAssFilter(ffmpegBin: string = resolveFfmpegBin()): boolean {
  const cached = assFilterCache.get(ffmpegBin);
  if (cached !== undefined) {
    return cached;
  }

  let supported = false;
  try {
    const output = execFileSync(ffmpegBin, ['-hide_banner', '-filters'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    supported = /^\s*\S+\s+ass\s+V->V\b/m.test(output);
  } catch {
    supported = false;
  }

  assFilterCache.set(ffmpegBin, supported);
  return supported;
}

const OUTPUT_WIDTH = 1080;
const OUTPUT_HEIGHT = 1920;
const ZOOMPAN_WIDTH = 1620;
const ZOOMPAN_HEIGHT = 2880;
const PARALLAX_FG_WIDTH = 1210; // ~1.12x output width for safe 2.5D travel margin
const PARALLAX_FG_HEIGHT = 2150; // ~1.12x output height
const FPS = 30;
const MAX_TRANSITION_SEC = 0.18;
const LONG_SCENE_CUT_IN_MIN_SEC = 4.2;
const DYNAMIC_TRANSITIONS = ['slideleft', 'smoothup', 'smoothleft', 'wipeleft', 'fade'] as const;
const MUSIC_VOLUME_DB = -18;
const PROCEDURAL_BED_VOLUME_DB = -23;
const SFX_WHOOSH_VOLUME_DB = -17;
const MUSIC_FADE_OUT_SEC = 1.2;

export interface RenderSceneInput {
  assetPath: string;
  assetType: 'image' | 'video';
  cameraMotion: CameraMotion;
  weight: number;
  sourceDurationSec?: number;
  foregroundPath?: string | null;
}

export interface RenderShortInput {
  scenes: RenderSceneInput[];
  narrationPath: string;
  assPath?: string | null;
  musicPath?: string | null;
  overlayVideoPath?: string | null;
  enableCutSfx?: boolean;
  enableProceduralBedFallback?: boolean;
  retroPixelLook?: boolean;
  outputPath: string;
}

export interface RenderShortOutput {
  videoPath: string;
  durationSec: number;
  sizeBytes: number;
}

export function escapeAssFilterPath(filePath: string): string {
  // Escape for FFmpeg filtergraph (single-level , ; [ ]) and filter option parsing (double-level \ : ')
  return filePath
    .replace(/\\/g, '\\\\\\\\')
    .replace(/:/g, '\\\\:')
    .replace(/'/g, "\\\\\\'")
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export async function probeMediaDuration(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(resolveFfprobeBin(), [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const duration = Number.parseFloat(stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Could not determine valid media duration for ${filePath}: "${stdout.trim()}"`);
  }
  return duration;
}

function buildZoompanFilter(
  motion: CameraMotion,
  durationSec: number,
  opts: { isParallaxBg?: boolean } = {},
): string {
  const frames = Math.max(1, Math.ceil(durationSec * FPS));
  const denom = Math.max(1, frames - 1);
  // Cubic ease-out without commas (safe across FFmpeg 5.1 and 8.x): 1 - (1 - p)^3
  const easeOut = `(1-(1-on/${denom})*(1-on/${denom})*(1-on/${denom}))`;

  if (opts.isParallaxBg) {
    // Background layer moves gently & opposite to foreground to amplify 2.5D depth separation
    let zExpr: string;
    let xExpr: string;
    let yExpr: string;
    switch (motion) {
      case 'zoom_in':
        zExpr = `1.04+0.07*${easeOut}`;
        xExpr = `(iw-iw/zoom)*(0.5+0.12*${easeOut})`;
        yExpr = 'ih/2-(ih/zoom/2)';
        break;
      case 'zoom_out':
        zExpr = `1.12-0.07*${easeOut}`;
        xExpr = `(iw-iw/zoom)*(0.5-0.12*${easeOut})`;
        yExpr = 'ih/2-(ih/zoom/2)';
        break;
      case 'pan_left':
        zExpr = '1.12';
        xExpr = `(iw-iw/zoom)*(0.35+0.30*${easeOut})`;
        yExpr = 'ih/2-(ih/zoom/2)';
        break;
      case 'pan_right':
        zExpr = '1.12';
        xExpr = `(iw-iw/zoom)*(0.65-0.30*${easeOut})`;
        yExpr = 'ih/2-(ih/zoom/2)';
        break;
      case 'diagonal_drift':
        zExpr = `1.06+0.06*${easeOut}`;
        xExpr = `(iw-iw/zoom)*(0.60-0.25*${easeOut})`;
        yExpr = `(ih-ih/zoom)*(0.60-0.25*${easeOut})`;
        break;
    }

    return (
      `scale=${ZOOMPAN_WIDTH}:${ZOOMPAN_HEIGHT}:force_original_aspect_ratio=increase,` +
      `crop=${ZOOMPAN_WIDTH}:${ZOOMPAN_HEIGHT},` +
      `gblur=sigma=8,eq=brightness=-0.04:saturation=0.92,` +
      `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${frames}:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:fps=${FPS}`
    );
  }

  // Single-layer 2.5D motion: cubic ease-out + entrance micro-punch + rhythmic cut-in on long scenes
  const entrancePunch = `0.04*exp(-on/4.5)`;
  const cutFrame = Math.round(frames * 0.55);
  const rhythmicCutIn =
    durationSec >= LONG_SCENE_CUT_IN_MIN_SEC
      ? `+0.12/(1+exp(-(on-${cutFrame})*1.8))`
      : '';

  let zExpr: string;
  let xExpr: string;
  let yExpr: string;

  switch (motion) {
    case 'zoom_in':
      zExpr = `1.01+0.16*${easeOut}+${entrancePunch}${rhythmicCutIn}`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'zoom_out':
      zExpr = `1.20-0.16*${easeOut}+${entrancePunch}${rhythmicCutIn}`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'pan_left':
      zExpr = `1.16+${entrancePunch}${rhythmicCutIn}`;
      xExpr = `(iw-iw/zoom)*(1-${easeOut})`;
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'pan_right':
      zExpr = `1.16+${entrancePunch}${rhythmicCutIn}`;
      xExpr = `(iw-iw/zoom)*${easeOut}`;
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'diagonal_drift':
      zExpr = `1.03+0.14*${easeOut}+${entrancePunch}${rhythmicCutIn}`;
      xExpr = `(iw-iw/zoom)*${easeOut}`;
      yExpr = `(ih-ih/zoom)*${easeOut}`;
      break;
  }

  return (
    `scale=${ZOOMPAN_WIDTH}:${ZOOMPAN_HEIGHT}:force_original_aspect_ratio=increase,` +
    `crop=${ZOOMPAN_WIDTH}:${ZOOMPAN_HEIGHT},` +
    `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${frames}:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:fps=${FPS}`
  );
}

function buildParallaxOverlayExpr(
  motion: CameraMotion,
  clipDur: number,
): { xExpr: string; yExpr: string } {
  const safeDur = Math.max(0.25, clipDur).toFixed(4);
  // Ease-out quadratic in seconds: 1 - (1 - t/D)^2 (clamped visually by trim=duration)
  const ease = `(1-(1-t/${safeDur})*(1-t/${safeDur}))`;
  // Smooth pop-in rise over first ~0.35s + subtle cartoon breathing
  const popInAndBreath = `42*exp(-t*9)+7*sin(2*PI*t/3.0)`;

  switch (motion) {
    case 'zoom_in':
      return {
        xExpr: `(W-w)/2-24*${ease}`,
        yExpr: `(H-h)/2+${popInAndBreath}-14*${ease}`,
      };
    case 'zoom_out':
      return {
        xExpr: `(W-w)/2+24*${ease}`,
        yExpr: `(H-h)/2+${popInAndBreath}+12*${ease}`,
      };
    case 'pan_left':
      return {
        xExpr: `(W-w)/2+34-68*${ease}`,
        yExpr: `(H-h)/2+${popInAndBreath}`,
      };
    case 'pan_right':
      return {
        xExpr: `(W-w)/2-34+68*${ease}`,
        yExpr: `(H-h)/2+${popInAndBreath}`,
      };
    case 'diagonal_drift':
      return {
        xExpr: `(W-w)/2-26+52*${ease}`,
        yExpr: `(H-h)/2+${popInAndBreath}+18-36*${ease}`,
      };
  }
}

function allocateSceneDurations(
  scenes: RenderSceneInput[],
  totalDurationSec: number,
): { baseDurations: number[]; clipDurations: number[]; transitionSec: number } {
  const weights = scenes.map((scene) => Math.max(0.01, scene.weight));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  const baseDurations = weights.map((w) => (w / totalWeight) * totalDurationSec);

  // Cap AI video scenes to their actual source duration when static image scenes can absorb overflow,
  // preventing video clips from ever looping or freezing.
  const imageIndices = scenes
    .map((scene, idx) => (scene.assetType === 'image' ? idx : -1))
    .filter((idx) => idx >= 0);

  if (imageIndices.length > 0) {
    let overflowSec = 0;
    for (let i = 0; i < scenes.length; i += 1) {
      const scene = scenes[i]!;
      if (
        scene.assetType === 'video' &&
        scene.sourceDurationSec !== undefined &&
        Number.isFinite(scene.sourceDurationSec) &&
        scene.sourceDurationSec > 0
      ) {
        const reserve = i < scenes.length - 1 ? MAX_TRANSITION_SEC : 0;
        const maxBase = Math.max(0.25, scene.sourceDurationSec - reserve);
        if (baseDurations[i]! > maxBase) {
          overflowSec += baseDurations[i]! - maxBase;
          baseDurations[i] = maxBase;
        }
      }
    }

    if (overflowSec > 0) {
      const imageWeightTotal = imageIndices.reduce((acc, idx) => acc + weights[idx]!, 0);
      for (const idx of imageIndices) {
        baseDurations[idx] = baseDurations[idx]! + overflowSec * (weights[idx]! / imageWeightTotal);
      }
    }
  }

  if (scenes.length === 1) {
    return { baseDurations, clipDurations: [...baseDurations], transitionSec: 0 };
  }

  const minBase = Math.min(...baseDurations);
  const transitionSec = Math.min(MAX_TRANSITION_SEC, minBase * 0.5);
  const clipDurations = baseDurations.map((base, idx) =>
    idx < scenes.length - 1 ? base + transitionSec : base,
  );

  return { baseDurations, clipDurations, transitionSec };
}

export function buildRenderFfmpegArgs(input: RenderShortInput, totalDurationSec: number): string[] {
  if (input.scenes.length === 0) {
    throw new Error('renderShortVideo requires at least one scene');
  }
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    throw new Error(`Invalid narration duration: ${totalDurationSec}`);
  }

  const args: string[] = ['-y', '-nostdin'];

  const { baseDurations, clipDurations, transitionSec } = allocateSceneDurations(
    input.scenes,
    totalDurationSec,
  );

  // Track FFmpeg input indices dynamically because parallax scenes add an RGBA foreground input
  const sceneInputIndices: Array<{ mainIdx: number; fgIdx: number | null }> = [];
  let nextInputIdx = 0;

  for (let i = 0; i < input.scenes.length; i += 1) {
    const scene = input.scenes[i]!;
    const mainIdx = nextInputIdx++;
    args.push('-i', scene.assetPath);

    let fgIdx: number | null = null;
    if (scene.assetType === 'image' && scene.foregroundPath) {
      fgIdx = nextInputIdx++;
      args.push('-i', scene.foregroundPath);
    }
    sceneInputIndices.push({ mainIdx, fgIdx });
  }

  const narrationIdx = nextInputIdx++;
  args.push('-i', input.narrationPath);

  const hasMusic = Boolean(input.musicPath);
  const musicIdx = hasMusic ? nextInputIdx++ : -1;
  if (hasMusic && input.musicPath) {
    args.push('-stream_loop', '-1', '-i', input.musicPath);
  }

  const hasOverlayVideo = Boolean(input.overlayVideoPath);
  const overlayVideoIdx = hasOverlayVideo ? nextInputIdx++ : -1;
  if (hasOverlayVideo && input.overlayVideoPath) {
    args.push('-i', input.overlayVideoPath);
  }

  const filterParts: string[] = [];

  for (let i = 0; i < input.scenes.length; i += 1) {
    const scene = input.scenes[i]!;
    const { mainIdx, fgIdx } = sceneInputIndices[i]!;
    const clipDur = clipDurations[i]!;
    const trimTail = `setsar=1,fps=${FPS},settb=AVTB,format=yuv420p,trim=duration=${clipDur.toFixed(4)},setpts=PTS-STARTPTS`;

    if (scene.assetType === 'image' && fgIdx !== null) {
      const { xExpr, yExpr } = buildParallaxOverlayExpr(scene.cameraMotion, clipDur);
      filterParts.push(
        `[${mainIdx}:v]${buildZoompanFilter(scene.cameraMotion, clipDur, { isParallaxBg: true })},setsar=1,fps=${FPS},settb=AVTB,format=rgba,trim=duration=${clipDur.toFixed(4)},setpts=PTS-STARTPTS[bg${i}]`,
      );
      filterParts.push(
        `[${fgIdx}:v]format=rgba,scale=${PARALLAX_FG_WIDTH}:${PARALLAX_FG_HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,crop=${PARALLAX_FG_WIDTH}:${PARALLAX_FG_HEIGHT},setsar=1,split=2[fgraw${i}][shraw${i}]`,
      );
      filterParts.push(
        `[fgraw${i}]loop=loop=-1:size=1:start=0,fps=${FPS},settb=AVTB,trim=duration=${clipDur.toFixed(4)},setpts=PTS-STARTPTS[fg${i}]`,
      );
      filterParts.push(
        `[shraw${i}]colorchannelmixer=rr=0:gg=0:bb=0:aa=0.38,gblur=sigma=10,loop=loop=-1:size=1:start=0,fps=${FPS},settb=AVTB,trim=duration=${clipDur.toFixed(4)},setpts=PTS-STARTPTS[sh${i}]`,
      );
      filterParts.push(
        `[bg${i}][sh${i}]overlay=x='(${xExpr})+10':y='(${yExpr})+16':format=auto:shortest=1[bgsh${i}]`,
      );
      filterParts.push(
        `[bgsh${i}][fg${i}]overlay=x='${xExpr}':y='${yExpr}':format=auto:shortest=1,eq=contrast=1.04:saturation=1.06:brightness=0.01,${trimTail}[v${i}]`,
      );
    } else if (scene.assetType === 'image') {
      filterParts.push(
        `[${mainIdx}:v]${buildZoompanFilter(scene.cameraMotion, clipDur)},${trimTail}[v${i}]`,
      );
    } else {
      const videoChain: string[] = [
        `scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:force_original_aspect_ratio=increase`,
        `crop=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}`,
      ];
      if (
        scene.sourceDurationSec !== undefined &&
        Number.isFinite(scene.sourceDurationSec) &&
        scene.sourceDurationSec > 0 &&
        clipDur > scene.sourceDurationSec
      ) {
        // Gentle slow-down up to 1.35x if all-video short exceeds clip length, then hold last frame — never hard-loop
        const stretchRatio = Math.min(1.35, clipDur / scene.sourceDurationSec);
        videoChain.push(`setpts=(PTS-STARTPTS)*${stretchRatio.toFixed(4)}`);
      }
      videoChain.push(`tpad=stop_mode=clone:stop_duration=${clipDur.toFixed(4)}`);
      videoChain.push(trimTail);
      filterParts.push(`[${mainIdx}:v]${videoChain.join(',')}[v${i}]`);
    }
  }

  let currentVideoLabel = '[v0]';
  const cutOffsetsSec: number[] = [];
  if (input.scenes.length > 1) {
    let offsetSec = 0;
    for (let i = 1; i < input.scenes.length; i += 1) {
      offsetSec += baseDurations[i - 1]!;
      cutOffsetsSec.push(offsetSec);
      const outLabel = `[vx${i}]`;
      const transitionName = DYNAMIC_TRANSITIONS[(i - 1) % DYNAMIC_TRANSITIONS.length]!;
      filterParts.push(
        `${currentVideoLabel}[v${i}]xfade=transition=${transitionName}:duration=${transitionSec.toFixed(4)}:offset=${offsetSec.toFixed(4)}${outLabel}`,
      );
      currentVideoLabel = outLabel;
    }
  }

  const gradeFilters = input.retroPixelLook
    ? [
        'eq=contrast=1.06:saturation=1.10:brightness=0.005',
        'drawgrid=w=0:h=6:t=1:c=black@0.12',
        'vignette=angle=PI/5',
      ]
    : ['eq=contrast=1.03:saturation=1.05:brightness=0.005', 'vignette=angle=PI/5'];

  if (hasOverlayVideo && overlayVideoIdx >= 0) {
    filterParts.push(`${currentVideoLabel}${gradeFilters.join(',')}[vgraded]`);
    filterParts.push(
      `[${overlayVideoIdx}:v]scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:flags=lanczos,format=rgba,fps=${FPS},setpts=PTS-STARTPTS[vpuppet]`,
    );
    const postOverlayFilters: string[] = [];
    if (input.assPath) {
      postOverlayFilters.push(`ass=filename=${escapeAssFilterPath(input.assPath)}`);
    }
    postOverlayFilters.push('format=yuv420p');
    filterParts.push(
      `[vgraded][vpuppet]overlay=0:0:shortest=1,${postOverlayFilters.join(',')}[vout]`,
    );
  } else {
    const postVideoFilters = [...gradeFilters];
    if (input.assPath) {
      postVideoFilters.push(`ass=filename=${escapeAssFilterPath(input.assPath)}`);
    }
    postVideoFilters.push('format=yuv420p');
    filterParts.push(`${currentVideoLabel}${postVideoFilters.join(',')}[vout]`);
  }

  const narrNorm =
    `[${narrationIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
    `atrim=duration=${totalDurationSec.toFixed(4)},asetpts=PTS-STARTPTS`;

  const useProceduralBed = !hasMusic && input.enableProceduralBedFallback === true;
  const useCutSfx = input.enableCutSfx !== false && cutOffsetsSec.length > 0;
  const hasBed = hasMusic || useProceduralBed;
  const fadeDur = Math.min(MUSIC_FADE_OUT_SEC, totalDurationSec);
  const fadeStart = Math.max(0, totalDurationSec - fadeDur);

  const audioMixInputs: string[] = [];

  if (hasBed) {
    filterParts.push(`${narrNorm},asplit=2[narr_mix][narr_sc]`);
    audioMixInputs.push('[narr_mix]');

    if (hasMusic) {
      filterParts.push(
        `[${musicIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
          `atrim=duration=${totalDurationSec.toFixed(4)},asetpts=PTS-STARTPTS,` +
          `volume=${MUSIC_VOLUME_DB}dB,` +
          `afade=t=out:st=${fadeStart.toFixed(4)}:d=${fadeDur.toFixed(4)}[music_bed]`,
      );
    } else {
      // Subtle rhythmic low-passed synth pulse bed when no CC0 MP3 is installed yet
      filterParts.push(
        `aevalsrc=exprs='(0.35*sin(2*PI*110*t)+0.22*sin(2*PI*164.81*t)+0.15*sin(2*PI*220*t))*(0.55+0.45*sin(2*PI*2.2*t))':s=48000:d=${totalDurationSec.toFixed(4)},` +
          `lowpass=f=650,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
          `volume=${PROCEDURAL_BED_VOLUME_DB}dB,` +
          `afade=t=in:st=0:d=0.4,afade=t=out:st=${fadeStart.toFixed(4)}:d=${fadeDur.toFixed(4)}[music_bed]`,
      );
    }

    filterParts.push(
      `[music_bed][narr_sc]sidechaincompress=threshold=0.05:ratio=6:attack=20:release=250[music_duck]`,
    );
    audioMixInputs.push('[music_duck]');
  } else {
    filterParts.push(`${narrNorm}[narr_mix]`);
    audioMixInputs.push('[narr_mix]');
  }

  if (useCutSfx) {
    // Generate subtle short filtered whoosh SFX on scene transitions (up to 10 cuts)
    const maxSfxCuts = cutOffsetsSec.slice(0, 10);
    for (let i = 0; i < maxSfxCuts.length; i += 1) {
      const delayMs = Math.max(0, Math.round((maxSfxCuts[i]! - 0.06) * 1000));
      filterParts.push(
        `anoisesrc=d=0.16:c=pink:r=48000:a=0.45,` +
          `bandpass=f=1100:width_type=h:w=900,` +
          `afade=t=in:st=0:d=0.05,afade=t=out:st=0.06:d=0.10,` +
          `volume=${SFX_WHOOSH_VOLUME_DB}dB,` +
          `aformat=sample_fmts=fltp:channel_layouts=stereo,` +
          `adelay=${delayMs}|${delayMs},` +
          `apad=whole_dur=${totalDurationSec.toFixed(4)},atrim=duration=${totalDurationSec.toFixed(4)}[sfx${i}]`,
      );
      audioMixInputs.push(`[sfx${i}]`);
    }
  }

  if (audioMixInputs.length > 1) {
    filterParts.push(
      `${audioMixInputs.join('')}amix=inputs=${audioMixInputs.length}:duration=first:dropout_transition=2:normalize=0[aout]`,
    );
  } else {
    filterParts.push(`[narr_mix]anull[aout]`);
  }

  args.push(
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-t',
    totalDurationSec.toFixed(4),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '23',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    input.outputPath,
  );

  return args;
}

export async function renderShortVideo(input: RenderShortInput): Promise<RenderShortOutput> {
  const ffmpegBin = resolveFfmpegBin();
  if (input.assPath && !hasAssFilter(ffmpegBin)) {
    throw new Error(
      `FFmpeg binary "${ffmpegBin}" was built without libass (missing "ass" subtitle filter). ` +
        'Run inside Docker (node:22-slim with Debian ffmpeg) or install ffmpeg-full on macOS (`brew install ffmpeg-full`) and set FFMPEG_BIN/FFPROBE_BIN if needed.',
    );
  }

  const totalDurationSec = await probeMediaDuration(input.narrationPath);
  const enrichedScenes: RenderSceneInput[] = await Promise.all(
    input.scenes.map(async (scene) => {
      if (scene.assetType === 'video' && scene.sourceDurationSec === undefined) {
        const sourceDurationSec = await probeMediaDuration(scene.assetPath);
        return { ...scene, sourceDurationSec };
      }
      return scene;
    }),
  );
  fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });

  const args = buildRenderFfmpegArgs({ ...input, scenes: enrichedScenes }, totalDurationSec);

  try {
    await execFileAsync(ffmpegBin, args, { maxBuffer: 10 * 1024 * 1024 });
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err && typeof err.stderr === 'string'
        ? err.stderr
        : '';
    const detail = stderr.trim().split('\n').slice(-12).join('\n');
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`FFmpeg render failed: ${detail || message}`);
  }

  const stat = fs.statSync(input.outputPath);
  const renderedDuration = await probeMediaDuration(input.outputPath);

  return {
    videoPath: input.outputPath,
    durationSec: renderedDuration,
    sizeBytes: stat.size,
  };
}

const YOUTUBE_THUMBNAIL_MAX_BYTES = 2_000_000;

export async function extractVideoThumbnail(
  videoPath: string,
  outputJpegPath: string,
  timestampSec = 0.5,
  maxBytes = YOUTUBE_THUMBNAIL_MAX_BYTES,
): Promise<string> {
  if (!fs.existsSync(videoPath)) {
    throw new Error(`Video file not found for thumbnail extraction: ${videoPath}`);
  }
  fs.mkdirSync(path.dirname(outputJpegPath), { recursive: true });
  fs.rmSync(outputJpegPath, { force: true });
  const ffmpegBin = resolveFfmpegBin();
  const safeTs = Number.isFinite(timestampSec) && timestampSec >= 0 ? timestampSec : 0.5;
  const safeMaxBytes =
    Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : YOUTUBE_THUMBNAIL_MAX_BYTES;

  const runExtract = async (ts: number, quality: number): Promise<void> => {
    await execFileAsync(
      ffmpegBin,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        ts.toFixed(3),
        '-i',
        videoPath,
        '-frames:v',
        '1',
        '-pix_fmt',
        'yuvj420p',
        '-strict',
        '-1',
        '-q:v',
        String(quality),
        '-update',
        '1',
        outputJpegPath,
      ],
      { maxBuffer: 4 * 1024 * 1024 },
    );
  };

  let usedTs = safeTs;
  try {
    await runExtract(usedTs, 2);
  } catch (err) {
    if (usedTs === 0) {
      throw err;
    }
    usedTs = 0;
    await runExtract(usedTs, 2);
  }
  if (!fs.existsSync(outputJpegPath) || fs.statSync(outputJpegPath).size === 0) {
    usedTs = 0;
    await runExtract(usedTs, 2);
  }
  if (!fs.existsSync(outputJpegPath) || fs.statSync(outputJpegPath).size === 0) {
    throw new Error(`FFmpeg did not produce a thumbnail JPEG from ${videoPath}`);
  }

  if (fs.statSync(outputJpegPath).size >= safeMaxBytes) {
    await runExtract(usedTs, 6);
  }
  if (fs.statSync(outputJpegPath).size >= safeMaxBytes) {
    await runExtract(usedTs, 12);
  }

  return outputJpegPath;
}
