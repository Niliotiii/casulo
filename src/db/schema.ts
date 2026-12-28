import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  slot_key TEXT NOT NULL,
  replacement_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  category TEXT NOT NULL,
  topic TEXT,
  hook_formula TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  telegram_message_id INTEGER,
  telegram_video_message_id INTEGER,
  overrides_json TEXT,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS run_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  feedback_text TEXT NOT NULL,
  revision_plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS published_history (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  topic TEXT NOT NULL,
  hook_formula TEXT NOT NULL,
  youtube_video_id TEXT NOT NULL,
  youtube_url TEXT NOT NULL,
  title TEXT NOT NULL,
  published_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cost_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  tool TEXT NOT NULL,
  model TEXT NOT NULL,
  amount_usd REAL NOT NULL DEFAULT 0,
  is_estimated_backfill INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS youtube_video_stats (
  youtube_video_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  view_count INTEGER NOT NULL DEFAULT 0,
  like_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS queued_topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT,
  topic TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_runs_telegram_message_id ON runs(telegram_message_id);
CREATE INDEX IF NOT EXISTS idx_runs_telegram_video_message_id ON runs(telegram_video_message_id);
CREATE INDEX IF NOT EXISTS idx_runs_created_at ON runs(created_at);
CREATE INDEX IF NOT EXISTS idx_cost_events_run_id ON cost_events(run_id);
CREATE INDEX IF NOT EXISTS idx_cost_events_stage ON cost_events(stage);
CREATE INDEX IF NOT EXISTS idx_cost_events_tool ON cost_events(tool);
CREATE INDEX IF NOT EXISTS idx_cost_events_created_at ON cost_events(created_at);
CREATE INDEX IF NOT EXISTS idx_youtube_video_stats_run_id ON youtube_video_stats(run_id);
`;

export function openDatabase(dbPath: string): Database.Database {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  return db;
}
