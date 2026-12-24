import { afterEach, describe, expect, it, vi } from 'vitest';
import { CasuloRepository } from '../../src/db/repository.js';
import { openDatabase } from '../../src/db/schema.js';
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
});
