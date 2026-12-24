import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  Category,
  PublishedRecord,
  RevisionPlan,
  RunOverrides,
  RunRecord,
  RunStatus,
} from '../types.js';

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
}
