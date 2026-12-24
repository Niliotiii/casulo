# Miniatura Automática para YouTube Shorts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically extract the `0.5s` TitleCard frame from each rendered Short as a `< 2 MB` JPEG and upload it via `youtube.thumbnails.set` after YouTube finishes processing the video.

**Architecture:** Add `extractVideoThumbnail` to `src/media/ffmpeg.ts`, add `waitForVideoProcessed` and `setThumbnail` to `YouTubePublisher` in `src/providers/youtube.ts`, wire best-effort thumbnail application into `publishYoutubeShort` (`src/mcp/tools/publish-youtube.ts`), and apply retroactively to the 4 already-published Shorts after deploying.

**Tech Stack:** TypeScript (ESM), Node.js 22, FFmpeg, `googleapis` YouTube Data API v3, Vitest.

**Spec:** [docs/superpowers/specs/2026-12-24-youtube-shorts-thumbnail-design.md](file:///Users/danilosaiter/Dev%20Pessoal/casulo/docs/superpowers/specs/2026-12-24-youtube-shorts-thumbnail-design.md)

## Global Constraints

- Zero extra AI cost ($0.00) and zero OAuth scope changes (`youtube.upload` + `youtube.readonly` already authorized).
- Thumbnail upload is strictly best-effort: a failure in extraction, processing wait, or `thumbnails.set` (e.g. `403` unverified phone) must never mark an already-uploaded Short as `FAILED`.
- JPEG output must be `< 2_000_000` bytes (YouTube's 2 MB custom thumbnail cap).

## Review Focus

- **Processing timeout / failed processing:** If `waitForVideoProcessed` times out or sees `'failed'`/`'terminated'`, `publishYoutubeShort` must skip `setThumbnail` (or surface `thumbnailWarning`) without failing the publish.
- **Unverified channel (`403` on `thumbnails.set`):** `publishYoutubeShort` must catch, log a clear warning, return `thumbnailApplied: false` + `thumbnailWarning`, and still record the run as `PUBLISHED`/`UPLOADED_PRIVATE` + `published_history`.
- **Oversized thumbnail (> 2 MB):** `extractVideoThumbnail` must re-encode at lower JPEG quality (`-q:v 6`) if initial `-q:v 2` exceeds 2 MB.
- **Backwards compatibility with mocked `youtube` objects in existing tests:** If a mocked `youtube` omits `setThumbnail` or `waitForVideoProcessed`, `publishYoutubeShort` must skip thumbnail upload cleanly without throwing `TypeError`.

---

### Task 1: FFmpeg `extractVideoThumbnail` + `YouTubePublisher.waitForVideoProcessed` & `setThumbnail`

**Files:**
- Modify: `src/media/ffmpeg.ts`
- Modify: `src/providers/youtube.ts`
- Test: `tests/media/ffmpeg.test.ts`, `tests/providers/youtube.test.ts`

**Interfaces:**
- Produces:
  - `extractVideoThumbnail(videoPath: string, outputJpegPath: string, timestampSec?: number): Promise<string>` (`src/media/ffmpeg.ts`)
  - `YouTubePublisher.waitForVideoProcessed(videoId: string, options?: { timeoutMs?: number; pollIntervalMs?: number }): Promise<boolean>` (`src/providers/youtube.ts`)
  - `YouTubePublisher.setThumbnail(videoId: string, thumbnailPath: string): Promise<void>` (`src/providers/youtube.ts`)

- [ ] **Step 1: Write failing tests in `tests/media/ffmpeg.test.ts` and `tests/providers/youtube.test.ts`**
- [ ] **Step 2: Run tests to verify RED**
- [ ] **Step 3: Implement `extractVideoThumbnail`, `waitForVideoProcessed`, and `setThumbnail`**
- [ ] **Step 4: Run tests to verify GREEN**
- [ ] **Step 5: Commit**

---

### Task 2: Wire best-effort thumbnail application into `publishYoutubeShort`, review, deploy, and apply to 4 published Shorts

**Files:**
- Modify: `src/mcp/tools/publish-youtube.ts`
- Test: `tests/mcp/tools/approval-and-publish.test.ts`

**Interfaces:**
- Consumes: `extractVideoThumbnail` (Task 1), `YouTubePublisher.waitForVideoProcessed` & `setThumbnail` (Task 1).
- Produces: `PublishYoutubeShortOutput` extended with optional `thumbnailApplied?: boolean` and `thumbnailWarning?: string`.

- [ ] **Step 1: Add failing tests in `tests/mcp/tools/approval-and-publish.test.ts`**
  Cover: happy path (extracts thumbnail, waits for processing, calls `setThumbnail`, returns `thumbnailApplied: true`), fallback to `scene-1.png` when FFmpeg extraction fails, and graceful `403` error handling (`thumbnailApplied: false`, `thumbnailWarning`, run still `PUBLISHED`).
- [ ] **Step 2: Run test to verify RED**
- [ ] **Step 3: Implement thumbnail step in `src/mcp/tools/publish-youtube.ts`**
- [ ] **Step 4: Run full `npm test && npx tsc --noEmit && npm run build`**
- [ ] **Step 5: Commit, whole-branch review, fix any Important/Critical issues, merge to `main`, rebuild Docker, and retroactively apply thumbnails to the 4 existing published Shorts**
