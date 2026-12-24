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

function extractHttpStatus(err: Record<string, unknown>): number | null {
  const candidates = [
    err.status,
    err.statusCode,
    err.code,
    (err.response as Record<string, unknown> | undefined)?.status,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
    if (typeof candidate === 'string' && /^\d{3}$/.test(candidate.trim())) {
      return Number(candidate.trim());
    }
  }
  return null;
}

function collectErrorReasons(err: Record<string, unknown>): string[] {
  const reasons: string[] = [];
  const topErrors = Array.isArray(err.errors) ? err.errors : [];
  for (const item of topErrors) {
    if (item && typeof item === 'object' && typeof (item as { reason?: unknown }).reason === 'string') {
      reasons.push((item as { reason: string }).reason);
    }
  }
  const respError = (
    (err.response as { data?: { error?: { errors?: unknown[]; details?: unknown[] } } } | undefined)
      ?.data?.error
  );
  for (const list of [respError?.errors, respError?.details]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === 'object' && typeof (item as { reason?: unknown }).reason === 'string') {
        reasons.push((item as { reason: string }).reason);
      }
    }
  }
  return reasons;
}

function isInsufficientPermissionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const rec = err as Record<string, unknown>;
  const statusCode = extractHttpStatus(rec);
  const msg = String(rec.message ?? '').toLowerCase();
  const reasons = collectErrorReasons(rec).map((r) => r.toLowerCase());

  if (
    reasons.some(
      (r) =>
        r.includes('insufficientpermissions') ||
        r.includes('access_token_scope_insufficient') ||
        r.includes('insufficient_scope'),
    )
  ) {
    return true;
  }
  if (
    statusCode === 403 &&
    (msg.includes('insufficient') || msg.includes('permission') || msg.includes('scope'))
  ) {
    return true;
  }
  return (
    msg.includes('insufficient authentication scopes') ||
    msg.includes('insufficient permission')
  );
}

export interface SyncYouTubeStatsDeps {
  repo: Pick<
    CasuloRepository,
    'listPublishedVideos' | 'upsertYouTubeVideoStats' | 'getSetting' | 'setSetting'
  >;
  youtube: Pick<YouTubePublisher, 'isConfigured' | 'getVideoStatistics'>;
}

const inFlightByRepo = new WeakMap<object, Promise<YouTubeStatsSyncStatus>>();

async function executeSyncYouTubeStats(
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
      needsReauth: previous.needsReauth,
      error: previous.needsReauth ? previous.error : null,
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

export function syncYouTubeStats(
  deps: SyncYouTubeStatsDeps,
): Promise<YouTubeStatsSyncStatus> {
  const existing = inFlightByRepo.get(deps.repo);
  if (existing) {
    return existing;
  }
  const promise = executeSyncYouTubeStats(deps).finally(() => {
    if (inFlightByRepo.get(deps.repo) === promise) {
      inFlightByRepo.delete(deps.repo);
    }
  });
  inFlightByRepo.set(deps.repo, promise);
  return promise;
}
