import type { CasuloRepository } from '../db/repository.js';
import type { YouTubePublisher } from '../providers/youtube.js';
import type { YouTubeStatsSyncStatus } from '../types.js';

export const YOUTUBE_STATS_SYNC_SETTING_KEY = 'youtube_stats_sync';

const DEFAULT_SYNC_STATUS: YouTubeStatsSyncStatus = {
  syncedAt: null,
  syncedCount: 0,
  needsReauth: false,
  error: null,
};

export function getYouTubeStatsSyncStatus(
  repo: Pick<CasuloRepository, 'getSetting'>,
): YouTubeStatsSyncStatus {
  const raw = repo.getSetting(YOUTUBE_STATS_SYNC_SETTING_KEY);
  if (!raw || !raw.trim()) {
    return { ...DEFAULT_SYNC_STATUS };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<YouTubeStatsSyncStatus>;
    return {
      syncedAt: typeof parsed.syncedAt === 'string' ? parsed.syncedAt : null,
      syncedCount: Number.isFinite(parsed.syncedCount) ? Number(parsed.syncedCount) : 0,
      needsReauth: Boolean(parsed.needsReauth),
      error: typeof parsed.error === 'string' ? parsed.error : null,
    };
  } catch {
    return { ...DEFAULT_SYNC_STATUS };
  }
}

function saveStatus(
  repo: Pick<CasuloRepository, 'setSetting'>,
  status: YouTubeStatsSyncStatus,
): YouTubeStatsSyncStatus {
  repo.setSetting(YOUTUBE_STATS_SYNC_SETTING_KEY, JSON.stringify(status));
  return status;
}

function isInsufficientPermissionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const rec = err as { code?: unknown; status?: unknown; message?: unknown };
  const statusCode = Number(rec.code ?? rec.status);
  const msg = String(rec.message ?? '').toLowerCase();
  if (statusCode === 403 && (msg.includes('insufficient') || msg.includes('permission') || msg.includes('scope'))) {
    return true;
  }
  return msg.includes('insufficient authentication scopes') || msg.includes('insufficient permission');
}

export interface SyncYouTubeStatsDeps {
  repo: Pick<
    CasuloRepository,
    'listPublishedVideos' | 'upsertYouTubeVideoStats' | 'getSetting' | 'setSetting'
  >;
  youtube: Pick<YouTubePublisher, 'isConfigured' | 'getVideoStatistics'>;
}

export async function syncYouTubeStats(
  deps: SyncYouTubeStatsDeps,
): Promise<YouTubeStatsSyncStatus> {
  const previous = getYouTubeStatsSyncStatus(deps.repo);

  if (!deps.youtube.isConfigured()) {
    return saveStatus(deps.repo, {
      syncedAt: previous.syncedAt,
      syncedCount: previous.syncedCount,
      needsReauth: false,
      error: 'Credenciais OAuth do YouTube não configuradas.',
    });
  }

  const published = deps.repo.listPublishedVideos();
  if (published.length === 0) {
    return saveStatus(deps.repo, {
      syncedAt: new Date().toISOString(),
      syncedCount: 0,
      needsReauth: false,
      error: null,
    });
  }

  const runIdByVideoId = new Map<string, string>();
  for (const record of published) {
    if (record.youtubeVideoId && !runIdByVideoId.has(record.youtubeVideoId)) {
      runIdByVideoId.set(record.youtubeVideoId, record.runId);
    }
  }

  try {
    const stats = await deps.youtube.getVideoStatistics([...runIdByVideoId.keys()]);
    const syncedAt = new Date().toISOString();
    const upsertRows = stats
      .map((item) => {
        const runId = runIdByVideoId.get(item.videoId);
        if (!runId) {
          return null;
        }
        return {
          youtubeVideoId: item.videoId,
          runId,
          viewCount: item.viewCount,
          likeCount: item.likeCount,
          commentCount: item.commentCount,
          syncedAt,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    const syncedCount = deps.repo.upsertYouTubeVideoStats(upsertRows);
    return saveStatus(deps.repo, {
      syncedAt,
      syncedCount,
      needsReauth: false,
      error: null,
    });
  } catch (err) {
    if (isInsufficientPermissionError(err)) {
      return saveStatus(deps.repo, {
        syncedAt: previous.syncedAt,
        syncedCount: previous.syncedCount,
        needsReauth: true,
        error:
          'Permissão de leitura (youtube.readonly) ausente no token atual. Execute "npm run auth:youtube" e atualize YOUTUBE_REFRESH_TOKEN no .env.',
      });
    }

    const message = err instanceof Error ? err.message : String(err);
    return saveStatus(deps.repo, {
      syncedAt: previous.syncedAt,
      syncedCount: previous.syncedCount,
      needsReauth: false,
      error: `Falha ao sincronizar visualizações do YouTube: ${message}`,
    });
  }
}
