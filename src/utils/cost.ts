export const COST_TABLE_USD = {
  gemini_flash_search: 0.015,
  gemini_flash_text: 0.002,
  gemini_pro_text: 0.02,
  nano_banana_1k: 0.039,
  nano_banana_hd: 0.078,
  gemini_tts: 0.01,
  groq_whisper: 0,
  fal_cutout_25d: 0.0015,
  fal_video_clip: 0.15,
  modal_video_clip: 0.068,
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
  'minimax/h3-max-turbo/image-to-video': { unitPrice: 0.025, unit: 'seconds' },
  'minimax/h3-max-turbo/text-to-video': { unitPrice: 0.025, unit: 'seconds' },
  'alibaba/happy-wan/image-to-video': { unitPrice: 0.025, unit: 'seconds' },
  'google/gemini-omni-flash/v1.2/image-to-video': { unitPrice: 0.0273, unit: 'seconds' },
  'fal-ai/kling-video/v2.5-turbo/standard/image-to-video': { unitPrice: 0.042, unit: 'seconds' },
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

export function getFalResolutionMultiplier(model?: string, resolution?: string): number {
  if (!model || !resolution) {
    return 1;
  }
  const normalizedRes = resolution.trim().toUpperCase();
  if (/h3-max/i.test(model)) {
    // MiniMax H3 Max & H3 Max Turbo pricing tiers relative to 480P base:
    // H3 Max: 480P=$0.05/s (1.0x), 768P=$0.08/s (1.6x), 1080P=$0.16/s (3.2x)
    // H3 Max Turbo: 480P=$0.025/s (1.0x), 768P=$0.04/s (1.6x), 1080P=$0.08/s (3.2x)
    if (normalizedRes === '768P' || normalizedRes === '720P') {
      return 1.6;
    }
    if (normalizedRes === '1080P') {
      return 3.2;
    }
    return 1;
  }
  if (/happy-wan/i.test(model)) {
    if (normalizedRes === '720P' || normalizedRes === '768P') {
      return 2;
    }
    if (normalizedRes === '1080P') {
      return 4;
    }
    return 1;
  }
  return 1;
}

export function resolveFalBilledDurationSec(
  model?: string,
  requestedDurationSec?: number,
  defaultDurationSec = 5,
): number {
  const safeDefault =
    Number.isFinite(defaultDurationSec) && defaultDurationSec > 0 ? defaultDurationSec : 5;
  const candidate =
    requestedDurationSec !== undefined &&
    Number.isFinite(requestedDurationSec) &&
    requestedDurationSec > 0
      ? requestedDurationSec
      : safeDefault;

  if (model && /kling/i.test(model)) {
    return candidate >= 8 ? 10 : 5;
  }
  if (model && /h3-max/i.test(model)) {
    return Number(Math.min(15, Math.max(1, candidate)).toFixed(2));
  }
  if (model && /happy-wan/i.test(model)) {
    return Math.round(Math.min(15, Math.max(2, candidate)));
  }
  return Number(candidate.toFixed(2));
}

export function estimateFalVideoCostUsd(
  model?: string,
  durationSec = 5,
  resolution?: string,
): number {
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 5;
  const key = model?.trim();
  if (key) {
    const entry = activePricingSnapshot.falModels[key];
    if (entry && Number.isFinite(entry.unitPrice) && entry.unitPrice >= 0) {
      const multiplier = getFalResolutionMultiplier(key, resolution);
      const unit = entry.unit.toLowerCase();
      if (unit.startsWith('second')) {
        return Number((entry.unitPrice * multiplier * safeDuration).toFixed(6));
      }
      return Number((entry.unitPrice * multiplier).toFixed(6));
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
