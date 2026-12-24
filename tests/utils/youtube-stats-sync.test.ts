import { afterEach, describe, expect, it, vi } from 'vitest';
import { CasuloRepository } from '../../src/db/repository.js';
import { openDatabase } from '../../src/db/schema.js';
import { PipelineScheduler, YOUTUBE_STATS_SYNC_CRON } from '../../src/orchestrator/scheduler.js';
import { YouTubePublisher } from '../../src/providers/youtube.js';
import {
  getYouTubeStatsSyncStatus,
  syncYouTubeStats,
} from '../../src/utils/youtube-stats-sync.js';

describe('YouTube statistics sync & dashboard audience metrics', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('batches > 50 video IDs into chunks of 50 in YouTubePublisher.getVideoStatistics', async () => {
    const listMock = vi.fn(async (params: { id: string[] }) => ({
      data: {
        items: params.id.slice(0, params.id.length - 1).map((id, idx) => ({
          id,
          statistics: {
            viewCount: String((idx + 1) * 100),
            likeCount: String(idx + 5),
            commentCount: '2',
          },
        })),
      },
    }));

    const yt = new YouTubePublisher({
      videos: { insert: vi.fn(), list: listMock },
    } as never);

    expect(yt.isConfigured()).toBe(true);

    const ids = Array.from({ length: 65 }, (_, i) => `vid_${i + 1}`);
    const stats = await yt.getVideoStatistics(ids);

    expect(listMock).toHaveBeenCalledTimes(2);
    expect(listMock.mock.calls[0][0].id).toHaveLength(50);
    expect(listMock.mock.calls[1][0].id).toHaveLength(15);
    // 49 from first batch + 14 from second batch (simulating 1 deleted video per batch)
    expect(stats).toHaveLength(63);
    expect(stats[0]).toEqual({
      videoId: 'vid_1',
      viewCount: 100,
      likeCount: 5,
      commentCount: 2,
    });
  });

  it('syncs stats into SQLite and aggregates audience metrics in getDashboardMetrics', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    repo.createRun({
      id: 'r1',
      slotKey: 's1',
      status: 'PUBLISHED',
      category: 'ciencia',
      topic: 'Tema 1',
      estimatedCostUsd: 0.5,
    });
    repo.recordPublished({
      runId: 'r1',
      category: 'ciencia',
      topic: 'Tema 1',
      hookFormula: 'E se...',
      youtubeVideoId: 'yt_1',
      youtubeUrl: 'https://youtube.com/shorts/yt_1',
      title: 'Tema 1',
      publishedAt: '2026-12-24T10:00:00.000Z',
    });

    repo.createRun({
      id: 'r2',
      slotKey: 's2',
      status: 'PUBLISHED',
      category: 'financas',
      topic: 'Tema 2',
      estimatedCostUsd: 0.5,
    });
    repo.recordPublished({
      runId: 'r2',
      category: 'financas',
      topic: 'Tema 2',
      hookFormula: 'Imagine...',
      youtubeVideoId: 'yt_2',
      youtubeUrl: 'https://youtube.com/shorts/yt_2',
      title: 'Tema 2',
      publishedAt: '2026-12-24T11:00:00.000Z',
    });

    const youtube = {
      isConfigured: () => true,
      getVideoStatistics: vi.fn().mockResolvedValue([
        { videoId: 'yt_1', viewCount: 1500, likeCount: 120, commentCount: 30 },
        { videoId: 'yt_2', viewCount: 500, likeCount: 40, commentCount: 10 },
      ]),
    };

    const status = await syncYouTubeStats({ repo, youtube });
    expect(status.needsReauth).toBe(false);
    expect(status.error).toBeNull();
    expect(status.syncedCount).toBe(2);
    expect(status.syncedAt).toBeTruthy();

    const persistedStatus = getYouTubeStatsSyncStatus(repo);
    expect(persistedStatus.syncedCount).toBe(2);

    const metrics = repo.getDashboardMetrics({ days: 'all' });
    expect(metrics.summary.totalViews).toBe(2000);
    expect(metrics.summary.avgViewsPerPublished).toBe(1000);
    expect(metrics.summary.totalLikes).toBe(160);
    expect(metrics.summary.totalComments).toBe(40);
    // (160 + 40) / 2000 = 10%
    expect(metrics.summary.engagementRatePct).toBeCloseTo(10, 4);
    // ($1.00 / 2000) * 1000 = $0.50 per 1k views
    expect(metrics.summary.costPer1kViewsUsd).toBeCloseTo(0.5, 6);

    const cienciaCat = metrics.byCategory.find((c) => c.category === 'ciencia')!;
    expect(cienciaCat.views).toBe(1500);
    expect(cienciaCat.likes).toBe(120);

    const v1 = metrics.videos.find((v) => v.id === 'r1')!;
    expect(v1.viewCount).toBe(1500);
    expect(v1.likeCount).toBe(120);
    expect(v1.commentCount).toBe(30);
  });

  it('handles 403 Insufficient Permission gracefully with needsReauth=true and unconfigured client without throwing', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    repo.createRun({ id: 'r1', slotKey: 's1', status: 'PUBLISHED', category: 'historia' });
    repo.recordPublished({
      runId: 'r1',
      category: 'historia',
      topic: 'Roma',
      hookFormula: 'E se...',
      youtubeVideoId: 'yt_perm',
      youtubeUrl: 'https://youtube.com/shorts/yt_perm',
      title: 'Roma',
      publishedAt: '2026-12-24T10:00:00.000Z',
    });

    const unconfigured = new YouTubePublisher();
    expect(unconfigured.isConfigured()).toBe(false);
    const skipped = await syncYouTubeStats({ repo, youtube: unconfigured });
    expect(skipped.needsReauth).toBe(false);
    expect(skipped.syncedCount).toBe(0);

    const forbiddenErr = Object.assign(new Error('Request had insufficient authentication scopes.'), {
      code: 403,
    });
    const ytForbidden = {
      isConfigured: () => true,
      getVideoStatistics: vi.fn().mockRejectedValue(forbiddenErr),
    };

    const reauthStatus = await syncYouTubeStats({ repo, youtube: ytForbidden });
    expect(reauthStatus.needsReauth).toBe(true);
    expect(reauthStatus.error).toMatch(/auth:youtube/i);
    expect(getYouTubeStatsSyncStatus(repo).needsReauth).toBe(true);

    // Zero views => null ratios, no NaN/Infinity
    const metrics = repo.getDashboardMetrics({ days: 'all' });
    expect(metrics.summary.totalViews).toBe(0);
    expect(metrics.summary.engagementRatePct).toBeNull();
    expect(metrics.summary.costPer1kViewsUsd).toBeNull();
  });

  it('preserves existing rows on deleted videos, upserts updates/inserts, and detects GaxiosError 403 scopes', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    for (const [runId, vid] of [
      ['r_del', 'yt_deleted'],
      ['r_upd', 'yt_updated'],
      ['r_new', 'yt_new'],
    ] as const) {
      repo.createRun({ id: runId, slotKey: `s_${runId}`, status: 'PUBLISHED', category: 'ciencia' });
      repo.recordPublished({
        runId,
        category: 'ciencia',
        topic: runId,
        hookFormula: 'E se...',
        youtubeVideoId: vid,
        youtubeUrl: `https://youtube.com/shorts/${vid}`,
        title: runId,
        publishedAt: '2026-12-24T10:00:00.000Z',
      });
    }

    // First sync returns yt_deleted and yt_updated
    await syncYouTubeStats({
      repo,
      youtube: {
        isConfigured: () => true,
        getVideoStatistics: vi.fn().mockResolvedValue([
          { videoId: 'yt_deleted', viewCount: 200, likeCount: 10, commentCount: 1 },
          { videoId: 'yt_updated', viewCount: 300, likeCount: 20, commentCount: 2 },
        ]),
      },
    });

    // Second sync omits yt_deleted, updates yt_updated, inserts yt_new
    await syncYouTubeStats({
      repo,
      youtube: {
        isConfigured: () => true,
        getVideoStatistics: vi.fn().mockResolvedValue([
          { videoId: 'yt_updated', viewCount: 450, likeCount: 35, commentCount: 5 },
          { videoId: 'yt_new', viewCount: 100, likeCount: 8, commentCount: 0 },
        ]),
      },
    });

    const metrics = repo.getDashboardMetrics({ days: 'all' });
    expect(metrics.videos.find((v) => v.id === 'r_del')?.viewCount).toBe(200);
    expect(metrics.videos.find((v) => v.id === 'r_upd')?.viewCount).toBe(450);
    expect(metrics.videos.find((v) => v.id === 'r_new')?.viewCount).toBe(100);
    expect(metrics.summary.totalViews).toBe(750);

    // GaxiosError shape: non-numeric string code + response.status=403 + structured reason
    const gaxiosErr = Object.assign(new Error('Request failed with status code 403'), {
      code: 'ERR_BAD_REQUEST',
      response: {
        status: 403,
        data: {
          error: {
            details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
          },
        },
      },
    });
    const reauth = await syncYouTubeStats({
      repo,
      youtube: {
        isConfigured: () => true,
        getVideoStatistics: vi.fn().mockRejectedValue(gaxiosErr),
      },
    });
    expect(reauth.needsReauth).toBe(true);
  });

  it('coalesces concurrent syncYouTubeStats calls, sanitizes non-finite counts, preserves state on errors, and translates 403 in provider', async () => {
    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const repo = new CasuloRepository(db);

    // Unconfigured provider throws on getVideoStatistics; empty IDs return []
    await expect(new YouTubePublisher().getVideoStatistics(['a'])).rejects.toThrow(/credentials/i);
    const listMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          items: [
            {
              id: 'vid_clean',
              statistics: { viewCount: 'Infinity', likeCount: '-5', commentCount: '12' },
            },
          ],
        },
      })
      .mockRejectedValueOnce(Object.assign(new Error('Insufficient Permission'), { code: 403 }));
    const provider = new YouTubePublisher({ videos: { insert: vi.fn(), list: listMock } } as never);
    expect(await provider.getVideoStatistics(['  ', ''])).toEqual([]);
    const sanitized = await provider.getVideoStatistics(['vid_clean', 'vid_clean']);
    expect(sanitized).toEqual([
      { videoId: 'vid_clean', viewCount: 0, likeCount: 0, commentCount: 12 },
    ]);
    await expect(provider.getVideoStatistics(['vid_403'])).rejects.toThrow(/auth:youtube/i);

    // Empty published_history preserves existing needsReauth flag
    repo.setSetting(
      'youtube_stats_sync',
      JSON.stringify({ syncedAt: null, syncedCount: 0, needsReauth: true, error: 'reauth' }),
    );
    const emptyRes = await syncYouTubeStats({
      repo,
      youtube: { isConfigured: () => true, getVideoStatistics: vi.fn() },
    });
    expect(emptyRes.needsReauth).toBe(true);

    // Seed published video and test in-flight coalescing
    repo.createRun({ id: 'r_coal', slotKey: 's1', status: 'PUBLISHED', category: 'tecnologia' });
    repo.recordPublished({
      runId: 'r_coal',
      category: 'tecnologia',
      topic: 'Coalesce',
      hookFormula: 'E se...',
      youtubeVideoId: 'yt_coal',
      youtubeUrl: 'https://youtube.com/shorts/yt_coal',
      title: 'Coalesce',
      publishedAt: '2026-12-24T10:00:00.000Z',
    });

    let resolveStats!: (val: Array<{ videoId: string; viewCount: number; likeCount: number; commentCount: number }>) => void;
    const statsMock = vi.fn(
      () =>
        new Promise<Array<{ videoId: string; viewCount: number; likeCount: number; commentCount: number }>>(
          (resolve) => {
            resolveStats = resolve;
          },
        ),
    );
    const ytSlow = { isConfigured: () => true, getVideoStatistics: statsMock };

    const p1 = syncYouTubeStats({ repo, youtube: ytSlow });
    const p2 = syncYouTubeStats({ repo, youtube: ytSlow });
    expect(statsMock).toHaveBeenCalledTimes(1);
    resolveStats([{ videoId: 'yt_coal', viewCount: 99, likeCount: 5, commentCount: 1 }]);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.syncedCount).toBe(1);
    expect(r2.syncedCount).toBe(1);

    // Non-403 failure preserves previous syncedAt & syncedCount
    const prevSyncedAt = r1.syncedAt;
    const transientRes = await syncYouTubeStats({
      repo,
      youtube: {
        isConfigured: () => true,
        getVideoStatistics: vi.fn().mockRejectedValue(new Error('503 backend down')),
      },
    });
    expect(transientRes.needsReauth).toBe(false);
    expect(transientRes.syncedAt).toBe(prevSyncedAt);
    expect(transientRes.syncedCount).toBe(1);
    expect(transientRes.error).toContain('503 backend down');

    // Scheduler invokes syncYouTubeStats via runYouTubeStatsSync and exports 6h cron
    expect(YOUTUBE_STATS_SYNC_CRON).toBe('0 */6 * * *');
    const syncSpy = vi.fn().mockResolvedValue(undefined);
    const scheduler = new PipelineScheduler({
      orchestrator: { startScheduledRun: vi.fn() },
      repo,
      store: {} as never,
      config: { cronSchedules: ['0 9 * * *'], timezone: 'America/Sao_Paulo', retentionDays: 7 },
      syncYouTubeStats: syncSpy,
    });
    await scheduler.runYouTubeStatsSync();
    expect(syncSpy).toHaveBeenCalledTimes(1);
  });
});
