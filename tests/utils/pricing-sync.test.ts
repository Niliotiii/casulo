import { afterEach, describe, expect, it, vi } from 'vitest';
import { CasuloRepository } from '../../src/db/repository.js';
import { openDatabase } from '../../src/db/schema.js';
import {
  convertUsdToBrl,
  estimateFalVideoCostUsd,
  estimateImageCostUsd,
  formatBrl,
  formatUsdAndBrl,
  getActivePricingSnapshot,
  resetPricingSnapshot,
  resolveFalBilledDurationSec,
  setActivePricingSnapshot,
} from '../../src/utils/cost.js';
import {
  PRICING_SNAPSHOT_KEY,
  loadSavedPricingSnapshot,
  syncDailyPricing,
} from '../../src/utils/pricing-sync.js';

describe('cost calculations & daily pricing sync', () => {
  afterEach(() => {
    resetPricingSnapshot();
  });

  it('estimates image costs by model tier and fal.ai video costs by unit type', () => {
    expect(estimateImageCostUsd('gemini-2.5-flash-image', 1)).toBe(0.039);
    expect(estimateImageCostUsd('gemini-nano-banana-3', 2)).toBe(0.156);
    expect(estimateImageCostUsd('gemini-3.1-flash-image-preview', 1)).toBe(0.078);

    // Defaults: MiniMax H3 Max = $0.05/s (480P), 768P = $0.08/s, 1080P = $0.16/s
    expect(estimateFalVideoCostUsd('minimax/h3-max/image-to-video', 5)).toBe(0.25);
    expect(estimateFalVideoCostUsd('minimax/h3-max/image-to-video', 5, '480P')).toBe(0.25);
    expect(estimateFalVideoCostUsd('minimax/h3-max/image-to-video', 5, '768P')).toBe(0.4);
    expect(estimateFalVideoCostUsd('minimax/h3-max/image-to-video', 5, '1080P')).toBe(0.8);
    // H3 Max Turbo = $0.025/s (480P), $0.04/s (768P), $0.08/s (1080P)
    expect(estimateFalVideoCostUsd('minimax/h3-max-turbo/image-to-video', 3.5, '480P')).toBe(0.0875);
    expect(estimateFalVideoCostUsd('minimax/h3-max-turbo/image-to-video', 3.5, '768P')).toBe(0.14);
    expect(estimateFalVideoCostUsd('minimax/h3-max-turbo/image-to-video', 3.5, '1080P')).toBe(0.28);
    expect(estimateFalVideoCostUsd('fal-ai/kling-video/v2.1/standard/image-to-video', 5)).toBe(0.28);
    expect(estimateFalVideoCostUsd('fal-ai/ltx-video/image-to-video', 5)).toBe(0.02);
    // Unknown model falls back to COST_TABLE_USD.fal_video_clip ($0.15)
    expect(estimateFalVideoCostUsd('unknown/model', 5)).toBe(0.15);

    expect(resolveFalBilledDurationSec('minimax/h3-max-turbo/image-to-video', 3.5)).toBe(3.5);
    expect(resolveFalBilledDurationSec('fal-ai/kling-video/v2.1/standard/image-to-video', 3.5)).toBe(5);
    expect(resolveFalBilledDurationSec('fal-ai/kling-video/v2.1/standard/image-to-video', 9)).toBe(10);
    expect(resolveFalBilledDurationSec('alibaba/happy-wan/image-to-video', 3.5)).toBe(4);
  });

  it('formats USD and BRL using active exchange rate', () => {
    setActivePricingSnapshot({
      usdToBrl: 6.0,
      fxSource: 'test',
      falModels: {},
      updatedAt: '2026-12-24T12:00:00.000Z',
    });

    expect(convertUsdToBrl(0.5)).toBe(3);
    expect(formatBrl(3.5)).toBe('R$ 3,50');
    expect(formatUsdAndBrl(0.254)).toBe('$0.2540 (R$ 1,52)');
  });

  it('syncs USD/BRL from AwesomeAPI and live prices from fal.ai, persisting to SQLite', async () => {
    const db = openDatabase(':memory:');
    try {
      const repo = new CasuloRepository(db);
      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('economia.awesomeapi.com.br')) {
          return new Response(JSON.stringify({ USDBRL: { ask: '5.8250', bid: '5.8200' } }), {
            status: 200,
          });
        }
        if (url.includes('api.fal.ai/v1/models/pricing')) {
          return new Response(
            JSON.stringify({
              prices: [
                {
                  endpoint_id: 'minimax/h3-max/image-to-video',
                  unit_price: 0.045,
                  unit: 'seconds',
                  currency: 'USD',
                },
                {
                  endpoint_id: 'fal-ai/custom-model/image-to-video',
                  unit_price: 0.12,
                  unit: 'videos',
                  currency: 'USD',
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('not found', { status: 404 });
      });

      const snapshot = await syncDailyPricing({
        repo,
        falApiKey: 'fal-test-key',
        falModelsToTrack: ['fal-ai/custom-model/image-to-video'],
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      expect(snapshot.usdToBrl).toBe(5.825);
      expect(snapshot.fxSource).toBe('awesomeapi');
      expect(snapshot.falModels['minimax/h3-max/image-to-video']).toEqual({
        unitPrice: 0.045,
        unit: 'seconds',
      });
      expect(snapshot.falModels['fal-ai/custom-model/image-to-video']).toEqual({
        unitPrice: 0.12,
        unit: 'videos',
      });

      // Active in-memory estimator uses newly synced pricing
      expect(estimateFalVideoCostUsd('minimax/h3-max/image-to-video', 5)).toBe(0.225);
      expect(estimateFalVideoCostUsd('fal-ai/custom-model/image-to-video', 5)).toBe(0.12);

      // Persisted in SQLite settings and reloadable after restart
      expect(repo.getSetting(PRICING_SNAPSHOT_KEY)).toContain('5.825');
      resetPricingSnapshot();
      expect(getActivePricingSnapshot().fxSource).toBe('default');

      const reloaded = loadSavedPricingSnapshot(repo);
      expect(reloaded?.usdToBrl).toBe(5.825);
      expect(getActivePricingSnapshot().usdToBrl).toBe(5.825);
      expect(estimateFalVideoCostUsd('minimax/h3-max/image-to-video', 5)).toBe(0.225);
    } finally {
      db.close();
    }
  });

  it('falls back to Frankfurter when AwesomeAPI fails and preserves previous snapshot on total outage', async () => {
    const db = openDatabase(':memory:');
    try {
      const repo = new CasuloRepository(db);

      const fallbackFetch = vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('economia.awesomeapi.com.br')) {
          throw new Error('AwesomeAPI down');
        }
        if (url.includes('api.frankfurter.dev')) {
          return new Response(JSON.stringify({ rates: { BRL: 5.71 } }), { status: 200 });
        }
        return new Response('error', { status: 500 });
      });

      const snap1 = await syncDailyPricing({
        repo,
        fetchImpl: fallbackFetch as unknown as typeof fetch,
      });
      expect(snap1.usdToBrl).toBe(5.71);
      expect(snap1.fxSource).toBe('frankfurter');

      // Total outage preserves 5.71 from saved snapshot
      const brokenFetch = vi.fn(async () => {
        throw new Error('Network unreachable');
      });
      const snap2 = await syncDailyPricing({
        repo,
        falApiKey: 'fal-test-key',
        fetchImpl: brokenFetch as unknown as typeof fetch,
      });
      expect(snap2.usdToBrl).toBe(5.71);
      expect(snap2.fxSource).toBe('frankfurter');
    } finally {
      db.close();
    }
  });

  it('summarizes costs across today, 7 days, and total in CasuloRepository', () => {
    const db = openDatabase(':memory:');
    try {
      const repo = new CasuloRepository(db);
      const now = Date.parse('2026-12-24T12:00:00.000Z');
      const hoursAgo = (h: number) => new Date(now - h * 3600_000).toISOString();

      repo.createRun({
        id: 'r_today',
        slotKey: 's1',
        status: 'PUBLISHED',
        category: 'ciencia',
        estimatedCostUsd: 0.75,
        createdAt: hoursAgo(2),
      });
      repo.createRun({
        id: 'r_week',
        slotKey: 's2',
        status: 'UPLOADED_PRIVATE',
        category: 'historia',
        estimatedCostUsd: 0.5,
        createdAt: hoursAgo(72),
      });
      repo.createRun({
        id: 'r_old',
        slotKey: 's3',
        status: 'FAILED',
        category: 'financas',
        estimatedCostUsd: 0.25,
        createdAt: hoursAgo(24 * 10),
      });

      const summary = repo.getCostSummary('2026-12-24T12:00:00.000Z');
      expect(summary).toEqual({
        todayUsd: 0.75,
        last7DaysUsd: 1.25,
        totalUsd: 1.5,
        totalRuns: 3,
        publishedRuns: 2,
      });
    } finally {
      db.close();
    }
  });
});
