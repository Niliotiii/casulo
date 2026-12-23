import type { WordTimestamp } from '../types.js';

export interface CaptionRenderOptions {
  playResX?: number;
  playResY?: number;
  fontName?: string;
  fontSize?: number;
  primaryColor?: string;
  highlightColor?: string;
  outlineColor?: string;
  backColor?: string;
  marginL?: number;
  marginR?: number;
  marginV?: number;
  outline?: number;
  shadow?: number;
  minChunkWords?: number;
  maxChunkWords?: number;
}

const DEFAULT_OPTIONS: Required<CaptionRenderOptions> = {
  playResX: 1080,
  playResY: 1920,
  fontName: 'DejaVu Sans',
  fontSize: 72,
  primaryColor: '&H00FFFFFF',
  highlightColor: '&H0000FFFF',
  outlineColor: '&H00000000',
  backColor: '&H64000000',
  marginL: 80,
  marginR: 120,
  marginV: 380,
  outline: 5,
  shadow: 2,
  minChunkWords: 2,
  maxChunkWords: 4,
};

export function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N');
}

function formatAssTime(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);

  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function chunkWords(
  words: WordTimestamp[],
  minChunkWords: number,
  maxChunkWords: number,
): WordTimestamp[][] {
  if (words.length === 0) {
    return [];
  }

  const minSize = Math.max(1, minChunkWords);
  const maxSize = Math.max(minSize, maxChunkWords);
  const chunks: WordTimestamp[][] = [];
  let cursor = 0;

  while (cursor < words.length) {
    const remaining = words.length - cursor;
    if (remaining <= maxSize) {
      chunks.push(words.slice(cursor));
      break;
    }

    let size = maxSize;
    // Prefer splitting cleanly on sentence punctuation once minSize is met
    for (let i = minSize - 1; i < maxSize; i += 1) {
      const candidate = words[cursor + i];
      if (candidate && /[.!?…]$/.test(candidate.word)) {
        size = i + 1;
        break;
      }
    }

    // Avoid stranding a single word in the final chunk when possible
    if (remaining - size === 1 && size > minSize) {
      size -= 1;
    }

    chunks.push(words.slice(cursor, cursor + size));
    cursor += size;
  }

  return chunks;
}

export function generateAssSubtitles(
  words: WordTimestamp[],
  opts?: CaptionRenderOptions,
): string {
  const cfg = { ...DEFAULT_OPTIONS, ...opts };
  const cleaned = words
    .map((item) => ({
      word: item.word.trim(),
      startSec: item.startSec,
      endSec: item.endSec,
    }))
    .filter((item) => item.word.length > 0);

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${cfg.playResX}`,
    `PlayResY: ${cfg.playResY}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${cfg.fontName},${cfg.fontSize},${cfg.primaryColor},${cfg.highlightColor},${cfg.outlineColor},${cfg.backColor},-1,0,0,0,100,100,0,0,1,${cfg.outline},${cfg.shadow},2,${cfg.marginL},${cfg.marginR},${cfg.marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events: string[] = [];
  const chunks = chunkWords(cleaned, cfg.minChunkWords, cfg.maxChunkWords);
  const highlightTag = `{\\c${cfg.highlightColor}&}`;
  const primaryTag = `{\\c${cfg.primaryColor}&}`;

  for (const chunk of chunks) {
    const escapedTokens = chunk.map((item) => escapeAssText(item.word));
    for (let activeIdx = 0; activeIdx < chunk.length; activeIdx += 1) {
      const current = chunk[activeIdx]!;
      const start = formatAssTime(current.startSec);
      const end = formatAssTime(Math.max(current.endSec, current.startSec));
      const text = escapedTokens
        .map((token, idx) =>
          idx === activeIdx ? `${highlightTag}${token}${primaryTag}` : token,
        )
        .join(' ');
      events.push(`Dialogue: 0,${start},${end},Default,,0,0,0,,${text}`);
    }
  }

  return [...header, ...events, ''].join('\n');
}
