# Painel de Métricas e Custos do Casulo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an embedded read-only metrics and cost dashboard at `http://localhost:3000/dashboard` backed by granular SQLite `cost_events` (with automatic backfill for existing runs) and `GET /api/dashboard`.

**Architecture:** Extend SQLite with a `cost_events` table recorded atomically alongside `runs.estimated_cost_usd` across every MCP tool and revision step, reconstruct historical breakdowns from existing disk artifacts on startup, expose aggregated JSON analytics at `GET /api/dashboard`, and serve a dependency-free responsive HTML/CSS/SVG/JS dashboard at `GET /dashboard` on the existing Node HTTP server.

**Tech Stack:** TypeScript (ESM), Node.js 22 `node:http`, `better-sqlite3`, Zod, Vitest, inline HTML/CSS/SVG/JS (zero external CDN or frontend build step).

**Spec:** [docs/superpowers/specs/2026-12-24-dashboard-design.md](file:///Users/danilosaiter/Dev%20Pessoal/casulo/docs/superpowers/specs/2026-12-24-dashboard-design.md)

## Global Constraints

- Read-only dashboard only: approval, revision, discard, and manual generation remain Telegram-only.
- No extra containers, no external BI tools, no React/Vite build step, and no required external CDN links (must render completely offline on `http://localhost:3000`).
- Existing endpoints (`/health`, `/telegram/webhook`, `/mcp`) must remain untouched in behavior and status codes.
- All monetary figures must be displayed in both **US$** and **R$** using the live `PricingSnapshot.usdToBrl` rate from `getActivePricingSnapshot()`.
- Sum of `cost_events` per run must reconcile exactly with `runs.estimated_cost_usd` (no drift between Telegram `/custos`, video list, stage totals, and tool totals).

## Review Focus

- **Empty database / zero published videos:** Division by zero in `approvalRatePct`, `failureRatePct`, `avgCostPerRunUsd`, `effectiveCostPerPublishedUsd`, and `wastedCostPct` must return `null` or `0` cleanly without `NaN` or `Infinity` in JSON or UI.
- **Invalid or hostile query parameters on `/api/dashboard`:** Unknown `days`, `category`, or `status` values (e.g. `?days=abc&category=foo`) must be ignored/defaulted safely instead of throwing 500 or injecting SQL.
- **XSS in video topics / error messages rendered in `/dashboard`:** Video topics, IDs, and `lastError` strings containing `<script>`, quotes, or HTML must be escaped before DOM insertion (use `textContent` or HTML-escaping helper everywhere).
- **Idempotent historical backfill:** Running `backfillHistoricalCostEvents` multiple times on startup must never duplicate events or alter `runs.estimated_cost_usd`, even when disk artifacts are missing or partially deleted by retention cleanup.
- **Historical runs where `scenes/*.mp4` used older fal.ai pricing (e.g. `$0.15` vs `$0.25`):** Backfill must never let reconstructed stage events exceed `runs.estimated_cost_usd`; clip costs must reconcile against the remaining budget so stage sums equal `runs.estimated_cost_usd` to within `1e-6`.

---

### Task 1: Granular `cost_events` schema, repository analytics, and historical backfill

**Files:**
- Modify: `src/types.ts`
- Modify: `src/db/schema.ts`
- Modify: `src/db/repository.ts`
- Create: `src/db/cost-backfill.ts`
- Test: `tests/db/cost-events-and-dashboard.test.ts`

**Interfaces:**
- Consumes: `openDatabase` (`src/db/schema.ts`), `CasuloRepository` (`src/db/repository.ts`), `ArtifactStore` (`src/storage/artifacts.ts`), `COST_TABLE_USD` & `estimateImageCostUsd` (`src/utils/cost.ts`).
- Produces:
  - `CostStage`: `'pesquisa' | 'roteiro' | 'narracao' | 'imagens' | 'animacao_ia' | 'revisao' | 'publicacao' | 'legado'`
  - `CostTool`: `'gemini_search' | 'gemini_llm' | 'gemini_image' | 'gemini_tts' | 'groq_whisper' | 'fal_video' | 'legacy'`
  - `RecordCostEventInput`: `{ runId: string; stage: CostStage; tool: CostTool; model: string; amountUsd: number; isEstimatedBackfill?: boolean; createdAt?: string }`
  - `CostEventRecord`: `{ id: number; runId: string; stage: CostStage; tool: CostTool; model: string; amountUsd: number; isEstimatedBackfill: boolean; createdAt: string }`
  - `DashboardFilter`: `{ days?: number | 'all'; category?: Category; status?: RunStatus | 'PUBLISHED_ALL' | 'IN_PROGRESS'; nowIso?: string }`
  - `DashboardMetricsData`: `{ summary, byStage, byTool, byCategory, dailySeries, videos }`
  - `CasuloRepository.recordCostEvent(input: RecordCostEventInput): CostEventRecord`
  - `CasuloRepository.insertBackfillCostEvents(runId: string, events: Omit<RecordCostEventInput, 'runId'>[]): number`
  - `CasuloRepository.listCostEventsForRun(runId: string): CostEventRecord[]`
  - `CasuloRepository.listAllRuns(): RunRecord[]`
  - `CasuloRepository.getDashboardMetrics(filter?: DashboardFilter): DashboardMetricsData`
  - `backfillHistoricalCostEvents(repo: CasuloRepository, store: ArtifactStore, defaults?: { llmModel?: string; imageModel?: string; ttsModel?: string; videoModel?: string }): Promise<{ runsBackfilled: number; eventsInserted: number }>`

- [ ] **Step 1: Write failing tests in `tests/db/cost-events-and-dashboard.test.ts`**

Cover:
1. `recordCostEvent` persists events and increments `runs.estimated_cost_usd` atomically.
2. `getDashboardMetrics` on an empty database returns zero counts, `null` for `effectiveCostPerPublishedUsd` and `approvalRatePct` (never `NaN`/`Infinity`).
3. `getDashboardMetrics` computes exact counts (`totalRuns`, `published`, `uploadedPrivate`, `discarded`, `withRevisions`, `totalRevisions`, `pendingApproval`, `failed`), costs by stage, costs by tool+model, category breakdown, daily series, and per-video breakdown, and respects `days`, `category`, and `status` filters.
4. `backfillHistoricalCostEvents` reconstructs events from disk artifacts (`research.json`, `script.json`, `narration.wav`, `scenes/scene-*.png`, `scenes/scene-*.mp4`), handles missing disk artifacts gracefully (`legado`), never alters `runs.estimated_cost_usd`, keeps event sum equal to `runs.estimated_cost_usd` (including older `$0.15` fal clip runs), and is idempotent on repeated calls.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/db/cost-events-and-dashboard.test.ts`
Expected: FAIL (missing exports/methods).

- [ ] **Step 3: Add types in `src/types.ts` and `cost_events` table in `src/db/schema.ts`**

Add `CostStage`, `CostTool`, `CostEventRecord`, `RecordCostEventInput`, `DashboardFilter`, `DashboardSummary`, `DashboardStageRow`, `DashboardToolRow`, `DashboardCategoryRow`, `DashboardDailyPoint`, `DashboardVideoBreakdownItem`, `DashboardVideoRow`, `DashboardMetricsData` to `src/types.ts`. Add `CREATE TABLE IF NOT EXISTS cost_events (...)` and indexes to `SCHEMA_SQL` in `src/db/schema.ts`.

- [ ] **Step 4: Implement repository methods in `src/db/repository.ts`**

Implement:
- `recordCostEvent(input)`: runs inside a `db.transaction` inserting into `cost_events` and updating `runs.estimated_cost_usd = estimated_cost_usd + amountUsd`.
- `insertBackfillCostEvents(runId, events)`: runs inside a `db.transaction`; skips if `cost_events` already has any rows for `runId`; inserts all events with `is_estimated_backfill = 1` WITHOUT modifying `runs.estimated_cost_usd`.
- `listCostEventsForRun(runId)` and `listAllRuns()`.
- `getDashboardMetrics(filter)`: queries `runs`, `cost_events`, `run_revisions`, and `published_history` filtered by `days` (`nowMs - days * 86_400_000`), `category`, and `status`, returning all aggregated metrics with safe zero-division handling.

- [ ] **Step 5: Implement `backfillHistoricalCostEvents` in `src/db/cost-backfill.ts`**

For each run where `estimatedCostUsd > 0` and `listCostEventsForRun(run.id).length === 0`:
- Inspect `research.json`, `script.json`, `narration.wav`, `captions.json`, `scenes/scene-*.png`, `scenes/scene-*.mp4`, and `repo.getPublishedByRunId(run.id)`.
- Allocate deterministic non-video base costs first (`pesquisa`, `roteiro`, `narracao`, `groq_whisper` `$0` if `captions.source === 'groq'`, `publicacao` if published, `imagens` per PNG capped to remaining budget), then allocate remaining budget evenly across `scenes/*.mp4` (`animacao_ia` / `fal_video`) when MP4s exist, and any tiny rounding/unattributed remainder (> `0.0001`) to `legado` / `legacy` so the sum matches `run.estimatedCostUsd` within `1e-6`.
- Insert via `repo.insertBackfillCostEvents`.

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx vitest run tests/db/cost-events-and-dashboard.test.ts tests/db/repository.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/types.ts src/db/schema.ts src/db/repository.ts src/db/cost-backfill.ts tests/db/cost-events-and-dashboard.test.ts
git commit -m "feat(db): add cost_events tracking, dashboard analytics queries, and historical backfill"
```

---

### Task 2: Instrument all MCP tools and revision planner with `recordCostEvent`

**Files:**
- Modify: `src/mcp/tools/research-topic.ts`
- Modify: `src/mcp/tools/write-script.ts`
- Modify: `src/mcp/tools/generate-narration.ts`
- Modify: `src/mcp/tools/generate-scene.ts`
- Modify: `src/mcp/tools/publish-youtube.ts`
- Modify: `src/orchestrator/pipeline.ts`
- Test: `tests/mcp/tools/production-tools.test.ts`, `tests/mcp/tools/research-and-script.test.ts`, `tests/mcp/tools/approval-and-publish.test.ts`

**Interfaces:**
- Consumes: `CasuloRepository.recordCostEvent` (Task 1), `estimateCostUsd`, `estimateImageCostUsd`, `estimateFalVideoCostUsd` (`src/utils/cost.ts`).
- Produces: Every cost-bearing pipeline call records an exact `cost_events` row with stage, tool, model, and amountUsd while preserving existing `estimatedCostUsd` return values and totals.

- [ ] **Step 1: Write failing assertions in existing MCP tool tests**

In `tests/mcp/tools/production-tools.test.ts`, assert after running `generateNarration` and `generateSceneVisual` (image-only and `animateAi: true`) that `repo.listCostEventsForRun(runId)` contains separate `narracao` (`gemini_tts`), `imagens` (`gemini_image`), and `animacao_ia` (`fal_video`) events whose sum equals `repo.getRun(runId)!.estimatedCostUsd`.
In `tests/mcp/tools/research-and-script.test.ts`, assert `pesquisa` (`gemini_search`) and `roteiro` (`gemini_llm`) events are logged.
In `tests/mcp/tools/approval-and-publish.test.ts`, assert `publicacao` (`gemini_llm`) event is logged when metadata is generated.

- [ ] **Step 2: Run tests to verify new assertions fail**

Run: `npx vitest run tests/mcp/tools/production-tools.test.ts tests/mcp/tools/research-and-script.test.ts tests/mcp/tools/approval-and-publish.test.ts`
Expected: FAIL (`listCostEventsForRun` is empty).

- [ ] **Step 3: Replace `deps.repo.addCost(...)` with `deps.repo.recordCostEvent(...)` across all 5 MCP tools and add revision planning cost event in `src/orchestrator/pipeline.ts`**

Exact stage/tool mapping:
- `research-topic.ts`: `stage: 'pesquisa'`, `tool: 'gemini_search'`, `model: input.llmModel ?? 'gemini-3.5-flash-lite'`
- `write-script.ts`: `stage: 'roteiro'`, `tool: 'gemini_llm'`, `model: input.llmModel ?? 'gemini-3.5-flash-lite'`
- `generate-narration.ts`: `stage: 'narracao'`, `tool: 'gemini_tts'`, `model: input.model ?? 'gemini-2.5-flash-preview-tts'`; and when `transcription.source === 'groq'`, also record `{ stage: 'narracao', tool: 'groq_whisper', model: 'whisper-large-v3-turbo', amountUsd: 0 }`.
- `generate-scene.ts`: always record `{ stage: 'imagens', tool: 'gemini_image', model: input.imageModel ?? 'gemini-2.5-flash-image', amountUsd: imageCostUsd }`; and when `input.animateAi`, record `{ stage: 'animacao_ia', tool: 'fal_video', model: resolvedVideoModel ?? deps.videoAnimator!.name, amountUsd: videoCostUsd }`.
- `publish-youtube.ts`: when metadata is generated, record `{ stage: 'publicacao', tool: 'gemini_llm', model: input.llmModel ?? 'gemini-3.5-flash-lite', amountUsd: estimateCostUsd(costKind) }`.
- `pipeline.ts` (`reviseRun`): right after `planRevision(...)` returns, record `{ stage: 'revisao', tool: 'gemini_llm', model: revisionLlmModel, amountUsd: estimateCostUsd(revisionLlmModel.includes('pro') ? 'gemini_pro_text' : 'gemini_flash_text') }`.

- [ ] **Step 4: Run full test suite to confirm all existing and new tests pass**

Run: `npx vitest run tests/mcp/ tests/orchestrator/`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/tools/research-topic.ts src/mcp/tools/write-script.ts src/mcp/tools/generate-narration.ts src/mcp/tools/generate-scene.ts src/mcp/tools/publish-youtube.ts src/orchestrator/pipeline.ts tests/mcp/tools/production-tools.test.ts tests/mcp/tools/research-and-script.test.ts tests/mcp/tools/approval-and-publish.test.ts
git commit -m "feat(mcp): record granular cost_events across all pipeline stages"
```

---

### Task 3: Dashboard HTTP handler (`GET /api/dashboard`) and embedded HTML/SVG UI (`GET /dashboard`)

**Files:**
- Create: `src/dashboard/view.ts`
- Create: `src/dashboard/handler.ts`
- Test: `tests/dashboard/dashboard-http.test.ts`

**Interfaces:**
- Consumes: `CasuloRepository.getDashboardMetrics` (Task 1), `getActivePricingSnapshot` & `estimateFalVideoCostUsd` (`src/utils/cost.ts`), `AppConfig` (`src/config.ts`), `PipelineScheduler.isPaused` (`src/orchestrator/scheduler.ts`).
- Produces:
  - `renderDashboardHtml(): string` (`src/dashboard/view.ts`)
  - `createDashboardHandler(deps: DashboardHandlerDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void>` (`src/dashboard/handler.ts`)

- [ ] **Step 1: Write failing tests in `tests/dashboard/dashboard-http.test.ts`**

Cover:
1. `GET /` redirects (`302`) to `/dashboard`.
2. `GET /dashboard` returns `200` with `Content-Type: text/html; charset=utf-8`, contains dashboard title ("Efeito Borboleta"), no external `<script src="http` CDN dependencies, and escapes dynamic values cleanly.
3. `GET /api/dashboard` returns `200` JSON with `pricing`, `scheduler`, `summary`, `byStage`, `byTool`, `byCategory`, `dailySeries`, and `videos`.
4. `GET /api/dashboard?days=7&category=ciencia&status=PUBLISHED` filters properly; invalid query params (`?days=abc&category=nope&status=weird`) do not throw 500 and fall back cleanly.
5. `POST /api/dashboard` returns `405 Method Not Allowed`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/dashboard/dashboard-http.test.ts`
Expected: FAIL (modules do not exist).

- [ ] **Step 3: Implement `src/dashboard/view.ts`**

Export `renderDashboardHtml(): string` returning a polished, responsive dark-mode single-page HTML document with:
- Header bar: channel title ("Efeito Borboleta • Painel Casulo"), live scheduler badge, live USD/BRL rate + last sync timestamp, period tabs (`Hoje`, `7d`, `30d`, `Tudo`), category dropdown, status dropdown, refresh button.
- Top KPI cards: Vídeos Gerados, Publicados (with private count note if > 0), Descartados, Com Ajustes (and total revisions), Pendentes / Falhas.
- Financial KPI row: Custo Total (R$ & US$), Média por Vídeo, Custo Efetivo por Publicado, Custo Desperdiçado (R$ & %), Taxa de Aprovação.
- Visual grid:
  - Daily evolution inline SVG bar chart (cost in R$ + video count tooltips).
  - Breakdown by category (`financas`, `tecnologia`, `ciencia`, `historia`).
  - Costs by stage (`pesquisa`, `roteiro`, `narracao`, `imagens`, `animacao_ia`, `revisao`, `publicacao`, `legado`) with proportional bars, R$, US$, % and call count.
  - Costs by tool / model with proportional bars, R$, US$, % and call count.
- Expandable "Custos por vídeo" table with client-side search filter (topic/ID), status badge, revision count, R$ & US$ cost, YouTube link when published, and expandable detail row listing each stage/tool/model cost (marking backfill rows with "(estimado)").
- Strict XSS safety: every dynamic field rendered through an explicit `esc()` helper / DOM `textContent`, and `youtubeUrl` validated to start with `https://` before rendering as `<a href>`.

- [ ] **Step 4: Implement `src/dashboard/handler.ts`**

Export `DashboardHandlerDeps` and `createDashboardHandler(deps)`:
- Handles `GET /` → `302` `Location: /dashboard`.
- Handles `GET /dashboard` → `200` `text/html; charset=utf-8` with `Cache-Control: no-store`.
- Handles `GET /api/dashboard` → parses/validates `days` (`1`, `7`, `30`, `90`, `all`), `category`, `status` safely, queries `repo.getDashboardMetrics(...)`, attaches `pricing` (`getActivePricingSnapshot()` + active fal model 5s estimate) and `scheduler` (`isPaused()`, `cronSchedules`, `timezone`), returns `200` `application/json; charset=utf-8` with `Cache-Control: no-store`.
- Non-GET/HEAD requests return `405` with `Allow: GET, HEAD`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/dashboard/dashboard-http.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/dashboard/view.ts src/dashboard/handler.ts tests/dashboard/dashboard-http.test.ts
git commit -m "feat(dashboard): add /dashboard HTML/SVG UI and /api/dashboard metrics endpoint"
```

---

### Task 4: Wire dashboard & historical backfill into HTTP server (`src/index.ts`), verify end-to-end, and deploy

**Files:**
- Modify: `src/index.ts`
- Test: `tests/dashboard/dashboard-http.test.ts`

**Interfaces:**
- Consumes: `createDashboardHandler` (Task 3), `backfillHistoricalCostEvents` (Task 1), `createHttpServer` (`src/index.ts`).
- Produces: Live HTTP server routing `/`, `/dashboard`, `/api/dashboard` alongside `/health`, `/telegram/webhook`, `/mcp`, plus automatic idempotent backfill on boot.

- [ ] **Step 1: Add integration test in `tests/dashboard/dashboard-http.test.ts` for `createHttpServer` routing**

Spin up `createHttpServer({ dashboardHandler, getHealth })` on an ephemeral port and assert:
- `GET /health` still returns `200` `{ status: 'ok' }`.
- `GET /` returns `302` to `/dashboard`.
- `GET /dashboard` returns `200` HTML.
- `GET /api/dashboard` returns `200` JSON with expected structure.
- `GET /unknown` still returns `404`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/dashboard/dashboard-http.test.ts`
Expected: FAIL (`dashboardHandler` not wired into `createHttpServer`).

- [ ] **Step 3: Wire `dashboardHandler` and `backfillHistoricalCostEvents` into `src/index.ts`**

- Add `dashboardHandler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>` to `CreateHttpServerOptions`.
- In `createHttpServer`, route `pathname === '/' || pathname === '/dashboard' || pathname === '/api/dashboard'` to `options.dashboardHandler` when present.
- In `bootstrap()`:
  - After `loadSavedPricingSnapshot(repo)` and `store` creation, call `await backfillHistoricalCostEvents(repo, store, { llmModel: config.defaultLlmModel, imageModel: config.defaultImageModel, ttsModel: config.defaultTtsModel, videoModel: config.falVideoModel })` and log when `runsBackfilled > 0`.
  - Pass `dashboardHandler: createDashboardHandler({ repo, config, scheduler })` into `createHttpServer(...)`.

- [ ] **Step 4: Run full test suite, typecheck, and build**

Run: `npm test && npx tsc --noEmit && npm run build`
Expected: All test files pass, exit code 0.

- [ ] **Step 5: Commit, rebuild Docker container, and live-verify `http://localhost:3000/api/dashboard` and `/dashboard`**

```bash
git add src/index.ts tests/dashboard/dashboard-http.test.ts
git commit -m "feat(server): wire embedded metrics dashboard and startup cost backfill"
docker compose up -d --build
```
Verify with `docker compose logs --tail=25` and `curl -sS http://localhost:3000/api/dashboard` that backfill succeeded and metrics reconcile cleanly with the 14 existing runs.
