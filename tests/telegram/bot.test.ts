import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../src/config.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { openDatabase } from '../../src/db/schema.js';
import { createHttpServer } from '../../src/index.js';
import { ArtifactStore } from '../../src/storage/artifacts.js';
import { createTelegramBot } from '../../src/telegram/bot.js';
import type { RunRecord } from '../../src/types.js';

const OWNER_CHAT_ID = 123456789;
const NON_OWNER_CHAT_ID = 999999;
const WEBHOOK_SECRET = 'casulo-webhook-secret-token';

function createConfig(dataDir: string, overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    geminiApiKey: 'test-gemini',
    groqApiKey: 'test-groq',
    falApiKey: undefined,
    falVideoModel: 'minimax/h3-max-turbo/image-to-video',
    falVideoResolution: '768P',
    falVideoDurationSec: 3.5,
    telegramBotToken: '123456:TEST_BOT_TOKEN',
    telegramOwnerChatId: String(OWNER_CHAT_ID),
    telegramMode: 'webhook',
    telegramWebhookUrl: 'https://example.com/telegram/webhook',
    telegramWebhookSecret: WEBHOOK_SECRET,
    youtubeClientId: undefined,
    youtubeClientSecret: undefined,
    youtubeRefreshToken: undefined,
    cronSchedules: ['0 9 * * *', '0 14 * * *', '0 19 * * *'],
    timezone: 'America/Sao_Paulo',
    dataDir,
    musicDir: path.join(dataDir, 'music'),
    port: 3000,
    mcpHttpEnabled: false,
    mcpHttpToken: undefined,
    retentionDays: 7,
    maxPendingApprovals: 6,
    maxAutoReplacementsPerSlot: 2,
    defaultImageModel: 'gemini-2.5-flash-image',
    defaultLlmModel: 'gemini-2.5-flash',
    defaultTtsModel: 'gemini-2.5-flash-preview-tts',
    defaultTtsVoice: 'Kore',
    ttsTempo: 1.06,
    hybridAiVideoEnabled: true,
    maxHybridAiScenes: 1,
    enable25dParallax: true,
    deferAiVideoToApproval: true,
    ...overrides,
  };
}

interface ApiCall {
  method: string;
  payload: Record<string, unknown>;
}

function createMockBot(token: string): { bot: Bot; apiCalls: ApiCall[] } {
  const bot = new Bot(token, {
    botInfo: {
      id: 123456,
      is_bot: true,
      first_name: 'CasuloTestBot',
      username: 'casulo_test_bot',
      can_join_groups: false,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false,
    },
  });

  const apiCalls: ApiCall[] = [];
  let nextMessageId = 500;

  bot.api.config.use(async (_prev, method, payload) => {
    const record = (payload ?? {}) as Record<string, unknown>;
    apiCalls.push({ method, payload: record });

    if (method === 'sendVideo') {
      const message_id = nextMessageId++;
      return {
        ok: true,
        result: {
          message_id,
          date: Math.floor(Date.now() / 1000),
          chat: { id: OWNER_CHAT_ID, type: 'private' },
          video: {
            file_id: 'fake-file-id',
            file_unique_id: 'fake-unique-id',
            width: 1080,
            height: 1920,
            duration: 42,
          },
        },
      } as never;
    }

    if (method === 'sendMessage') {
      const message_id = nextMessageId++;
      return {
        ok: true,
        result: {
          message_id,
          date: Math.floor(Date.now() / 1000),
          chat: { id: OWNER_CHAT_ID, type: 'private' },
          text: String(record.text ?? ''),
        },
      } as never;
    }

    return { ok: true, result: true } as never;
  });

  return { bot, apiCalls };
}

function textUpdate(
  updateId: number,
  chatId: number,
  text: string,
  replyToMessageId?: number,
): Update {
  const commandMatch = text.startsWith('/') ? text.split(' ')[0] : null;
  return {
    update_id: updateId,
    message: {
      message_id: 1000 + updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: 'private', first_name: 'Tester' },
      from: { id: chatId, is_bot: false, first_name: 'Tester' },
      text,
      ...(commandMatch
        ? {
            entities: [{ type: 'bot_command', offset: 0, length: commandMatch.length }],
          }
        : {}),
      ...(replyToMessageId !== undefined
        ? {
            reply_to_message: {
              message_id: replyToMessageId,
              date: Math.floor(Date.now() / 1000),
              chat: { id: chatId, type: 'private', first_name: 'CasuloTestBot' },
              text: 'mensagem anterior',
            },
          }
        : {}),
    },
  };
}

