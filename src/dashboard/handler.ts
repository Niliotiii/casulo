import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '../config.js';
import type { CasuloRepository } from '../db/repository.js';
import type { PipelineScheduler } from '../orchestrator/scheduler.js';
import {
  CATEGORIES,
  type Category,
  type DashboardFilter,
  type DashboardStatusFilter,
  type RunStatus,
  type YouTubeStatsSyncStatus,
} from '../types.js';
import { estimateFalVideoCostUsd, getActivePricingSnapshot } from '../utils/cost.js';
import { getYouTubeStatsSyncStatus } from '../utils/youtube-stats-sync.js';
import { renderDashboardHtml } from './view.js';

const CATEGORY_SET = new Set<string>(CATEGORIES);
const VALID_STATUS_FILTERS = new Set<string>([
  'PUBLISHED_ALL',
  'IN_PROGRESS',
  'PENDING',
  'RESEARCHING',
  'SCRIPTING',
  'PRODUCING',
  'AWAITING_APPROVAL',
  'REVISING',
  'APPROVED',
  'PUBLISHING',
  'PUBLISHED',
  'UPLOADED_PRIVATE',
  'DISCARDED',
  'FAILED',
]);

export interface DashboardHandlerDeps {
  repo: Pick<CasuloRepository, 'getDashboardMetrics' | 'getSetting'>;
  config: Pick<AppConfig, 'cronSchedules' | 'timezone' | 'falVideoModel'> &
    Partial<Pick<AppConfig, 'falVideoResolution' | 'falVideoDurationSec' | 'maxHybridAiScenes'>>;
  scheduler: Pick<PipelineScheduler, 'isPaused'>;
  syncYouTubeStats?: () => Promise<YouTubeStatsSyncStatus>;
}

function parseDashboardFilter(searchParams: URLSearchParams): DashboardFilter {
  const filter: DashboardFilter = {};

  const rawDays = searchParams.get('days')?.trim().toLowerCase();
  if (rawDays && rawDays !== 'all') {
    const parsed = Number(rawDays);
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= 3650) {
      filter.days = parsed;
    }
  } else {
    filter.days = 'all';
  }

  const rawCategory = searchParams.get('category')?.trim().toLowerCase();
  if (rawCategory && CATEGORY_SET.has(rawCategory)) {
    filter.category = rawCategory as Category;
  }

  const rawStatus = searchParams.get('status')?.trim().toUpperCase();
  if (rawStatus && VALID_STATUS_FILTERS.has(rawStatus)) {
    filter.status = rawStatus as DashboardStatusFilter | RunStatus;
  }

  return filter;
}

export function createDashboardHandler(
  deps: DashboardHandlerDeps,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const cachedHtml = renderDashboardHtml();

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/api/dashboard/sync-youtube') {
      if (method !== 'POST') {
        res.statusCode = 405;
        res.setHeader('Allow', 'POST');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }
      if (!deps.syncYouTubeStats) {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: 'YouTube stats sync is not configured' }));
        return;
      }
      const status = await deps.syncYouTubeStats();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(status));
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET, HEAD');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    if (pathname === '/') {
      res.statusCode = 302;
      res.setHeader('Location', '/dashboard');
      res.end();
      return;
    }

    if (pathname === '/dashboard' || pathname === '/dashboard/') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(method === 'HEAD' ? undefined : cachedHtml);
      return;
    }

    if (pathname === '/api/dashboard' || pathname === '/api/dashboard/') {
      const filter = parseDashboardFilter(url.searchParams);
      const metrics = deps.repo.getDashboardMetrics({
        ...filter,
        timezone: deps.config.timezone,
      });
      const snap = getActivePricingSnapshot();
      const activeFalClip5sUsd = estimateFalVideoCostUsd(
        deps.config.falVideoModel,
        5,
        deps.config.falVideoResolution,
      );
      const activeFalDurationSec = deps.config.falVideoDurationSec ?? 5;
      const activeFalClipUsd = estimateFalVideoCostUsd(
        deps.config.falVideoModel,
        activeFalDurationSec,
        deps.config.falVideoResolution,
      );

      const payload = {
        generatedAt: new Date().toISOString(),
        filter: {
          days: filter.days ?? 'all',
          category: filter.category ?? null,
          status: filter.status ?? null,
        },
        pricing: {
          usdToBrl: snap.usdToBrl,
          fxSource: snap.fxSource,
          updatedAt: snap.updatedAt,
          activeFalModel: deps.config.falVideoModel,
          activeFalResolution: deps.config.falVideoResolution ?? null,
          activeFalDurationSec,
          activeFalClipUsd,
          activeFalClip5sUsd,
          maxHybridAiScenes: deps.config.maxHybridAiScenes ?? null,
        },
        scheduler: {
          paused: deps.scheduler.isPaused(),
          cronSchedules: deps.config.cronSchedules,
          timezone: deps.config.timezone,
        },
        youtubeSync: getYouTubeStatsSyncStatus(deps.repo),
        ...metrics,
      };

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(method === 'HEAD' ? undefined : JSON.stringify(payload));
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Not Found' }));
  };
}
