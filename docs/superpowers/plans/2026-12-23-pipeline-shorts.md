# Pipeline Agêntica para YouTube Shorts ("E se...") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a self-hosted TypeScript application (`casulo`) that researches, produces, renders, submits for Telegram approval (with surgical partial revisions), and publishes 3 speculative pt-BR YouTube Shorts per day using our own MCP server (`casulo-mcp`), Nano Banana 1K + FFmpeg animation, and SQLite.

**Architecture:** A single Dockerized Node.js 22 / TypeScript service runs an internal MCP server (`casulo-mcp`, over `stdio` + optional Bearer-protected Streamable HTTP `/mcp`), a state-machine orchestrator with `node-cron` (3x/day) and SQLite persistence, a `grammy` Telegram bot (HTTPS webhook in prod, long-polling in dev), and an FFmpeg rendering pipeline with dynamic `.ass` captions and local CC0 music ducking.

**Tech Stack:** Node.js 22, TypeScript (ESM), `@modelcontextprotocol/sdk`, `@google/genai`, `grammy`, `googleapis`, `better-sqlite3`, `node-cron`, `zod`, FFmpeg (`ffmpeg`/`ffprobe` via `child_process`), Vitest, Docker.

**Spec:** [2026-12-23-pipeline-shorts-design.md](file:///Users/danilosaiter/Dev%20Pessoal/casulo/docs/superpowers/specs/2026-12-23-pipeline-shorts-design.md)

## Global Constraints

- Language of all generated scripts, titles, descriptions, hashtags, and Telegram messages: **Português do Brasil (pt-BR)**.
- Four fixed categories: `'financas' | 'tecnologia' | 'ciencia' | 'historia'`, balanced across the week.
- Hook catalog: at least **12 distinct speculative formulas**, never repeating any formula used in the last **5 runs**.
- Mandatory web research before scripting: `research_topic` must return **at least 3 verifiable facts with source URLs** or fail explicitly (never fabricate facts).
- Target narration length: **25–35 seconds** (~65–95 words in pt-BR); acceptable audio window **22–40 seconds**.
- Visual default: **5–7 scenes** generated in **9:16** via Nano Banana 1K (`gemini-2.5-flash-image`), animated via FFmpeg to **1080×1920 @ 30fps, H.264/AAC, < 50 MB**.
- v1 API accounts: **Google Gemini API** (default LLM/Search/Image/TTS) + **Groq** (`whisper-large-v3-turbo` for word timestamps) + **fal.ai** (optional on-demand image-to-video); premium TTS kept behind pluggable `TtsProvider` interface.
- Single human control gate: Telegram owner-only (`TELEGRAM_OWNER_CHAT_ID`); `publish_youtube_short` must reject any run where `runs.status !== 'APPROVED'`.
- Approval publishes **immediately** (`status.privacyStatus = "public"`, with defensive `UPLOADED_PRIVATE` fallback + YouTube Studio link).
- Discard marks the topic rejected and **automatically triggers a replacement run**, capped at **2 automatic replacements per `slot_key`** (3 total attempts).
- Pending queue circuit breaker: cron pauses new scheduled runs when **`AWAITING_APPROVAL >= 6`** and notifies the owner once.
- Artifact retention: keep `data/runs/<runId>/` for **7 days** after `PUBLISHED`/`DISCARDED`; retain SQLite metadata indefinitely.

## Review Focus

1. **Spoofed Telegram webhook or non-owner Telegram user:** messages/callbacks from any chat other than `TELEGRAM_OWNER_CHAT_ID` must be silently ignored, and `/telegram/webhook` requests without the matching `X-Telegram-Bot-Api-Secret-Token` header must return `401` (pinned in Task 9).
2. **Groq Whisper outage or missing key during narration:** `generate_narration` must fall back to proportional word-level timestamps so rendering still succeeds with synced captions (pinned in Task 4).
3. **ASS special characters and Portuguese diacritics (`{`, `}`, `\`, `ç`, `ã`, `é`) in narration:** `captions.ts` must escape ASS control tokens and preserve UTF-8 Portuguese characters without breaking FFmpeg `subtitles` rendering (pinned in Task 3).
4. **Multiple pending Shorts in Telegram:** clicking buttons or replying directly to an older video message must route strictly to that video's `runId` via `callback_data` / `telegram_message_id` without cross-talk (pinned in Task 9).
5. **Runaway API spending on repeated discards or abandoned backlog:** discard auto-replacement must stop at `replacement_count >= 2` for a `slot_key` and cron must halt at `AWAITING_APPROVAL >= 6` (pinned in Task 8).

---

## File Map

- `package.json`, `tsconfig.json`, `vitest.config.ts`, `.env.example`, `.gitignore` — project tooling & runtime config
- `src/config.ts` — Zod-validated environment config & defaults
- `src/types.ts` — shared domain types (`Category`, `RunStatus`, `RunRecord`, `ResearchDossier`, `ScriptStoryboard`, `RevisionPlan`, etc.)
- `src/utils/retry.ts`, `src/utils/cost.ts` — exponential backoff retry & per-call cost estimator
- `src/db/schema.ts`, `src/db/repository.ts` — SQLite DDL & typed persistence for `runs`, `run_revisions`, `published_history`, `settings`
- `src/storage/artifacts.ts` — `data/runs/<runId>/` artifact I/O & 7-day cleanup
- `assets/music/catalog.json`, `src/media/music.ts` — local CC0/royalty-free track catalog & mood selector
- `src/media/captions.ts` — dynamic 2–4 word `.ass` caption generator (safe zone 9:16 + active word highlight)
- `src/media/ffmpeg.ts` — FFmpeg video composer (Ken Burns / AI clip mix, crossfades, vignette, ducked music, H.264/AAC < 50 MB)
- `src/providers/tts.ts` — `TtsProvider` interface + `GeminiTtsProvider` implementation
- `src/providers/gemini.ts` — Gemini Flash + Google Search Grounding, structured JSON helper, Nano Banana 1K image generation
- `src/providers/groq-whisper.ts` — Groq Whisper word timestamps + proportional fallback
- `src/providers/fal-video.ts` — `VideoAnimator` interface + fal.ai async job adapter
- `src/providers/youtube.ts` — YouTube Data API v3 uploader + `UPLOADED_PRIVATE` fallback detection
- `src/mcp/tools/pick-topic.ts`, `research-topic.ts`, `write-script.ts`, `generate-narration.ts`, `generate-scene.ts`, `render-short.ts`, `submit-approval.ts`, `publish-youtube.ts` — the 8 MCP tool handlers
- `src/mcp/server.ts`, `src/mcp/client.ts` — `casulo-mcp` server (`stdio` + optional Bearer HTTP `/mcp`) and internal `stdio` client
- `src/orchestrator/revision-planner.ts`, `pipeline.ts`, `scheduler.ts` — surgical revision LLM planner, run state machine, 3x/day cron & daily cleanup
- `src/telegram/bot.ts` — `grammy` owner-only bot, webhook/polling, inline keyboards, direct reply routing, slash commands
- `src/index.ts` — HTTP server (`/health`, `/telegram/webhook`, optional `/mcp`) + orchestrator & scheduler bootstrap
- `scripts/auth-youtube.ts` — interactive OAuth2 CLI (`npm run auth:youtube`)
- `Dockerfile`, `docker-compose.yml`, `docs/setup-guide.md` — container packaging & step-by-step setup guide

---

### Task 1: Project Scaffolding, Config, Domain Types & Retry/Cost Utilities

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.env.example`, `.gitignore`
- Create: `src/config.ts`, `src/types.ts`, `src/utils/retry.ts`, `src/utils/cost.ts`
- Test: `tests/utils/retry.test.ts`

**Interfaces:**
- Consumes: none
- Produces:
  - `loadConfig(env?: NodeJS.ProcessEnv): AppConfig` in `src/config.ts`
  - `CATEGORIES`, `Category`, `RunStatus`, `RunRecord`, `RunOverrides`, `FactItem`, `ResearchDossier`, `ScenePlan`, `ScriptStoryboard`, `WordTimestamp`, `CaptionTrack`, `RevisionTarget`, `RevisionPlan`, `PublishedRecord` in `src/types.ts`
  - `withRetry<T>(fn: () => Promise<T>, opts?: RetryOptions): Promise<T>` and `isTransientError(err: unknown): boolean` in `src/utils/retry.ts`
  - `estimateCostUsd(kind: CostEventKind, count?: number): number` in `src/utils/cost.ts`

- [ ] **Step 1: Initialize Git repository and project config files**

Initialize git (`git init`), create `package.json` (`"type": "module"`, Node `>=22`, scripts: `dev`, `build`, `start`, `test`, `mcp:stdio`, `auth:youtube`; dependencies: `@google/genai`, `@modelcontextprotocol/sdk`, `better-sqlite3`, `dotenv`, `grammy`, `googleapis`, `node-cron`, `zod`; devDependencies: `@types/better-sqlite3`, `@types/node`, `@types/node-cron`, `tsx`, `typescript`, `vitest`), `tsconfig.json` (`ES2022`, `NodeNext`, `strict: true`), `vitest.config.ts`, `.gitignore` (ignoring `node_modules/`, `dist/`, `.env`, `data/`), and `.env.example` documenting all required/optional vars (`GEMINI_API_KEY`, `GROQ_API_KEY`, `FAL_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_CHAT_ID`, `TELEGRAM_MODE`, `TELEGRAM_WEBHOOK_URL`, `TELEGRAM_WEBHOOK_SECRET`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`, `CRON_SCHEDULES`, `TIMEZONE`, `DATA_DIR`, `MUSIC_DIR`, `PORT`, `MCP_HTTP_ENABLED`, `MCP_HTTP_TOKEN`, `RETENTION_DAYS`). Run `npm install`.

- [ ] **Step 2: Write the failing test in `tests/utils/retry.test.ts`**

```ts
import { describe, expect, it, vi } from 'vitest';
import { withRetry, isTransientError } from '../../src/utils/retry.js';
import { loadConfig } from '../../src/config.js';
import { estimateCostUsd } from '../../src/utils/cost.js';

describe('retry & config utilities', () => {
  it('retries transient 429/5xx errors up to maxAttempts and succeeds', async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Rate limited'), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error('Server error'), { status: 503 }))
      .mockResolvedValueOnce('ok');

    const result = await withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('does not retry non-transient 400/401 errors', async () => {
    const fn = vi.fn().mockRejectedValue(Object.assign(new Error('Bad request'), { status: 400 }));
    await expect(withRetry(fn, { maxAttempts: 3, baseDelayMs: 1 })).rejects.toThrow('Bad request');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(isTransientError({ status: 401 })).toBe(false);
  });

  it('loads defaults from env and validates required keys', () => {
    const cfg = loadConfig({
      GEMINI_API_KEY: 'test-gemini',
      TELEGRAM_BOT_TOKEN: 'test-bot',
      TELEGRAM_OWNER_CHAT_ID: '123456',
    });
    expect(cfg.timezone).toBe('America/Sao_Paulo');
    expect(cfg.cronSchedules).toEqual(['0 9 * * *', '0 14 * * *', '0 19 * * *']);
    expect(cfg.maxPendingApprovals).toBe(6);
    expect(cfg.maxAutoReplacementsPerSlot).toBe(2);
    expect(cfg.retentionDays).toBe(7);
  });

  it('estimates nano banana 1k image cost at ~$0.039 per image', () => {
    expect(estimateCostUsd('nano_banana_1k', 6)).toBeCloseTo(0.234, 3);
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/utils/retry.test.ts`
Expected: FAIL with missing module errors for `src/utils/retry.js`, `src/config.js`, `src/utils/cost.js`.

- [ ] **Step 4: Implement `src/types.ts`, `src/config.ts`, `src/utils/retry.ts`, and `src/utils/cost.ts`**

- `src/types.ts`: define exact string unions (`CATEGORIES = ['financas', 'tecnologia', 'ciencia', 'historia'] as const`, `RunStatus = 'PENDING' | 'RESEARCHING' | 'SCRIPTING' | 'PRODUCING' | 'AWAITING_APPROVAL' | 'REVISING' | 'APPROVED' | 'PUBLISHING' | 'PUBLISHED' | 'UPLOADED_PRIVATE' | 'DISCARDED' | 'FAILED'`) and interfaces for `RunRecord`, `RunOverrides`, `ResearchDossier`, `ScriptStoryboard`, `CaptionTrack`, `RevisionPlan`, `PublishedRecord`.
- `src/config.ts`: parse env with `zod`, defaulting `timezone: 'America/Sao_Paulo'`, `cronSchedules: ['0 9 * * *', '0 14 * * *', '0 19 * * *']`, `maxPendingApprovals: 6`, `maxAutoReplacementsPerSlot: 2`, `retentionDays: 7`, `defaultImageModel: 'gemini-2.5-flash-image'`, `defaultLlmModel: 'gemini-2.5-flash'`, `defaultTtsModel: 'gemini-2.5-flash-preview-tts'`, `defaultTtsVoice: 'Kore'`.
- `src/utils/retry.ts`: `isTransientError` matches HTTP `429`, `500–599`, and network codes (`ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EAI_AGAIN`); `withRetry` implements exponential backoff (`baseDelayMs * 2^(attempt-1)`).
- `src/utils/cost.ts`: unit cost table (`gemini_flash_search: 0.015`, `gemini_flash_text: 0.002`, `gemini_pro_text: 0.02`, `nano_banana_1k: 0.039`, `nano_banana_hd: 0.078`, `gemini_tts: 0.01`, `groq_whisper: 0`, `fal_video_clip: 0.15`).

- [ ] **Step 5: Run tests and verify pass**

Run: `npx vitest run tests/utils/retry.test.ts && npx tsc --noEmit`
Expected: PASS (4 tests) and zero TypeScript errors.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .env.example .gitignore src/ tests/utils/retry.test.ts docs/superpowers/
git commit -m "feat: scaffold project, config, domain types, and retry/cost utils"
```

---

### Task 2: SQLite Persistence & Run Artifacts Storage

**Files:**
- Create: `src/db/schema.ts`, `src/db/repository.ts`, `src/storage/artifacts.ts`
- Test: `tests/db/repository.test.ts`

**Interfaces:**
- Consumes: `src/types.ts`
- Produces:
  - `openDatabase(dbPath: string): Database.Database` in `src/db/schema.ts`
  - `class CasuloRepository` in `src/db/repository.ts` with methods:
    - `createRun(input: CreateRunInput): RunRecord`
    - `getRun(id: string): RunRecord | null`
    - `getRunByTelegramMessageId(messageId: number): RunRecord | null`
    - `updateRun(id: string, patch: Partial<RunRecord>): RunRecord`
    - `addCost(id: string, deltaUsd: number): void`
    - `countByStatus(status: RunStatus): number`
    - `listRecentRuns(limit: number): RunRecord[]`
    - `listRecentHooks(limit: number): string[]`
    - `listUsedTopics(limit: number): string[]`
    - `listRecentCategories(limit: number): Category[]`
    - `addRevision(input: { runId: string; version: number; feedbackText: string; revisionPlan: RevisionPlan }): void`
    - `recordPublished(input: Omit<PublishedRecord, 'id'>): PublishedRecord`
    - `listExpiredArtifactRunIds(retentionDays: number, nowIso?: string): string[]`
    - `getSetting(key: string): string | null`, `setSetting(key: string, value: string): void`
  - `class ArtifactStore` in `src/storage/artifacts.ts` with methods:
    - `getRunDir(runId: string): string`
    - `ensureRunDir(runId: string): Promise<string>`
    - `getScenePath(runId: string, sceneIndex: number, ext: 'png' | 'mp4'): string`
    - `getOutputVideoPath(runId: string, version: number): string`
    - `writeJson<T>(runId: string, filename: string, data: T): Promise<string>`
    - `readJson<T>(runId: string, filename: string): Promise<T>`
    - `exists(filePath: string): boolean`
    - `cleanupExpiredRuns(runIds: string[]): Promise<number>`

- [ ] **Step 1: Write the failing test in `tests/db/repository.test.ts`**

```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/schema.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { ArtifactStore } from '../../src/storage/artifacts.js';

describe('CasuloRepository & ArtifactStore', () => {
  const tmpDirs: string[] = [];
  afterEach(() => {
    for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('tracks runs, telegram message lookup, hooks, topics, and replacements', () => {
    const db = openDatabase(':memory:');
    const repo = new CasuloRepository(db);

    const r1 = repo.createRun({
      id: 'run_1',
      slotKey: '2026-12-23#1',
      replacementCount: 0,
      category: 'financas',
      topic: 'E se o ouro acabasse amanhã?',
      hookFormula: 'E se...',
    });
    repo.updateRun(r1.id, { status: 'AWAITING_APPROVAL', telegramMessageId: 9001 });
    repo.addCost(r1.id, 0.25);

    expect(repo.getRunByTelegramMessageId(9001)?.id).toBe('run_1');
    expect(repo.getRun('run_1')?.estimatedCostUsd).toBeCloseTo(0.25, 4);
    expect(repo.countByStatus('AWAITING_APPROVAL')).toBe(1);
    expect(repo.listRecentHooks(5)).toEqual(['E se...']);
    expect(repo.listUsedTopics(100)).toContain('E se o ouro acabasse amanhã?');
  });

  it('cleans up artifact directories older than retentionDays while keeping SQLite records', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-store-'));
    tmpDirs.push(dir);
    const db = openDatabase(path.join(dir, 'casulo.db'));
    const repo = new CasuloRepository(db);
    const store = new ArtifactStore(dir);

    repo.createRun({ id: 'old_run', slotKey: '2026-12-01#1', replacementCount: 0, category: 'ciencia' });
    repo.updateRun('old_run', { status: 'PUBLISHED', updatedAt: '2026-12-01T12:00:00.000Z' });
    await store.writeJson('old_run', 'research.json', { ok: true });

    const expired = repo.listExpiredArtifactRunIds(7, '2026-12-23T12:00:00.000Z');
    expect(expired).toEqual(['old_run']);
    const removed = await store.cleanupExpiredRuns(expired);
    expect(removed).toBe(1);
    expect(fs.existsSync(store.getRunDir('old_run'))).toBe(false);
    expect(repo.getRun('old_run')).not.toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/db/repository.test.ts`
Expected: FAIL with missing module errors.

- [ ] **Step 3: Implement `src/db/schema.ts`, `src/db/repository.ts`, and `src/storage/artifacts.ts`**

- `src/db/schema.ts`: enable WAL mode & foreign keys; create tables `runs` (`id`, `slot_key`, `replacement_count`, `status`, `category`, `topic`, `hook_formula`, `version`, `telegram_message_id`, `telegram_video_message_id`, `overrides_json`, `estimated_cost_usd`, `last_error`, `created_at`, `updated_at`), `run_revisions`, `published_history`, and `settings` with indexes on `runs(status)`, `runs(telegram_message_id)`, `runs(telegram_video_message_id)`, and `runs(created_at)`.
- `src/db/repository.ts`: implement all methods using prepared statements; `getRunByTelegramMessageId(messageId)` matches either `telegram_message_id` or `telegram_video_message_id`; `listUsedTopics` includes both `published_history` and non-empty `runs.topic` (including `DISCARDED` runs so rejected topics aren't picked again).
- `src/storage/artifacts.ts`: manage `path.join(dataDir, 'runs', runId)` and `scenes/` subdirectory cleanly.

- [ ] **Step 4: Run tests and verify pass**

Run: `npx vitest run tests/db/repository.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/db/ src/storage/ tests/db/repository.test.ts
git commit -m "feat: add SQLite repository and run artifact store with retention cleanup"
```

---

### Task 3: Media Engine — Captions (`.ass`), Music Catalog & FFmpeg Renderer

**Files:**
- Create: `assets/music/catalog.json`, `src/media/music.ts`, `src/media/captions.ts`, `src/media/ffmpeg.ts`
- Test: `tests/media/captions.test.ts`, `tests/media/ffmpeg.test.ts`

**Interfaces:**
- Consumes: `src/types.ts` (`WordTimestamp`, `ScenePlan`, `MusicMood`)
- Produces:
  - `generateAssSubtitles(words: WordTimestamp[], opts?: CaptionRenderOptions): string` and `escapeAssText(text: string): string` in `src/media/captions.ts`
  - `loadMusicCatalog(musicDir: string): MusicTrack[]` and `pickMusicTrack(musicDir: string, mood: MusicMood, excludeTrackId?: string): MusicTrack | null` in `src/media/music.ts`
  - `renderShortVideo(input: RenderShortInput): Promise<RenderShortOutput>` and `probeMediaDuration(filePath: string): Promise<number>` in `src/media/ffmpeg.ts`

- [ ] **Step 1: Write failing tests in `tests/media/captions.test.ts` and `tests/media/ffmpeg.test.ts`**

`tests/media/captions.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { generateAssSubtitles, escapeAssText } from '../../src/media/captions.js';

describe('ASS captions generator', () => {
  it('groups words into 2-4 word chunks with active-word highlight and 9:16 safe margins', () => {
    const ass = generateAssSubtitles([
      { word: 'E', startSec: 0.0, endSec: 0.2 },
      { word: 'se', startSec: 0.2, endSec: 0.4 },
      { word: 'a', startSec: 0.4, endSec: 0.5 },
      { word: 'ação', startSec: 0.5, endSec: 0.9 },
      { word: 'caísse', startSec: 0.9, endSec: 1.4 },
    ]);
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('PlayResY: 1920');
    expect(ass).toContain('ação');
    expect(ass).toContain('caísse');
    expect(ass).toMatch(/Dialogue: 0,0:00:00\.00,0:00:00\.20/);
  });

  it('escapes ASS control braces and backslashes while preserving pt-BR diacritics', () => {
    expect(escapeAssText('R$ {100}\\mil — ação & história!')).toBe('R$ \\{100\\}\\\\mil — ação & história!');
  });
});
```

`tests/media/ffmpeg.test.ts`:
```ts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderShortVideo, probeMediaDuration } from '../../src/media/ffmpeg.js';

describe('FFmpeg short renderer', () => {
  const tmpDirs: string[] = [];
  afterEach(() => {
    for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('renders a 1080x1920 H.264/AAC MP4 under 50MB from PNG scenes + WAV audio + ASS captions', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ffmpeg-'));
    tmpDirs.push(dir);
    const img1 = path.join(dir, 's1.png');
    const img2 = path.join(dir, 's2.png');
    const wav = path.join(dir, 'voice.wav');
    const ass = path.join(dir, 'subs.ass');
    const out = path.join(dir, 'out.mp4');

    // Generate 2 tiny synthetic 9:16 PNGs and 2s WAV via ffmpeg
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=navy:s=540x960:d=0.1', '-frames:v', '1', img1], { stdio: 'ignore' });
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=darkred:s=540x960:d=0.1', '-frames:v', '1', img2], { stdio: 'ignore' });
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ar', '24000', '-ac', '1', wav], { stdio: 'ignore' });
    fs.writeFileSync(ass, '[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,72,&H00FFFFFF,&H0000FFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,2,2,80,80,360,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,Teste ação!\n');

    const res = await renderShortVideo({
      scenes: [
        { assetPath: img1, assetType: 'image', cameraMotion: 'zoom_in', weight: 1 },
        { assetPath: img2, assetType: 'image', cameraMotion: 'pan_left', weight: 1 },
      ],
      narrationPath: wav,
      assPath: ass,
      musicPath: null,
      outputPath: out,
    });

    expect(fs.existsSync(res.videoPath)).toBe(true);
    expect(res.sizeBytes).toBeLessThan(50 * 1024 * 1024);
    expect(res.durationSec).toBeGreaterThan(1.5);
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', out], { encoding: 'utf8' }));
    expect(probe.streams[0]).toMatchObject({ width: 1080, height: 1920, codec_name: 'h264' });
    expect(await probeMediaDuration(out)).toBeGreaterThan(1.5);
  }, 30000);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/media/captions.test.ts tests/media/ffmpeg.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement `assets/music/catalog.json`, `src/media/music.ts`, `src/media/captions.ts`, and `src/media/ffmpeg.ts`**

- `assets/music/catalog.json`: empty/template manifest with mood entries (`suspense`, `science`, `finance`, `history`, `neutral`) ready for CC0 files; `pickMusicTrack` skips missing files gracefully and avoids repeating `excludeTrackId` when alternatives exist.
- `src/media/captions.ts`: UTF-8 `.ass` (`PlayResX: 1080`, `PlayResY: 1920`, `MarginV: 380` to clear Shorts bottom UI, `MarginR: 120` to clear right-side icons), chunks of 2–4 words emitting per-word highlight `{\c&H0000FFFF&}` transitions; `escapeAssText` escapes `{`, `}`, `\` cleanly.
- `src/media/ffmpeg.ts`:
  - Probes `narrationPath` duration, allocates scene durations proportionally to `weight`, adds 0.25s `xfade` crossfades between scenes.
  - For `assetType === 'image'`: scales to cover 1080×1920 + applies smooth `zoompan` matching `cameraMotion` (`zoom_in`, `zoom_out`, `pan_left`, `pan_right`, `diagonal_drift`) at 30fps.
  - For `assetType === 'video'`: loops/trims and center-crops to 1080×1920 @ 30fps.
  - Burns `.ass` subtitles using `ass=...` filter (escaping path colons/backslashes), adds subtle vignette, mixes optional looped `musicPath` attenuated to `-18dB` with `sidechaincompress` ducking under narration + final 1.2s fade-out, encodes H.264 (`-pix_fmt yuv420p -crf 23 -movflags +faststart`) + AAC 128k.

- [ ] **Step 4: Run tests and verify pass**

Run: `npx vitest run tests/media/captions.test.ts tests/media/ffmpeg.test.ts`
Expected: PASS (all tests, real MP4 verified with `ffprobe`).

- [ ] **Step 5: Commit**

```bash
git add assets/music/catalog.json src/media/ tests/media/
git commit -m "feat: add ASS caption generator, music catalog, and FFmpeg 9:16 renderer"
```

---

### Task 4: AI & External Providers (Gemini, TTS, Groq Whisper, fal.ai Video, YouTube)

**Files:**
- Create: `src/providers/tts.ts`, `src/providers/gemini.ts`, `src/providers/groq-whisper.ts`, `src/providers/fal-video.ts`, `src/providers/youtube.ts`
- Test: `tests/providers/groq-whisper.test.ts`, `tests/providers/youtube.test.ts`

**Interfaces:**
- Consumes: `src/config.ts`, `src/types.ts`, `src/utils/retry.ts`
- Produces:
  - `interface TtsProvider { readonly name: string; synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult> }` and `class GeminiTtsProvider` in `src/providers/tts.ts`
  - `class GeminiProvider` in `src/providers/gemini.ts` with `researchWithSearch(...)`, `generateStructuredJson<T>(...)`, `generateImage1k(...)`
  - `transcribeWordTimestamps(audioPath: string, fallbackText: string, durationSec: number, groqApiKey?: string, fetchImpl?: typeof fetch): Promise<{ words: WordTimestamp[]; source: 'groq' | 'fallback' }>` in `src/providers/groq-whisper.ts`
  - `interface VideoAnimator { readonly name: string; animateImage(input: AnimateImageInput): Promise<Buffer> }` and `class FalVideoAnimator` in `src/providers/fal-video.ts`
  - `class YouTubePublisher` in `src/providers/youtube.ts` with `uploadShort(input: YouTubeUploadInput): Promise<YouTubeUploadResult>`

- [ ] **Step 1: Write failing tests in `tests/providers/groq-whisper.test.ts` and `tests/providers/youtube.test.ts`**

`tests/providers/groq-whisper.test.ts`:
```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { transcribeWordTimestamps } from '../../src/providers/groq-whisper.js';

describe('Groq Whisper timestamps with fallback', () => {
  it('parses word-level timestamps from Groq verbose_json response', async () => {
    const tmpFile = path.join(os.tmpdir(), `whisper-test-${Date.now()}.wav`);
    fs.writeFileSync(tmpFile, Buffer.from('RIFF0000WAVE'));
    const mockFetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      words: [
        { word: 'E', start: 0.0, end: 0.2 },
        { word: 'se', start: 0.2, end: 0.5 },
      ],
    }), { status: 200 }));

    const res = await transcribeWordTimestamps(tmpFile, 'E se', 1.0, 'groq-key', mockFetch as unknown as typeof fetch);
    expect(res.source).toBe('groq');
    expect(res.words).toHaveLength(2);
    fs.unlinkSync(tmpFile);
  });

  it('falls back to proportional word timestamps when Groq fails or key is omitted', async () => {
    const mockFetch = vi.fn().mockResolvedValue(new Response('error', { status: 500 }));
    const tmpFile = path.join(os.tmpdir(), `whisper-fb-${Date.now()}.wav`);
    fs.writeFileSync(tmpFile, Buffer.from('RIFF0000WAVE'));

    const res = await transcribeWordTimestamps(tmpFile, 'E se o ouro sumisse', 5.0, 'groq-key', mockFetch as unknown as typeof fetch);
    expect(res.source).toBe('fallback');
    expect(res.words).toHaveLength(5);
    expect(res.words[0].startSec).toBeCloseTo(0, 2);
    expect(res.words[4].endSec).toBeCloseTo(5.0, 2);
    fs.unlinkSync(tmpFile);
  });
});
```

`tests/providers/youtube.test.ts`:
```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { YouTubePublisher } from '../../src/providers/youtube.js';

describe('YouTubePublisher', () => {
  it('returns public url when YouTube preserves privacyStatus=public', async () => {
    const videoFile = path.join(os.tmpdir(), `yt-ok-${Date.now()}.mp4`);
    fs.writeFileSync(videoFile, Buffer.from('fake-mp4'));
    const fakeClient = {
      videos: {
        insert: vi.fn().mockResolvedValue({
          data: { id: 'abc123', status: { privacyStatus: 'public' } },
        }),
      },
    };
    const pub = new YouTubePublisher(fakeClient as never);
    const res = await pub.uploadShort({
      videoPath: videoFile,
      title: 'E se a internet parasse? #Shorts',
      description: 'Fontes: ...',
      tags: ['Shorts', 'tecnologia'],
      privacyStatus: 'public',
    });
    expect(res.videoId).toBe('abc123');
    expect(res.actualPrivacyStatus).toBe('public');
    expect(res.url).toBe('https://youtube.com/shorts/abc123');
    fs.unlinkSync(videoFile);
  });

  it('flags privacy downgrade to private with YouTube Studio handoff link', async () => {
    const videoFile = path.join(os.tmpdir(), `yt-priv-${Date.now()}.mp4`);
    fs.writeFileSync(videoFile, Buffer.from('fake-mp4'));
    const fakeClient = {
      videos: {
        insert: vi.fn().mockResolvedValue({
          data: { id: 'xyz789', status: { privacyStatus: 'private' } },
        }),
      },
    };
    const pub = new YouTubePublisher(fakeClient as never);
    const res = await pub.uploadShort({
      videoPath: videoFile,
      title: 'Teste #Shorts',
      description: 'Desc',
      tags: ['Shorts'],
      privacyStatus: 'public',
    });
    expect(res.actualPrivacyStatus).toBe('private');
    expect(res.studioUrl).toBe('https://studio.youtube.com/video/xyz789/edit');
    fs.unlinkSync(videoFile);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/providers/groq-whisper.test.ts tests/providers/youtube.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement all 5 provider files**

- `src/providers/gemini.ts`: uses `@google/genai` wrapped in `withRetry`:
  - `researchWithSearch`: calls `gemini-2.5-flash` (or override) with `tools: [{ googleSearch: {} }]`, extracts grounding chunks (`title` + `uri`) + structured claims into `ResearchDossier`.
  - `generateStructuredJson<T>`: uses `responseMimeType: 'application/json'` and validates output against passed `zod` schema.
  - `generateImage1k`: calls `gemini-2.5-flash-image` (or override) requesting `9:16` vertical framing, returns PNG `Buffer`.
- `src/providers/tts.ts`: `TtsProvider` interface + `GeminiTtsProvider` calling `gemini-2.5-flash-preview-tts` with `responseModalities: ['AUDIO']` and `speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName`, wrapping raw 24kHz mono 16-bit PCM into a valid `.wav` header and normalizing loudness via FFmpeg `loudnorm`.
- `src/providers/groq-whisper.ts`: multipart POST to `https://api.groq.com/openai/v1/audio/transcriptions` (`model: 'whisper-large-v3-turbo'`, `language: 'pt'`, `response_format: 'verbose_json'`, `timestamp_granularities[]: 'word'`); on missing key or error after retry, allocates proportional word timings weighted by character length.
- `src/providers/fal-video.ts`: `VideoAnimator` interface + `FalVideoAnimator` submitting image-to-video job (`fal-ai/ltx-video` or configurable endpoint) via fal.ai queue REST API, polling until completion, downloading MP4 `Buffer`.
- `src/providers/youtube.ts`: accepts injected `youtube_v3.Youtube` client or constructs one via OAuth2 (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`), streams `videoPath` into `videos.insert`, returns `{ videoId, url, studioUrl, actualPrivacyStatus, publishedAt }`.

- [ ] **Step 4: Run tests and verify pass**

Run: `npx vitest run tests/providers/groq-whisper.test.ts tests/providers/youtube.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/providers/ tests/providers/
git commit -m "feat: add Gemini, TTS, Groq Whisper, fal.ai Video, and YouTube providers"
```

---

### Task 5: MCP Editorial Tools (`pick_topic`, `research_topic`, `write_script_and_storyboard`)

**Files:**
- Create: `src/mcp/tools/pick-topic.ts`, `src/mcp/tools/research-topic.ts`, `src/mcp/tools/write-script.ts`
- Test: `tests/mcp/tools/pick-topic.test.ts`, `tests/mcp/tools/research-and-script.test.ts`

**Interfaces:**
- Consumes: `CasuloRepository`, `ArtifactStore`, `GeminiProvider`, `estimateCostUsd`
- Produces:
  - `HOOK_FORMULAS` (≥12 pt-BR formulas), `pickTopic(deps, input): Promise<PickTopicOutput>` in `src/mcp/tools/pick-topic.ts`
  - `researchTopic(deps, input): Promise<ResearchTopicOutput>` in `src/mcp/tools/research-topic.ts`
  - `writeScriptAndStoryboard(deps, input): Promise<WriteScriptOutput>` in `src/mcp/tools/write-script.ts`

- [ ] **Step 1: Write failing tests in `tests/mcp/tools/pick-topic.test.ts` and `tests/mcp/tools/research-and-script.test.ts`**

`tests/mcp/tools/pick-topic.test.ts`:
```ts
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../src/db/schema.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { HOOK_FORMULAS, pickTopic } from '../../src/mcp/tools/pick-topic.js';

describe('pick_topic MCP tool', () => {
  it('has at least 12 hook formulas, balances categories, and never repeats last 5 hooks', async () => {
    expect(HOOK_FORMULAS.length).toBeGreaterThanOrEqual(12);
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const recentHooks = HOOK_FORMULAS.slice(0, 5);
    const cats = ['financas', 'tecnologia', 'ciencia', 'financas', 'tecnologia'] as const;
    recentHooks.forEach((h, i) => {
      repo.createRun({ id: `r_${i}`, slotKey: `s_${i}`, replacementCount: 0, category: cats[i], topic: `Tema ${i}`, hookFormula: h });
    });

    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        topic: 'O colapso da Rota da Seda',
        hookExample: `${HOOK_FORMULAS[5]} a Rota da Seda nunca tivesse existido?`,
        angle: 'Impacto no comércio global e na moeda europeia',
        rationale: 'Forte cadeia causal histórica',
      }),
    };

    const picked = await pickTopic({ repo, gemini: gemini as never }, {});
    expect(picked.category).toBe('historia'); // least used among the 4
    expect(recentHooks).not.toContain(picked.hookFormula);
  });
});
```

`tests/mcp/tools/research-and-script.test.ts`:
```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../src/db/schema.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { ArtifactStore } from '../../src/storage/artifacts.js';
import { researchTopic } from '../../src/mcp/tools/research-topic.js';
import { writeScriptAndStoryboard } from '../../src/mcp/tools/write-script.js';

describe('research_topic & write_script_and_storyboard', () => {
  it('fails explicitly if web research returns fewer than 3 sourced facts', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ed-'));
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({ id: 'r1', slotKey: '2026-12-23#1', replacementCount: 0, category: 'ciencia' });
    const gemini = {
      researchWithSearch: vi.fn().mockResolvedValue({
        facts: [{ claim: 'Fato único', sourceTitle: 'Wiki', sourceUrl: 'https://example.com' }],
        summary: 'Pouco',
        caveats: [],
      }),
    };
    await expect(researchTopic({ repo, store, gemini: gemini as never }, { runId: 'r1', category: 'ciencia', topic: 'T', angle: 'A' }))
      .rejects.toThrow(/3 fatos/i);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('persists research.json and script.json with 5-7 scenes grounded in research', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-ed2-'));
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({ id: 'r2', slotKey: '2026-12-23#1', replacementCount: 0, category: 'financas' });
    const dossier = {
      facts: [
        { claim: 'Bretton Woods acabou em 1971', numbersOrDates: '1971', sourceTitle: 'Fed', sourceUrl: 'https://fed.gov/1' },
        { claim: 'Ouro era fixado a US$ 35 por onça', numbersOrDates: 'US$ 35', sourceTitle: 'IMF', sourceUrl: 'https://imf.org/2' },
        { claim: 'Reservas dos EUA caíram abaixo de 25%', numbersOrDates: '25%', sourceTitle: 'BIS', sourceUrl: 'https://bis.org/3' },
      ],
      summary: 'Fim do padrão-ouro.',
      caveats: [],
    };
    const gemini = {
      researchWithSearch: vi.fn().mockResolvedValue(dossier),
      generateStructuredJson: vi.fn().mockResolvedValue({
        narrationText: 'Imagine um mundo onde o dólar nunca tivesse saído do padrão-ouro em 1971...',
        estimatedSeconds: 30,
        scenes: Array.from({ length: 5 }, (_, i) => ({
          index: i + 1,
          durationSec: 6,
          visualPrompt: `Cena ${i + 1} cinematográfica sobre padrão-ouro`,
          cameraMotion: 'zoom_in',
        })),
        musicMood: 'finance',
        factCheckNotes: ['1971 (Fed)', 'US$ 35 (IMF)'],
      }),
    };

    const res = await researchTopic({ repo, store, gemini: gemini as never }, { runId: 'r2', category: 'financas', topic: 'Padrão-ouro', angle: '1971' });
    expect(fs.existsSync(res.researchPath)).toBe(true);

    const script = await writeScriptAndStoryboard({ repo, store, gemini: gemini as never }, { runId: 'r2', researchPath: res.researchPath, hookFormula: 'Imagine um mundo onde...' });
    expect(script.scenes).toHaveLength(5);
    expect(fs.existsSync(script.scriptPath)).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/mcp/tools/pick-topic.test.ts tests/mcp/tools/research-and-script.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement `pick-topic.ts`, `research-topic.ts`, and `write-script.ts`**

- `pick-topic.ts`: defines 12+ pt-BR speculative hook formulas, selects least-used category from `repo.listRecentCategories(8)` unless specified, excludes `repo.listRecentHooks(5)`, passes `repo.listUsedTopics(100)` + normalized similarity check (retries prompt up to 2× if duplicate topic returned).
- `research-topic.ts`: ensures `runs` row exists (supports ad-hoc external MCP calls), invokes `gemini.researchWithSearch`, enforces `facts.length >= 3` with non-empty `sourceUrl`, saves `research.json`, adds cost to `runs`.
- `write-script.ts`: reads `research.json` (and optional `previousScriptPath` + `feedback`), instructs Gemini to write an authored 25–35s pt-BR script (65–95 words, 4-beat arc: Gancho → Premissa factual → Efeito dominó → Fechamento) citing only facts from `research.json`, validates 5–7 scenes via `zod`, saves `script.json`, adds cost.

- [ ] **Step 4: Run tests and verify pass**

Run: `npx vitest run tests/mcp/tools/pick-topic.test.ts tests/mcp/tools/research-and-script.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/tools/pick-topic.ts src/mcp/tools/research-topic.ts src/mcp/tools/write-script.ts tests/mcp/tools/
git commit -m "feat: add pick_topic, research_topic, and write_script_and_storyboard MCP tools"
```

---

### Task 6: MCP Production, Approval & Publishing Tools

**Files:**
- Create: `src/mcp/tools/generate-narration.ts`, `src/mcp/tools/generate-scene.ts`, `src/mcp/tools/render-short.ts`, `src/mcp/tools/submit-approval.ts`, `src/mcp/tools/publish-youtube.ts`
- Test: `tests/mcp/tools/production-tools.test.ts`, `tests/mcp/tools/approval-and-publish.test.ts`

**Interfaces:**
- Consumes: `CasuloRepository`, `ArtifactStore`, `GeminiProvider`, `TtsProvider`, `VideoAnimator`, `transcribeWordTimestamps`, `generateAssSubtitles`, `pickMusicTrack`, `renderShortVideo`, `YouTubePublisher`
- Produces:
  - `generateNarration(deps, input)`
  - `generateSceneVisual(deps, input)`
  - `renderShort(deps, input)`
  - `submitForApproval(deps, input)` (takes injected `ApprovalNotifier` callback wired to Telegram bot)
  - `publishYoutubeShort(deps, input)`

- [ ] **Step 1: Write failing tests in `tests/mcp/tools/production-tools.test.ts` and `tests/mcp/tools/approval-and-publish.test.ts`**

`tests/mcp/tools/production-tools.test.ts`:
- Tests that `generateSceneVisual` with `sceneIndex: 3` writes `scenes/scene_03.png` without disturbing `scene_01.png`/`scene_02.png`, and when `animateAi: true` invokes `videoAnimator.animateImage` and writes `scenes/scene_03.mp4`.
- Tests that `generateNarration` synthesizes WAV, obtains word timestamps, persists `captions.json`, and flags `durationWarning` if audio falls outside 22–40s.

`tests/mcp/tools/approval-and-publish.test.ts`:
```ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../src/db/schema.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { ArtifactStore } from '../../src/storage/artifacts.js';
import { submitForApproval } from '../../src/mcp/tools/submit-approval.js';
import { publishYoutubeShort } from '../../src/mcp/tools/publish-youtube.js';

describe('submit_for_approval & publish_youtube_short guards', () => {
  it('refuses to publish when run status is not APPROVED', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-pub-'));
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({ id: 'r1', slotKey: 's1', replacementCount: 0, category: 'historia' });
    repo.updateRun('r1', { status: 'AWAITING_APPROVAL' });

    await expect(publishYoutubeShort({ repo, store, youtube: {} as never, gemini: {} as never }, { runId: 'r1' }))
      .rejects.toThrow(/APPROVED/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('submits to Telegram notifier, approves, publishes, and handles UPLOADED_PRIVATE fallback', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-pub2-'));
    const repo = new CasuloRepository(openDatabase(':memory:'));
    const store = new ArtifactStore(dir);
    repo.createRun({ id: 'r2', slotKey: 's2', replacementCount: 0, category: 'tecnologia', topic: 'Internet', hookFormula: 'E se...' });
    await store.ensureRunDir('r2');
    fs.writeFileSync(store.getOutputVideoPath('r2', 1), Buffer.from('mp4'));
    await store.writeJson('r2', 'script.json', { narrationText: 'Roteiro teste', scenes: [], musicMood: 'science', estimatedSeconds: 30, factCheckNotes: [] });
    await store.writeJson('r2', 'research.json', { facts: [], summary: 'Resumo', caveats: [] });

    const notifier = vi.fn().mockResolvedValue({ telegramMessageId: 444 });
    const sub = await submitForApproval({ repo, store, notifyOwner: notifier }, { runId: 'r2' });
    expect(sub.status).toBe('AWAITING_APPROVAL');
    expect(repo.getRun('r2')?.telegramMessageId).toBe(444);

    repo.updateRun('r2', { status: 'APPROVED' });
    const youtube = {
      uploadShort: vi.fn().mockResolvedValue({
        videoId: 'vid1',
        url: 'https://youtube.com/shorts/vid1',
        studioUrl: 'https://studio.youtube.com/video/vid1/edit',
        actualPrivacyStatus: 'private',
        publishedAt: '2026-12-23T18:00:00.000Z',
      }),
    };
    const gemini = {
      generateStructuredJson: vi.fn().mockResolvedValue({
        title: 'E se a internet caísse hoje? #Shorts',
        description: 'Resumo curto.',
        hashtags: ['#Shorts', '#tecnologia'],
      }),
    };

    const pub = await publishYoutubeShort({ repo, store, youtube: youtube as never, gemini: gemini as never }, { runId: 'r2' });
    expect(pub.actualPrivacyStatus).toBe('private');
    expect(repo.getRun('r2')?.status).toBe('UPLOADED_PRIVATE');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/mcp/tools/production-tools.test.ts tests/mcp/tools/approval-and-publish.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement the 5 tool handlers**

- `generate-narration.ts`: calls `tts.synthesize`, probes duration, calls `transcribeWordTimestamps`, saves `narration.wav` + `captions.json`, updates cost.
- `generate-scene.ts`: generates `scenes/scene_0X.png` via Nano Banana 1K (or override model); if `animateAi: true`, calls `videoAnimator.animateImage` (throws clear error if `FAL_API_KEY` not configured) and saves `scenes/scene_0X.mp4`.
- `render-short.ts`: loads `script.json`, `captions.json`, resolves each scene asset (`mp4` preferred if present and requested, else `png`), selects music track via `pickMusicTrack` (supporting `musicTrackId` or `excludeTrackId` on *"troca a trilha"*), generates `captions.ass`, runs `renderShortVideo` to `output_vN.mp4`.
- `submit-approval.ts`: initializes ad-hoc `runs` row if absent, verifies `output_vN.mp4` exists, invokes `notifyOwner(runId)`, updates `status = 'AWAITING_APPROVAL'` and `telegramMessageId`.
- `publish-youtube.ts`: strictly checks `run.status === 'APPROVED'`, sets `PUBLISHING`, generates YouTube metadata if omitted (ensuring `#Shorts` tag and title ≤ 70 chars), uploads with `privacyStatus: 'public'`, sets `PUBLISHED` (or `UPLOADED_PRIVATE` if API returned `private`), inserts row into `published_history`.

- [ ] **Step 4: Run tests and verify pass**

Run: `npx vitest run tests/mcp/tools/production-tools.test.ts tests/mcp/tools/approval-and-publish.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/tools/ tests/mcp/tools/
git commit -m "feat: add production, approval submission, and YouTube publishing MCP tools"
```

---

### Task 7: MCP Server (`casulo-mcp`) & Internal Stdio Client

**Files:**
- Create: `src/mcp/server.ts`, `src/mcp/client.ts`
- Test: `tests/mcp/server.test.ts`

**Interfaces:**
- Consumes: all 8 tools in `src/mcp/tools/*`
- Produces:
  - `createCasuloMcpServer(deps: McpToolDeps): McpServer` and `createMcpHttpHandler(serverFactory, bearerToken)` in `src/mcp/server.ts`
  - `class InternalMcpClient` in `src/mcp/client.ts` with `connect()`, `callTool<T>(name, args): Promise<T>`, `close()` (connects via `InMemoryTransport` inside the single container OR `StdioClientTransport` when running `casulo-mcp` as standalone stdio binary)

- [ ] **Step 1: Write failing test in `tests/mcp/server.test.ts`**

- Connect `@modelcontextprotocol/sdk` `Client` to `createCasuloMcpServer` over `InMemoryTransport.createLinkedPair()` and assert `listTools()` returns all 8 exact tool names: `pick_topic`, `research_topic`, `write_script_and_storyboard`, `generate_narration`, `generate_scene_visual`, `render_short`, `submit_for_approval`, `publish_youtube_short`.
- Test that `createMcpHttpHandler` rejects requests without `Authorization: Bearer <token>` with HTTP `401`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/mcp/server.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement `src/mcp/server.ts` and `src/mcp/client.ts`**

- `src/mcp/server.ts`: registers all 8 tools on `McpServer({ name: 'casulo-mcp', version: '1.0.0' })` with `zod` input schemas and JSON text responses; includes CLI entrypoint guard (`if (process.argv.includes('--stdio'))`) launching `StdioServerTransport`; exports `createMcpHttpHandler` validating `Bearer` token before delegating to `StreamableHTTPServerTransport`.
- `src/mcp/client.ts`: thin typed wrapper over `@modelcontextprotocol/sdk/client` parsing JSON tool results and throwing typed errors when `result.isError === true`.

- [ ] **Step 4: Run test and verify pass**

Run: `npx vitest run tests/mcp/server.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/server.ts src/mcp/client.ts tests/mcp/server.test.ts
git commit -m "feat: implement casulo-mcp server (stdio + Bearer HTTP) and internal client"
```

---

### Task 8: Orchestrator, Surgical Revision Planner & Cron Scheduler

**Files:**
- Create: `src/orchestrator/revision-planner.ts`, `src/orchestrator/pipeline.ts`, `src/orchestrator/scheduler.ts`
- Test: `tests/orchestrator/revision-planner.test.ts`, `tests/orchestrator/pipeline.test.ts`

**Interfaces:**
- Consumes: `InternalMcpClient`, `CasuloRepository`, `ArtifactStore`, `GeminiProvider`, `AppConfig`
- Produces:
  - `planRevision(gemini: GeminiProvider, input: { feedback: string; script: ScriptStoryboard }): Promise<RevisionPlan>` in `src/orchestrator/revision-planner.ts`
  - `class PipelineOrchestrator` in `src/orchestrator/pipeline.ts` with:
    - `startScheduledRun(slotKey: string, category?: Category): Promise<RunRecord | null>`
    - `reviseRun(runId: string, feedbackText: string): Promise<RunRecord>`
    - `approveAndPublishRun(runId: string): Promise<RunRecord>`
    - `discardRun(runId: string): Promise<{ discarded: RunRecord; replacement: RunRecord | null; capReached: boolean }>`
    - `retryFailedRun(runId: string): Promise<RunRecord>`
  - `class PipelineScheduler` in `src/orchestrator/scheduler.ts` with `start()`, `stop()`, `pause()`, `resume()`, `isPaused()`

- [ ] **Step 1: Write failing tests in `tests/orchestrator/revision-planner.test.ts` and `tests/orchestrator/pipeline.test.ts`**

`tests/orchestrator/revision-planner.test.ts`:
- Verifies structured mapping for `"troca a trilha"` → `{ action: 'render_only', changeMusicTrack: true }` and `"muda a cena 3 para algo mais dramático"` → `{ action: 'scenes_only', sceneIndices: [3] }`.

`tests/orchestrator/pipeline.test.ts`:
- **Happy path + immediate publish:** runs full sequence via mocked MCP client (`pick_topic` → `research_topic` → `write_script_and_storyboard` → `generate_narration` → `generate_scene_visual` ×5 → `render_short` → `submit_for_approval`), then `approveAndPublishRun` transitions `APPROVED` → `PUBLISHED` immediately.
- **Surgical revision:** `reviseRun(id, 'troca a trilha')` calls **only** `render_short` + `submit_for_approval`, increments `version` to `2`, records `run_revisions`, and does NOT re-call `research_topic`, `generate_narration`, or `generate_scene_visual`.
- **Discard auto-replacement + cap at 2:** discarding `slot_key = '2026-12-23#1'` (`replacementCount: 0`) triggers replacement (`replacementCount: 1`); discarding again triggers `replacementCount: 2`; discarding the 3rd attempt sets `capReached: true` and returns `replacement: null` (no infinite spend loop).
- **Pending backlog circuit breaker:** when 6 runs are already `AWAITING_APPROVAL`, `startScheduledRun` returns `null`, triggers zero MCP tool calls, and sends a single owner alert.
- **Idempotent retry:** when `generate_narration` fails, `retryFailedRun` resumes without re-running `research_topic` or `write_script_and_storyboard` because `research.json` and `script.json` already exist.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/orchestrator/revision-planner.test.ts tests/orchestrator/pipeline.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement `revision-planner.ts`, `pipeline.ts`, and `scheduler.ts`**

- `revision-planner.ts`: validates LLM JSON output into exact `RevisionPlan` union (`render_only` | `scenes_only` | `narration_only` | `script_revision` | `full_restart`, plus optional `overrides: { animateAi?, imageModel?, voice? }`, `changeMusicTrack?`, `sceneIndices?`, `needsNewResearch?`).
- `pipeline.ts`: orchestrates all MCP tool calls through `InternalMcpClient`, updates `runs.status` at every stage, checks artifact existence on `retryFailedRun`, enforces `maxPendingApprovals` (6) and `maxAutoReplacementsPerSlot` (2), and notifies owner on failure with retry metadata.
- `scheduler.ts`: schedules the 3 daily cron expressions from `config.cronSchedules` in `config.timezone` (respecting `settings['scheduler_paused']`), plus a daily 03:00 cleanup job deleting expired artifact folders (`retentionDays = 7`).

- [ ] **Step 4: Run tests and verify pass**

Run: `npx vitest run tests/orchestrator/revision-planner.test.ts tests/orchestrator/pipeline.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/orchestrator/ tests/orchestrator/
git commit -m "feat: add surgical revision planner, state-machine orchestrator, and cron scheduler"
```

---

### Task 9: Telegram Bot, HTTP Entrypoint, Docker Packaging & Setup Guide

**Files:**
- Create: `src/telegram/bot.ts`, `src/index.ts`, `scripts/auth-youtube.ts`, `Dockerfile`, `docker-compose.yml`, `docs/setup-guide.md`
- Test: `tests/telegram/bot.test.ts`

**Interfaces:**
- Consumes: `PipelineOrchestrator`, `PipelineScheduler`, `CasuloRepository`, `ArtifactStore`, `createCasuloMcpServer`, `createMcpHttpHandler`, `AppConfig`
- Produces:
  - `createTelegramBot(deps): TelegramController` in `src/telegram/bot.ts` with `bot`, `sendApprovalPreview(runId)`, `notifyText(message)`, `webhookMiddleware()`
  - Executable HTTP server in `src/index.ts` (`/health`, `/telegram/webhook`, optional `/mcp`)
  - Interactive YouTube OAuth CLI in `scripts/auth-youtube.ts`
  - Production container image in `Dockerfile` + `docker-compose.yml` and onboarding docs in `docs/setup-guide.md`

- [ ] **Step 1: Write failing test in `tests/telegram/bot.test.ts`**

- **Owner-only security:** simulates incoming `/gerar` message and inline callback from `chat.id = 999999` (non-owner); asserts orchestrator is NOT called and zero replies are sent.
- **Webhook secret validation:** verifies `/telegram/webhook` returns `401` when `X-Telegram-Bot-Api-Secret-Token` is missing or wrong.
- **Multi-pending routing:** creates two runs (`run_A` with `telegramMessageId: 101`, `run_B` with `telegramMessageId: 102`); clicking `approve:run_A` approves `run_A` only; sending a direct reply to message `102` with `"troca a trilha"` invokes `orchestrator.reviseRun('run_B', 'troca a trilha')`.
- **Commands:** `/gerar ciencia` triggers manual run in category `ciencia`; `/pausar` and `/retomar` toggle scheduler state; `/status` replies with pending & published counts.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/telegram/bot.test.ts`
Expected: FAIL with missing module.

- [ ] **Step 3: Implement `src/telegram/bot.ts`, `src/index.ts`, `scripts/auth-youtube.ts`, `Dockerfile`, `docker-compose.yml`, and `docs/setup-guide.md`**

- `src/telegram/bot.ts`:
  - `grammy` middleware first checks `String(ctx.chat?.id) === config.telegramOwnerChatId`; otherwise returns immediately without calling `next()`.
  - `sendApprovalPreview(runId)`: uploads `output_vN.mp4` via `sendVideo`, then sends formatted pt-BR summary (category, topic, hook formula, script, factual sources with links, track, models, estimated cost) with inline buttons `✅ Aprovar e Publicar` (`approve:<runId>`), `✏️ Reprovar / Ajustar` (`revise:<runId>`), `🗑️ Descartar` (`discard:<runId>`), returning both message IDs so replying to either the video or the summary message resolves `runId`.
  - Handles `retry:<runId>` callback on failure notices, tracks pending revision target per click, and resolves direct replies via `repo.getRunByTelegramMessageId(replyToMessageId)`.
  - Slash commands: `/gerar [categoria]`, `/status`, `/config`, `/pausar`, `/retomar`.
- `src/index.ts`: Node `http.createServer` serving `GET /health`, `POST /telegram/webhook` (validating `X-Telegram-Bot-Api-Secret-Token` before handing off to `grammy`'s `webhookCallback`), and optional `POST/GET/DELETE /mcp` (when `MCP_HTTP_ENABLED=true`). Starts `bot.start()` if `TELEGRAM_MODE=polling`, otherwise sets/uses webhook, and boots `PipelineScheduler`.
- `scripts/auth-youtube.ts`: spins up temporary `http://localhost:3333/oauth2callback`, prints Google OAuth consent URL with `youtube.upload` scope, exchanges code for `refresh_token`, and prints ready-to-paste `.env` lines.
- `Dockerfile` & `docker-compose.yml`: `node:22-slim` + `apt-get install -y ffmpeg fonts-dejavu-core` (for clean pt-BR glyphs in `.ass` captions), builds TypeScript, mounts persistent `/app/data` and `/app/assets/music` volumes.
- `docs/setup-guide.md`: complete step-by-step guide in pt-BR covering (1) YouTube channel + Google Cloud OAuth2 (`npm run auth:youtube` + setting consent screen to Production so refresh tokens don't expire every 7 days), (2) Telegram bot via `@BotFather` + finding `TELEGRAM_OWNER_CHAT_ID` + webhook registration, (3) Gemini API, Groq, and optional fal.ai keys, (4) adding CC0 music tracks to `assets/music/`, and (5) Docker deploy on VPS/Railway/Fly.io.

- [ ] **Step 4: Run full test suite and typecheck**

Run: `npm test && npx tsc --noEmit && npm run build`
Expected: All unit and integration tests PASS, zero TS errors, clean `dist/` build.

- [ ] **Step 5: Commit**

```bash
git add src/telegram/ src/index.ts scripts/ Dockerfile docker-compose.yml docs/setup-guide.md tests/telegram/
git commit -m "feat: add Telegram bot, HTTP entrypoint, Docker packaging, and setup guide"
```

---

## Final Verification Checklist

- [ ] `npm test` passes across all suites (including real FFmpeg 9:16 video render verified via `ffprobe`).
- [ ] `npx tsc --noEmit && npm run build` succeeds cleanly.
- [ ] All 8 MCP tools are registered and discoverable via MCP client.
- [ ] All 5 items in **Review Focus** have passing automated tests.
- [ ] `docs/setup-guide.md` covers YouTube OAuth, BotFather, Gemini/Groq/fal.ai keys, CC0 music, and Docker deployment.
