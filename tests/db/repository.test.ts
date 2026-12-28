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
    repo.updateRun(r1.id, {
      status: 'AWAITING_APPROVAL',
      telegramMessageId: 9001,
      topic: undefined,
    });
    repo.addCost(r1.id, 0.25);

    expect(repo.getRunByTelegramMessageId(9001)?.id).toBe('run_1');
    expect(repo.getRun('run_1')?.topic).toBe('E se o ouro acabasse amanhã?');
    expect(repo.getRun('run_1')?.estimatedCostUsd).toBeCloseTo(0.25, 4);
    expect(repo.countByStatus('AWAITING_APPROVAL')).toBe(1);
    expect(repo.listRecentHooks(5)).toEqual(['E se...']);
    expect(repo.listUsedTopics(100)).toContain('E se o ouro acabasse amanhã?');
  });

  it('matches getRunByTelegramMessageId on either telegram_message_id or telegram_video_message_id', () => {
    const db = openDatabase(':memory:');
    const repo = new CasuloRepository(db);

    repo.createRun({
      id: 'run_video',
      slotKey: '2026-12-23#2',
      replacementCount: 0,
      category: 'tecnologia',
    });
    repo.updateRun('run_video', {
      status: 'AWAITING_APPROVAL',
      telegramMessageId: 1001,
      telegramVideoMessageId: 1002,
      overridesJson: { animateAi: true, ttsVoice: 'Kore' },
    });

    const bySummary = repo.getRunByTelegramMessageId(1001);
    const byVideo = repo.getRunByTelegramMessageId(1002);
    expect(bySummary?.id).toBe('run_video');
    expect(byVideo?.id).toBe('run_video');
    expect(byVideo?.overridesJson).toEqual({ animateAi: true, ttsVoice: 'Kore' });
    expect(repo.getRunByTelegramMessageId(9999)).toBeNull();
  });

  it('lists used topics from both published_history and runs (including DISCARDED) and tracks categories, revisions, and settings', () => {
    const db = openDatabase(':memory:');
    const repo = new CasuloRepository(db);

    repo.createRun({
      id: 'run_a',
      slotKey: '2026-12-23#1',
      replacementCount: 0,
      category: 'financas',
      topic: 'Topic A',
      hookFormula: 'Hook A',
      createdAt: '2026-12-23T09:00:00.000Z',
      updatedAt: '2026-12-23T09:00:00.000Z',
    });
    repo.updateRun('run_a', { status: 'DISCARDED' });

    repo.createRun({
      id: 'run_b',
      slotKey: '2026-12-23#2',
      replacementCount: 1,
      category: 'historia',
      topic: '',
      createdAt: '2026-12-23T10:00:00.000Z',
      updatedAt: '2026-12-23T10:00:00.000Z',
    });

    repo.recordPublished({
      runId: 'run_b',
      category: 'historia',
      topic: 'Published Topic',
      hookFormula: 'Hook B',
      youtubeVideoId: 'yt_123',
      youtubeUrl: 'https://youtube.com/shorts/yt_123',
      title: 'Published Title',
      publishedAt: '2026-12-23T11:00:00.000Z',
    });

    const topics = repo.listUsedTopics(10);
    expect(topics).toContain('Topic A');
    expect(topics).toContain('Published Topic');
    expect(topics).not.toContain('');

    expect(repo.listRecentCategories(2)).toEqual(['historia', 'financas']);
    expect(repo.listRecentRuns(2).map((r) => r.id)).toEqual(['run_b', 'run_a']);

    repo.addRevision({
      runId: 'run_a',
      version: 2,
      feedbackText: 'Troque a música',
      revisionPlan: { target: 'render_only', changeMusicTrack: true },
    });

    const revisions = db
      .prepare('SELECT run_id, version, feedback_text, revision_plan_json FROM run_revisions WHERE run_id = ?')
      .all('run_a') as Array<{
      run_id: string;
      version: number;
      feedback_text: string;
      revision_plan_json: string;
    }>;
    expect(revisions).toHaveLength(1);
    expect(revisions[0].version).toBe(2);
    expect(JSON.parse(revisions[0].revision_plan_json)).toEqual({
      target: 'render_only',
      changeMusicTrack: true,
    });

    expect(repo.getSetting('missing')).toBeNull();
    repo.setSetting('pause_mode', 'true');
    expect(repo.getSetting('pause_mode')).toBe('true');
    repo.setSetting('pause_mode', 'false');
    expect(repo.getSetting('pause_mode')).toBe('false');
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

    // Exactly at cutoff should NOT be considered strictly older, and active statuses should NOT expire
    repo.createRun({ id: 'boundary_run', slotKey: '2026-12-16#1', replacementCount: 0, category: 'ciencia' });
    repo.updateRun('boundary_run', { status: 'DISCARDED', updatedAt: '2026-12-16T12:00:00.000Z' });

    repo.createRun({ id: 'active_old_run', slotKey: '2026-12-01#2', replacementCount: 0, category: 'ciencia' });
    repo.updateRun('active_old_run', { status: 'AWAITING_APPROVAL', updatedAt: '2026-12-01T12:00:00.000Z' });

    repo.createRun({ id: 'private_old_run', slotKey: '2026-12-02#1', replacementCount: 0, category: 'financas' });
    repo.updateRun('private_old_run', { status: 'UPLOADED_PRIVATE', updatedAt: '2026-12-02T12:00:00.000Z' });

    const expired = repo.listExpiredArtifactRunIds(7, '2026-12-23T12:00:00.000Z');
    expect(expired.sort()).toEqual(['old_run', 'private_old_run']);

    expect(await store.readJson<{ ok: boolean }>('old_run', 'research.json')).toEqual({ ok: true });
    expect(store.exists(store.getScenePath('old_run', 0, 'png'))).toBe(false);
    expect(store.getScenePath('old_run', 2, 'mp4')).toBe(
      path.join(dir, 'runs', 'old_run', 'scenes', 'scene-2.mp4'),
    );
    expect(store.getOutputVideoPath('old_run', 3)).toBe(
      path.join(dir, 'runs', 'old_run', 'output-v3.mp4'),
    );

    const removed = await store.cleanupExpiredRuns([...expired, 'nonexistent_run']);
    expect(removed).toBe(1);
    expect(fs.existsSync(store.getRunDir('old_run'))).toBe(false);
    expect(repo.getRun('old_run')).not.toBeNull();
  });

  it('supports atomic transitionRunStatus, deleteSetting, and persisted rejected topics', () => {
    const db = openDatabase(':memory:');
    const repo = new CasuloRepository(db);

    repo.createRun({
      id: 'run_tx',
      slotKey: '2026-12-23#1',
      status: 'AWAITING_APPROVAL',
      category: 'ciencia',
      topic: 'Tema rejeitado no restart',
    });

    // Wrong source status returns null and leaves row untouched
    expect(repo.transitionRunStatus('run_tx', ['FAILED'], 'DISCARDED')).toBeNull();
    expect(repo.transitionRunStatus('run_tx', [], 'DISCARDED')).toBeNull();
    expect(repo.transitionRunStatus('missing', ['AWAITING_APPROVAL'], 'APPROVED')).toBeNull();
    expect(repo.getRun('run_tx')?.status).toBe('AWAITING_APPROVAL');

    // Matching source status transitions atomically and applies extraPatch
    const approved = repo.transitionRunStatus('run_tx', ['AWAITING_APPROVAL'], 'APPROVED', {
      lastError: null,
      overridesJson: { animateAi: false },
    });
    expect(approved?.status).toBe('APPROVED');
    expect(approved?.overridesJson).toEqual({ animateAi: false });

    // Second transition from AWAITING_APPROVAL loses the race
    expect(repo.transitionRunStatus('run_tx', ['AWAITING_APPROVAL'], 'REVISING')).toBeNull();
    expect(repo.getRun('run_tx')?.status).toBe('APPROVED');

    // Rejected topics persist even when runs.topic is overwritten
    repo.recordRejectedTopic('Tema rejeitado no restart');
    repo.recordRejectedTopic('   ');
    repo.recordRejectedTopic('Tema rejeitado no restart');
    repo.updateRun('run_tx', { topic: 'Novo tema substituto' });
    const usedTopics = repo.listUsedTopics(10);
    expect(usedTopics).toContain('Tema rejeitado no restart');
    expect(usedTopics).toContain('Novo tema substituto');
    expect(usedTopics.filter((t) => t === 'Tema rejeitado no restart')).toHaveLength(1);

    // deleteSetting removes the key completely
    repo.setSetting('temp_key', 'value');
    expect(repo.getSetting('temp_key')).toBe('value');
    repo.deleteSetting('temp_key');
    expect(repo.getSetting('temp_key')).toBeNull();
  });

  it('rejects path traversal in ArtifactStore getRunDir, json helpers, and resolvePathInsideDataDir', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'casulo-store-sec-'));
    tmpDirs.push(dir);
    const store = new ArtifactStore(dir);

    for (const badId of ['', '.', '..', '../escape', 'a/b', 'a\\b', 'bad\0id']) {
      expect(() => store.getRunDir(badId)).toThrow();
    }

    const insidePath = path.join(dir, 'runs', 'ok_run', 'research.json');
    expect(store.resolvePathInsideDataDir(insidePath)).toBe(path.resolve(insidePath));

    for (const badPath of [
      '',
      dir,
      path.join(dir, '..', 'outside.json'),
      `${dir}-sibling/secret.json`,
      '/etc/passwd',
      'runs/ok_run/\0secret.json',
    ]) {
      expect(() => store.resolvePathInsideDataDir(badPath)).toThrow();
    }

    await expect(store.writeJson('ok_run', '../../escape.json', { bad: true })).rejects.toThrow();
    await expect(store.readJson('ok_run', '../../escape.json')).rejects.toThrow();
  });

  it('enqueues, lists, peeks, pops FIFO, removes, and clears queued topics', () => {
    const db = openDatabase(':memory:');
    const repo = new CasuloRepository(db);

    expect(repo.countQueuedTopics()).toBe(0);
    expect(repo.peekNextQueuedTopic()).toBeNull();
    expect(repo.popNextQueuedTopic()).toBeNull();
    expect(() => repo.enqueueTopic({ topic: '   ' })).toThrow(/empty/i);

    const first = repo.enqueueTopic({ topic: 'Como foram construídas as pirâmides do Egito?' });
    const second = repo.enqueueTopic({
      category: 'tecnologia',
      topic: 'Como funcionam os cabos submarinos de internet?',
    });
    const third = repo.enqueueTopic({
      category: 'financas',
      topic: 'Como o Banco Central cria dinheiro?',
    });

    expect(repo.countQueuedTopics()).toBe(3);
    expect(repo.listQueuedTopics().map((t) => t.id)).toEqual([first.id, second.id, third.id]);
    expect(repo.peekNextQueuedTopic()?.topic).toBe('Como foram construídas as pirâmides do Egito?');

    expect(repo.removeQueuedTopic(second.id)).toBe(true);
    expect(repo.removeQueuedTopic(9999)).toBe(false);
    expect(repo.countQueuedTopics()).toBe(2);

    const popped1 = repo.popNextQueuedTopic();
    expect(popped1?.id).toBe(first.id);
    expect(popped1?.category).toBeNull();
    expect(repo.countQueuedTopics()).toBe(1);

    expect(repo.clearQueuedTopics()).toBe(1);
    expect(repo.countQueuedTopics()).toBe(0);
    expect(repo.popNextQueuedTopic()).toBeNull();
  });
});
