import dns from 'node:dns';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadConfig } from './config.js';
import { createDashboardHandler } from './dashboard/handler.js';
import { backfillHistoricalCostEvents } from './db/cost-backfill.js';
import { CasuloRepository } from './db/repository.js';
import { openDatabase } from './db/schema.js';
import { InternalMcpClient } from './mcp/client.js';
import {
  createCasuloMcpServer,
  createMcpHttpHandler,
  type McpToolDeps,
} from './mcp/server.js';
import { PipelineOrchestrator } from './orchestrator/pipeline.js';
import { PipelineScheduler } from './orchestrator/scheduler.js';
import { FalCutoutProvider } from './providers/fal-cutout.js';
import { FalVideoAnimator, type VideoAnimator } from './providers/fal-video.js';
import { ModalVideoAnimator } from './providers/modal-video.js';
import { GeminiProvider } from './providers/gemini.js';
import { GeminiTtsProvider } from './providers/tts.js';
import { YouTubePublisher } from './providers/youtube.js';
import { ArtifactStore } from './storage/artifacts.js';
import {
  createTelegramBot,
  TELEGRAM_BOT_COMMANDS,
  type TelegramController,
} from './telegram/bot.js';
import { loadSavedPricingSnapshot, syncDailyPricing } from './utils/pricing-sync.js';
import { syncYouTubeStats } from './utils/youtube-stats-sync.js';

export interface CreateHttpServerOptions {
  webhookHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  mcpHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  dashboardHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  getHealth?: () => Record<string, unknown>;
}

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, unknown>): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
}

