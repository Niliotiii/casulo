import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backfillHistoricalCostEvents } from '../../src/db/cost-backfill.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { openDatabase } from '../../src/db/schema.js';
import { ArtifactStore } from '../../src/storage/artifacts.js';

describe('cost_events, dashboard analytics, and historical backfill', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('records granular cost events and atomically increments runs.estimated_cost_usd', () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    repo.createRun({
      id: 'run_atomic',
      slotKey: '2026-12-24#1',
      status: 'PRODUCING',
      category: 'ciencia',
    });

    const e1 = repo.recordCostEvent({
      runId: 'run_atomic',
      stage: 'pesquisa',
      tool: 'gemini_search',
      model: 'gemini-3.5-flash-lite',
      amountUsd: 0.015,
    });
    const e2 = repo.recordCostEvent({
      runId: 'run_atomic',
      stage: 'imagens',
      tool: 'gemini_image',
      model: 'gemini-2.5-flash-image',
      amountUsd: 0.039,
    });
    const e3 = repo.recordCostEvent({
      runId: 'run_atomic',
      stage: 'animacao_ia',
      tool: 'fal_video',
      model: 'minimax/h3-max/image-to-video',
      amountUsd: 0.25,
    });

    expect(e1.id).toBeGreaterThan(0);
    expect(e2.isEstimatedBackfill).toBe(false);
    expect(e3.amountUsd).toBe(0.25);

    const run = repo.getRun('run_atomic')!;
    expect(run.estimatedCostUsd).toBeCloseTo(0.304, 6);

    const events = repo.listCostEventsForRun('run_atomic');
    expect(events).toHaveLength(3);
    expect(events.map((e) => e.stage)).toEqual(['pesquisa', 'imagens', 'animacao_ia']);
  });

  it('returns safe zeroes and nulls on an empty database without NaN or Infinity', () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    const metrics = repo.getDashboardMetrics({ nowIso: '2026-12-24T12:00:00.000Z' });

    expect(metrics.summary).toEqual({
      totalRuns: 0,
      published: 0,
      uploadedPrivate: 0,
      discarded: 0,
      withRevisions: 0,
      totalRevisions: 0,
      pendingApproval: 0,
      failed: 0,
      inProgress: 0,
      approvalRatePct: null,
      failureRatePct: null,
      totalCostUsd: 0,
      avgCostPerRunUsd: 0,
      effectiveCostPerPublishedUsd: null,
      wastedCostUsd: 0,
      wastedCostPct: 0,
      totalViews: 0,
      avgViewsPerPublished: null,
      totalLikes: 0,
      totalComments: 0,
      engagementRatePct: null,
      costPer1kViewsUsd: null,
      viewsSyncedAt: null,
    });
    expect(metrics.byStage).toEqual([]);
    expect(metrics.byTool).toEqual([]);
    expect(metrics.byCategory).toHaveLength(4);
    expect(metrics.dailySeries).toEqual([]);
    expect(metrics.videos).toEqual([]);
  });

  it('computes summary, stage/tool/category/daily breakdowns, and filters accurately', () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);
    const nowIso = '2026-12-24T12:00:00.000Z';

    // Run 1: Published, revised twice, recent (today)
    repo.createRun({
      id: 'run_pub',
      slotKey: '2026-12-24#1',
      status: 'PUBLISHED',
      category: 'ciencia',
      topic: 'E se a gravidade dobrasse?',
      version: 3,
      createdAt: '2026-12-24T09:00:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_pub',
      stage: 'pesquisa',
      tool: 'gemini_search',
      model: 'gemini-3.5-flash-lite',
      amountUsd: 0.015,
      createdAt: '2026-12-24T09:01:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_pub',
      stage: 'imagens',
      tool: 'gemini_image',
      model: 'gemini-2.5-flash-image',
      amountUsd: 0.039,
      createdAt: '2026-12-24T09:02:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_pub',
      stage: 'animacao_ia',
      tool: 'fal_video',
      model: 'minimax/h3-max/image-to-video',
      amountUsd: 0.25,
      createdAt: '2026-12-24T09:03:00.000Z',
    });
    repo.addRevision({
      runId: 'run_pub',
      version: 2,
      feedbackText: 'Ajusta cena 1',
      revisionPlan: { target: 'scenes_only', sceneIndices: [1] },
    });
    repo.addRevision({
      runId: 'run_pub',
      version: 3,
      feedbackText: 'Troca música',
      revisionPlan: { target: 'render_only', changeMusicTrack: true },
    });
    repo.recordPublished({
      runId: 'run_pub',
      category: 'ciencia',
      topic: 'E se a gravidade dobrasse?',
      hookFormula: 'E se...',
      youtubeVideoId: 'yt123',
      youtubeUrl: 'https://www.youtube.com/shorts/yt123',
      title: 'E se a gravidade dobrasse?',
      publishedAt: '2026-12-24T09:10:00.000Z',
    });

    // Run 2: Discarded, 3 days ago
    repo.createRun({
      id: 'run_disc',
      slotKey: '2026-12-21#1',
      status: 'DISCARDED',
      category: 'financas',
      topic: 'E se o ouro sumisse?',
      version: 1,
      createdAt: '2026-12-21T10:00:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_disc',
      stage: 'imagens',
      tool: 'gemini_image',
      model: 'gemini-2.5-flash-image',
      amountUsd: 0.078,
      createdAt: '2026-12-21T10:01:00.000Z',
    });

    // Run 3: Failed, 20 days ago (excluded when days=7)
    repo.createRun({
      id: 'run_old_fail',
      slotKey: '2026-12-04#1',
      status: 'FAILED',
      category: 'historia',
      topic: 'E se Roma não tivesse caído?',
      version: 1,
      lastError: 'Timeout <script>alert(1)</script>',
      createdAt: '2026-12-04T10:00:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_old_fail',
      stage: 'pesquisa',
      tool: 'gemini_search',
      model: 'gemini-3.5-flash-lite',
      amountUsd: 0.015,
      createdAt: '2026-12-04T10:01:00.000Z',
    });

    // All-time metrics
    const all = repo.getDashboardMetrics({ days: 'all', nowIso });
    expect(all.summary.totalRuns).toBe(3);
    expect(all.summary.published).toBe(1);
    expect(all.summary.discarded).toBe(1);
    expect(all.summary.failed).toBe(1);
    expect(all.summary.withRevisions).toBe(1);
    expect(all.summary.totalRevisions).toBe(2);
    expect(all.summary.approvalRatePct).toBeCloseTo(50, 4);
    expect(all.summary.failureRatePct).toBeCloseTo(33.3333, 2);
    expect(all.summary.totalCostUsd).toBeCloseTo(0.397, 6);
    expect(all.summary.wastedCostUsd).toBeCloseTo(0.093, 6);
    expect(all.summary.effectiveCostPerPublishedUsd).toBeCloseTo(0.397, 6);

    // Stage breakdown sorted desc by cost
    expect(all.byStage.map((s) => s.stage)).toEqual(['animacao_ia', 'imagens', 'pesquisa']);
    expect(all.byStage[0].costUsd).toBeCloseTo(0.25, 6);
    expect(all.byStage[1].costUsd).toBeCloseTo(0.117, 6);
    expect(all.byStage[1].calls).toBe(2);

    // Tool breakdown sorted desc by cost
    expect(all.byTool[0]).toMatchObject({
      tool: 'fal_video',
      model: 'minimax/h3-max/image-to-video',
      calls: 1,
    });
    expect(all.byTool[0].costUsd).toBeCloseTo(0.25, 6);

    // Per-video breakdown includes YouTube URL and revision count
    const pubVideo = all.videos.find((v) => v.id === 'run_pub')!;
    expect(pubVideo.revisionCount).toBe(2);
    expect(pubVideo.youtubeUrl).toBe('https://www.youtube.com/shorts/yt123');
    expect(pubVideo.breakdown).toHaveLength(3);

    // Filtered: last 7 days excludes run_old_fail
    const last7 = repo.getDashboardMetrics({ days: 7, nowIso });
    expect(last7.summary.totalRuns).toBe(2);
    expect(last7.summary.failed).toBe(0);
    expect(last7.summary.totalCostUsd).toBeCloseTo(0.382, 6);

    // Filtered by category
    const cienciaOnly = repo.getDashboardMetrics({ days: 'all', category: 'ciencia', nowIso });
    expect(cienciaOnly.summary.totalRuns).toBe(1);
    expect(cienciaOnly.videos.map((v) => v.id)).toEqual(['run_pub']);

    // Filtered by status
    const discardedOnly = repo.getDashboardMetrics({ days: 'all', status: 'DISCARDED', nowIso });
    expect(discardedOnly.summary.totalRuns).toBe(1);
    expect(discardedOnly.videos.map((v) => v.id)).toEqual(['run_disc']);
  });

  it('backfills legacy runs idempotently from disk artifacts and reconciles exact totals', async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'casulo-backfill-'));
    const db = openDatabase(':memory:');
    cleanups.push(async () => {
      db.close();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    });

    const repo = new CasuloRepository(db);
    const store = new ArtifactStore(tmpDir);

    // Legacy run 1: older $0.15/clip fal pricing (total $0.5610 = 0.015 + 0.002 + 0.010 + 6*0.039 (0.234) + 2*0.15 (0.300))
    repo.createRun({
      id: 'run_legacy_hybrid',
      slotKey: '2026-12-23#1',
      status: 'AWAITING_APPROVAL',
      category: 'financas',
      estimatedCostUsd: 0.561,
    });
    await store.ensureRunDir('run_legacy_hybrid');
    await store.writeJson('run_legacy_hybrid', 'research.json', { topic: 'T', facts: [], summary: 'S' });
    await store.writeJson('run_legacy_hybrid', 'script.json', { narrationText: 'N', scenes: [] });
    await store.writeJson('run_legacy_hybrid', 'captions.json', {
      audioPath: 'narration.wav',
      durationSec: 30,
      words: [],
      source: 'groq',
    });
    await fs.promises.writeFile(path.join(store.getRunDir('run_legacy_hybrid'), 'narration.wav'), 'wav');
    for (let i = 1; i <= 6; i++) {
      await fs.promises.writeFile(store.getScenePath('run_legacy_hybrid', i, 'png'), 'png');
    }
    await fs.promises.writeFile(store.getScenePath('run_legacy_hybrid', 1, 'mp4'), 'mp4');
    await fs.promises.writeFile(store.getScenePath('run_legacy_hybrid', 5, 'mp4'), 'mp4');

    // Legacy run 2: disk artifacts already cleaned up by retention, total $0.25
    repo.createRun({
      id: 'run_legacy_cleaned',
      slotKey: '2026-12-10#1',
      status: 'PUBLISHED',
      category: 'historia',
      estimatedCostUsd: 0.25,
    });

    // Legacy run 3: failed at $0 (should not create events)
    repo.createRun({
      id: 'run_zero',
      slotKey: '2026-12-23#2',
      status: 'FAILED',
      category: 'tecnologia',
      estimatedCostUsd: 0,
    });

    const first = await backfillHistoricalCostEvents(repo, store, {
      llmModel: 'gemini-3.5-flash-lite',
      imageModel: 'gemini-2.5-flash-image',
      ttsModel: 'gemini-2.5-flash-preview-tts',
      videoModel: 'minimax/h3-max/image-to-video',
    });
    expect(first.runsBackfilled).toBe(2);
    expect(first.eventsInserted).toBeGreaterThan(0);

    // Must not modify runs.estimated_cost_usd
    expect(repo.getRun('run_legacy_hybrid')!.estimatedCostUsd).toBeCloseTo(0.561, 6);
    expect(repo.getRun('run_legacy_cleaned')!.estimatedCostUsd).toBeCloseTo(0.25, 6);

    // Reconstructed event sums must match runs.estimated_cost_usd exactly
    const hybridEvents = repo.listCostEventsForRun('run_legacy_hybrid');
    const hybridSum = hybridEvents.reduce((acc, e) => acc + e.amountUsd, 0);
    expect(hybridSum).toBeCloseTo(0.561, 6);
    expect(hybridEvents.every((e) => e.isEstimatedBackfill)).toBe(true);
    expect(hybridEvents.filter((e) => e.stage === 'animacao_ia')).toHaveLength(2);
    expect(hybridEvents.filter((e) => e.stage === 'imagens')).toHaveLength(6);
    expect(hybridEvents.some((e) => e.tool === 'groq_whisper')).toBe(true);

    // Cleaned run falls back cleanly to legado
    const cleanedEvents = repo.listCostEventsForRun('run_legacy_cleaned');
    expect(cleanedEvents).toHaveLength(1);
    expect(cleanedEvents[0].stage).toBe('legado');
    expect(cleanedEvents[0].amountUsd).toBeCloseTo(0.25, 6);

    // Second call must be a complete no-op (idempotent)
    const second = await backfillHistoricalCostEvents(repo, store);
    expect(second).toEqual({ runsBackfilled: 0, eventsInserted: 0 });
    expect(repo.listCostEventsForRun('run_legacy_hybrid')).toHaveLength(hybridEvents.length);
  });

  it('reconciles tiny backfill residuals in (1e-6, 1e-4] and buckets dailySeries in configured timezone', async () => {
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'casulo-backfill-tz-'));
    const db = openDatabase(':memory:');
    cleanups.push(async () => {
      db.close();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    });

    const repo = new CasuloRepository(db);
    const store = new ArtifactStore(tmpDir);

    // Created at 22:30 BRT on 2026-12-24 (= 01:30 UTC on 2026-12-25)
    // Total $0.02705 = $0.015 (search) + $0.002 (script) + $0.010 (tts) + $0.00005 residual
    repo.createRun({
      id: 'run_tiny_res',
      slotKey: '2026-12-24#3',
      status: 'FAILED',
      category: 'historia',
      estimatedCostUsd: 0.02705,
      createdAt: '2026-12-25T01:30:00.000Z',
    });
    await store.ensureRunDir('run_tiny_res');
    await store.writeJson('run_tiny_res', 'research.json', { topic: 'T', facts: [], summary: 'S' });
    await store.writeJson('run_tiny_res', 'script.json', { narrationText: 'N', scenes: [] });
    await fs.promises.writeFile(path.join(store.getRunDir('run_tiny_res'), 'narration.wav'), 'wav');

    await backfillHistoricalCostEvents(repo, store);
    const events = repo.listCostEventsForRun('run_tiny_res');
    const sum = events.reduce((acc, e) => acc + e.amountUsd, 0);
    expect(sum).toBeCloseTo(0.02705, 6);

    const metricsBrt = repo.getDashboardMetrics({
      days: 'all',
      timezone: 'America/Sao_Paulo',
      nowIso: '2026-12-25T12:00:00.000Z',
    });
    expect(metricsBrt.dailySeries).toHaveLength(1);
    expect(metricsBrt.dailySeries[0].date).toBe('2026-12-24');
  });

  it('keeps narracao avgCostUsd accurate when $0 groq_whisper events exist and keeps runs.updated_at current on backdated events', () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    repo.createRun({
      id: 'run_narr_avg',
      slotKey: 's1',
      status: 'PUBLISHED',
      category: 'ciencia',
      createdAt: '2026-12-24T10:00:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_narr_avg',
      stage: 'narracao',
      tool: 'gemini_tts',
      model: 'gemini-2.5-flash-preview-tts',
      amountUsd: 0.01,
      createdAt: '2020-01-01T00:00:00.000Z',
    });
    repo.recordCostEvent({
      runId: 'run_narr_avg',
      stage: 'narracao',
      tool: 'groq_whisper',
      model: 'whisper-large-v3-turbo',
      amountUsd: 0,
      createdAt: '2020-01-01T00:00:01.000Z',
    });

    const run = repo.getRun('run_narr_avg')!;
    expect(Date.parse(run.updatedAt)).toBeGreaterThan(Date.parse('2025-01-01T00:00:00.000Z'));

    const metrics = repo.getDashboardMetrics({ days: 'all' });
    const narrStage = metrics.byStage.find((s) => s.stage === 'narracao')!;
    expect(narrStage.calls).toBe(2);
    expect(narrStage.avgCostUsd).toBeCloseTo(0.01, 6);
  });
});
