import { z } from 'zod';
import type { CasuloRepository } from '../db/repository.js';
import {
  DEFAULT_FAL_MODEL_PRICES,
  getActivePricingSnapshot,
  setActivePricingSnapshot,
  type FalModelPrice,
  type PricingSnapshot,
} from './cost.js';

export const PRICING_SNAPSHOT_KEY = 'pricing_snapshot';

const AWESOME_FX_URL = 'https://economia.awesomeapi.com.br/json/last/USD-BRL';
const FRANKFURTER_FX_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=BRL';
const FAL_PRICING_URL = 'https://api.fal.ai/v1/models/pricing';

const pricingSnapshotSchema = z.object({
  usdToBrl: z.number().positive(),
  fxSource: z.string().min(1),
  falModels: z.record(
    z.string(),
    z.object({
      unitPrice: z.number().nonnegative(),
      unit: z.string().min(1),
    }),
  ),
  updatedAt: z.string().min(1),
});

const awesomeFxSchema = z.object({
  USDBRL: z.object({
    ask: z.coerce.number().positive().optional(),
    bid: z.coerce.number().positive().optional(),
  }),
});

const frankfurterFxSchema = z.object({
  rates: z.object({
    BRL: z.coerce.number().positive(),
  }),
});

const falPricingResponseSchema = z.object({
  prices: z.array(
    z.object({
      endpoint_id: z.string().min(1),
      unit_price: z.coerce.number().nonnegative(),
      unit: z.string().min(1),
      currency: z.string().optional(),
    }),
  ),
});

export interface SyncDailyPricingDeps {
  repo: Pick<CasuloRepository, 'getSetting' | 'setSetting'>;
  falApiKey?: string;
  falModelsToTrack?: string[];
  fetchImpl?: typeof fetch;
}

export function loadSavedPricingSnapshot(
  repo: Pick<CasuloRepository, 'getSetting'>,
): PricingSnapshot | null {
  const raw = repo.getSetting(PRICING_SNAPSHOT_KEY);
  if (!raw || !raw.trim()) {
    return null;
  }
  try {
    const parsed = pricingSnapshotSchema.parse(JSON.parse(raw));
    setActivePricingSnapshot(parsed);
    return parsed;
  } catch {
    return null;
  }
}

async function fetchUsdToBrl(
  fetchImpl: typeof fetch,
): Promise<{ rate: number; source: string } | null> {
  try {
    const res = await fetchImpl(AWESOME_FX_URL, { signal: AbortSignal.timeout(8_000) });
    if (res.ok) {
      const parsed = awesomeFxSchema.parse(await res.json());
      const rate = parsed.USDBRL.ask ?? parsed.USDBRL.bid;
      if (rate && Number.isFinite(rate) && rate > 0) {
        return { rate, source: 'awesomeapi' };
      }
    }
  } catch {
    // Fall through to Frankfurter
  }

  try {
    const res = await fetchImpl(FRANKFURTER_FX_URL, { signal: AbortSignal.timeout(8_000) });
    if (res.ok) {
      const parsed = frankfurterFxSchema.parse(await res.json());
      return { rate: parsed.rates.BRL, source: 'frankfurter' };
    }
  } catch {
    // Preserve previous rate
  }

  return null;
}

async function fetchFalModelPrices(
  falApiKey: string,
  models: string[],
  fetchImpl: typeof fetch,
): Promise<Record<string, FalModelPrice>> {
  const uniqueModels = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  if (!falApiKey.trim() || uniqueModels.length === 0) {
    return {};
  }

  const params = new URLSearchParams();
  for (const model of uniqueModels) {
    params.append('endpoint_id', model);
  }

  try {
    const res = await fetchImpl(`${FAL_PRICING_URL}?${params.toString()}`, {
      headers: { Authorization: `Key ${falApiKey.trim()}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return {};
    }
    const parsed = falPricingResponseSchema.parse(await res.json());
    const out: Record<string, FalModelPrice> = {};
    for (const item of parsed.prices) {
      out[item.endpoint_id] = {
        unitPrice: item.unit_price,
        unit: item.unit,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function syncDailyPricing(deps: SyncDailyPricingDeps): Promise<PricingSnapshot> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const previous = loadSavedPricingSnapshot(deps.repo) ?? getActivePricingSnapshot();

  const modelsToTrack = [
    ...Object.keys(DEFAULT_FAL_MODEL_PRICES),
    ...(deps.falModelsToTrack ?? []),
  ];

  const [fxResult, falPrices] = await Promise.all([
    fetchUsdToBrl(fetchImpl),
    deps.falApiKey
      ? fetchFalModelPrices(deps.falApiKey, modelsToTrack, fetchImpl)
      : Promise.resolve<Record<string, FalModelPrice>>({}),
  ]);

  const nextSnapshot: PricingSnapshot = {
    usdToBrl: fxResult?.rate ?? previous.usdToBrl,
    fxSource: fxResult?.source ?? previous.fxSource,
    falModels: {
      ...DEFAULT_FAL_MODEL_PRICES,
      ...previous.falModels,
      ...falPrices,
    },
    updatedAt: new Date().toISOString(),
  };

  setActivePricingSnapshot(nextSnapshot);
  deps.repo.setSetting(PRICING_SNAPSHOT_KEY, JSON.stringify(nextSnapshot));
  return nextSnapshot;
}