export function createHttpServer(options: CreateHttpServerOptions): http.Server {
  return http.createServer((req, res) => {
    void (async () => {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

      if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        const extra = options.getHealth?.() ?? {};
        const body = JSON.stringify({
          status: 'ok',
          timestamp: new Date().toISOString(),
          ...extra,
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }

      if (pathname === '/telegram/webhook') {
        if (!options.webhookHandler) {
          sendJson(res, 404, { error: 'Telegram webhook endpoint disabled' });
          return;
        }
        await options.webhookHandler(req, res);
        return;
      }

      if (pathname === '/mcp') {
        if (!options.mcpHandler) {
          sendJson(res, 404, { error: 'MCP HTTP endpoint disabled' });
          return;
        }
        if (req.method !== 'POST' && req.method !== 'GET' && req.method !== 'DELETE') {
          res.setHeader('Allow', 'POST, GET, DELETE');
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        await options.mcpHandler(req, res);
        return;
      }

      if (
        options.dashboardHandler &&
        (pathname === '/' ||
          pathname === '/dashboard' ||
          pathname === '/dashboard/' ||
          pathname === '/api/dashboard' ||
          pathname === '/api/dashboard/' ||
          pathname === '/api/dashboard/sync-youtube')
      ) {
        await options.dashboardHandler(req, res);
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    })().catch((err) => {
      console.error('[http] unhandled request error:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      }
    });
  });
}

async function bootstrap(): Promise<void> {
  dns.setDefaultResultOrder('ipv4first');
  dotenv.config();
  const config = loadConfig(process.env);

  if (config.telegramMode === 'webhook' && !config.telegramWebhookSecret) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET is required when TELEGRAM_MODE=webhook');
  }
  if (config.mcpHttpEnabled && !config.mcpHttpToken) {
    throw new Error('MCP_HTTP_TOKEN is required when MCP_HTTP_ENABLED=true');
  }

  const db = openDatabase(path.join(config.dataDir, 'casulo.db'));
  const repo = new CasuloRepository(db);
  loadSavedPricingSnapshot(repo);
  const store = new ArtifactStore(config.dataDir);
  const backfill = await backfillHistoricalCostEvents(repo, store, {
    llmModel: config.defaultLlmModel,
    imageModel: config.defaultImageModel,
    ttsModel: config.defaultTtsModel,
    videoModel: config.falVideoModel,
  });
  if (backfill.runsBackfilled > 0) {
    console.log(
      `[casulo] Backfilled historical cost events: ${backfill.runsBackfilled} runs (${backfill.eventsInserted} events)`,
    );
  }
  const gemini = new GeminiProvider(config.geminiApiKey, {
    defaultLlmModel: config.defaultLlmModel,
    defaultImageModel: config.defaultImageModel,
  });
  const tts = new GeminiTtsProvider(config.geminiApiKey, {
    defaultModel: config.defaultTtsModel,
    defaultVoice: config.defaultTtsVoice,
    defaultTempo: config.ttsTempo,
  });
  const youtube = new YouTubePublisher({
    clientId: config.youtubeClientId,
    clientSecret: config.youtubeClientSecret,
    refreshToken: config.youtubeRefreshToken,
  });
  const hasModalVideo = Boolean(config.modalVideoUrl && config.modalApiToken);
  const useModalVideo =
    config.videoProvider === 'modal' || (config.videoProvider === 'auto' && hasModalVideo);

  let videoAnimator: VideoAnimator | null = null;
  if (useModalVideo && hasModalVideo) {
    videoAnimator = new ModalVideoAnimator({
      baseUrl: config.modalVideoUrl!,
      apiToken: config.modalApiToken!,
      defaultResolution: config.falVideoResolution,
      defaultDurationSec: config.falVideoDurationSec,
      defaultSteps: config.modalVideoSteps,
    });
    console.log(
      `[casulo] Video animator: modal-video (${videoAnimator.defaultModel}, steps=${config.modalVideoSteps}, concurrency=${config.modalVideoConcurrency})`,
    );
  } else if (config.falApiKey) {
    videoAnimator = new FalVideoAnimator(config.falApiKey, {
      defaultModel: config.falVideoModel,
      defaultResolution: config.falVideoResolution,
      defaultDurationSec: config.falVideoDurationSec,
    });
    console.log(`[casulo] Video animator: fal-video (${config.falVideoModel})`);
  }
  const cutoutProvider =
    config.falApiKey && config.enable25dParallax ? new FalCutoutProvider(config.falApiKey) : null;

  // Late-bound reference breaks the circular dependency between MCP tools / orchestrator and TelegramController.
  const telegramRef: { current?: TelegramController } = {};

  const toolDeps: McpToolDeps = {
    repo,
    store,
    gemini,
    tts,
    youtube,
    musicDir: config.musicDir,
    groqApiKey: config.groqApiKey,
    videoAnimator,
    cutoutProvider,
    enable25dParallax: config.enable25dParallax,
    llmModel: config.defaultLlmModel,
    notifyOwner: async (runId) => {
      if (!telegramRef.current) {
        throw new Error('Telegram controller is not initialized');
      }
      return telegramRef.current.sendApprovalPreview(runId);
    },
  };

  const mcpServerFactory = () => createCasuloMcpServer(toolDeps);
  const mcpClient = InternalMcpClient.inMemory(mcpServerFactory());
  await mcpClient.connect();

  const orchestrator = new PipelineOrchestrator({
    mcp: mcpClient,
    repo,
    store,
    gemini,
    config,
    notifyOwnerAlert: async (message) => {
      await telegramRef.current?.notifyText(message);
    },
    notifyRunFailed: async (runId, errorMessage) => {
      await telegramRef.current?.notifyRunFailed(runId, errorMessage);
    },
  });

  const runPricingSync = () =>
    syncDailyPricing({
      repo,
      falApiKey: config.falApiKey,
      falModelsToTrack: [config.falVideoModel],
    });

  const runYouTubeStatsSync = () => syncYouTubeStats({ repo, youtube });

  const scheduler = new PipelineScheduler({
    orchestrator,
    repo,
    store,
    config,
    syncPricing: runPricingSync,
    syncYouTubeStats: runYouTubeStatsSync,
  });

  const telegram = createTelegramBot({
    config,
    repo,
    store,
    orchestrator,
    scheduler,
    syncYouTubeStats: runYouTubeStatsSync,
  });
  telegramRef.current = telegram;

  const mcpHandler =
    config.mcpHttpEnabled && config.mcpHttpToken
      ? createMcpHttpHandler(mcpServerFactory, config.mcpHttpToken)
      : undefined;

  const dashboardHandler = createDashboardHandler({
    repo,
    config,
    scheduler,
    syncYouTubeStats: runYouTubeStatsSync,
  });

  const server = createHttpServer({
    webhookHandler:
      config.telegramMode === 'webhook' || config.telegramWebhookSecret
        ? telegram.webhookMiddleware()
        : undefined,
    mcpHandler,
    dashboardHandler,
    getHealth: () => ({
      mode: config.telegramMode,
      schedulerPaused: scheduler.isPaused(),
      pendingApprovals: repo.countByStatus('AWAITING_APPROVAL'),
    }),
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, () => resolve());
  });
  console.log(`[casulo] HTTP server listening on port ${config.port}`);

  scheduler.start();
  console.log(`[casulo] Scheduler started (${config.cronSchedules.join(', ')} @ ${config.timezone})`);

  void runPricingSync()
    .then((snap) => {
      console.log(
        `[casulo] Pricing synced: USD/BRL=${snap.usdToBrl.toFixed(4)} (${snap.fxSource}), falModels=${Object.keys(snap.falModels).length}`,
      );
    })
    .catch((err) => {
      console.error('[casulo] Initial pricing sync error:', err);
    });

  void runYouTubeStatsSync()
    .then((status) => {
      if (status.needsReauth) {
        console.warn('[casulo] YouTube stats sync needs youtube.readonly scope (run npm run auth:youtube)');
      } else if (status.error) {
        console.warn(`[casulo] YouTube stats sync notice: ${status.error}`);
      } else {
        console.log(`[casulo] YouTube stats synced: ${status.syncedCount} video(s)`);
      }
    })
    .catch((err) => {
      console.error('[casulo] Initial YouTube stats sync error:', err);
    });

  void telegram.bot.api
    .setMyCommands([...TELEGRAM_BOT_COMMANDS])
    .then(() => {
      console.log(`[casulo] Telegram command menu registered (${TELEGRAM_BOT_COMMANDS.length} commands)`);
    })
    .catch((err) => {
      console.warn('[casulo] Failed to register Telegram command menu:', err);
    });

  let shuttingDown = false;
  let pollingRetryTimer: ReturnType<typeof setTimeout> | null = null;

  if (config.telegramMode === 'polling') {
    const startPollingLoop = (delayMs = 5_000): void => {
      if (shuttingDown) {
        return;
      }
      void telegram.bot
        .start({
          onStart: (botInfo) => {
            delayMs = 5_000;
            console.log(`[casulo] Telegram bot @${botInfo.username} started in polling mode`);
          },
        })
        .catch((err) => {
          if (shuttingDown) {
            return;
          }
          const message = err instanceof Error ? err.message : String(err);
          console.error(
            `[casulo] Telegram polling error (retrying in ${Math.round(delayMs / 1000)}s): ${message}`,
          );
          const nextDelay = Math.min(delayMs * 2, 30_000);
          pollingRetryTimer = setTimeout(() => {
            pollingRetryTimer = null;
            startPollingLoop(nextDelay);
          }, delayMs);
        });
    };
    startPollingLoop();
  } else if (config.telegramWebhookUrl) {
    await telegram.bot.api.setWebhook(config.telegramWebhookUrl, {
      secret_token: config.telegramWebhookSecret,
    });
    console.log(`[casulo] Telegram webhook registered: ${config.telegramWebhookUrl}`);
  } else {
    console.log(
      '[casulo] TELEGRAM_MODE=webhook without TELEGRAM_WEBHOOK_URL; register the webhook externally with secret_token.',
    );
  }

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (pollingRetryTimer) {
      clearTimeout(pollingRetryTimer);
      pollingRetryTimer = null;
    }
    console.log(`[casulo] Received ${signal}, shutting down...`);
    scheduler.stop();
    if (config.telegramMode === 'polling') {
      await telegram.bot.stop();
    }
    server.closeIdleConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mcpClient.close();
    db.close();
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT').finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM').finally(() => process.exit(0));
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  bootstrap().catch((err) => {
    console.error('[casulo] fatal startup error:', err);
    process.exit(1);
  });
}
