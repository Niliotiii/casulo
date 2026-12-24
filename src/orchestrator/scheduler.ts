import cron, { type ScheduledTask } from 'node-cron';
import type { AppConfig } from '../config.js';
import type { CasuloRepository } from '../db/repository.js';
import type { ArtifactStore } from '../storage/artifacts.js';
import type { PipelineOrchestrator } from './pipeline.js';

export const SCHEDULER_PAUSED_KEY = 'scheduler_paused';
export const DAILY_CLEANUP_CRON = '0 3 * * *';
export const DAILY_PRICING_SYNC_CRON = '0 6 * * *';
export const YOUTUBE_STATS_SYNC_CRON = '0 */6 * * *';

function formatDateInTimezone(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export interface PipelineSchedulerDeps {
  orchestrator: Pick<PipelineOrchestrator, 'startScheduledRun'>;
  repo: CasuloRepository;
  store: ArtifactStore;
  config: Pick<AppConfig, 'cronSchedules' | 'timezone' | 'retentionDays'>;
  syncPricing?: () => Promise<unknown>;
  syncYouTubeStats?: () => Promise<unknown>;
  onError?: (context: string, err: unknown) => void;
}

export class PipelineScheduler {
  private tasks: ScheduledTask[] = [];

  constructor(private readonly deps: PipelineSchedulerDeps) {}

  start(): void {
    if (this.tasks.length > 0) {
      return;
    }

    const { cronSchedules, timezone } = this.deps.config;

    for (const expr of cronSchedules) {
      if (!cron.validate(expr)) {
        throw new Error(`Invalid cron expression in CRON_SCHEDULES: "${expr}"`);
      }
    }

    cronSchedules.forEach((expr, index) => {
      const slotNumber = index + 1;
      const task = cron.schedule(
        expr,
        () => {
          if (this.isPaused()) {
            return;
          }
          const slotKey = `${formatDateInTimezone(new Date(), timezone)}#${slotNumber}`;
          void this.deps.orchestrator.startScheduledRun(slotKey).catch((err) => {
            this.reportError(`scheduled run (${slotKey})`, err);
          });
        },
        { timezone },
      );
      this.tasks.push(task);
    });

    const cleanupTask = cron.schedule(
      DAILY_CLEANUP_CRON,
      () => {
        void this.runCleanup().catch((err) => {
          this.reportError('daily artifact cleanup', err);
        });
      },
      { timezone },
    );
    this.tasks.push(cleanupTask);

    if (this.deps.syncPricing) {
      const pricingTask = cron.schedule(
        DAILY_PRICING_SYNC_CRON,
        () => {
          void this.runPricingSync().catch((err) => {
            this.reportError('daily pricing sync', err);
          });
        },
        { timezone },
      );
      this.tasks.push(pricingTask);
    }

    if (this.deps.syncYouTubeStats) {
      const youtubeStatsTask = cron.schedule(
        YOUTUBE_STATS_SYNC_CRON,
        () => {
          void this.runYouTubeStatsSync().catch((err) => {
            this.reportError('YouTube stats sync', err);
          });
        },
        { timezone },
      );
      this.tasks.push(youtubeStatsTask);
    }
  }

  stop(): void {
    for (const task of this.tasks) {
      task.stop();
    }
    this.tasks = [];
  }

  pause(): void {
    this.deps.repo.setSetting(SCHEDULER_PAUSED_KEY, 'true');
  }

  resume(): void {
    this.deps.repo.setSetting(SCHEDULER_PAUSED_KEY, 'false');
  }

  isPaused(): boolean {
    return this.deps.repo.getSetting(SCHEDULER_PAUSED_KEY) === 'true';
  }

  async runCleanup(nowIso?: string): Promise<number> {
    const expiredRunIds = this.deps.repo.listExpiredArtifactRunIds(
      this.deps.config.retentionDays,
      nowIso,
    );
    if (expiredRunIds.length === 0) {
      return 0;
    }
    const removed = await this.deps.store.cleanupExpiredRuns(expiredRunIds);
    for (const runId of expiredRunIds) {
      this.deps.repo.deleteSetting(`run:${runId}:music_track`);
      this.deps.repo.deleteSetting(`run:${runId}:pending_revision`);
    }
    return removed;
  }

  async runPricingSync(): Promise<void> {
    if (!this.deps.syncPricing) {
      return;
    }
    await this.deps.syncPricing();
  }

  async runYouTubeStatsSync(): Promise<void> {
    if (!this.deps.syncYouTubeStats) {
      return;
    }
    await this.deps.syncYouTubeStats();
  }

  private reportError(context: string, err: unknown): void {
    if (this.deps.onError) {
      this.deps.onError(context, err);
      return;
    }
    console.error(`[scheduler] error during ${context}:`, err);
  }
}
