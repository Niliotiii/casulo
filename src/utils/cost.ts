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

export interface FalModelPrice {
  unitPrice: number;
  unit: string;
}

export interface PricingSnapshot {
  usdToBrl: number;
  fxSource: string;
  falModels: Record<string, FalModelPrice>;
  updatedAt: string;
}

export const DEFAULT_FAL_MODEL_PRICES: Record<string, FalModelPrice> = {
  'minimax/h3-max/image-to-video': { unitPrice: 0.05, unit: 'seconds' },
  'fal-ai/kling-video/v2.1/standard/image-to-video': { unitPrice: 0.056, unit: 'seconds' },
  'fal-ai/ltx-video/image-to-video': { unitPrice: 0.02, unit: 'videos' },
};

const DEFAULT_SNAPSHOT: PricingSnapshot = {
  usdToBrl: 5.65,
  fxSource: 'default',
  falModels: { ...DEFAULT_FAL_MODEL_PRICES },
  updatedAt: '2026-12-24T00:00:00.000Z',
};

let activePricingSnapshot: PricingSnapshot = {
  ...DEFAULT_SNAPSHOT,
  falModels: { ...DEFAULT_FAL_MODEL_PRICES },
};

export function getActivePricingSnapshot(): PricingSnapshot {
  return {
    ...activePricingSnapshot,
    falModels: { ...activePricingSnapshot.falModels },
  };
}

export function setActivePricingSnapshot(snapshot: PricingSnapshot): void {
  activePricingSnapshot = {
    usdToBrl:
      Number.isFinite(snapshot.usdToBrl) && snapshot.usdToBrl > 0
        ? snapshot.usdToBrl
        : DEFAULT_SNAPSHOT.usdToBrl,
    fxSource: snapshot.fxSource || 'unknown',
    falModels: {
      ...DEFAULT_FAL_MODEL_PRICES,
      ...snapshot.falModels,
    },
    updatedAt: snapshot.updatedAt || new Date().toISOString(),
  };
}

export function resetPricingSnapshot(): void {
  activePricingSnapshot = {
    ...DEFAULT_SNAPSHOT,
    falModels: { ...DEFAULT_FAL_MODEL_PRICES },
  };
}

export function estimateCostUsd(kind: CostEventKind, count = 1): number {
  if (!Number.isFinite(count) || count <= 0) {
    return 0;
  }
  return Number((COST_TABLE_USD[kind] * count).toFixed(6));
}

export function estimateImageCostUsd(model?: string, count = 1): number {
  if (!Number.isFinite(count) || count <= 0) {
    return 0;
  }
  const normalized = (model ?? '').toLowerCase();
  const isHigherTier =
    /(hd|2k|4k|pro-image|nano-banana-3|nano-banana-2|3\.1-flash-image(?!-lite))/.test(normalized);
  return estimateCostUsd(isHigherTier ? 'nano_banana_hd' : 'nano_banana_1k', count);
}

export function estimateFalVideoCostUsd(model?: string, durationSec = 5): number {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 5;
  const key = model?.trim();
  if (key) {
    const entry = activePricingSnapshot.falModels[key];
    if (entry && Number.isFinite(entry.unitPrice) && entry.unitPrice >= 0) {
      const unit = entry.unit.toLowerCase();
      if (unit.startsWith('second')) {
        return Number((entry.unitPrice * safeDuration).toFixed(6));
      }
      return Number(entry.unitPrice.toFixed(6));
    }
  }
  return estimateCostUsd('fal_video_clip', 1);
}

export function convertUsdToBrl(usd: number, rate = activePricingSnapshot.usdToBrl): number {
  if (!Number.isFinite(usd) || usd <= 0) {
    return 0;
  }
  return Number((usd * rate).toFixed(2));
}

export function formatBrl(brl: number): string {
  return `R$ ${brl.toFixed(2).replace('.', ',')}`;
}

export function formatUsdAndBrl(usd: number, rate = activePricingSnapshot.usdToBrl): string {
  const safeUsd = Number.isFinite(usd) && usd > 0 ? usd : 0;
  const brl = convertUsdToBrl(safeUsd, rate);
  return `$${safeUsd.toFixed(4)} (${formatBrl(brl)})`;
}
