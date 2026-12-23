export const COST_TABLE_USD = {
  gemini_flash_search: 0.015,
  gemini_flash_text: 0.002,
  gemini_pro_text: 0.02,
  nano_banana_1k: 0.039,
  nano_banana_hd: 0.078,
  gemini_tts: 0.01,
  groq_whisper: 0,
  fal_video_clip: 0.15,
} as const;

export type CostEventKind = keyof typeof COST_TABLE_USD;

export function estimateCostUsd(kind: CostEventKind, count = 1): number {
  if (!Number.isFinite(count) || count <= 0) {
    return 0;
  }
  return Number((COST_TABLE_USD[kind] * count).toFixed(6));
}
