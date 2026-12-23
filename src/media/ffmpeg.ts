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
const FPS = 30;
const MAX_TRANSITION_SEC = 0.25;
const MUSIC_VOLUME_DB = -18;
const MUSIC_FADE_OUT_SEC = 1.2;

export interface RenderSceneInput {
  assetPath: string;
  assetType: 'image' | 'video';
  cameraMotion: CameraMotion;
  weight: number;
}

export interface RenderShortInput {
  scenes: RenderSceneInput[];
  narrationPath: string;
  assPath?: string | null;
  musicPath?: string | null;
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

function buildZoompanFilter(motion: CameraMotion, durationSec: number): string {
  const frames = Math.max(1, Math.ceil(durationSec * FPS));
  const denom = Math.max(1, frames - 1);

  let zExpr: string;
  let xExpr: string;
  let yExpr: string;

  switch (motion) {
    case 'zoom_in':
      zExpr = `1+0.12*(on/${denom})`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'zoom_out':
      zExpr = `1.12-0.12*(on/${denom})`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'pan_left':
      zExpr = '1.12';
      xExpr = `(iw-iw/zoom)*(1-on/${denom})`;
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'pan_right':
      zExpr = '1.12';
      xExpr = `(iw-iw/zoom)*(on/${denom})`;
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'diagonal_drift':
      zExpr = `1+0.10*(on/${denom})`;
      xExpr = `(iw-iw/zoom)*(on/${denom})`;
      yExpr = `(ih-ih/zoom)*(on/${denom})`;
      break;
  }

  return (
    `scale=${ZOOMPAN_WIDTH}:${ZOOMPAN_HEIGHT}:force_original_aspect_ratio=increase,` +
    `crop=${ZOOMPAN_WIDTH}:${ZOOMPAN_HEIGHT},` +
    `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${frames}:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:fps=${FPS}`
  );
}

function allocateSceneDurations(
  scenes: RenderSceneInput[],
  totalDurationSec: number,
): { baseDurations: number[]; clipDurations: number[]; transitionSec: number } {
  const weights = scenes.map((scene) => Math.max(0.01, scene.weight));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  const baseDurations = weights.map((w) => (w / totalWeight) * totalDurationSec);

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

  for (const scene of input.scenes) {
    if (scene.assetType === 'video') {
      args.push('-stream_loop', '-1', '-i', scene.assetPath);
    } else {
      args.push('-i', scene.assetPath);
    }
  }

  const narrationIdx = input.scenes.length;
  args.push('-i', input.narrationPath);

  const hasMusic = Boolean(input.musicPath);
  const musicIdx = input.scenes.length + 1;
  if (hasMusic && input.musicPath) {
    args.push('-stream_loop', '-1', '-i', input.musicPath);
  }

  const { baseDurations, clipDurations, transitionSec } = allocateSceneDurations(
    input.scenes,
    totalDurationSec,
  );

  const filterParts: string[] = [];

  for (let i = 0; i < input.scenes.length; i += 1) {
    const scene = input.scenes[i]!;
    const clipDur = clipDurations[i]!;
    const trimTail = `setsar=1,fps=${FPS},settb=AVTB,format=yuv420p,trim=duration=${clipDur.toFixed(4)},setpts=PTS-STARTPTS`;

    if (scene.assetType === 'image') {
      filterParts.push(
        `[${i}:v]${buildZoompanFilter(scene.cameraMotion, clipDur)},${trimTail}[v${i}]`,
      );
    } else {
      filterParts.push(
        `[${i}:v]scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:force_original_aspect_ratio=increase,` +
          `crop=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT},${trimTail}[v${i}]`,
      );
    }
  }

  let currentVideoLabel = '[v0]';
  if (input.scenes.length > 1) {
    let offsetSec = 0;
    for (let i = 1; i < input.scenes.length; i += 1) {
      offsetSec += baseDurations[i - 1]!;
      const outLabel = `[vx${i}]`;
      filterParts.push(
        `${currentVideoLabel}[v${i}]xfade=transition=fade:duration=${transitionSec.toFixed(2)}:offset=${offsetSec.toFixed(4)}${outLabel}`,
      );
      currentVideoLabel = outLabel;
    }
  }

  const postVideoFilters = ['vignette=angle=PI/5'];
  if (input.assPath) {
    postVideoFilters.push(`ass=filename=${escapeAssFilterPath(input.assPath)}`);
  }
  postVideoFilters.push('format=yuv420p');
  filterParts.push(`${currentVideoLabel}${postVideoFilters.join(',')}[vout]`);

  const narrNorm =
    `[${narrationIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
    `atrim=duration=${totalDurationSec.toFixed(4)},asetpts=PTS-STARTPTS`;

  if (hasMusic) {
    const fadeDur = Math.min(MUSIC_FADE_OUT_SEC, totalDurationSec);
    const fadeStart = Math.max(0, totalDurationSec - fadeDur);
    filterParts.push(`${narrNorm},asplit=2[narr_mix][narr_sc]`);
    filterParts.push(
      `[${musicIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,` +
        `atrim=duration=${totalDurationSec.toFixed(4)},asetpts=PTS-STARTPTS,` +
        `volume=${MUSIC_VOLUME_DB}dB,` +
        `afade=t=out:st=${fadeStart.toFixed(4)}:d=${fadeDur.toFixed(4)}[music_bed]`,
    );
    filterParts.push(
      `[music_bed][narr_sc]sidechaincompress=threshold=0.05:ratio=6:attack=20:release=250[music_duck]`,
    );
    filterParts.push(
      `[narr_mix][music_duck]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]`,
    );
  } else {
    filterParts.push(`${narrNorm}[aout]`);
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
  fs.mkdirSync(path.dirname(input.outputPath), { recursive: true });

  const args = buildRenderFfmpegArgs(input, totalDurationSec);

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