function callbackUpdate(updateId: number, chatId: number, data: string): Update {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb_${updateId}`,
      from: { id: chatId, is_bot: false, first_name: 'Tester' },
      chat_instance: 'instance-1',
      data,
      message: {
        message_id: 2000 + updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: chatId, type: 'private', first_name: 'CasuloTestBot' },
        text: 'Resumo do vídeo',
      },
    },
  };
}

async function setupHarness(configOverrides: Partial<AppConfig> = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'casulo-telegram-test-'));
  const db = openDatabase(':memory:');
  const repo = new CasuloRepository(db);
  const store = new ArtifactStore(tmpDir);
  const config = createConfig(tmpDir, configOverrides);
  const { bot, apiCalls } = createMockBot(config.telegramBotToken);

  let paused = false;
  const scheduler = {
    pause: vi.fn(() => {
      paused = true;
    }),
    resume: vi.fn(() => {
      paused = false;
    }),
    isPaused: vi.fn(() => paused),
  };

  const orchestrator = {
    startManualRun: vi.fn<(category?: RunRecord['category'], customTopic?: string) => Promise<RunRecord>>(),
    approveAndPublishRun: vi.fn<(runId: string) => Promise<RunRecord>>(),
    animateHookAndResubmit: vi.fn<(runId: string) => Promise<RunRecord>>(),
    reviseRun: vi.fn<(runId: string, feedbackText: string) => Promise<RunRecord>>(),
    discardRun: vi.fn(),
    retryFailedRun: vi.fn<(runId: string) => Promise<RunRecord>>(),
  };

  const controller = createTelegramBot({
    config,
    repo,
    store,
    orchestrator,
    scheduler,
    bot,
  });

  return {
    tmpDir,
    db,
    repo,
    store,
    config,
    bot,
    apiCalls,
    scheduler,
    orchestrator,
    controller,
  };
}

describe('Telegram bot, webhook security, and HTTP entrypoint', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('silently ignores messages and inline callbacks from non-owner chat IDs', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    await h.controller.bot.handleUpdate(textUpdate(1, NON_OWNER_CHAT_ID, '/gerar ciencia'));
    await h.controller.bot.handleUpdate(callbackUpdate(2, NON_OWNER_CHAT_ID, 'approve:run_A'));

    expect(h.orchestrator.startManualRun).not.toHaveBeenCalled();
    expect(h.orchestrator.approveAndPublishRun).not.toHaveBeenCalled();
    expect(h.apiCalls).toHaveLength(0);
  });

  it('validates X-Telegram-Bot-Api-Secret-Token on POST /telegram/webhook and serves GET /health', async () => {
    const h = await setupHarness();
    const server: http.Server = createHttpServer({
      webhookHandler: h.controller.webhookMiddleware(),
      getHealth: () => ({ mode: h.config.telegramMode }),
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP port');
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as { status: string; mode: string };
    expect(healthBody.status).toBe('ok');
    expect(healthBody.mode).toBe('webhook');

    const payload = JSON.stringify(textUpdate(10, OWNER_CHAT_ID, '/pausar'));

    // Missing secret token -> 401
    const missingRes = await fetch(`${baseUrl}/telegram/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    expect(missingRes.status).toBe(401);

    // Wrong secret token (same length) -> 401
    const wrongSameLen = 'X'.repeat(WEBHOOK_SECRET.length);
    const wrongRes = await fetch(`${baseUrl}/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': wrongSameLen,
      },
      body: payload,
    });
    expect(wrongRes.status).toBe(401);

    // Wrong secret token (different length) -> 401
    const shortRes = await fetch(`${baseUrl}/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': 'short',
      },
      body: payload,
    });
    expect(shortRes.status).toBe(401);

    expect(h.scheduler.pause).not.toHaveBeenCalled();

    // Valid secret token -> 200 and dispatches update
    const okRes = await fetch(`${baseUrl}/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET,
      },
      body: payload,
    });
    expect(okRes.status).toBe(200);
    expect(h.scheduler.pause).toHaveBeenCalledTimes(1);

    // Non-POST on webhook -> 405
    const getRes = await fetch(`${baseUrl}/telegram/webhook`, { method: 'GET' });
    expect(getRes.status).toBe(405);
  });

  it('routes inline buttons and direct replies across multiple pending runs (summary and video bubbles)', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    const runA = h.repo.createRun({
      id: 'run_A',
      slotKey: '2026-12-23#1',
      status: 'AWAITING_APPROVAL',
      category: 'ciencia',
      topic: 'E se a gravidade caísse pela metade?',
      hookFormula: 'E se...',
      telegramMessageId: 101,
      telegramVideoMessageId: 201,
    });
    const runB = h.repo.createRun({
      id: 'run_B',
      slotKey: '2026-12-23#2',
      status: 'AWAITING_APPROVAL',
      category: 'financas',
      topic: 'E se o dinheiro físico acabasse amanhã?',
      hookFormula: 'O que aconteceria se...',
      telegramMessageId: 102,
      telegramVideoMessageId: 202,
    });

    h.orchestrator.approveAndPublishRun.mockImplementation(async (runId) => {
      const updated = h.repo.updateRun(runId, { status: 'PUBLISHED' });
      h.repo.recordPublished({
        runId,
        category: updated.category,
        topic: updated.topic ?? '',
        hookFormula: updated.hookFormula ?? '',
        youtubeVideoId: 'vidA',
        youtubeUrl: 'https://youtube.com/shorts/vidA',
        title: 'Título A',
        publishedAt: new Date().toISOString(),
      });
      return updated;
    });

    h.orchestrator.reviseRun.mockImplementation(async (runId) =>
      h.repo.updateRun(runId, { status: 'AWAITING_APPROVAL', version: 2 }),
    );

    // Click approve:run_A -> only run_A is approved, reply has YouTube Shorts URL
    await h.controller.bot.handleUpdate(callbackUpdate(20, OWNER_CHAT_ID, `approve:${runA.id}`));
    expect(h.orchestrator.approveAndPublishRun).toHaveBeenCalledTimes(1);
    expect(h.orchestrator.approveAndPublishRun).toHaveBeenCalledWith('run_A');
    const approveReply = h.apiCalls
      .filter((c) => c.method === 'sendMessage')
      .map((c) => String(c.payload.text))
      .join('\n');
    expect(approveReply).toContain('https://youtube.com/shorts/vidA');

    // Direct reply to summary message 102 -> revises run_B
    await h.controller.bot.handleUpdate(textUpdate(21, OWNER_CHAT_ID, 'troca a trilha', 102));
    expect(h.orchestrator.reviseRun).toHaveBeenCalledWith('run_B', 'troca a trilha');

    // Direct reply to video message 201 -> revises run_A
    await h.controller.bot.handleUpdate(
      textUpdate(22, OWNER_CHAT_ID, 'deixa a cena 2 mais escura', 201),
    );
    expect(h.orchestrator.reviseRun).toHaveBeenCalledWith('run_A', 'deixa a cena 2 mais escura');

    // Click revise:run_B then send plain message -> routes to run_B
    await h.controller.bot.handleUpdate(callbackUpdate(23, OWNER_CHAT_ID, `revise:${runB.id}`));
    await h.controller.bot.handleUpdate(
      textUpdate(24, OWNER_CHAT_ID, 'faz a narração mais dinâmica'),
    );
    expect(h.orchestrator.reviseRun).toHaveBeenCalledWith(
      'run_B',
      'faz a narração mais dinâmica',
    );
  });

  it('clears pendingRevisionRunId when approving or discarding that run', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    const run = h.repo.createRun({
      id: 'run_clear',
      slotKey: '2026-12-23#1',
      status: 'AWAITING_APPROVAL',
      category: 'ciencia',
    });
    h.orchestrator.approveAndPublishRun.mockResolvedValue({ ...run, status: 'PUBLISHED' });
    h.orchestrator.discardRun.mockResolvedValue({
      discarded: { ...run, status: 'DISCARDED' },
      replacement: null,
      capReached: true,
    });

    await h.controller.bot.handleUpdate(callbackUpdate(60, OWNER_CHAT_ID, 'revise:run_clear'));
    await h.controller.bot.handleUpdate(callbackUpdate(61, OWNER_CHAT_ID, 'approve:run_clear'));
    await h.controller.bot.handleUpdate(textUpdate(62, OWNER_CHAT_ID, 'texto solto'));
    expect(h.orchestrator.reviseRun).not.toHaveBeenCalled();

    await h.controller.bot.handleUpdate(callbackUpdate(63, OWNER_CHAT_ID, 'revise:run_clear'));
    await h.controller.bot.handleUpdate(callbackUpdate(64, OWNER_CHAT_ID, 'discard:run_clear'));
    await h.controller.bot.handleUpdate(textUpdate(65, OWNER_CHAT_ID, 'outro texto solto'));
    expect(h.orchestrator.reviseRun).not.toHaveBeenCalled();
  });

  it('replies with YouTube Studio 1-tap link when status is UPLOADED_PRIVATE', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    h.repo.createRun({
      id: 'run_priv',
      slotKey: '2026-12-23#3',
      status: 'AWAITING_APPROVAL',
      category: 'historia',
      topic: 'E se Alexandria nunca tivesse pegado fogo?',
      telegramMessageId: 301,
    });

    h.orchestrator.approveAndPublishRun.mockImplementation(async (runId) => {
      const updated = h.repo.updateRun(runId, { status: 'UPLOADED_PRIVATE' });
      h.repo.recordPublished({
        runId,
        category: updated.category,
        topic: updated.topic ?? '',
        hookFormula: '',
        youtubeVideoId: 'privVid99',
        youtubeUrl: 'https://youtube.com/shorts/privVid99',
        title: 'Alexandria',
        publishedAt: new Date().toISOString(),
      });
      return updated;
    });

    await h.controller.bot.handleUpdate(callbackUpdate(30, OWNER_CHAT_ID, 'approve:run_priv'));
    const messages = h.apiCalls
      .filter((c) => c.method === 'sendMessage')
      .map((c) => String(c.payload.text))
      .join('\n');
    expect(messages).toContain('UPLOADED_PRIVATE');
    expect(messages).toContain('https://studio.youtube.com/video/privVid99/edit');
  });

  it('handles discard (replacement vs cap reached) and retry buttons on failure notifications', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    const run1 = h.repo.createRun({
      id: 'run_disc_1',
      slotKey: '2026-12-23#1',
      status: 'AWAITING_APPROVAL',
      category: 'tecnologia',
    });
    const run2 = h.repo.createRun({
      id: 'run_disc_2',
      slotKey: '2026-12-23#1',
      replacementCount: 2,
      status: 'AWAITING_APPROVAL',
      category: 'tecnologia',
    });
    const runFail = h.repo.createRun({
      id: 'run_fail',
      slotKey: '2026-12-23#2',
      status: 'FAILED',
      category: 'ciencia',
      lastError: 'Timeout FFmpeg',
    });

    h.orchestrator.discardRun
      .mockResolvedValueOnce({
        discarded: { ...run1, status: 'DISCARDED' },
        replacement: { ...run1, id: 'run_rep_1', replacementCount: 1, status: 'AWAITING_APPROVAL' },
        capReached: false,
      })
      .mockResolvedValueOnce({
        discarded: { ...run2, status: 'DISCARDED' },
        replacement: null,
        capReached: true,
      });

    await h.controller.bot.handleUpdate(callbackUpdate(40, OWNER_CHAT_ID, 'discard:run_disc_1'));
    await h.controller.bot.handleUpdate(callbackUpdate(41, OWNER_CHAT_ID, 'discard:run_disc_2'));

    const discardTexts = h.apiCalls
      .filter((c) => c.method === 'sendMessage')
      .map((c) => String(c.payload.text));
    expect(discardTexts[0]).toContain('run_rep_1');
    expect(discardTexts[1]).toMatch(/limite/i);

    await h.controller.notifyRunFailed('run_fail', 'Timeout FFmpeg');
    const failCall = h.apiCalls[h.apiCalls.length - 1];
    expect(failCall.method).toBe('sendMessage');
    expect(String(failCall.payload.text)).toContain('run_fail');
    const markup = failCall.payload.reply_markup as {
      inline_keyboard: Array<Array<{ callback_data: string }>>;
    };
    expect(markup.inline_keyboard.flat().some((b) => b.callback_data === 'retry:run_fail')).toBe(
      true,
    );

    h.orchestrator.retryFailedRun.mockResolvedValueOnce({
      ...runFail,
      status: 'AWAITING_APPROVAL',
    });
    await h.controller.bot.handleUpdate(callbackUpdate(42, OWNER_CHAT_ID, 'retry:run_fail'));
    expect(h.orchestrator.retryFailedRun).toHaveBeenCalledWith('run_fail');
  });

  it('sends video preview and full pt-BR summary with inline approval keyboard', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    const runId = 'run_prev';
    h.repo.createRun({
      id: runId,
      slotKey: '2026-12-23#1',
      status: 'PRODUCING',
      category: 'ciencia',
      topic: 'E se a Lua desaparecesse?',
      hookFormula: 'E se...',
      version: 1,
      estimatedCostUsd: 0.254,
    });
    h.repo.setSetting(`run:${runId}:music_track`, 'suspense-01');

    await h.store.ensureRunDir(runId);
    await fs.writeFile(h.store.getOutputVideoPath(runId, 1), Buffer.from('fake-mp4-bytes'));
    await h.store.writeJson(runId, 'script.json', {
      narrationText: 'Sem a Lua, as marés colapsariam em horas.',
      estimatedSeconds: 45,
      musicMood: 'suspense',
      scenes: [
        { index: 1, durationSec: 10, visualPrompt: 'Oceano à noite', cameraMotion: 'zoom_in' },
      ],
    });
    await h.store.writeJson(runId, 'research.json', {
      topic: 'E se a Lua desaparecesse?',
      summary: 'Impacto nas marés e inclinação axial.',
      facts: [
        {
          claim: 'A Lua estabiliza a inclinação da Terra.',
          sourceTitle: 'NASA Science',
          sourceUrl: 'https://science.nasa.gov/moon/',
        },
        {
          claim: 'URL não-HTTP deve virar texto puro.',
          sourceTitle: 'Fonte suspeita',
          sourceUrl: 'javascript:alert(1)',
        },
      ],
    });
    await h.store.writeJson(runId, 'captions.json', {
      audioPath: 'narration.wav',
      durationSec: 42.3,
      words: [],
    });

    const result = await h.controller.sendApprovalPreview(runId);
    expect(result.telegramVideoMessageId).toBeGreaterThan(0);
    expect(result.telegramMessageId).toBeGreaterThan(0);
    expect(result.telegramMessageId).not.toBe(result.telegramVideoMessageId);

    const videoCall = h.apiCalls.find((c) => c.method === 'sendVideo');
    const summaryCall = h.apiCalls.find((c) => c.method === 'sendMessage');
    expect(videoCall).toBeDefined();
    expect(String(videoCall!.payload.caption)).toContain('#run_prev');
    expect(String(videoCall!.payload.caption)).toContain('ciencia');
    expect(String(videoCall!.payload.caption)).toContain('E se a Lua desaparecesse?');

    const text = String(summaryCall!.payload.text);
    expect(text).toContain('run_prev');
    expect(text).toContain('ciencia');
    expect(text).toContain('E se...');
    expect(text).toContain('Sem a Lua, as marés colapsariam em horas.');
    expect(text).toContain('42.3s');
    expect(text).toContain('<a href="https://science.nasa.gov/moon/">NASA Science</a>');
    expect(text).toContain('Fonte suspeita (javascript:alert(1))');
    expect(text).not.toContain('<a href="javascript:alert(1)"');
    expect(text).toContain('suspense-01');
    expect(text).toContain('gemini-2.5-flash');
    expect(text).toContain('0.254');

    const keyboard = (
      summaryCall!.payload.reply_markup as {
        inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
      }
    ).inline_keyboard.flat();
    expect(keyboard.map((b) => b.callback_data)).toEqual([
      'approve:run_prev',
      'revise:run_prev',
      'discard:run_prev',
    ]);
  });

  it('handles /gerar, /pausar, /retomar, /status, and /config commands', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    h.repo.createRun({
      id: 'p1',
      slotKey: 's1',
      status: 'AWAITING_APPROVAL',
      category: 'ciencia',
    });
    h.repo.createRun({
      id: 'p2',
      slotKey: 's2',
      status: 'AWAITING_APPROVAL',
      category: 'financas',
    });
    h.repo.createRun({
      id: 'pub1',
      slotKey: 's3',
      status: 'PUBLISHED',
      category: 'historia',
    });
    h.repo.createRun({
      id: 'f1',
      slotKey: 's4',
      status: 'FAILED',
      category: 'tecnologia',
    });

    h.orchestrator.startManualRun.mockResolvedValue({
      id: 'run_manual_1',
      slotKey: 'manual:1',
      replacementCount: 0,
      status: 'AWAITING_APPROVAL',
      category: 'ciencia',
      version: 1,
      estimatedCostUsd: 0.1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await h.controller.bot.handleUpdate(textUpdate(50, OWNER_CHAT_ID, '/gerar ciencia'));
    expect(h.orchestrator.startManualRun).toHaveBeenCalledWith('ciencia', undefined);

    await h.controller.bot.handleUpdate(
      textUpdate(51, OWNER_CHAT_ID, '/gerar E se a Lua desaparecesse de repente?'),
    );
    expect(h.orchestrator.startManualRun).toHaveBeenLastCalledWith(
      undefined,
      'E se a Lua desaparecesse de repente?',
    );

    await h.controller.bot.handleUpdate(
      textUpdate(510, OWNER_CHAT_ID, '/gerar história: E se Roma nunca tivesse caído?'),
    );
    expect(h.orchestrator.startManualRun).toHaveBeenLastCalledWith(
      'historia',
      'E se Roma nunca tivesse caído?',
    );
    expect(h.orchestrator.startManualRun).toHaveBeenCalledTimes(3);

    await h.controller.bot.handleUpdate(textUpdate(52, OWNER_CHAT_ID, '/pausar'));
    expect(h.scheduler.pause).toHaveBeenCalledTimes(1);

    await h.controller.bot.handleUpdate(textUpdate(53, OWNER_CHAT_ID, '/status'));
    const statusPaused = String(h.apiCalls[h.apiCalls.length - 1].payload.text);
    expect(statusPaused).toMatch(/pausado/i);
    expect(statusPaused).toContain('2');
    expect(statusPaused).toContain('1');

    await h.controller.bot.handleUpdate(textUpdate(54, OWNER_CHAT_ID, '/retomar'));
    expect(h.scheduler.resume).toHaveBeenCalledTimes(1);

    await h.controller.bot.handleUpdate(textUpdate(55, OWNER_CHAT_ID, '/config'));
    const configText = String(h.apiCalls[h.apiCalls.length - 1].payload.text);
    expect(configText).toContain('gemini-2.5-flash');
    expect(configText).toContain('America/Sao_Paulo');
    expect(configText).toContain('0 9 * * *');
    expect(configText).toContain('USD/BRL');

    await h.controller.bot.handleUpdate(textUpdate(56, OWNER_CHAT_ID, '/custos'));
    const custosText = String(h.apiCalls[h.apiCalls.length - 1].payload.text);
    expect(custosText).toContain('Resumo de custos');
    expect(custosText).toContain('R$');
    expect(custosText).toContain('USD/BRL');

    for (const [idx, cmd] of ['/comandos', '/ajuda', '/help'].entries()) {
      await h.controller.bot.handleUpdate(textUpdate(57 + idx, OWNER_CHAT_ID, cmd));
      const helpText = String(h.apiCalls[h.apiCalls.length - 1].payload.text);
      expect(helpText).toContain('/comandos');
      expect(helpText).toContain('/gerar');
      expect(helpText).toContain('/fila');
      expect(helpText).toContain('/estrategia');
      expect(helpText).toContain('/status');
      expect(helpText).toContain('/views');
      expect(helpText).toContain('/custos');
      expect(helpText).toContain('/config');
      expect(helpText).toContain('/pausar');
      expect(helpText).toContain('/retomar');
    }

    // /views when empty
    await h.controller.bot.handleUpdate(textUpdate(60, OWNER_CHAT_ID, '/views'));
    const emptyViewsText = String(h.apiCalls[h.apiCalls.length - 1].payload.text);
    expect(emptyViewsText).toContain('Nenhum vídeo publicado');

    // Populate published videos with different view counts and verify descending order
    h.repo.createRun({ id: 'r_low', slotKey: 'sv1', status: 'PUBLISHED', category: 'ciencia' });
    h.repo.createRun({ id: 'r_top', slotKey: 'sv2', status: 'PUBLISHED', category: 'historia' });
    h.repo.createRun({ id: 'r_nosync', slotKey: 'sv3', status: 'PUBLISHED', category: 'financas' });
    h.repo.recordPublished({
      runId: 'r_low',
      category: 'ciencia',
      topic: 'T1',
      hookFormula: 'E se...',
      youtubeVideoId: 'vid_low',
      youtubeUrl: 'https://youtube.com/shorts/vid_low',
      title: 'Video Menor',
      publishedAt: '2026-12-24T10:00:00.000Z',
    });
    h.repo.recordPublished({
      runId: 'r_top',
      category: 'historia',
      topic: 'T2',
      hookFormula: 'E se...',
      youtubeVideoId: 'vid_top',
      youtubeUrl: 'https://youtube.com/shorts/vid_top',
      title: 'Video Campeao',
      publishedAt: '2026-12-24T11:00:00.000Z',
    });
    h.repo.recordPublished({
      runId: 'r_nosync',
      category: 'financas',
      topic: 'T3',
      hookFormula: 'E se...',
      youtubeVideoId: 'vid_nosync',
      youtubeUrl: 'https://youtube.com/shorts/vid_nosync',
      title: 'Video Sem Sync',
      publishedAt: '2026-12-24T12:00:00.000Z',
    });
    h.repo.upsertYouTubeVideoStats([
      {
        youtubeVideoId: 'vid_low',
        runId: 'r_low',
        viewCount: 320,
        likeCount: 12,
        commentCount: 1,
        syncedAt: '2026-12-24T18:00:00.000Z',
      },
      {
        youtubeVideoId: 'vid_top',
        runId: 'r_top',
        viewCount: 1450,
        likeCount: 40,
        commentCount: 5,
        syncedAt: '2026-12-24T18:00:00.000Z',
      },
    ]);

    await h.controller.bot.handleUpdate(textUpdate(61, OWNER_CHAT_ID, '/views'));
    const viewsText = String(h.apiCalls[h.apiCalls.length - 1].payload.text);
    expect(viewsText).toContain('Ranking de Views');
    const idxTop = viewsText.indexOf('Video Campeao');
    const idxLow = viewsText.indexOf('Video Menor');
    const idxNoSync = viewsText.indexOf('Video Sem Sync');
    expect(idxTop).toBeGreaterThan(-1);
    expect(idxLow).toBeGreaterThan(idxTop);
    expect(idxNoSync).toBeGreaterThan(idxLow);
    expect(viewsText).toContain('sem sync');
  });

  it('does not send duplicate error replies when orchestrator already notified the owner', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    const alreadyNotifiedErr = Object.assign(new Error('Falha já notificada'), {
      ownerNotified: true,
    });
    h.orchestrator.retryFailedRun.mockRejectedValueOnce(alreadyNotifiedErr);

    const beforeCount = h.apiCalls.filter((c) => c.method === 'sendMessage').length;
    await h.controller.bot.handleUpdate(callbackUpdate(70, OWNER_CHAT_ID, 'retry:run_dup'));
    const afterCount = h.apiCalls.filter((c) => c.method === 'sendMessage').length;
    expect(afterCount).toBe(beforeCount);
  });

  it('shows 2-stage approval buttons in Stage 1 (2.5D), invokes animateHookAndResubmit on click, and switches to Stage 2 buttons once animated', async () => {
    const h = await setupHarness({ falApiKey: 'fal-live-key' });
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    h.repo.createRun({
      id: 'run_2stage',
      slotKey: 's_2stage',
      status: 'AWAITING_APPROVAL',
      category: 'tecnologia',
      topic: 'E se o GPS parasse?',
      hookFormula: 'E se...',
      version: 1,
      estimatedCostUsd: 0.27,
    });
    await h.store.ensureRunDir('run_2stage');
    await fs.writeFile(h.store.getOutputVideoPath('run_2stage', 1), Buffer.from('mp4-v1'));
    await fs.writeFile(h.store.getScenePath('run_2stage', 1, 'png'), Buffer.from('png-1'));
    await fs.writeFile(h.store.getSceneForegroundPath('run_2stage', 1), Buffer.from('fg-1'));
    await h.store.writeJson('run_2stage', 'script.json', {
      narrationText: 'Teste dois estágios.',
      estimatedSeconds: 30,
      musicMood: 'science',
      scenes: [{ index: 1, durationSec: 4.5, visualPrompt: 'S1', cameraMotion: 'zoom_in' }],
    });

    // Stage 1 preview: should include "✨ Animar gancho IA" button and 2.5D parallax label
    await h.controller.sendApprovalPreview('run_2stage');
    const stage1Msg = h.apiCalls.filter((c) => c.method === 'sendMessage').at(-1);
    const stage1Text = String(stage1Msg?.payload.text ?? '');
    expect(stage1Text).toContain('Animação 2.5D');
    const stage1Buttons = (
      stage1Msg?.payload.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }
    ).inline_keyboard.flat();
    expect(stage1Buttons.some((b) => b.callback_data === 'animate_hook:run_2stage')).toBe(true);
    expect(stage1Buttons.some((b) => b.text.includes('Animar gancho IA'))).toBe(true);

    // Clicking animate_hook invokes orchestrator.animateHookAndResubmit
    h.orchestrator.animateHookAndResubmit.mockResolvedValueOnce({
      id: 'run_2stage',
      slotKey: 's_2stage',
      replacementCount: 0,
      status: 'AWAITING_APPROVAL',
      category: 'tecnologia',
      version: 2,
      estimatedCostUsd: 0.41,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await h.controller.bot.handleUpdate(callbackUpdate(80, OWNER_CHAT_ID, 'animate_hook:run_2stage'));
    expect(h.orchestrator.animateHookAndResubmit).toHaveBeenCalledWith('run_2stage');

    // Stage 2 preview (after scene-1.mp4 exists): should hide animate_hook button
    await fs.writeFile(h.store.getScenePath('run_2stage', 1, 'mp4'), Buffer.from('mp4-scene-1'));
    await fs.writeFile(h.store.getOutputVideoPath('run_2stage', 2), Buffer.from('mp4-v2'));
    h.repo.updateRun('run_2stage', { version: 2 });

    await h.controller.sendApprovalPreview('run_2stage');
    const stage2Msg = h.apiCalls.filter((c) => c.method === 'sendMessage').at(-1);
    const stage2Buttons = (
      stage2Msg?.payload.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }
    ).inline_keyboard.flat();
    expect(stage2Buttons.some((b) => b.callback_data === 'animate_hook:run_2stage')).toBe(false);
    expect(stage2Buttons.some((b) => b.callback_data === 'approve:run_2stage')).toBe(true);
  });

  it('manages scheduled topic queue via /fila (enqueue, list, remove, clear) and displays it in /status', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    // Empty /fila
    await h.controller.bot.handleUpdate(textUpdate(90, OWNER_CHAT_ID, '/fila'));
    expect(String(h.apiCalls.at(-1)?.payload.text)).toContain('fila de temas está vazia');

    // Category-only /fila should warn
    await h.controller.bot.handleUpdate(textUpdate(91, OWNER_CHAT_ID, '/fila historia'));
    expect(String(h.apiCalls.at(-1)?.payload.text)).toContain('Informe também o tema');
    expect(h.repo.countQueuedTopics()).toBe(0);

    // Enqueue without explicit category
    await h.controller.bot.handleUpdate(
      textUpdate(92, OWNER_CHAT_ID, '/fila Como foram construídas as pirâmides do Egito?'),
    );
    const added1 = String(h.apiCalls.at(-1)?.payload.text);
    expect(added1).toContain('posição 1');
    expect(added1).toContain('Categoria: automática');

    // Enqueue with explicit category
    await h.controller.bot.handleUpdate(
      textUpdate(93, OWNER_CHAT_ID, '/fila historia: Como os romanos faziam concreto?'),
    );
    const added2 = String(h.apiCalls.at(-1)?.payload.text);
    expect(added2).toContain('posição 2');
    expect(added2).toContain('Categoria: historia');

    // List queue
    await h.controller.bot.handleUpdate(textUpdate(94, OWNER_CHAT_ID, '/fila'));
    const listText = String(h.apiCalls.at(-1)?.payload.text);
    expect(listText).toContain('Fila de temas agendados (2)');
    expect(listText).toContain('pirâmides do Egito');
    expect(listText).toContain('[historia] Como os romanos faziam concreto?');

    // /status includes queue count and next topic
    await h.controller.bot.handleUpdate(textUpdate(95, OWNER_CHAT_ID, '/status'));
    const statusText = String(h.apiCalls.at(-1)?.payload.text);
    expect(statusText).toContain('Fila de temas agendados: 2');
    expect(statusText).toContain('pirâmides do Egito');

    // Remove first item by id
    const [first] = h.repo.listQueuedTopics();
    await h.controller.bot.handleUpdate(
      textUpdate(96, OWNER_CHAT_ID, `/fila remover ${first!.id}`),
    );
    expect(String(h.apiCalls.at(-1)?.payload.text)).toContain(`Tema #${first!.id} removido`);
    expect(h.repo.countQueuedTopics()).toBe(1);

    // Clear queue
    await h.controller.bot.handleUpdate(textUpdate(97, OWNER_CHAT_ID, '/fila limpar'));
    expect(String(h.apiCalls.at(-1)?.payload.text)).toContain('Fila limpa (1 tema removido)');
    expect(h.repo.countQueuedTopics()).toBe(0);
  });

  it('supports /gerar style & duration modifiers, /estrategia 10-video batch analytics, and cross-platform repost kit on publish', async () => {
    const h = await setupHarness();
    cleanups.push(async () => {
      h.db.close();
      await fs.rm(h.tmpDir, { recursive: true, force: true });
    });

    // /gerar with 8bit + 30s + category + customTopic
    h.orchestrator.startManualRun.mockResolvedValueOnce({
      id: 'run_8bit',
      slotKey: 'manual:1',
      replacementCount: 0,
      status: 'AWAITING_APPROVAL',
      category: 'tecnologia',
      version: 1,
      estimatedCostUsd: 0.03,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await h.controller.bot.handleUpdate(
      textUpdate(100, OWNER_CHAT_ID, '/gerar 8bit 30s tecnologia: Como cabos submarinos funcionam?'),
    );
    expect(h.orchestrator.startManualRun).toHaveBeenCalledWith(
      'tecnologia',
      'Como cabos submarinos funcionam?',
      { visualStyle: '8bit_code', targetDurationSec: 32 },
    );

    // Also parse minimal_25d ("minimal") and cutaway_3d ("3d") flags in /gerar
    h.orchestrator.startManualRun.mockResolvedValueOnce({
      id: 'run_min',
      slotKey: 'manual:2',
      replacementCount: 0,
      status: 'AWAITING_APPROVAL',
      category: 'historia',
      version: 1,
      estimatedCostUsd: 0.03,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await h.controller.bot.handleUpdate(
      textUpdate(1001, OWNER_CHAT_ID, '/gerar minimal historia: A história que parece dorama'),
    );
    expect(h.orchestrator.startManualRun).toHaveBeenCalledWith(
      'historia',
      'A história que parece dorama',
      { visualStyle: 'minimal_25d', targetDurationSec: undefined },
    );

    h.orchestrator.startManualRun.mockResolvedValueOnce({
      id: 'run_3d',
      slotKey: 'manual:3',
      replacementCount: 0,
      status: 'AWAITING_APPROVAL',
      category: 'ciencia',
      version: 1,
      estimatedCostUsd: 0.03,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await h.controller.bot.handleUpdate(
      textUpdate(1002, OWNER_CHAT_ID, '/gerar 3d animar Como a bomba de gasolina desarma?'),
    );
    expect(h.orchestrator.startManualRun).toHaveBeenCalledWith(
      undefined,
      'Como a bomba de gasolina desarma?',
      { visualStyle: 'cutaway_3d', targetDurationSec: undefined, animateAll: true },
    );

    // Populate runs across both styles + formats and test /estrategia
    h.repo.createRun({
      id: 'run_s1',
      slotKey: 'es1',
      status: 'PUBLISHED',
      category: 'tecnologia',
      hookFormula: 'Como funciona na prática...',
      overridesJson: { visualStyle: '8bit_code' },
    });
    h.repo.createRun({
      id: 'run_s2',
      slotKey: 'es2',
      status: 'PUBLISHED',
      category: 'historia',
      hookFormula: 'E se...',
      overridesJson: { visualStyle: '2d_cartoon' },
    });
    h.repo.recordPublished({
      runId: 'run_s1',
      category: 'tecnologia',
      topic: 'Cabos submarinos',
      hookFormula: 'Como funciona na prática...',
      youtubeVideoId: 'yt_s1',
      youtubeUrl: 'https://youtube.com/shorts/yt_s1',
      title: 'Como cabos submarinos funcionam #Shorts',
      publishedAt: '2026-12-28T10:00:00.000Z',
    });
    h.repo.recordPublished({
      runId: 'run_s2',
      category: 'historia',
      topic: 'E se Roma não caísse',
      hookFormula: 'E se...',
      youtubeVideoId: 'yt_s2',
      youtubeUrl: 'https://youtube.com/shorts/yt_s2',
      title: 'E se Roma não caísse #Shorts',
      publishedAt: '2026-12-28T11:00:00.000Z',
    });
    h.repo.upsertYouTubeVideoStats([
      {
        youtubeVideoId: 'yt_s1',
        runId: 'run_s1',
        viewCount: 2400,
        likeCount: 80,
        commentCount: 10,
        syncedAt: '2026-12-28T12:00:00.000Z',
      },
      {
        youtubeVideoId: 'yt_s2',
        runId: 'run_s2',
        viewCount: 900,
        likeCount: 25,
        commentCount: 2,
        syncedAt: '2026-12-28T12:00:00.000Z',
      },
    ]);

    await h.controller.bot.handleUpdate(textUpdate(101, OWNER_CHAT_ID, '/estrategia'));
    const strategyText = String(h.apiCalls.at(-1)?.payload.text);
    expect(strategyText).toContain('Lote #1: 2/10 vídeos');
    expect(strategyText).toContain('Pixel Art 8-bit/16-bit');
    expect(strategyText).toContain('2D Cartoon');
    expect(strategyText).toContain('Como / Por que');
    expect(strategyText).toContain('E se...');
    expect(strategyText).toContain('TikTok');

    // Approving a run includes cross-platform repost kit
    h.orchestrator.approveAndPublishRun.mockResolvedValueOnce({
      id: 'run_s1',
      slotKey: 'es1',
      replacementCount: 0,
      status: 'PUBLISHED',
      category: 'tecnologia',
      topic: 'Cabos submarinos',
      version: 1,
      estimatedCostUsd: 0.03,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await h.controller.bot.handleUpdate(callbackUpdate(102, OWNER_CHAT_ID, 'approve:run_s1'));
    const publishMsg = String(h.apiCalls.at(-1)?.payload.text);
    expect(publishMsg).toContain('Kit pronto para repost (TikTok / Instagram Reels / Facebook)');
    expect(publishMsg).toContain('#tiktok');
  });
});
