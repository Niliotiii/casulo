import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { openDatabase } from '../../src/db/schema.js';
import type { InternalMcpClient } from '../../src/mcp/client.js';
import { PipelineOrchestrator } from '../../src/orchestrator/pipeline.js';
import { PipelineScheduler } from '../../src/orchestrator/scheduler.js';
import type { GeminiProvider } from '../../src/providers/gemini.js';
import { ArtifactStore } from '../../src/storage/artifacts.js';
import type { RevisionPlan, ScriptStoryboard } from '../../src/types.js';

function makeScript(): ScriptStoryboard {
  return {
    narrationText: 'E se o dólar desaparecesse amanhã? O comércio global entraria em choque em minutos.',
    estimatedSeconds: 30,
    musicMood: 'finance',
    scenes: [
      { index: 1, durationSec: 6, visualPrompt: 'Scene 1 prompt', cameraMotion: 'zoom_in' },
      { index: 2, durationSec: 6, visualPrompt: 'Scene 2 prompt', cameraMotion: 'pan_left' },
      { index: 3, durationSec: 6, visualPrompt: 'Scene 3 prompt', cameraMotion: 'zoom_out' },
      { index: 4, durationSec: 6, visualPrompt: 'Scene 4 prompt', cameraMotion: 'pan_right' },
      { index: 5, durationSec: 6, visualPrompt: 'Scene 5 prompt', cameraMotion: 'diagonal_drift' },
    ],
  };
}

interface RecordedCall {
  name: string;
  args: Record<string, unknown>;
}

function createHarness(opts?: {
  revisionPlan?: RevisionPlan;
  failOnTool?: (call: RecordedCall, calls: RecordedCall[]) => Error | null;
  envOverrides?: Record<string, string>;
  scriptOverride?: ScriptStoryboard;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-orch-'));
  const db = openDatabase(path.join(tmpDir, 'casulo.db'));
  const repo = new CasuloRepository(db);
  const store = new ArtifactStore(tmpDir);
  const config = loadConfig({
    GEMINI_API_KEY: 'test-gemini',
    TELEGRAM_BOT_TOKEN: 'test-tg',
    TELEGRAM_OWNER_CHAT_ID: '123456',
    DATA_DIR: tmpDir,
    ...opts?.envOverrides,
  });

  const calls: RecordedCall[] = [];
  let topicCounter = 0;
  let msgCounter = 1000;
  let nextRevisionPlan: RevisionPlan = opts?.revisionPlan ?? {
    target: 'render_only',
    changeMusicTrack: true,
  };

  const scriptData = opts?.scriptOverride ?? makeScript();

  const callTool = vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
    const call: RecordedCall = { name, args };
    calls.push(call);

    const injectedError = opts?.failOnTool?.(call, calls);
    if (injectedError) {
      throw injectedError;
    }

    switch (name) {
      case 'pick_topic': {
        topicCounter += 1;
        return {
          category: (args.category as string | undefined) ?? 'financas',
          topic: `Tema inédito #${topicCounter}`,
          hookFormula: 'E se...',
          hookExample: `E se tema ${topicCounter}?`,
          angle: 'efeito dominó econômico',
          rationale: 'alto potencial viral',
        };
      }
      case 'research_topic': {
        const runId = String(args.runId);
        const researchPath = await store.writeJson(runId, 'research.json', {
          runId,
          category: args.category,
          topic: args.topic,
          facts: [
            { claim: 'Fato 1', sourceTitle: 'S1', sourceUrl: 'https://example.com/1' },
            { claim: 'Fato 2', sourceTitle: 'S2', sourceUrl: 'https://example.com/2' },
            { claim: 'Fato 3', sourceTitle: 'S3', sourceUrl: 'https://example.com/3' },
          ],
          summary: 'Resumo factual',
        });
        return {
          runId,
          topic: args.topic,
          facts: [],
          summary: 'Resumo factual',
          researchPath,
          estimatedCostUsd: 0.01,
        };
      }
      case 'write_script_and_storyboard': {
        const runId = String(args.runId);
        const scriptPath = await store.writeJson(runId, 'script.json', scriptData);
        return {
          ...scriptData,
          scriptPath,
          estimatedCostUsd: 0.01,
        };
      }
      case 'generate_narration': {
        const runId = String(args.runId);
        const runDir = await store.ensureRunDir(runId);
        const audioPath = path.join(runDir, 'narration.wav');
        fs.writeFileSync(audioPath, 'wav-bytes');
        const captionsPath = await store.writeJson(runId, 'captions.json', {
          audioPath,
          durationSec: 30,
          words: [{ word: 'Teste', startSec: 0, endSec: 0.4 }],
          source: 'fallback',
        });
        return {
          audioPath,
          captionsPath,
          durationSec: 30,
          words: [{ word: 'Teste', startSec: 0, endSec: 0.4 }],
          captionSource: 'fallback',
          estimatedCostUsd: 0.01,
        };
      }
      case 'generate_scene_visual': {
        const runId = String(args.runId);
        const sceneIndex = Number(args.sceneIndex);
        await store.ensureRunDir(runId);
        const imagePath = store.getScenePath(runId, sceneIndex, 'png');
        fs.writeFileSync(imagePath, `png-${sceneIndex}`);
        if (args.animateAi) {
          const videoPath = store.getScenePath(runId, sceneIndex, 'mp4');
          fs.writeFileSync(videoPath, `mp4-${sceneIndex}`);
          return {
            sceneIndex,
            assetPath: videoPath,
            imagePath,
            videoPath,
            assetType: 'video',
            modelUsed: 'fal-video',
            estimatedCostUsd: 0.1,
          };
        }
        return {
          sceneIndex,
          assetPath: imagePath,
          imagePath,
          assetType: 'image',
          modelUsed: 'gemini-2.5-flash-image',
          estimatedCostUsd: 0.04,
        };
      }
      case 'render_short': {
        const runId = String(args.runId);
        const current = repo.getRun(runId);
        const version = Number(args.version ?? current?.version ?? 1);
        const videoPath = store.getOutputVideoPath(runId, version);
        fs.mkdirSync(path.dirname(videoPath), { recursive: true });
        fs.writeFileSync(videoPath, `video-v${version}`);
        if (current && version !== current.version) {
          repo.updateRun(runId, { version });
        }
        const excludeTrackId = args.excludeTrackId as string | undefined;
        const musicTrackUsed = excludeTrackId === 'track-1' ? 'track-2' : 'track-1';
        return {
          videoPath,
          durationSec: 30,
          sizeBytes: 1024,
          musicTrackUsed,
          version,
        };
      }
      case 'submit_for_approval': {
        const runId = String(args.runId);
        msgCounter += 1;
        const telegramMessageId = msgCounter;
        msgCounter += 1;
        const telegramVideoMessageId = msgCounter;
        repo.updateRun(runId, {
          status: 'AWAITING_APPROVAL',
          telegramMessageId,
          telegramVideoMessageId,
        });
        const run = repo.getRun(runId)!;
        return {
          runId,
          status: 'AWAITING_APPROVAL',
          telegramMessageId,
          telegramVideoMessageId,
          videoPath: store.getOutputVideoPath(runId, run.version),
        };
      }
      case 'publish_youtube_short': {
        const runId = String(args.runId);
        const run = repo.getRun(runId)!;
        expect(run.status).toBe('APPROVED');
        repo.updateRun(runId, { status: 'PUBLISHED', lastError: null });
        const publishedAt = '2026-12-23T12:00:00.000Z';
        repo.recordPublished({
          runId,
          category: run.category,
          topic: run.topic ?? 'Tema',
          hookFormula: run.hookFormula ?? 'E se...',
          youtubeVideoId: 'yt_abc',
          youtubeUrl: 'https://youtube.com/shorts/yt_abc',
          title: 'Título Short',
          publishedAt,
        });
        return {
          videoId: 'yt_abc',
          url: 'https://youtube.com/shorts/yt_abc',
          studioUrl: 'https://studio.youtube.com/video/yt_abc/edit',
          title: 'Título Short',
          actualPrivacyStatus: 'public',
          publishedAt,
        };
      }
      default:
        throw new Error(`Unexpected MCP tool call: ${name}`);
    }
  });

  const mcp = { callTool } as unknown as InternalMcpClient;
  const gemini = {
    generateStructuredJson: vi.fn(async () => nextRevisionPlan),
  } as unknown as GeminiProvider;

  const notifyOwnerAlert = vi.fn(async () => {});
  const notifyRunFailed = vi.fn(async () => {});

  const orchestrator = new PipelineOrchestrator({
    mcp,
    repo,
    store,
    gemini,
    config,
    notifyOwnerAlert,
    notifyRunFailed,
  });

  return {
    tmpDir,
    db,
    repo,
    store,
    config,
    calls,
    callTool,
    gemini,
    notifyOwnerAlert,
    notifyRunFailed,
    orchestrator,
    setNextRevisionPlan(plan: RevisionPlan) {
      nextRevisionPlan = plan;
    },
  };
}

