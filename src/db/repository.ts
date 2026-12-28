import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  CATEGORIES,
  VISUAL_STYLE_LABELS,
  VISUAL_STYLES,
  type Category,
  type ChannelStrategySummary,
  type CostEventRecord,
  type CostStage,
  type CostTool,
  type DashboardCategoryRow,
  type DashboardDailyPoint,
  type DashboardFilter,
  type DashboardMetricsData,
  type DashboardStageRow,
  type DashboardToolRow,
  type DashboardVideoBreakdownItem,
  type DashboardVideoRow,
  type PublishedRecord,
  type PublishedVideoViewsRow,
  type QueuedTopicRecord,
  type RecordCostEventInput,
  type RevisionPlan,
  type RunOverrides,
  type RunRecord,
  type RunStatus,
  type StrategyGroupMetric,
  type VisualStyle,
} from '../types.js';

const STAGE_LABELS: Record<CostStage, string> = {
  pesquisa: 'Pesquisa Web',
  roteiro: 'Roteiro',
  narracao: 'Narração & Legendas',
  imagens: 'Imagens (Cenas)',
  recorte_25d: 'Recorte 2.5D (Paralaxe)',
  animacao_ia: 'Animação IA (Vídeo)',
  revisao: 'Revisão / Ajuste',
  publicacao: 'Publicação (Metadados)',
  legado: 'Histórico (Legado)',
};

const TOOL_LABELS: Record<CostTool, string> = {
  gemini_search: 'Gemini Search',
  gemini_llm: 'Gemini LLM',
  gemini_image: 'Gemini Imagem',
  gemini_tts: 'Gemini TTS',
  groq_whisper: 'Groq Whisper',
  fal_cutout: 'fal.ai BiRefNet 2.5D',
  fal_video: 'fal.ai Vídeo IA',
  modal_video: 'Modal GPU (Wan 2.2)',
  pixel_code: '8-bit Procedural (Código)',
  legacy: 'Legado',
};

const IN_PROGRESS_STATUSES = new Set<RunStatus>([
  'PENDING',
  'RESEARCHING',
  'SCRIPTING',
  'PRODUCING',
  'REVISING',
  'APPROVED',
  'PUBLISHING',
]);

interface CostEventRow {
  id: number;
  run_id: string;
  stage: CostStage;
  tool: CostTool;
  model: string;
  amount_usd: number;
  is_estimated_backfill: number;
  created_at: string;
}

function mapCostEventRow(row: CostEventRow): CostEventRecord {
  return {
    id: row.id,
    runId: row.run_id,
    stage: row.stage,
    tool: row.tool,
    model: row.model,
    amountUsd: Number(row.amount_usd ?? 0),
    isEstimatedBackfill: row.is_estimated_backfill === 1,
    createdAt: row.created_at,
  };
}

function roundUsd(value: number): number {
  return Number(value.toFixed(6));
}

