# Métricas de Visualizações do YouTube no Painel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fetch and persist YouTube video statistics (`viewCount`, `likeCount`, `commentCount`) via YouTube Data API v3 (`youtube.readonly`), sync automatically every 6h + on demand, and display audience & cost-efficiency metrics on `/dashboard`.

**Architecture:** Add `youtube.readonly` to `scripts/auth-youtube.ts`, add batched `getVideoStatistics` to `YouTubePublisher`, store snapshots in SQLite `youtube_video_stats` + sync status in `settings['youtube_stats_sync']`, aggregate audience metrics in `CasuloRepository.getDashboardMetrics`, expose `POST /api/dashboard/sync-youtube`, and render audience KPIs, category views, and per-video views/likes on `/dashboard`.

**Tech Stack:** TypeScript (ESM), Node.js 22, `googleapis` YouTube Data API v3, `better-sqlite3`, `node-cron`, Vitest.

**Spec:** [docs/superpowers/specs/2026-12-24-youtube-views-dashboard-design.md](file:///Users/danilosaiter/Dev%20Pessoal/casulo/docs/superpowers/specs/2026-12-24-youtube-views-dashboard-design.md)

## Global Constraints

- Only YouTube Data API v3 (`youtube.readonly`) — no YouTube Analytics API required.
- Dashboard must remain usable even when YouTube credentials lack `youtube.readonly` (surface a clear banner/status, never HTTP 500).
- Zero external CDN dependencies on `/dashboard`, XSS-safe escaping everywhere, and safe zero-division (`null` instead of `NaN`/`Infinity`) when `totalViews === 0` or `published === 0`.

## Review Focus

- **Insufficient OAuth scope (`403 Insufficient Permission`):** `syncYouTubeStats` must catch it gracefully, persist `needsReauth: true` + human-readable pt-BR message in `settings['youtube_stats_sync']`, and return a structured result without crashing startup or cron.
- **Zero views / no published videos:** `engagementRatePct`, `costPer1kViewsUsd`, and `avgViewsPerPublished` must return `null` cleanly (no `NaN`/`Infinity`).
- **Batching > 50 video IDs:** `YouTubePublisher.getVideoStatistics` must chunk into batches of at most 50 IDs (YouTube Data API v3 `videos.list` hard limit).
- **Deleted or unavailable YouTube videos:** Videos in `published_history` omitted from YouTube's response must not throw; existing rows remain intact and new ones are upserted cleanly.
- **Unauthenticated YouTube config (no credentials):** When `YouTubePublisher` has no credentials, `syncYouTubeStats` returns a skipped status without throwing.

---

### Task 1: YouTube `getVideoStatistics`, OAuth scope update, `youtube_video_stats` schema & sync helper

**Files:**
- Modify: `scripts/auth-youtube.ts`
- Modify: `src/providers/youtube.ts`
- Modify: `src/types.ts`
- Modify: `src/db/schema.ts`
- Modify: `src/db/repository.ts`
- Create: `src/utils/youtube-stats-sync.ts`
- Test: `tests/utils/youtube-stats-sync.test.ts`

**Interfaces:**
- Consumes: `openDatabase`, `CasuloRepository`, `YouTubePublisher`.
- Produces:
  - `YouTubeVideoStats`: `{ videoId: string; viewCount: number; likeCount: number; commentCount: number }`
  - `YouTubeStatsSyncStatus`: `{ syncedAt: string | null; syncedCount: number; needsReauth: boolean; error: string | null }`
  - `YouTubePublisher.getVideoStatistics(videoIds: string[]): Promise<YouTubeVideoStats[]>`
  - `YouTubePublisher.isConfigured(): boolean`
  - `CasuloRepository.listPublishedVideos(): PublishedRecord[]`
  - `CasuloRepository.upsertYouTubeVideoStats(items: Array<{ youtubeVideoId: string; runId: string; viewCount: number; likeCount: number; commentCount: number; syncedAt: string }>): number`
  - `syncYouTubeStats(deps: { repo: CasuloRepository; youtube: Pick<YouTubePublisher, 'isConfigured' | 'getVideoStatistics'> }): Promise<YouTubeStatsSyncStatus>`
  - `getYouTubeStatsSyncStatus(repo: Pick<CasuloRepository, 'getSetting'>): YouTubeStatsSyncStatus`

- [ ] **Step 1: Write failing tests in `tests/utils/youtube-stats-sync.test.ts`**
  Cover: batching 65 video IDs into 2 `videos.list` calls (50 + 15), upserting into `youtube_video_stats`, graceful 403 `needsReauth: true` persistence, unconfigured client handling, and zero-division-safe audience metrics in `getDashboardMetrics` (with and without views, and category/video breakdowns).
- [ ] **Step 2: Run test to verify RED**
  Run: `npx vitest run tests/utils/youtube-stats-sync.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Implement `scripts/auth-youtube.ts`, `src/providers/youtube.ts`, `src/types.ts`, `src/db/schema.ts`, `src/db/repository.ts`, `src/utils/youtube-stats-sync.ts`**
- [ ] **Step 4: Run tests to verify GREEN**
  Run: `npx vitest run tests/utils/youtube-stats-sync.test.ts tests/db/cost-events-and-dashboard.test.ts tests/providers/youtube.test.ts`
  Expected: PASS.
- [ ] **Step 5: Commit**

---

### Task 2: Dashboard API (`POST /api/dashboard/sync-youtube` + audience fields) & UI updates

**Files:**
- Modify: `src/dashboard/handler.ts`
- Modify: `src/dashboard/view.ts`
- Test: `tests/dashboard/dashboard-http.test.ts`

**Interfaces:**
- Consumes: `getYouTubeStatsSyncStatus`, `DashboardHandlerDeps.syncYouTubeStats?: () => Promise<YouTubeStatsSyncStatus>`.
- Produces:
  - `GET /api/dashboard` includes `youtubeSync: YouTubeStatsSyncStatus` and audience fields in `summary`, `byCategory`, `videos`.
  - `POST /api/dashboard/sync-youtube` triggers `syncYouTubeStats()` and returns `200` JSON with updated status (or `503` if sync handler is not wired).
  - `/dashboard` renders Audience KPI row, reauth banner when `youtubeSync.needsReauth`, `↻ Sync YouTube` button, Views column in Category table, and Views/Likes column in Videos table.

- [ ] **Step 1: Add failing tests to `tests/dashboard/dashboard-http.test.ts`**
  Assert `/api/dashboard` exposes `youtubeSync` and audience fields, `POST /api/dashboard/sync-youtube` triggers sync and returns JSON, and `/dashboard` HTML contains the audience KPIs container and Sync YouTube button.
- [ ] **Step 2: Run test to verify RED**
  Run: `npx vitest run tests/dashboard/dashboard-http.test.ts`
  Expected: FAIL.
- [ ] **Step 3: Update `src/dashboard/handler.ts` and `src/dashboard/view.ts`**
- [ ] **Step 4: Run tests to verify GREEN**
  Run: `npx vitest run tests/dashboard/dashboard-http.test.ts`
  Expected: PASS.
- [ ] **Step 5: Commit**

---

### Task 3: Wire periodic 6h YouTube stats sync into scheduler & server (`src/orchestrator/scheduler.ts`, `src/index.ts`), review, and deploy

**Files:**
- Modify: `src/orchestrator/scheduler.ts`
- Modify: `src/index.ts`
- Test: `tests/dashboard/dashboard-http.test.ts`

**Interfaces:**
- Consumes: `syncYouTubeStats` (Task 1), `createDashboardHandler` (Task 2).
- Produces: `YOUTUBE_STATS_SYNC_CRON = '0 */6 * * *'` scheduled in `PipelineScheduler`, startup non-blocking sync, and `POST /api/dashboard/sync-youtube` routed through `createHttpServer`.

- [ ] **Step 1: Add failing integration test in `tests/dashboard/dashboard-http.test.ts` for `POST /api/dashboard/sync-youtube` via `createHttpServer`**
- [ ] **Step 2: Run test to verify RED**
  Run: `npx vitest run tests/dashboard/dashboard-http.test.ts`
  Expected: FAIL (`404`).
- [ ] **Step 3: Wire `syncYouTubeStats` into `src/orchestrator/scheduler.ts` and `src/index.ts`**
- [ ] **Step 4: Run full test suite, typecheck, and build**
  Run: `npm test && npx tsc --noEmit && npm run build`
  Expected: PASS.
- [ ] **Step 5: Commit, whole-branch review, fix any Important/Critical findings, merge to `main`, and deploy Docker**