describe('PipelineOrchestrator', () => {
  const cleanups: Array<{ db: Database.Database; tmpDir: string }> = [];

  afterEach(() => {
    for (const item of cleanups.splice(0)) {
      item.db.close();
      fs.rmSync(item.tmpDir, { recursive: true, force: true });
    }
  });

  it('executes happy path MCP sequence and publishes immediately on approval', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');
    expect(run).not.toBeNull();
    expect(run!.status).toBe('AWAITING_APPROVAL');
    expect(run!.slotKey).toBe('2026-12-23#1');
    expect(run!.replacementCount).toBe(0);
    expect(run!.version).toBe(1);
    expect(run!.topic).toBe('Tema inédito #1');
    expect(run!.telegramMessageId).toBeGreaterThan(0);

    expect(h.calls.map((c) => c.name)).toEqual([
      'pick_topic',
      'research_topic',
      'write_script_and_storyboard',
      'generate_narration',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'render_short',
      'submit_for_approval',
    ]);

    const published = await h.orchestrator.approveAndPublishRun(run!.id);
    expect(published.status).toBe('PUBLISHED');
    expect(h.calls.at(-1)).toEqual({
      name: 'publish_youtube_short',
      args: { runId: run!.id },
    });
  });

  it('performs surgical render_only revision without re-running research, narration, or scenes', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');
    expect(run).not.toBeNull();
    h.calls.length = 0;

    h.setNextRevisionPlan({ target: 'render_only', changeMusicTrack: true });
    const revised = await h.orchestrator.reviseRun(run!.id, 'troca a trilha');

    expect(revised.status).toBe('AWAITING_APPROVAL');
    expect(revised.version).toBe(2);
    expect(h.calls.map((c) => c.name)).toEqual(['render_short', 'submit_for_approval']);
    expect(h.calls[0]?.args).toEqual({
      runId: run!.id,
      version: 2,
      excludeTrackId: 'track-1',
    });

    const revisions = h.db
      .prepare('SELECT version, feedback_text, revision_plan_json FROM run_revisions WHERE run_id = ?')
      .all(run!.id) as Array<{ version: number; feedback_text: string; revision_plan_json: string }>;
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.version).toBe(2);
    expect(revisions[0]?.feedback_text).toBe('troca a trilha');
    expect(JSON.parse(revisions[0]!.revision_plan_json)).toEqual({
      target: 'render_only',
      changeMusicTrack: true,
    });
    expect(h.repo.listCostEventsForRun(run!.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stage: 'revisao', tool: 'gemini_llm', amountUsd: 0.002 }),
      ]),
    );
  });

  it('applies scenes_only instructions, persists script.json, maps voice override to ttsVoice, and does not leak animateAi globally', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#2');
    h.calls.length = 0;

    h.setNextRevisionPlan({
      target: 'scenes_only',
      sceneIndices: [3],
      instructions: 'Iluminação mais dramática com tempestade ao fundo',
      overrides: { animateAi: true, imageModel: 'gemini-3-pro-image-preview', voice: 'Charon' },
    });
    const revised = await h.orchestrator.reviseRun(run!.id, 'anima a cena 3 com modelo HD');

    expect(revised.version).toBe(2);
    expect(revised.overridesJson).toMatchObject({
      imageModel: 'gemini-3-pro-image-preview',
      ttsVoice: 'Charon',
    });
    expect(revised.overridesJson?.animateAi).toBeUndefined();
    expect(revised.overridesJson?.animateAi).toBeUndefined();
    expect(h.calls.map((c) => c.name)).toEqual([
      'generate_scene_visual',
      'render_short',
      'submit_for_approval',
    ]);
    expect(h.calls[0]?.args).toMatchObject({
      runId: run!.id,
      sceneIndex: 3,
      animateAi: true,
      imageModel: 'gemini-3-pro-image-preview',
    });
    expect(String(h.calls[0]?.args.visualPrompt)).toContain('Scene 3 prompt');
    expect(String(h.calls[0]?.args.visualPrompt)).toContain(
      'Iluminação mais dramática com tempestade ao fundo',
    );

    const persistedScript = await h.store.readJson<ScriptStoryboard>(run!.id, 'script.json');
    const persistedScene3 = persistedScript.scenes.find((s) => s.index === 3);
    expect(persistedScene3?.visualPrompt).toContain(
      'Iluminação mais dramática com tempestade ao fundo',
    );

    // Subsequent partial scenes_only revision on scene 4 must NOT inherit animateAi: true
    h.calls.length = 0;
    h.setNextRevisionPlan({
      target: 'scenes_only',
      sceneIndices: [4],
    });
    await h.orchestrator.reviseRun(run!.id, 'deixa a cena 4 mais realista');
    expect(h.calls[0]?.name).toBe('generate_scene_visual');
    expect(h.calls[0]?.args.sceneIndex).toBe(4);
    expect(h.calls[0]?.args.animateAi).toBeUndefined();
    expect(String(h.calls[0]?.args.visualPrompt)).toContain('deixa a cena 4 mais realista');
    expect(h.store.exists(h.store.getScenePath(run!.id, 4, 'mp4'))).toBe(false);

    // Whole-video scenes_only (no sceneIndices) DOES persist animateAi: true globally
    h.calls.length = 0;
    h.setNextRevisionPlan({
      target: 'scenes_only',
      overrides: { animateAi: true },
    });
    const fullAnimated = await h.orchestrator.reviseRun(run!.id, 'anima todas as cenas com IA');
    expect(fullAnimated.overridesJson?.animateAi).toBe(true);
    expect(h.calls.filter((c) => c.name === 'generate_scene_visual')).toHaveLength(5);
  });

  it('auto-replaces discarded runs up to maxAutoReplacementsPerSlot (2) and caps on the 3rd discard', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const first = await h.orchestrator.startScheduledRun('2026-12-23#1');
    expect(first!.replacementCount).toBe(0);

    const d1 = await h.orchestrator.discardRun(first!.id);
    expect(d1.discarded.status).toBe('DISCARDED');
    expect(d1.capReached).toBe(false);
    expect(d1.replacement).not.toBeNull();
    expect(d1.replacement!.slotKey).toBe('2026-12-23#1');
    expect(d1.replacement!.replacementCount).toBe(1);
    expect(h.repo.listUsedTopics(100)).toContain(first!.topic!);

    const d2 = await h.orchestrator.discardRun(d1.replacement!.id);
    expect(d2.discarded.status).toBe('DISCARDED');
    expect(d2.capReached).toBe(false);
    expect(d2.replacement).not.toBeNull();
    expect(d2.replacement!.slotKey).toBe('2026-12-23#1');
    expect(d2.replacement!.replacementCount).toBe(2);

    const d3 = await h.orchestrator.discardRun(d2.replacement!.id);
    expect(d3.discarded.status).toBe('DISCARDED');
    expect(d3.capReached).toBe(true);
    expect(d3.replacement).toBeNull();
    expect(h.notifyOwnerAlert).toHaveBeenCalledTimes(1);
  });

  it('enforces pending approval backlog circuit breaker at 6 and alerts owner once until backlog drops', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const createdIds: string[] = [];
    for (let i = 1; i <= 6; i += 1) {
      const id = `pending_${i}`;
      createdIds.push(id);
      h.repo.createRun({
        id,
        slotKey: `2026-12-22#${i}`,
        replacementCount: 0,
        status: 'AWAITING_APPROVAL',
        category: 'ciencia',
        topic: `Pending Topic ${i}`,
      });
    }

    const blocked1 = await h.orchestrator.startScheduledRun('2026-12-23#1');
    const blocked2 = await h.orchestrator.startScheduledRun('2026-12-23#2');

    expect(blocked1).toBeNull();
    expect(blocked2).toBeNull();
    expect(h.calls).toHaveLength(0);
    expect(h.notifyOwnerAlert).toHaveBeenCalledTimes(1);

    // Manual trigger (/gerar) bypasses the backlog circuit breaker
    const manual = await h.orchestrator.startManualRun('tecnologia');
    expect(manual.status).toBe('AWAITING_APPROVAL');
    expect(manual.category).toBe('tecnologia');

    // Dropping below 6 resets the alert flag so hitting 6 again alerts once
    h.repo.updateRun(createdIds[0]!, { status: 'DISCARDED' });
    h.repo.updateRun(createdIds[1]!, { status: 'DISCARDED' });
    // Now 5 remain (4 original + 1 manual)
    h.calls.length = 0;
    const allowed = await h.orchestrator.startScheduledRun('2026-12-23#3');
    expect(allowed).not.toBeNull();
    // Now 6 are AWAITING_APPROVAL again
    h.calls.length = 0;
    const blockedAgain = await h.orchestrator.startScheduledRun('2026-12-23#4');
    expect(blockedAgain).toBeNull();
    expect(h.calls).toHaveLength(0);
    expect(h.notifyOwnerAlert).toHaveBeenCalledTimes(2);
  });

  it('resumes failed runs idempotently without re-running completed stages', async () => {
    let failNarrationOnce = true;
    const h = createHarness({
      failOnTool: (call) => {
        if (call.name === 'generate_narration' && failNarrationOnce) {
          failNarrationOnce = false;
          return new Error('TTS temporary outage');
        }
        return null;
      },
    });
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    await expect(h.orchestrator.startScheduledRun('2026-12-23#1')).rejects.toThrow(
      'TTS temporary outage',
    );

    const [failedRun] = h.repo.listRecentRuns(1);
    expect(failedRun?.status).toBe('FAILED');
    expect(failedRun?.lastError).toContain('TTS temporary outage');
    expect(h.notifyRunFailed).toHaveBeenCalledWith(failedRun!.id, 'TTS temporary outage');

    h.calls.length = 0;
    const resumed = await h.orchestrator.retryFailedRun(failedRun!.id);

    expect(resumed.status).toBe('AWAITING_APPROVAL');
    expect(resumed.lastError).toBeNull();
    expect(h.calls.map((c) => c.name)).toEqual([
      'generate_narration',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'render_short',
      'submit_for_approval',
    ]);
  });

  it('persists pause/resume state and cleans up expired artifact folders in PipelineScheduler', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const scheduler = new PipelineScheduler({
      orchestrator: h.orchestrator,
      repo: h.repo,
      store: h.store,
      config: h.config,
    });

    expect(scheduler.isPaused()).toBe(false);
    scheduler.pause();
    expect(scheduler.isPaused()).toBe(true);
    expect(h.repo.getSetting('scheduler_paused')).toBe('true');
    scheduler.resume();
    expect(scheduler.isPaused()).toBe(false);
    expect(h.repo.getSetting('scheduler_paused')).toBe('false');

    h.repo.createRun({
      id: 'expired_run',
      slotKey: '2026-12-01#1',
      replacementCount: 0,
      category: 'historia',
    });
    h.repo.updateRun('expired_run', {
      status: 'PUBLISHED',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    h.repo.setSetting('run:expired_run:music_track', 'track-1');
    h.repo.setSetting('run:expired_run:pending_revision', '{"targetVersion":2}');
    await h.store.writeJson('expired_run', 'research.json', { ok: true });

    scheduler.start();
    try {
      const removed = await scheduler.runCleanup('2026-12-23T03:00:00.000Z');
      expect(removed).toBe(1);
      expect(fs.existsSync(h.store.getRunDir('expired_run'))).toBe(false);
      expect(h.repo.getSetting('run:expired_run:music_track')).toBeNull();
      expect(h.repo.getSetting('run:expired_run:pending_revision')).toBeNull();
    } finally {
      scheduler.stop();
    }
  });

  it('handles narration_only, script_revision with new research, and full_restart revisions', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');
    h.calls.length = 0;

    h.setNextRevisionPlan({ target: 'narration_only', overrides: { voice: 'Fenrir' } });
    const v2 = await h.orchestrator.reviseRun(run!.id, 'troca a voz para Fenrir');
    expect(v2.version).toBe(2);
    expect(v2.overridesJson?.ttsVoice).toBe('Fenrir');
    expect(h.calls.map((c) => c.name)).toEqual([
      'generate_narration',
      'render_short',
      'submit_for_approval',
    ]);
    expect(h.calls[0]?.args.voice).toBe('Fenrir');

    h.calls.length = 0;
    h.setNextRevisionPlan({
      target: 'script_revision',
      needsNewResearch: true,
      instructions: 'Aprofundar dados do Banco Central',
      sceneIndices: [2],
    });
    const v3 = await h.orchestrator.reviseRun(run!.id, 'reescreve com novos dados e muda cena 2');
    expect(v3.version).toBe(3);
    expect(h.calls.map((c) => c.name)).toEqual([
      'research_topic',
      'write_script_and_storyboard',
      'generate_narration',
      'generate_scene_visual',
      'render_short',
      'submit_for_approval',
    ]);
    expect(h.calls[1]?.args).toMatchObject({
      runId: run!.id,
      feedback: 'Aprofundar dados do Banco Central',
      previousScriptPath: path.join(h.store.getRunDir(run!.id), 'script.json'),
    });
    expect(h.calls[3]?.args.sceneIndex).toBe(2);

    h.calls.length = 0;
    h.setNextRevisionPlan({ target: 'full_restart' });
    const v4 = await h.orchestrator.reviseRun(run!.id, 'abandona esse tema e faz outro');
    expect(v4.version).toBe(4);
    expect(h.calls.map((c) => c.name)).toEqual([
      'pick_topic',
      'research_topic',
      'write_script_and_storyboard',
      'generate_narration',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'generate_scene_visual',
      'render_short',
      'submit_for_approval',
    ]);
  });

  it('rejects invalid cron expressions when starting PipelineScheduler', () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const scheduler = new PipelineScheduler({
      orchestrator: h.orchestrator,
      repo: h.repo,
      store: h.store,
      config: { ...h.config, cronSchedules: ['not-a-cron'] },
    });

    expect(() => scheduler.start()).toThrow(/invalid cron/i);
  });

  it('enforces status guards on reviseRun, discardRun, and retryFailedRun', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');
    expect(run!.status).toBe('AWAITING_APPROVAL');

    // Only FAILED runs can be retried
    await expect(h.orchestrator.retryFailedRun(run!.id)).rejects.toThrow(/only FAILED/i);

    const published = await h.orchestrator.approveAndPublishRun(run!.id);
    expect(published.status).toBe('PUBLISHED');

    h.calls.length = 0;
    await expect(h.orchestrator.reviseRun(published.id, 'troca a trilha')).rejects.toThrow(
      /Cannot revise run/i,
    );
    await expect(h.orchestrator.discardRun(published.id)).rejects.toThrow(/Cannot discard run/i);
    await expect(h.orchestrator.retryFailedRun(published.id)).rejects.toThrow(/only FAILED/i);
    expect(h.calls).toHaveLength(0);

    // Discarding an already DISCARDED run must throw and not spawn duplicate replacement
    const second = await h.orchestrator.startScheduledRun('2026-12-23#2');
    h.repo.updateRun(second!.id, { status: 'DISCARDED' });
    h.calls.length = 0;
    await expect(h.orchestrator.discardRun(second!.id)).rejects.toThrow(/Cannot discard run/i);
    await expect(h.orchestrator.reviseRun(second!.id, 'muda cena 1')).rejects.toThrow(
      /Cannot revise run/i,
    );
    expect(h.calls).toHaveLength(0);

    // UPLOADED_PRIVATE is also terminal
    const third = await h.orchestrator.startScheduledRun('2026-12-23#3');
    h.repo.updateRun(third!.id, { status: 'UPLOADED_PRIVATE' });
    await expect(h.orchestrator.reviseRun(third!.id, 'troca a trilha')).rejects.toThrow(
      /Cannot revise run/i,
    );
    await expect(h.orchestrator.discardRun(third!.id)).rejects.toThrow(/Cannot discard run/i);
  });

  it('resumes failed narration_only and scenes_only revisions without skipping stages due to stale v1 artifacts', async () => {
    let failNarrationOnV2 = true;
    let failScene3OnV3 = true;
    const h = createHarness({
      failOnTool: (call) => {
        if (call.name === 'generate_narration' && call.args.voice === 'Charon' && failNarrationOnV2) {
          failNarrationOnV2 = false;
          return new Error('Voice synthesis outage');
        }
        if (
          call.name === 'generate_scene_visual' &&
          call.args.sceneIndex === 3 &&
          call.args.animateAi === true &&
          failScene3OnV3
        ) {
          failScene3OnV3 = false;
          return new Error('fal.ai timeout');
        }
        return null;
      },
    });
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');
    expect(run!.status).toBe('AWAITING_APPROVAL');

    // v2 narration_only fails even though v1 narration.wav & captions.json exist on disk
    h.setNextRevisionPlan({ target: 'narration_only', overrides: { voice: 'Charon' } });
    await expect(h.orchestrator.reviseRun(run!.id, 'troca a voz para Charon')).rejects.toThrow(
      'Voice synthesis outage',
    );
    expect(h.repo.getRun(run!.id)?.status).toBe('FAILED');
    expect(h.repo.getRun(run!.id)?.version).toBe(2);

    h.calls.length = 0;
    const retriedV2 = await h.orchestrator.retryFailedRun(run!.id);
    expect(retriedV2.status).toBe('AWAITING_APPROVAL');
    expect(retriedV2.version).toBe(2);
    expect(h.calls.map((c) => c.name)).toEqual([
      'generate_narration',
      'render_short',
      'submit_for_approval',
    ]);
    expect(h.calls[0]?.args.voice).toBe('Charon');

    // v3 partial scenes_only with animateAi fails even though v1 scene-3.png exists on disk
    h.setNextRevisionPlan({
      target: 'scenes_only',
      sceneIndices: [3],
      instructions: 'Mais fumaça dramática',
      overrides: { animateAi: true },
    });
    await expect(h.orchestrator.reviseRun(run!.id, 'anima a cena 3')).rejects.toThrow(
      'fal.ai timeout',
    );
    expect(h.repo.getRun(run!.id)?.status).toBe('FAILED');
    expect(h.repo.getRun(run!.id)?.version).toBe(3);
    expect(h.repo.getRun(run!.id)?.overridesJson?.animateAi).toBeUndefined();

    h.calls.length = 0;
    const retriedV3 = await h.orchestrator.retryFailedRun(run!.id);
    expect(retriedV3.status).toBe('AWAITING_APPROVAL');
    expect(retriedV3.version).toBe(3);
    expect(retriedV3.overridesJson?.animateAi).toBeUndefined();
    expect(h.calls.map((c) => c.name)).toEqual([
      'generate_scene_visual',
      'render_short',
      'submit_for_approval',
    ]);
    expect(h.calls[0]?.args).toMatchObject({
      runId: run!.id,
      sceneIndex: 3,
      animateAi: true,
    });
    expect(String(h.calls[0]?.args.visualPrompt)).toContain('Mais fumaça dramática');
    // Ensure prompt instruction was not duplicated on retry
    const matches = String(h.calls[0]?.args.visualPrompt).match(/Mais fumaça dramática/g);
    expect(matches).toHaveLength(1);
    expect(h.repo.getSetting(`run:${run!.id}:pending_revision`)).toBeNull();
  });

  it('prevents duplicate YouTube uploads and enforces strict atomic transition guards', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');
    expect(run!.status).toBe('AWAITING_APPROVAL');

    // Concurrent double-tap approve must only call publish_youtube_short once
    h.calls.length = 0;
    const outcomes = await Promise.allSettled([
      h.orchestrator.approveAndPublishRun(run!.id),
      h.orchestrator.approveAndPublishRun(run!.id),
    ]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'rejected')).toHaveLength(1);
    expect(h.calls.filter((c) => c.name === 'publish_youtube_short')).toHaveLength(1);

    // PUBLISHING status must reject approve/revise/discard without corrupting status to FAILED
    const inflight = h.repo.createRun({
      id: 'run_publishing',
      slotKey: '2026-12-23#2',
      status: 'PUBLISHING',
      category: 'ciencia',
    });
    h.calls.length = 0;
    await expect(h.orchestrator.approveAndPublishRun(inflight.id)).rejects.toThrow(
      /only AWAITING_APPROVAL/i,
    );
    await expect(h.orchestrator.reviseRun(inflight.id, 'muda')).rejects.toThrow(
      /only AWAITING_APPROVAL/i,
    );
    await expect(h.orchestrator.discardRun(inflight.id)).rejects.toThrow(
      /only AWAITING_APPROVAL or FAILED/i,
    );
    expect(h.repo.getRun(inflight.id)?.status).toBe('PUBLISHING');
    expect(h.calls).toHaveLength(0);

    // FAILED run CAN be discarded, while PENDING run cannot
    const failedRun = h.repo.createRun({
      id: 'run_failed_disc',
      slotKey: '2026-12-23#3',
      replacementCount: 2,
      status: 'FAILED',
      category: 'financas',
    });
    const discardedFailed = await h.orchestrator.discardRun(failedRun.id);
    expect(discardedFailed.discarded.status).toBe('DISCARDED');

    const pendingRun = h.repo.createRun({
      id: 'run_pending',
      slotKey: '2026-12-23#4',
      status: 'PENDING',
      category: 'historia',
    });
    await expect(h.orchestrator.discardRun(pendingRun.id)).rejects.toThrow(
      /only AWAITING_APPROVAL or FAILED/i,
    );
  });

  it('handles animateAi override transitions without forceImageOnly masking and cleans scenes on full_restart while preserving rejected topic', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');
    const originalTopic = run!.topic!;

    // Persist animateAi: false globally
    h.setNextRevisionPlan({ target: 'scenes_only', overrides: { animateAi: false } });
    await h.orchestrator.reviseRun(run!.id, 'sem vídeo IA');

    // render_only keeps forceImageOnly: true
    h.calls.length = 0;
    h.setNextRevisionPlan({ target: 'render_only', changeMusicTrack: true });
    await h.orchestrator.reviseRun(run!.id, 'troca a trilha');
    expect(h.calls.find((c) => c.name === 'render_short')?.args.forceImageOnly).toBe(true);

    // Partial scenes_only with animateAi: true must NOT pass forceImageOnly: true
    h.calls.length = 0;
    h.setNextRevisionPlan({
      target: 'scenes_only',
      sceneIndices: [2],
      overrides: { animateAi: true },
    });
    await h.orchestrator.reviseRun(run!.id, 'anima a cena 2');
    const renderCall = h.calls.find((c) => c.name === 'render_short');
    expect(renderCall?.args.forceImageOnly).toBeUndefined();

    // Seed an orphan scene-6.mp4 and verify full_restart cleans scenes/ and preserves rejected topic
    const orphanPath = h.store.getScenePath(run!.id, 6, 'mp4');
    fs.writeFileSync(orphanPath, 'stale-orphan-mp4');
    const scene1Mp4 = h.store.getScenePath(run!.id, 1, 'mp4');
    fs.writeFileSync(scene1Mp4, 'stale-scene-1-mp4');

    h.calls.length = 0;
    h.setNextRevisionPlan({ target: 'full_restart' });
    const restarted = await h.orchestrator.reviseRun(run!.id, 'troca tudo');
    expect(restarted.topic).not.toBe(originalTopic);
    expect(h.repo.listUsedTopics(100)).toContain(originalTopic);
    const pickCall = h.calls.find((c) => c.name === 'pick_topic');
    expect(pickCall?.args.excludeTopicIds).toEqual(expect.arrayContaining([run!.id, originalTopic]));
    expect(fs.existsSync(orphanPath)).toBe(false);
    expect(fs.existsSync(scene1Mp4)).toBe(false);
  });

  it('regenerates new or changed scenes and removes orphans during script_revision when scene count changes', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    const run = await h.orchestrator.startScheduledRun('2026-12-23#1');

    // Expand 5 -> 6 scenes and change scene 4 prompt while plan.sceneIndices only lists [2]
    const expandedScript: ScriptStoryboard = {
      ...makeScript(),
      scenes: [
        { index: 1, durationSec: 5, visualPrompt: 'Scene 1 prompt', cameraMotion: 'zoom_in' },
        { index: 2, durationSec: 5, visualPrompt: 'Scene 2 prompt', cameraMotion: 'pan_left' },
        { index: 3, durationSec: 5, visualPrompt: 'Scene 3 prompt', cameraMotion: 'zoom_out' },
        { index: 4, durationSec: 5, visualPrompt: 'Scene 4 UPDATED', cameraMotion: 'pan_right' },
        { index: 5, durationSec: 5, visualPrompt: 'Scene 5 prompt', cameraMotion: 'diagonal_drift' },
        { index: 6, durationSec: 5, visualPrompt: 'Scene 6 NEW', cameraMotion: 'zoom_in' },
      ],
    };

    const origImpl = h.callTool.getMockImplementation()!;
    h.callTool.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
      if (name === 'write_script_and_storyboard') {
        const scriptPath = await h.store.writeJson(String(args.runId), 'script.json', expandedScript);
        return { ...expandedScript, scriptPath, estimatedCostUsd: 0.01 };
      }
      return origImpl(name, args);
    });

    h.calls.length = 0;
    h.setNextRevisionPlan({ target: 'script_revision', sceneIndices: [2] });
    await h.orchestrator.reviseRun(run!.id, 'expande o roteiro');
    const generatedIndices = h.calls
      .filter((c) => c.name === 'generate_scene_visual')
      .map((c) => c.args.sceneIndex);
    expect(generatedIndices).toEqual([2, 4, 6]);
    expect(fs.existsSync(h.store.getScenePath(run!.id, 6, 'png'))).toBe(true);

    // Shrink 6 -> 5 scenes and verify orphan scene-6 files are removed
    const shrunkScript = makeScript();
    h.callTool.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
      if (name === 'write_script_and_storyboard') {
        const scriptPath = await h.store.writeJson(String(args.runId), 'script.json', shrunkScript);
        return { ...shrunkScript, scriptPath, estimatedCostUsd: 0.01 };
      }
      return origImpl(name, args);
    });
    fs.writeFileSync(h.store.getScenePath(run!.id, 6, 'mp4'), 'orphan-mp4');

    h.setNextRevisionPlan({ target: 'script_revision', sceneIndices: [1] });
    await h.orchestrator.reviseRun(run!.id, 'encurta o roteiro');
    expect(fs.existsSync(h.store.getScenePath(run!.id, 6, 'png'))).toBe(false);
    expect(fs.existsSync(h.store.getScenePath(run!.id, 6, 'mp4'))).toBe(false);
  });

  it('sets BACKLOG_ALERT_SENT_KEY only after notifyOwnerAlert resolves', async () => {
    const h = createHarness();
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    for (let i = 1; i <= 6; i += 1) {
      h.repo.createRun({
        id: `backlog_${i}`,
        slotKey: `2026-12-22#${i}`,
        status: 'AWAITING_APPROVAL',
        category: 'ciencia',
      });
    }

    h.notifyOwnerAlert.mockRejectedValueOnce(new Error('Telegram down'));
    await expect(h.orchestrator.startScheduledRun('2026-12-23#1')).rejects.toThrow('Telegram down');
    expect(h.repo.getSetting('backlog_alert_sent')).toBeNull();

    await expect(h.orchestrator.startScheduledRun('2026-12-23#2')).resolves.toBeNull();
    expect(h.repo.getSetting('backlog_alert_sent')).toBe('true');
    expect(h.notifyOwnerAlert).toHaveBeenCalledTimes(2);
  });

  it('animates only key scenes marked animateWithAi up to maxHybridAiScenes when FAL_API_KEY is set', async () => {
    const hybridScript: ScriptStoryboard = {
      titleCard: 'SEUS BANCOS FECHARAM?!',
      narrationText: 'Você acorda e nenhum banco abre.',
      estimatedSeconds: 30,
      musicMood: 'finance',
      scenes: [
        { index: 1, durationSec: 4, visualPrompt: 'S1', cameraMotion: 'zoom_in', animateWithAi: true, motionPrompt: 'fast push-in' },
        { index: 2, durationSec: 4, visualPrompt: 'S2', cameraMotion: 'pan_left', animateWithAi: false },
        { index: 3, durationSec: 4, visualPrompt: 'S3', cameraMotion: 'zoom_out', animateWithAi: true, motionPrompt: 'dramatic shake' },
        { index: 4, durationSec: 4, visualPrompt: 'S4', cameraMotion: 'pan_right', animateWithAi: true, motionPrompt: 'orbit' },
        { index: 5, durationSec: 4, visualPrompt: 'S5', cameraMotion: 'diagonal_drift', animateWithAi: true, motionPrompt: 'zoom out' },
      ],
    };

    const h = createHarness({
      envOverrides: {
        FAL_API_KEY: 'fal-live-key',
        MAX_HYBRID_AI_SCENES: '2',
        DEFER_AI_VIDEO_TO_APPROVAL: 'false',
      },
      scriptOverride: hybridScript,
    });
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    await h.orchestrator.startManualRun('financas');

    const sceneCalls = h.calls.filter((c) => c.name === 'generate_scene_visual');
    expect(sceneCalls).toHaveLength(5);
    expect(sceneCalls[0]?.args.animateAi).toBe(true);
    expect(sceneCalls[0]?.args.durationSec).toBe(3.5);
    expect(sceneCalls[0]?.args.motionPrompt).toBe('fast push-in');
    expect(sceneCalls[1]?.args.animateAi).toBeUndefined();
    expect(sceneCalls[1]?.args.durationSec).toBe(4);
    expect(sceneCalls[2]?.args.animateAi).toBe(true);
    expect(sceneCalls[2]?.args.durationSec).toBe(3.5);
    // Capped at 2 even though scenes 4 and 5 also requested animateWithAi
    expect(sceneCalls[3]?.args.animateAi).toBeUndefined();
    expect(sceneCalls[4]?.args.animateAi).toBeUndefined();
  });

  it('defers AI video in Stage 1 by default and animates hook reusing existing image on animateHookAndResubmit', async () => {
    const hybridScript: ScriptStoryboard = {
      titleCard: 'SEUS BANCOS FECHARAM?!',
      narrationText: 'Você acorda e nenhum banco abre.',
      estimatedSeconds: 30,
      musicMood: 'finance',
      scenes: [
        { index: 1, durationSec: 4.5, visualPrompt: 'S1', cameraMotion: 'zoom_in', animateWithAi: true, motionPrompt: 'fast push-in' },
        { index: 2, durationSec: 4, visualPrompt: 'S2', cameraMotion: 'pan_left', animateWithAi: false },
        { index: 3, durationSec: 4, visualPrompt: 'S3', cameraMotion: 'zoom_out', animateWithAi: true, motionPrompt: 'dramatic shake' },
      ],
    };

    const h = createHarness({
      envOverrides: { FAL_API_KEY: 'fal-live-key', MAX_HYBRID_AI_SCENES: '1' },
      scriptOverride: hybridScript,
    });
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    // Stage 1: zero AI video calls during initial draft
    const runV1 = await h.orchestrator.startManualRun('financas');
    expect(runV1.status).toBe('AWAITING_APPROVAL');
    expect(runV1.version).toBe(1);
    const stage1SceneCalls = h.calls.filter((c) => c.name === 'generate_scene_visual');
    expect(stage1SceneCalls).toHaveLength(3);
    expect(stage1SceneCalls.every((c) => c.args.animateAi === undefined)).toBe(true);

    // Stage 2: animateHookAndResubmit animates Scene 1 reusing existing PNG, bumps version, and resubmits
    const beforeLen = h.calls.length;
    const runV2 = await h.orchestrator.animateHookAndResubmit(runV1.id);
    expect(runV2.status).toBe('AWAITING_APPROVAL');
    expect(runV2.version).toBe(2);

    const stage2Calls = h.calls.slice(beforeLen);
    expect(stage2Calls.map((c) => c.name)).toEqual([
      'generate_scene_visual',
      'render_short',
      'submit_for_approval',
    ]);
    expect(stage2Calls[0]?.args).toMatchObject({
      runId: runV1.id,
      sceneIndex: 1,
      animateAi: true,
      reuseExistingImage: true,
      durationSec: 3.5,
      motionPrompt: 'fast push-in',
    });
    expect(stage2Calls[1]?.args).toMatchObject({
      runId: runV1.id,
      version: 2,
    });

    // Clicking stale Stage 1 animate button again after scene-1.mp4 exists must be rejected without billing fal.ai
    await expect(h.orchestrator.animateHookAndResubmit(runV1.id)).rejects.toThrow(/já está animado/i);
  });

  it('consumes queued topics FIFO in startScheduledRun, falls back to random when empty, and preserves queue when backlog cap is reached', async () => {
    const h = createHarness({ envOverrides: { MAX_PENDING_APPROVALS: '3' } });
    cleanups.push({ db: h.db, tmpDir: h.tmpDir });

    h.repo.enqueueTopic({
      category: 'historia',
      topic: 'Como foram construídas as pirâmides do Egito?',
    });
    h.repo.enqueueTopic({
      topic: 'Como os cabos submarinos levam internet?',
    });

    // 1st scheduled run consumes item #1 with category + customTopic
    await h.orchestrator.startScheduledRun('2026-12-28#1');
    const firstPick = h.calls.find((c) => c.name === 'pick_topic');
    expect(firstPick?.args).toEqual({
      category: 'historia',
      customTopic: 'Como foram construídas as pirâmides do Egito?',
    });
    expect(h.repo.countQueuedTopics()).toBe(1);

    // 2nd scheduled run consumes item #2 with customTopic (auto category)
    h.calls.length = 0;
    await h.orchestrator.startScheduledRun('2026-12-28#2');
    const secondPick = h.calls.find((c) => c.name === 'pick_topic');
    expect(secondPick?.args).toEqual({
      customTopic: 'Como os cabos submarinos levam internet?',
    });
    expect(h.repo.countQueuedTopics()).toBe(0);

    // 3rd scheduled run has empty queue -> falls back to automatic/random pick_topic
    h.calls.length = 0;
    await h.orchestrator.startScheduledRun('2026-12-28#3');
    const thirdPick = h.calls.find((c) => c.name === 'pick_topic');
    expect(thirdPick?.args).toEqual({});

    // Now pending approvals reached MAX_PENDING_APPROVALS (3): enqueueing a topic must NOT be popped while paused
    h.repo.enqueueTopic({ topic: 'Tema preservado durante backlog cheio' });
    const blocked = await h.orchestrator.startScheduledRun('2026-12-28#4');
    expect(blocked).toBeNull();
    expect(h.repo.countQueuedTopics()).toBe(1);
    expect(h.repo.peekNextQueuedTopic()?.topic).toBe('Tema preservado durante backlog cheio');
  });
});