function formatDateKey(iso: string, timezone?: string): string {
  if (!timezone) {
    return iso.slice(0, 10);
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.slice(0, 10);
  }
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

interface QueuedTopicRow {
  id: number;
  category: Category | null;
  topic: string;
  created_at: string;
}

function mapQueuedTopicRow(row: QueuedTopicRow): QueuedTopicRecord {
  return {
    id: row.id,
    category: row.category,
    topic: row.topic,
    createdAt: row.created_at,
  };
}

export interface CreateRunInput {
  id: string;
  slotKey: string;
  replacementCount?: number;
  status?: RunStatus;
  category: Category;
  topic?: string | null;
  hookFormula?: string | null;
  version?: number;
  telegramMessageId?: number | null;
  telegramVideoMessageId?: number | null;
  overridesJson?: RunOverrides | null;
  estimatedCostUsd?: number;
  lastError?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

interface RunRow {
  id: string;
  slot_key: string;
  replacement_count: number;
  status: RunStatus;
  category: Category;
  topic: string | null;
  hook_formula: string | null;
  version: number;
  telegram_message_id: number | null;
  telegram_video_message_id: number | null;
  overrides_json: string | null;
  estimated_cost_usd: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

const MS_PER_DAY = 86_400_000;
const MAX_REJECTED_TOPICS = 200;
export const REJECTED_TOPICS_SETTING_KEY = 'rejected_topics';

const RUN_PATCH_COLUMNS: ReadonlyArray<
  readonly [keyof Omit<RunRecord, 'id' | 'status' | 'updatedAt'>, string]
> = [
  ['slotKey', 'slot_key'],
  ['replacementCount', 'replacement_count'],
  ['category', 'category'],
  ['topic', 'topic'],
  ['hookFormula', 'hook_formula'],
  ['version', 'version'],
  ['telegramMessageId', 'telegram_message_id'],
  ['telegramVideoMessageId', 'telegram_video_message_id'],
  ['overridesJson', 'overrides_json'],
  ['estimatedCostUsd', 'estimated_cost_usd'],
  ['lastError', 'last_error'],
  ['createdAt', 'created_at'],
];

function mapRunRow(row: RunRow): RunRecord {
  return {
    id: row.id,
    slotKey: row.slot_key,
    replacementCount: row.replacement_count,
    status: row.status,
    category: row.category,
    topic: row.topic,
    hookFormula: row.hook_formula,
    version: row.version,
    telegramMessageId: row.telegram_message_id,
    telegramVideoMessageId: row.telegram_video_message_id,
    overridesJson: row.overrides_json ? (JSON.parse(row.overrides_json) as RunOverrides) : null,
    estimatedCostUsd: row.estimated_cost_usd,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function serializeOverrides(overrides: RunOverrides | null | undefined): string | null {
  return overrides ? JSON.stringify(overrides) : null;
}

export class CasuloRepository {
  private readonly insertRunStmt: Database.Statement;
  private readonly getRunStmt: Database.Statement;
  private readonly getByTelegramMsgStmt: Database.Statement;
  private readonly updateRunStmt: Database.Statement;
  private readonly addCostStmt: Database.Statement;
  private readonly countByStatusStmt: Database.Statement;
  private readonly listRecentRunsStmt: Database.Statement;
  private readonly listRecentHooksStmt: Database.Statement;
  private readonly listUsedTopicsStmt: Database.Statement;
  private readonly listRecentCategoriesStmt: Database.Statement;
  private readonly insertRevisionStmt: Database.Statement;
  private readonly insertPublishedStmt: Database.Statement;
  private readonly getPublishedByRunIdStmt: Database.Statement;
  private readonly listRetentionCandidatesStmt: Database.Statement;
  private readonly getSettingStmt: Database.Statement;
  private readonly upsertSettingStmt: Database.Statement;
  private readonly deleteSettingStmt: Database.Statement;
  private readonly insertCostEventStmt: Database.Statement;
  private readonly listCostEventsByRunStmt: Database.Statement;
  private readonly countCostEventsByRunStmt: Database.Statement;
  private readonly listAllRunsStmt: Database.Statement;
  private readonly listPublishedStmt: Database.Statement;
  private readonly upsertYouTubeStatsStmt: Database.Statement;
  private readonly insertQueuedTopicStmt: Database.Statement;
  private readonly listQueuedTopicsStmt: Database.Statement;
  private readonly countQueuedTopicsStmt: Database.Statement;
  private readonly peekNextQueuedTopicStmt: Database.Statement;
  private readonly deleteQueuedTopicStmt: Database.Statement;
  private readonly clearQueuedTopicsStmt: Database.Statement;

  constructor(private readonly db: Database.Database) {
    this.insertRunStmt = db.prepare(`
      INSERT INTO runs (
        id, slot_key, replacement_count, status, category, topic, hook_formula,
        version, telegram_message_id, telegram_video_message_id, overrides_json,
        estimated_cost_usd, last_error, created_at, updated_at
      ) VALUES (
        @id, @slotKey, @replacementCount, @status, @category, @topic, @hookFormula,
        @version, @telegramMessageId, @telegramVideoMessageId, @overridesJson,
        @estimatedCostUsd, @lastError, @createdAt, @updatedAt
      )
    `);

    this.getRunStmt = db.prepare('SELECT * FROM runs WHERE id = ?');

    this.getByTelegramMsgStmt = db.prepare(`
      SELECT * FROM runs
      WHERE telegram_message_id = ? OR telegram_video_message_id = ?
      ORDER BY updated_at DESC, rowid DESC
      LIMIT 1
    `);

    this.updateRunStmt = db.prepare(`
      UPDATE runs SET
        slot_key = @slotKey,
        replacement_count = @replacementCount,
        status = @status,
        category = @category,
        topic = @topic,
        hook_formula = @hookFormula,
        version = @version,
        telegram_message_id = @telegramMessageId,
        telegram_video_message_id = @telegramVideoMessageId,
        overrides_json = @overridesJson,
        estimated_cost_usd = @estimatedCostUsd,
        last_error = @lastError,
        created_at = @createdAt,
        updated_at = @updatedAt
      WHERE id = @id
    `);

    this.addCostStmt = db.prepare(`
      UPDATE runs
      SET estimated_cost_usd = estimated_cost_usd + ?, updated_at = ?
      WHERE id = ?
    `);

    this.countByStatusStmt = db.prepare('SELECT COUNT(*) AS count FROM runs WHERE status = ?');

    this.listRecentRunsStmt = db.prepare(
      'SELECT * FROM runs ORDER BY created_at DESC, rowid DESC LIMIT ?',
    );

    this.listRecentHooksStmt = db.prepare(`
      SELECT hook_formula FROM runs
      WHERE hook_formula IS NOT NULL AND TRIM(hook_formula) != ''
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `);

    this.listUsedTopicsStmt = db.prepare(`
      SELECT topic FROM (
        SELECT topic, published_at AS ts
        FROM published_history
        WHERE topic IS NOT NULL AND TRIM(topic) != ''
        UNION ALL
        SELECT topic, created_at AS ts
        FROM runs
        WHERE topic IS NOT NULL AND TRIM(topic) != ''
      )
      GROUP BY topic
      ORDER BY MAX(ts) DESC
      LIMIT ?
    `);

    this.listRecentCategoriesStmt = db.prepare(
      'SELECT category FROM runs ORDER BY created_at DESC, rowid DESC LIMIT ?',
    );

    this.insertRevisionStmt = db.prepare(`
      INSERT INTO run_revisions (run_id, version, feedback_text, revision_plan_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    this.insertPublishedStmt = db.prepare(`
      INSERT INTO published_history (
        id, run_id, category, topic, hook_formula, youtube_video_id, youtube_url, title, published_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.getPublishedByRunIdStmt = db.prepare(`
      SELECT * FROM published_history
      WHERE run_id = ?
      ORDER BY published_at DESC, rowid DESC
      LIMIT 1
    `);

    this.listRetentionCandidatesStmt = db.prepare(`
      SELECT id, updated_at FROM runs
      WHERE status IN ('PUBLISHED', 'UPLOADED_PRIVATE', 'DISCARDED')
    `);

    this.getSettingStmt = db.prepare('SELECT value FROM settings WHERE key = ?');

    this.upsertSettingStmt = db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `);

    this.deleteSettingStmt = db.prepare('DELETE FROM settings WHERE key = ?');

    this.insertCostEventStmt = db.prepare(`
      INSERT INTO cost_events (
        run_id, stage, tool, model, amount_usd, is_estimated_backfill, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    this.listCostEventsByRunStmt = db.prepare(`
      SELECT * FROM cost_events
      WHERE run_id = ?
      ORDER BY created_at ASC, id ASC
    `);

    this.countCostEventsByRunStmt = db.prepare(
      'SELECT COUNT(*) AS count FROM cost_events WHERE run_id = ?',
    );

    this.listAllRunsStmt = db.prepare('SELECT * FROM runs ORDER BY created_at DESC, rowid DESC');

    this.listPublishedStmt = db.prepare(`
      SELECT * FROM published_history
      ORDER BY published_at DESC, rowid DESC
    `);

    this.upsertYouTubeStatsStmt = db.prepare(`
      INSERT INTO youtube_video_stats (
        youtube_video_id, run_id, view_count, like_count, comment_count, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(youtube_video_id) DO UPDATE SET
        run_id = excluded.run_id,
        view_count = excluded.view_count,
        like_count = excluded.like_count,
        comment_count = excluded.comment_count,
        synced_at = excluded.synced_at
    `);

    this.insertQueuedTopicStmt = db.prepare(`
      INSERT INTO queued_topics (category, topic, created_at)
      VALUES (?, ?, ?)
    `);

    this.listQueuedTopicsStmt = db.prepare(`
      SELECT id, category, topic, created_at
      FROM queued_topics
      ORDER BY id ASC
    `);

    this.countQueuedTopicsStmt = db.prepare('SELECT COUNT(*) AS count FROM queued_topics');

    this.peekNextQueuedTopicStmt = db.prepare(`
      SELECT id, category, topic, created_at
      FROM queued_topics
      ORDER BY id ASC
      LIMIT 1
    `);

    this.deleteQueuedTopicStmt = db.prepare('DELETE FROM queued_topics WHERE id = ?');

    this.clearQueuedTopicsStmt = db.prepare('DELETE FROM queued_topics');
  }

  createRun(input: CreateRunInput): RunRecord {
    const now = new Date().toISOString();
    const record: RunRecord = {
      id: input.id,
      slotKey: input.slotKey,
      replacementCount: input.replacementCount ?? 0,
      status: input.status ?? 'PENDING',
      category: input.category,
      topic: input.topic ?? null,
      hookFormula: input.hookFormula ?? null,
      version: input.version ?? 1,
      telegramMessageId: input.telegramMessageId ?? null,
      telegramVideoMessageId: input.telegramVideoMessageId ?? null,
      overridesJson: input.overridesJson ?? null,
      estimatedCostUsd: input.estimatedCostUsd ?? 0,
      lastError: input.lastError ?? null,
      createdAt: input.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
    };

    this.insertRunStmt.run({
      ...record,
      overridesJson: serializeOverrides(record.overridesJson),
    });

    return record;
  }

  getRun(id: string): RunRecord | null {
    const row = this.getRunStmt.get(id) as RunRow | undefined;
    return row ? mapRunRow(row) : null;
  }

  getRunByTelegramMessageId(messageId: number): RunRecord | null {
    const row = this.getByTelegramMsgStmt.get(messageId, messageId) as RunRow | undefined;
    return row ? mapRunRow(row) : null;
  }

  updateRun(id: string, patch: Partial<RunRecord>): RunRecord {
    const existing = this.getRun(id);
    if (!existing) {
      throw new Error(`Run not found: ${id}`);
    }

    const updated: RunRecord = {
      ...existing,
      updatedAt: new Date().toISOString(),
    };
    const mutable = updated as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) {
      if (key !== 'id' && value !== undefined) {
        mutable[key] = value;
      }
    }

    this.updateRunStmt.run({
      ...updated,
      overridesJson: serializeOverrides(updated.overridesJson),
    });

    return updated;
  }

  transitionRunStatus(
    id: string,
    allowedFrom: readonly RunStatus[],
    nextStatus: RunStatus,
    extraPatch?: Partial<RunRecord>,
  ): RunRecord | null {
    if (allowedFrom.length === 0) {
      return null;
    }

    const setClauses: string[] = ['status = ?', 'updated_at = ?'];
    const params: unknown[] = [nextStatus, new Date().toISOString()];

    if (extraPatch) {
      for (const [key, column] of RUN_PATCH_COLUMNS) {
        const value = extraPatch[key];
        if (value !== undefined) {
          setClauses.push(`${column} = ?`);
          params.push(
            key === 'overridesJson'
              ? serializeOverrides(value as RunOverrides | null)
              : value,
          );
        }
      }
    }

    const placeholders = allowedFrom.map(() => '?').join(', ');
    params.push(id, ...allowedFrom);

    const stmt = this.db.prepare(
      `UPDATE runs SET ${setClauses.join(', ')} WHERE id = ? AND status IN (${placeholders})`,
    );
    const result = stmt.run(...params);
    if (result.changes !== 1) {
      return null;
    }

    return this.getRun(id);
  }

  addCost(id: string, deltaUsd: number): void {
    const result = this.addCostStmt.run(deltaUsd, new Date().toISOString(), id);
    if (result.changes === 0) {
      throw new Error(`Run not found: ${id}`);
    }
  }

  countByStatus(status: RunStatus): number {
    const row = this.countByStatusStmt.get(status) as { count: number };
    return row.count;
  }

  listRecentRuns(limit: number): RunRecord[] {
    const rows = this.listRecentRunsStmt.all(limit) as RunRow[];
    return rows.map(mapRunRow);
  }

  listRecentHooks(limit: number): string[] {
    const rows = this.listRecentHooksStmt.all(limit) as Array<{ hook_formula: string }>;
    return rows.map((row) => row.hook_formula);
  }

  recordRejectedTopic(topic: string): void {
    const trimmed = topic.trim();
    if (!trimmed) {
      return;
    }
    const existing = this.loadRejectedTopics();
    const deduped = [trimmed, ...existing.filter((item) => item !== trimmed)].slice(
      0,
      MAX_REJECTED_TOPICS,
    );
    this.setSetting(REJECTED_TOPICS_SETTING_KEY, JSON.stringify(deduped));
  }

  listUsedTopics(limit: number): string[] {
    if (limit <= 0) {
      return [];
    }
    const rows = this.listUsedTopicsStmt.all(limit) as Array<{ topic: string }>;
    const rejected = this.loadRejectedTopics();
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const topic of [...rejected, ...rows.map((row) => row.topic)]) {
      const trimmed = topic.trim();
      if (!trimmed || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      combined.push(trimmed);
      if (combined.length >= limit) {
        break;
      }
    }
    return combined;
  }

  private loadRejectedTopics(): string[] {
    const raw = this.getSetting(REJECTED_TOPICS_SETTING_KEY);
    if (!raw || !raw.trim()) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0,
      );
    } catch {
      return [];
    }
  }

  listRecentCategories(limit: number): Category[] {
    const rows = this.listRecentCategoriesStmt.all(limit) as Array<{ category: Category }>;
    return rows.map((row) => row.category);
  }

  addRevision(input: {
    runId: string;
    version: number;
    feedbackText: string;
    revisionPlan: RevisionPlan;
  }): void {
    this.insertRevisionStmt.run(
      input.runId,
      input.version,
      input.feedbackText,
      JSON.stringify(input.revisionPlan),
      new Date().toISOString(),
    );
  }

  recordPublished(input: Omit<PublishedRecord, 'id'>): PublishedRecord {
    const record: PublishedRecord = {
      id: crypto.randomUUID(),
      ...input,
    };

    this.insertPublishedStmt.run(
      record.id,
      record.runId,
      record.category,
      record.topic,
      record.hookFormula,
      record.youtubeVideoId,
      record.youtubeUrl,
      record.title,
      record.publishedAt,
    );

    return record;
  }

  getPublishedByRunId(runId: string): PublishedRecord | null {
    const row = this.getPublishedByRunIdStmt.get(runId) as
      | {
          id: string;
          run_id: string;
          category: Category;
          topic: string;
          hook_formula: string;
          youtube_video_id: string;
          youtube_url: string;
          title: string;
          published_at: string;
        }
      | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      runId: row.run_id,
      category: row.category,
      topic: row.topic,
      hookFormula: row.hook_formula,
      youtubeVideoId: row.youtube_video_id,
      youtubeUrl: row.youtube_url,
      title: row.title,
      publishedAt: row.published_at,
    };
  }

  listExpiredArtifactRunIds(retentionDays: number, nowIso?: string): string[] {
    const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
    const cutoffMs = nowMs - retentionDays * MS_PER_DAY;
    const rows = this.listRetentionCandidatesStmt.all() as Array<{ id: string; updated_at: string }>;

    return rows
      .filter((row) => Date.parse(row.updated_at) < cutoffMs)
      .map((row) => row.id);
  }

  getSetting(key: string): string | null {
    const row = this.getSettingStmt.get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setSetting(key: string, value: string): void {
    this.upsertSettingStmt.run(key, value, new Date().toISOString());
  }

  deleteSetting(key: string): void {
    this.deleteSettingStmt.run(key);
  }

  getCostSummary(nowIso?: string): {
    todayUsd: number;
    last7DaysUsd: number;
    totalUsd: number;
    totalRuns: number;
    publishedRuns: number;
  } {
    const nowMs = nowIso ? Date.parse(nowIso) : Date.now();
    const dayStartMs = nowMs - MS_PER_DAY;
    const weekStartMs = nowMs - 7 * MS_PER_DAY;
    const rows = this.db
      .prepare('SELECT status, estimated_cost_usd, created_at FROM runs')
      .all() as Array<{ status: string; estimated_cost_usd: number; created_at: string }>;

    let todayUsd = 0;
    let last7DaysUsd = 0;
    let totalUsd = 0;
    let publishedRuns = 0;

    for (const row of rows) {
      const cost = Number(row.estimated_cost_usd ?? 0);
      totalUsd += cost;
      const createdMs = Date.parse(row.created_at);
      if (createdMs >= dayStartMs) {
        todayUsd += cost;
      }
      if (createdMs >= weekStartMs) {
        last7DaysUsd += cost;
      }
      if (row.status === 'PUBLISHED' || row.status === 'UPLOADED_PRIVATE') {
        publishedRuns += 1;
      }
    }

    return {
      todayUsd: Number(todayUsd.toFixed(6)),
      last7DaysUsd: Number(last7DaysUsd.toFixed(6)),
      totalUsd: Number(totalUsd.toFixed(6)),
      totalRuns: rows.length,
      publishedRuns,
    };
  }

  recordCostEvent(input: RecordCostEventInput): CostEventRecord {
    const safeAmount =
      Number.isFinite(input.amountUsd) && input.amountUsd >= 0 ? roundUsd(input.amountUsd) : 0;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const updatedAt = new Date().toISOString();
    const isEstimated = input.isEstimatedBackfill ? 1 : 0;

    const tx = this.db.transaction((): CostEventRecord => {
      const updateResult = this.addCostStmt.run(safeAmount, updatedAt, input.runId);
      if (updateResult.changes === 0) {
        throw new Error(`Run not found: ${input.runId}`);
      }
      const insertResult = this.insertCostEventStmt.run(
        input.runId,
        input.stage,
        input.tool,
        input.model,
        safeAmount,
        isEstimated,
        createdAt,
      );
      return {
        id: Number(insertResult.lastInsertRowid),
        runId: input.runId,
        stage: input.stage,
        tool: input.tool,
        model: input.model,
        amountUsd: safeAmount,
        isEstimatedBackfill: Boolean(isEstimated),
        createdAt,
      };
    });

    return tx();
  }

  insertBackfillCostEvents(
    runId: string,
    events: Array<Omit<RecordCostEventInput, 'runId'>>,
  ): number {
    if (events.length === 0) {
      return 0;
    }

    const tx = this.db.transaction((): number => {
      const existing = this.countCostEventsByRunStmt.get(runId) as { count: number };
      if (existing.count > 0) {
        return 0;
      }
      let inserted = 0;
      for (const evt of events) {
        const safeAmount =
          Number.isFinite(evt.amountUsd) && evt.amountUsd >= 0 ? roundUsd(evt.amountUsd) : 0;
        const createdAt = evt.createdAt ?? new Date().toISOString();
        this.insertCostEventStmt.run(
          runId,
          evt.stage,
          evt.tool,
          evt.model,
          safeAmount,
          1,
          createdAt,
        );
        inserted += 1;
      }
      return inserted;
    });

    return tx();
  }

  listCostEventsForRun(runId: string): CostEventRecord[] {
    const rows = this.listCostEventsByRunStmt.all(runId) as CostEventRow[];
    return rows.map(mapCostEventRow);
  }

  listAllRuns(): RunRecord[] {
    const rows = this.listAllRunsStmt.all() as RunRow[];
    return rows.map(mapRunRow);
  }

  listPublishedVideos(): PublishedRecord[] {
    const rows = this.listPublishedStmt.all() as Array<{
      id: string;
      run_id: string;
      category: Category;
      topic: string;
      hook_formula: string;
      youtube_video_id: string;
      youtube_url: string;
      title: string;
      published_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      runId: row.run_id,
      category: row.category,
      topic: row.topic,
      hookFormula: row.hook_formula,
      youtubeVideoId: row.youtube_video_id,
      youtubeUrl: row.youtube_url,
      title: row.title,
      publishedAt: row.published_at,
    }));
  }

  listPublishedVideoViews(): PublishedVideoViewsRow[] {
    const rows = this.db
      .prepare(
        `
        SELECT
          p.run_id,
          p.youtube_video_id,
          p.youtube_url,
          p.title,
          p.category,
          p.published_at,
          s.view_count,
          s.like_count,
          s.comment_count,
          s.synced_at
        FROM published_history p
        LEFT JOIN youtube_video_stats s ON s.youtube_video_id = p.youtube_video_id
        ORDER BY
          CASE WHEN s.view_count IS NULL THEN 1 ELSE 0 END ASC,
          s.view_count DESC,
          p.published_at DESC
        `,
      )
      .all() as Array<{
      run_id: string;
      youtube_video_id: string;
      youtube_url: string;
      title: string;
      category: Category;
      published_at: string;
      view_count: number | null;
      like_count: number | null;
      comment_count: number | null;
      synced_at: string | null;
    }>;

    return rows.map((row) => ({
      runId: row.run_id,
      youtubeVideoId: row.youtube_video_id,
      youtubeUrl: row.youtube_url,
      title: row.title,
      category: row.category,
      publishedAt: row.published_at,
      viewCount: row.view_count !== null && row.view_count !== undefined ? Number(row.view_count) : null,
      likeCount: row.like_count !== null && row.like_count !== undefined ? Number(row.like_count) : null,
      commentCount:
        row.comment_count !== null && row.comment_count !== undefined
          ? Number(row.comment_count)
          : null,
      syncedAt: row.synced_at ?? null,
    }));
  }

  upsertYouTubeVideoStats(
    items: Array<{
      youtubeVideoId: string;
      runId: string;
      viewCount: number;
      likeCount: number;
      commentCount: number;
      syncedAt: string;
    }>,
  ): number {
    if (items.length === 0) {
      return 0;
    }
    const toSafeNonNegativeInt = (v: number): number =>
      Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
    const tx = this.db.transaction((): number => {
      let count = 0;
      for (const item of items) {
        this.upsertYouTubeStatsStmt.run(
          item.youtubeVideoId,
          item.runId,
          toSafeNonNegativeInt(item.viewCount),
          toSafeNonNegativeInt(item.likeCount),
          toSafeNonNegativeInt(item.commentCount),
          item.syncedAt,
        );
        count += 1;
      }
      return count;
    });
    return tx();
  }

  getDashboardMetrics(filter: DashboardFilter = {}): DashboardMetricsData {
    const nowMs = filter.nowIso ? Date.parse(filter.nowIso) : Date.now();
    const cutoffMs =
      typeof filter.days === 'number' && Number.isFinite(filter.days) && filter.days > 0
        ? nowMs - filter.days * MS_PER_DAY
        : null;

    const allRuns = this.listAllRuns();
    const filteredRuns = allRuns.filter((run) => {
      if (cutoffMs !== null && Date.parse(run.createdAt) < cutoffMs) {
        return false;
      }
      if (filter.category && run.category !== filter.category) {
        return false;
      }
      if (filter.status) {
        if (filter.status === 'PUBLISHED_ALL') {
          if (run.status !== 'PUBLISHED' && run.status !== 'UPLOADED_PRIVATE') {
            return false;
          }
        } else if (filter.status === 'IN_PROGRESS') {
          if (!IN_PROGRESS_STATUSES.has(run.status)) {
            return false;
          }
        } else if (run.status !== filter.status) {
          return false;
        }
      }
      return true;
    });

    const filteredRunIds = new Set(filteredRuns.map((r) => r.id));

    const revisionRows = this.db
      .prepare('SELECT run_id, COUNT(*) AS count FROM run_revisions GROUP BY run_id')
      .all() as Array<{ run_id: string; count: number }>;
    const revisionCountByRun = new Map<string, number>(
      revisionRows.map((row) => [row.run_id, Number(row.count)]),
    );

    const publishedRows = this.db
      .prepare(
        'SELECT run_id, youtube_video_id, youtube_url FROM published_history ORDER BY published_at DESC, rowid DESC',
      )
      .all() as Array<{ run_id: string; youtube_video_id: string; youtube_url: string }>;
    const youtubeUrlByRun = new Map<string, string>();
    const youtubeVideoIdByRun = new Map<string, string>();
    for (const row of publishedRows) {
      if (!youtubeUrlByRun.has(row.run_id)) {
        youtubeUrlByRun.set(row.run_id, row.youtube_url);
        youtubeVideoIdByRun.set(row.run_id, row.youtube_video_id);
      }
    }

    const ytStatsRows = this.db
      .prepare(
        'SELECT youtube_video_id, run_id, view_count, like_count, comment_count, synced_at FROM youtube_video_stats',
      )
      .all() as Array<{
      youtube_video_id: string;
      run_id: string;
      view_count: number;
      like_count: number;
      comment_count: number;
      synced_at: string;
    }>;
    const ytStatsByVideoId = new Map(
      ytStatsRows.map((row) => [
        row.youtube_video_id,
        {
          viewCount: Number(row.view_count ?? 0),
          likeCount: Number(row.like_count ?? 0),
          commentCount: Number(row.comment_count ?? 0),
          syncedAt: row.synced_at,
        },
      ]),
    );

    const allEventRows = this.db
      .prepare('SELECT * FROM cost_events ORDER BY created_at ASC, id ASC')
      .all() as CostEventRow[];
    const eventsByRun = new Map<string, CostEventRecord[]>();
    const filteredEvents: CostEventRecord[] = [];
    for (const row of allEventRows) {
      if (!filteredRunIds.has(row.run_id)) {
        continue;
      }
      const mapped = mapCostEventRow(row);
      filteredEvents.push(mapped);
      const list = eventsByRun.get(mapped.runId);
      if (list) {
        list.push(mapped);
      } else {
        eventsByRun.set(mapped.runId, [mapped]);
      }
    }

    let published = 0;
    let uploadedPrivate = 0;
    let discarded = 0;
    let withRevisions = 0;
    let totalRevisions = 0;
    let pendingApproval = 0;
    let failed = 0;
    let inProgress = 0;
    let totalCostUsd = 0;
    let wastedCostUsd = 0;
    let totalViews = 0;
    let totalLikes = 0;
    let totalComments = 0;
    let viewsSyncedAt: string | null = null;

    const categoryMap = new Map<Category, DashboardCategoryRow>();
    for (const cat of CATEGORIES) {
      categoryMap.set(cat, {
        category: cat,
        generated: 0,
        published: 0,
        discarded: 0,
        failed: 0,
        costUsd: 0,
        views: 0,
        likes: 0,
      });
    }

    const dailyMap = new Map<string, DashboardDailyPoint>();
    const videos: DashboardVideoRow[] = [];

    for (const run of filteredRuns) {
      const cost = Number(run.estimatedCostUsd ?? 0);
      totalCostUsd += cost;

      const isPub = run.status === 'PUBLISHED' || run.status === 'UPLOADED_PRIVATE';
      if (isPub) {
        published += 1;
        if (run.status === 'UPLOADED_PRIVATE') {
          uploadedPrivate += 1;
        }
      } else if (run.status === 'DISCARDED') {
        discarded += 1;
        wastedCostUsd += cost;
      } else if (run.status === 'AWAITING_APPROVAL') {
        pendingApproval += 1;
      } else if (run.status === 'FAILED') {
        failed += 1;
        wastedCostUsd += cost;
      } else if (IN_PROGRESS_STATUSES.has(run.status)) {
        inProgress += 1;
      }

      const revCount = revisionCountByRun.get(run.id) ?? 0;
      totalRevisions += revCount;
      if (revCount > 0 || run.version > 1) {
        withRevisions += 1;
      }

      const catEntry = categoryMap.get(run.category)!;
      catEntry.generated += 1;
      if (isPub) catEntry.published += 1;
      if (run.status === 'DISCARDED') catEntry.discarded += 1;
      if (run.status === 'FAILED') catEntry.failed += 1;
      catEntry.costUsd = roundUsd(catEntry.costUsd + cost);

      const dateKey = formatDateKey(run.createdAt, filter.timezone);
      const dayEntry = dailyMap.get(dateKey) ?? {
        date: dateKey,
        generated: 0,
        published: 0,
        discarded: 0,
        costUsd: 0,
      };
      dayEntry.generated += 1;
      if (isPub) dayEntry.published += 1;
      if (run.status === 'DISCARDED') dayEntry.discarded += 1;
      dayEntry.costUsd = roundUsd(dayEntry.costUsd + cost);
      dailyMap.set(dateKey, dayEntry);

      // Per-video breakdown grouped by (stage, tool, model)
      const runEvents = eventsByRun.get(run.id) ?? [];
      const breakdownMap = new Map<string, DashboardVideoBreakdownItem>();
      for (const evt of runEvents) {
        const key = `${evt.stage}|${evt.tool}|${evt.model}`;
        const existing = breakdownMap.get(key);
        if (existing) {
          existing.costUsd = roundUsd(existing.costUsd + evt.amountUsd);
          existing.calls += 1;
          existing.isEstimated = existing.isEstimated || evt.isEstimatedBackfill;
        } else {
          breakdownMap.set(key, {
            stage: evt.stage,
            stageLabel: STAGE_LABELS[evt.stage] ?? evt.stage,
            tool: evt.tool,
            toolLabel: TOOL_LABELS[evt.tool] ?? evt.tool,
            model: evt.model,
            costUsd: roundUsd(evt.amountUsd),
            calls: 1,
            isEstimated: evt.isEstimatedBackfill,
          });
        }
      }

      const ytVideoId = youtubeVideoIdByRun.get(run.id);
      const ytStats = ytVideoId ? ytStatsByVideoId.get(ytVideoId) : undefined;
      if (ytStats) {
        totalViews += ytStats.viewCount;
        totalLikes += ytStats.likeCount;
        totalComments += ytStats.commentCount;
        catEntry.views += ytStats.viewCount;
        catEntry.likes += ytStats.likeCount;
        if (!viewsSyncedAt || ytStats.syncedAt > viewsSyncedAt) {
          viewsSyncedAt = ytStats.syncedAt;
        }
      }

      videos.push({
        id: run.id,
        createdAt: run.createdAt,
        category: run.category,
        topic: run.topic ?? null,
        hookFormula: run.hookFormula ?? null,
        status: run.status,
        version: run.version,
        revisionCount: revCount,
        costUsd: roundUsd(cost),
        youtubeUrl: youtubeUrlByRun.get(run.id) ?? null,
        viewCount: ytStats ? ytStats.viewCount : null,
        likeCount: ytStats ? ytStats.likeCount : null,
        commentCount: ytStats ? ytStats.commentCount : null,
        statsSyncedAt: ytStats ? ytStats.syncedAt : null,
        lastError: run.lastError ?? null,
        breakdown: [...breakdownMap.values()].sort(
          (a, b) => b.costUsd - a.costUsd || b.calls - a.calls,
        ),
      });
    }

    // Aggregate by stage and by tool+model
    const totalEventsUsd = filteredEvents.reduce((sum, e) => sum + e.amountUsd, 0);
    const stageAgg = new Map<CostStage, { costUsd: number; calls: number; paidCalls: number }>();
    const toolAgg = new Map<string, { tool: CostTool; model: string; costUsd: number; calls: number }>();

    for (const evt of filteredEvents) {
      const s = stageAgg.get(evt.stage) ?? { costUsd: 0, calls: 0, paidCalls: 0 };
      s.costUsd = roundUsd(s.costUsd + evt.amountUsd);
      s.calls += 1;
      if (evt.amountUsd > 0) {
        s.paidCalls += 1;
      }
      stageAgg.set(evt.stage, s);

      const tKey = `${evt.tool}|${evt.model}`;
      const t = toolAgg.get(tKey) ?? {
        tool: evt.tool,
        model: evt.model,
        costUsd: 0,
        calls: 0,
      };
      t.costUsd = roundUsd(t.costUsd + evt.amountUsd);
      t.calls += 1;
      toolAgg.set(tKey, t);
    }

    const byStage: DashboardStageRow[] = [...stageAgg.entries()]
      .map(([stage, v]) => {
        const avgDenom = v.paidCalls > 0 ? v.paidCalls : v.calls;
        return {
          stage,
          label: STAGE_LABELS[stage] ?? stage,
          costUsd: roundUsd(v.costUsd),
          sharePct:
            totalEventsUsd > 0 ? Number(((v.costUsd / totalEventsUsd) * 100).toFixed(2)) : 0,
          calls: v.calls,
          avgCostUsd: avgDenom > 0 ? roundUsd(v.costUsd / avgDenom) : 0,
        };
      })
      .sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls || a.stage.localeCompare(b.stage));

    const byTool: DashboardToolRow[] = [...toolAgg.values()]
      .map((v) => ({
        tool: v.tool,
        model: v.model,
        label: TOOL_LABELS[v.tool] ?? v.tool,
        costUsd: roundUsd(v.costUsd),
        sharePct:
          totalEventsUsd > 0 ? Number(((v.costUsd / totalEventsUsd) * 100).toFixed(2)) : 0,
        calls: v.calls,
        avgCostUsd: v.calls > 0 ? roundUsd(v.costUsd / v.calls) : 0,
      }))
      .sort(
        (a, b) =>
          b.costUsd - a.costUsd ||
          b.calls - a.calls ||
          `${a.tool}:${a.model}`.localeCompare(`${b.tool}:${b.model}`),
      );

    const totalRuns = filteredRuns.length;
    const decided = published + discarded;
    const roundedTotalCost = roundUsd(totalCostUsd);
    const roundedWastedCost = roundUsd(wastedCostUsd);

    return {
      summary: {
        totalRuns,
        published,
        uploadedPrivate,
        discarded,
        withRevisions,
        totalRevisions,
        pendingApproval,
        failed,
        inProgress,
        approvalRatePct: decided > 0 ? Number(((published / decided) * 100).toFixed(2)) : null,
        failureRatePct: totalRuns > 0 ? Number(((failed / totalRuns) * 100).toFixed(2)) : null,
        totalCostUsd: roundedTotalCost,
        avgCostPerRunUsd: totalRuns > 0 ? roundUsd(roundedTotalCost / totalRuns) : 0,
        effectiveCostPerPublishedUsd:
          published > 0 ? roundUsd(roundedTotalCost / published) : null,
        wastedCostUsd: roundedWastedCost,
        wastedCostPct:
          roundedTotalCost > 0
            ? Number(((roundedWastedCost / roundedTotalCost) * 100).toFixed(2))
            : 0,
        totalViews,
        avgViewsPerPublished:
          published > 0 ? Number((totalViews / published).toFixed(1)) : null,
        totalLikes,
        totalComments,
        engagementRatePct:
          totalViews > 0
            ? Number((((totalLikes + totalComments) / totalViews) * 100).toFixed(2))
            : null,
        costPer1kViewsUsd:
          totalViews > 0 ? roundUsd((roundedTotalCost / totalViews) * 1000) : null,
        viewsSyncedAt,
      },
      byStage,
      byTool,
      byCategory: [...categoryMap.values()],
      dailySeries: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
      videos,
    };
  }

  enqueueTopic(input: { topic: string; category?: Category | null }): QueuedTopicRecord {
    const cleaned = input.topic.trim();
    if (!cleaned) {
      throw new Error('Topic cannot be empty');
    }
    const now = new Date().toISOString();
    const category = input.category ?? null;
    const info = this.insertQueuedTopicStmt.run(category, cleaned, now);
    return {
      id: Number(info.lastInsertRowid),
      category,
      topic: cleaned,
      createdAt: now,
    };
  }

  listQueuedTopics(): QueuedTopicRecord[] {
    const rows = this.listQueuedTopicsStmt.all() as QueuedTopicRow[];
    return rows.map(mapQueuedTopicRow);
  }

  countQueuedTopics(): number {
    const row = this.countQueuedTopicsStmt.get() as { count: number };
    return row.count;
  }

  peekNextQueuedTopic(): QueuedTopicRecord | null {
    const row = this.peekNextQueuedTopicStmt.get() as QueuedTopicRow | undefined;
    return row ? mapQueuedTopicRow(row) : null;
  }

  popNextQueuedTopic(): QueuedTopicRecord | null {
    const popTx = this.db.transaction((): QueuedTopicRecord | null => {
      const row = this.peekNextQueuedTopicStmt.get() as QueuedTopicRow | undefined;
      if (!row) {
        return null;
      }
      this.deleteQueuedTopicStmt.run(row.id);
      return mapQueuedTopicRow(row);
    });
    return popTx();
  }

  removeQueuedTopic(id: number): boolean {
    const info = this.deleteQueuedTopicStmt.run(id);
    return info.changes > 0;
  }

  clearQueuedTopics(): number {
    const info = this.clearQueuedTopicsStmt.run();
    return info.changes;
  }

  listRecentVisualStyles(limit = 8): VisualStyle[] {
    const valid = new Set<string>(VISUAL_STYLES);
    const runs = this.listRecentRuns(limit);
    return runs.map((run) => {
      const s = run.overridesJson?.visualStyle;
      return s && valid.has(s) ? (s as VisualStyle) : '2d_cartoon';
    });
  }

  getChannelStrategySummary(batchSize = 10): ChannelStrategySummary {
    const safeBatchSize = Math.max(1, Math.trunc(batchSize));
    const rows = this.db
      .prepare(
        `
        SELECT
          p.run_id,
          p.category,
          p.hook_formula,
          r.overrides_json,
          s.view_count
        FROM published_history p
        LEFT JOIN runs r ON r.id = p.run_id
        LEFT JOIN youtube_video_stats s ON s.youtube_video_id = p.youtube_video_id
        ORDER BY p.published_at DESC, p.rowid DESC
      `,
      )
      .all() as Array<{
      run_id: string;
      category: Category;
      hook_formula: string;
      overrides_json: string | null;
      view_count: number | null;
    }>;

    const totalPublished = rows.length;
    const currentBatchNumber = Math.floor(totalPublished / safeBatchSize) + 1;
    const currentBatchProgress = totalPublished % safeBatchSize;
    const remainingInBatch =
      totalPublished > 0 && currentBatchProgress === 0 ? 0 : safeBatchSize - currentBatchProgress;

    const aggregate = (
      entries: Array<{ key: string; label: string; viewCount: number | null }>,
    ): StrategyGroupMetric[] => {
      const map = new Map<
        string,
        { key: string; label: string; videoCount: number; syncedCount: number; totalViews: number }
      >();
      for (const e of entries) {
        const existing = map.get(e.key) ?? {
          key: e.key,
          label: e.label,
          videoCount: 0,
          syncedCount: 0,
          totalViews: 0,
        };
        existing.videoCount += 1;
        if (e.viewCount !== null && e.viewCount !== undefined) {
          existing.syncedCount += 1;
          existing.totalViews += e.viewCount;
        }
        map.set(e.key, existing);
      }
      return [...map.values()]
        .map((v) => ({
          ...v,
          avgViews: v.syncedCount > 0 ? Math.round(v.totalViews / v.syncedCount) : null,
        }))
        .sort((a, b) => (b.avgViews ?? -1) - (a.avgViews ?? -1) || b.videoCount - a.videoCount);
    };

    const validStyles = new Set<string>(VISUAL_STYLES);
    const styleEntries = rows.map((row) => {
      let overrides: RunOverrides | null = null;
      if (row.overrides_json) {
        try {
          overrides = JSON.parse(row.overrides_json) as RunOverrides;
        } catch {
          overrides = null;
        }
      }
      const rawStyle = overrides?.visualStyle;
      const style: VisualStyle =
        rawStyle && validStyles.has(rawStyle) ? (rawStyle as VisualStyle) : '2d_cartoon';
      return {
        key: style,
        label: VISUAL_STYLE_LABELS[style],
        viewCount: row.view_count,
      };
    });

    const formatEntries = rows.map((row) => {
      const norm = row.hook_formula
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
      const isHow =
        (/^(como|por que)\b/.test(norm) &&
          !/\b(teria|seria|fosse|aconteceria|mudaria|bastaria)\b/.test(norm)) ||
        /\bsegredo de como\b|\bdetalhe oculto\b/.test(norm);
      return {
        key: isHow ? 'how' : 'speculative',
        label: isHow ? 'Como / Por que' : 'E se...',
        viewCount: row.view_count,
      };
    });

    const categoryEntries = rows.map((row) => ({
      key: row.category,
      label: row.category,
      viewCount: row.view_count,
    }));

    return {
      totalPublished,
      batchSize: safeBatchSize,
      currentBatchNumber,
      currentBatchProgress,
      remainingInBatch,
      byStyle: aggregate(styleEntries),
      byFormat: aggregate(formatEntries),
      byCategory: aggregate(categoryEntries),
    };
  }
}
