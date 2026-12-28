import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Bot, InlineKeyboard, InputFile, webhookCallback } from 'grammy';
import type { AppConfig } from '../config.js';
import type { CasuloRepository } from '../db/repository.js';
import type { PipelineOrchestrator } from '../orchestrator/pipeline.js';
import type { PipelineScheduler } from '../orchestrator/scheduler.js';
import type { ArtifactStore } from '../storage/artifacts.js';
import {
  convertUsdToBrl,
  estimateCostUsd,
  estimateFalVideoCostUsd,
  formatBrl,
  formatUsdAndBrl,
  getActivePricingSnapshot,
  resolveFalBilledDurationSec,
} from '../utils/cost.js';
import { isHttpUrl } from '../utils/url.js';
import {
  CATEGORIES,
  VISUAL_STYLE_LABELS,
  type CaptionTrack,
  type Category,
  type ResearchDossier,
  type ScriptStoryboard,
  type VisualStyle,
} from '../types.js';

const TELEGRAM_MESSAGE_LIMIT = 4096;
const TELEGRAM_CAPTION_LIMIT = 1024;
const CATEGORY_SET = new Set<string>(CATEGORIES);

export interface TelegramBotDeps {
  config: AppConfig;
  repo: CasuloRepository;
  store: ArtifactStore;
  orchestrator: Pick<
    PipelineOrchestrator,
    'startManualRun' | 'approveAndPublishRun' | 'reviseRun' | 'discardRun' | 'retryFailedRun'
  > &
    Partial<Pick<PipelineOrchestrator, 'animateHookAndResubmit' | 'animateAllScenesAndResubmit'>>;
  scheduler: Pick<PipelineScheduler, 'pause' | 'resume' | 'isPaused'>;
  syncYouTubeStats?: () => Promise<unknown>;
  bot?: Bot;
}

export interface ApprovalPreviewResult {
  telegramMessageId: number;
  telegramVideoMessageId: number;
}

export interface TelegramController {
  bot: Bot;
  sendApprovalPreview(runId: string): Promise<ApprovalPreviewResult>;
  notifyText(message: string): Promise<void>;
  notifyRunFailed(runId: string, errorMessage: string): Promise<void>;
  webhookMiddleware(): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB) && a.length === b.length;
}

export function verifyTelegramWebhookSecret(
  headerValue: string | string[] | undefined,
  expectedSecret: string | undefined,
): boolean {
  if (!expectedSecret) {
    return false;
  }
  if (typeof headerValue !== 'string' || headerValue.length === 0) {
    return false;
  }
  return timingSafeStringEqual(headerValue, expectedSecret);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function normalizeCategoryArg(raw: string): Category | null {
  const normalized = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!CATEGORY_SET.has(normalized)) {
    return null;
  }
  return normalized as Category;
}

function parseStyleToken(token: string): VisualStyle | null {
  const norm = token
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (norm === '8bit' || norm === '8-bit' || norm === '16bit' || norm === 'pixel' || norm === '8bit_code') {
    return '8bit_code';
  }
  if (norm === '2d' || norm === 'cartoon' || norm === '2d_cartoon') {
    return '2d_cartoon';
  }
  if (
    norm === 'minimal' ||
    norm === 'minimalista' ||
    norm === '25d' ||
    norm === '2.5d' ||
    norm === 'rall' ||
    norm === 'boneco' ||
    norm === 'minimal_25d'
  ) {
    return 'minimal_25d';
  }
  if (
    norm === '3d' ||
    norm === 'cutaway' ||
    norm === 'raiox' ||
    norm === 'raio-x' ||
    norm === 'engenho' ||
    norm === 'cutaway_3d'
  ) {
    return 'cutaway_3d';
  }
  return null;
}

function parseDurationToken(token: string): number | null {
  const norm = token.trim().toLowerCase();
  if (norm === '30s') return 32;
  if (norm === '60s') return 60;
  return null;
}

function parseAnimateToken(token: string): boolean {
  const norm = token.trim().toLowerCase();
  return norm === 'animar' || norm === 'animado' || norm === 'full' || norm === 'video';
}

function parseGerarArgs(raw: string): {
  category?: Category;
  customTopic?: string;
  visualStyle?: VisualStyle;
  targetDurationSec?: number;
  animateAll?: boolean;
} {
  let remaining = raw.trim();
  if (!remaining) {
    return {};
  }

  let category: Category | undefined;
  let visualStyle: VisualStyle | undefined;
  let targetDurationSec: number | undefined;
  let animateAll = false;

  // Peel up to 4 leading modifier tokens (category, visual style, duration, animar) in any order
  for (let i = 0; i < 4 && remaining; i += 1) {
    const match = /^([^\s:–—-]+)(?:[\s:–—-]+([\s\S]+))?$/.exec(remaining);
    if (!match || !match[1]) {
      break;
    }
    const token = match[1];
    const rest = match[2]?.trim() ?? '';

    const maybeCat = !category ? normalizeCategoryArg(token) : null;
    if (maybeCat) {
      category = maybeCat;
      remaining = rest;
      continue;
    }
    const maybeStyle = !visualStyle ? parseStyleToken(token) : null;
    if (maybeStyle) {
      visualStyle = maybeStyle;
      remaining = rest;
      continue;
    }
    const maybeDur = targetDurationSec === undefined ? parseDurationToken(token) : null;
    if (maybeDur !== null) {
      targetDurationSec = maybeDur;
      remaining = rest;
      continue;
    }
    if (!animateAll && parseAnimateToken(token)) {
      animateAll = true;
      remaining = rest;
      continue;
    }
    break;
  }

  return {
    ...(category ? { category } : {}),
    ...(remaining ? { customTopic: remaining } : {}),
    ...(visualStyle ? { visualStyle } : {}),
    ...(targetDurationSec !== undefined ? { targetDurationSec } : {}),
    ...(animateAll ? { animateAll: true } : {}),
  };
}

function buildCrossPlatformRepostBlock(params: {
  title: string;
  category: Category;
  topic: string;
}): string {
  const categoryTag: Record<Category, string> = {
    financas: '#financas #economia',
    tecnologia: '#tecnologia #inovacao',
    ciencia: '#ciencia #curiosidades',
    historia: '#historia #curiosidades',
  };
  const caption = `${params.title.replace(/#shorts\b/gi, '').trim()}\n\nVocê sabia disso? Comenta aqui 👇\n${categoryTag[params.category]} #fatos #aprenda #efeitoborboleta #reels #tiktok`;
  return [
    '📲 Kit pronto para repost (TikTok / Instagram Reels / Facebook):',
    '────────────────────',
    caption,
    '────────────────────',
    '(Reaproveite o mesmo MP4 enviado acima — 1 vídeo, 4 plataformas!)',
  ].join('\n');
}

async function tryReadJson<T>(
  store: ArtifactStore,
  runId: string,
  filename: string,
): Promise<T | null> {
  try {
    return await store.readJson<T>(runId, filename);
  } catch {
    return null;
  }
}

function formatSourcesBlock(research: ResearchDossier | null): string {
  if (!research?.facts?.length) {
    return '• Nenhuma fonte registrada.';
  }

  const seenUrls = new Set<string>();
  const lines: string[] = [];
  for (const fact of research.facts) {
    const url = fact.sourceUrl?.trim();
    if (!url || seenUrls.has(url)) {
      continue;
    }
    seenUrls.add(url);
    const title = escapeHtml(fact.sourceTitle?.trim() || url);
    if (isHttpUrl(url)) {
      const safeUrl = escapeHtml(url);
      lines.push(`• <a href="${safeUrl}">${title}</a> (${safeUrl})`);
    } else {
      lines.push(`• ${title} (${escapeHtml(url)})`);
    }
    if (lines.length >= 8) {
      break;
    }
  }

  return lines.length > 0 ? lines.join('\n') : '• Nenhuma fonte registrada.';
}

function buildApprovalSummaryHtml(params: {
  runId: string;
  version: number;
  category: Category;
  topic: string;
  hookFormula: string;
  durationSec: number | null;
  script: ScriptStoryboard | null;
  research: ResearchDossier | null;
  musicTrack: string;
  llmModel: string;
  imageModel: string;
  ttsLabel: string;
  videoLabel: string;
  estimatedCostUsd: number;
}): string {
  const headerLines = [
    `<b>🎬 Prévia para Aprovação — #${escapeHtml(params.runId)} (v${params.version})</b>`,
    `<b>Categoria:</b> ${escapeHtml(params.category)}`,
    `<b>Tema:</b> ${escapeHtml(params.topic)}`,
    `<b>Fórmula:</b> ${escapeHtml(params.hookFormula)}`,
    `<b>Duração:</b> ${params.durationSec !== null ? `${params.durationSec.toFixed(1)}s` : 'não informada'}`,
  ];

  const footerLines = [
    '',
    '<b>Fontes pesquisadas:</b>',
    formatSourcesBlock(params.research),
    '',
    `<b>Trilha:</b> ${escapeHtml(params.musicTrack)}`,
    `<b>Modelos:</b> LLM ${escapeHtml(params.llmModel)} | Img ${escapeHtml(params.imageModel)} | TTS ${escapeHtml(params.ttsLabel)} | Vídeo ${escapeHtml(params.videoLabel)}`,
    `<b>Custo estimado:</b> ${escapeHtml(formatUsdAndBrl(params.estimatedCostUsd))}`,
  ];

  const header = headerLines.join('\n');
  const footer = footerLines.join('\n');
  const rawScript = params.script?.narrationText?.trim() || '(roteiro indisponível)';
  const scriptPrefix = '\n\n<b>Roteiro completo:</b>\n';
  const availableForScript =
    TELEGRAM_MESSAGE_LIMIT - header.length - scriptPrefix.length - footer.length;

  let scriptSection = escapeHtml(rawScript);
  if (availableForScript <= 32) {
    scriptSection = '(roteiro omitido por limite de tamanho)';
  } else if (scriptSection.length > availableForScript) {
    let limit = Math.min(rawScript.length, availableForScript);
    scriptSection = escapeHtml(truncateText(rawScript, limit));
    while (scriptSection.length > availableForScript && limit > 20) {
      limit = Math.floor(limit * 0.85);
      scriptSection = escapeHtml(truncateText(rawScript, limit));
    }
  }

  return `${header}${scriptPrefix}${scriptSection}${footer}`;
}

export const TELEGRAM_BOT_COMMANDS = [
  { command: 'comandos', description: 'Lista todos os comandos disponíveis' },
  { command: 'gerar', description: 'Gera Short agora (2d/8bit/minimal/3d, 30s/60s, tema)' },
  { command: 'fila', description: 'Enfileira tema para o próximo agendamento' },
  { command: 'status', description: 'Fila pendente, publicados, falhas e agendador' },
  { command: 'views', description: 'Ranking de views dos vídeos (maior para menor)' },
  { command: 'estrategia', description: 'Lote de 10 vídeos e desempenho por estilo/formato' },
  { command: 'custos', description: 'Resumo de custos em US$ e R$ e câmbio' },
  { command: 'config', description: 'Modelos ativos, estilo, duração, cron e limites' },
  { command: 'pausar', description: 'Pausa os agendamentos automáticos' },
  { command: 'retomar', description: 'Retoma os agendamentos automáticos' },
  { command: 'ajuda', description: 'Exibe a ajuda e o guia de revisão' },
] as const;

function getHelpText(): string {
  return [
    '📋 Comandos disponíveis:',
    '• /comandos (ou /ajuda, /help) — lista todos os comandos disponíveis',
    '• /gerar [2d|8bit|minimal|3d] [animar] [30s|60s] [categoria] [tema] — gera Short agora (ex.: /gerar 3d animar Como a bomba de gasolina desarma?, /gerar minimal historia: A história que parece dorama)',
    '• /fila [categoria] <tema/contexto> — coloca um tema na fila para o próximo agendamento (use /fila para ver, /fila remover <id> ou /fila limpar)',
    '• /status — mostra fila de temas, pendentes, falhas, publicados e agendador',
    '• /views (ou /ranking) — ranking de views dos vídeos publicados (maior → menor)',
    '• /estrategia — progresso do lote de 10 vídeos e média de views por estilo (2D, 8-bit, Minimalista 2.5D, 3D Cutaway), formato e categoria',
    '• /custos — resumo de gastos em US$ e R$, câmbio atual e tabela fal.ai',
    '• /config — exibe modelos padrão, estilo visual, duração-alvo, 2.5D, cron e limites',
    '• /pausar — pausa os agendamentos automáticos',
    '• /retomar — retoma os agendamentos automáticos',
    '',
    '🎬 Nas prévias: use "✅ Publicar (2.5D)", "✨ Animar gancho IA", "✏️ Reprovar / Ajustar" (ou responda direto à mensagem) e "🗑️ Descartar".',
  ].join('\n');
}

function wasOwnerNotified(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'ownerNotified' in err &&
      (err as { ownerNotified?: unknown }).ownerNotified === true,
  );
}

export function createTelegramBot(deps: TelegramBotDeps): TelegramController {
  const { config, repo, store, orchestrator, scheduler, syncYouTubeStats } = deps;
  const bot = deps.bot ?? new Bot(config.telegramBotToken);
  const ownerChatId = String(config.telegramOwnerChatId);

  let pendingRevisionRunId: string | null = null;

  // Owner-only security guard MUST run before every command, message, and callback handler.
  bot.use(async (ctx, next) => {
    const chatId = ctx.chat?.id;
    if (chatId === undefined || String(chatId) !== ownerChatId) {
      return;
    }
    await next();
  });

  bot.command(['comandos', 'ajuda', 'help', 'start'], async (ctx) => {
    await ctx.reply(getHelpText());
  });

  bot.command('gerar', async (ctx) => {
    const rawArg = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    const { category, customTopic, visualStyle, targetDurationSec, animateAll } =
      parseGerarArgs(rawArg);

    const tags = [
      category,
      visualStyle ? VISUAL_STYLE_LABELS[visualStyle] : undefined,
      animateAll ? '100% Animado IA' : undefined,
      targetDurationSec ? `~${targetDurationSec}s` : undefined,
    ].filter((x): x is string => Boolean(x));
    const tagStr = tags.length > 0 ? ` (${tags.join(', ')})` : '';

    const statusMsg = customTopic
      ? `⏳ Gerando novo Short${tagStr} sobre: "${truncateText(customTopic, 140)}"...`
      : `⏳ Gerando novo Short${tagStr}...`;

    await ctx.reply(statusMsg);

    try {
      const hasOpts =
        visualStyle !== undefined || targetDurationSec !== undefined || animateAll === true;
      const run = hasOpts
        ? await orchestrator.startManualRun(category, customTopic, {
            visualStyle,
            targetDurationSec,
            ...(animateAll ? { animateAll: true } : {}),
          })
        : await orchestrator.startManualRun(category, customTopic);
      if (run.status !== 'AWAITING_APPROVAL') {
        await ctx.reply(
          `✅ Geração manual concluída: #${run.id} (${run.category}) — status: ${run.status}.`,
        );
      }
    } catch (err) {
      if (wasOwnerNotified(err)) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      await ctx.reply(`❌ Erro ao iniciar geração manual: ${truncateText(message, 600)}`);
    }
  });

  bot.command(['fila', 'agendar', 'enfileirar'], async (ctx) => {
    const rawArg = typeof ctx.match === 'string' ? ctx.match.trim() : '';

    if (!rawArg || /^(?:listar|list|ver)$/i.test(rawArg)) {
      const items = repo.listQueuedTopics();
      if (items.length === 0) {
        await ctx.reply(
          '📭 A fila de temas está vazia.\nO próximo agendamento usará o sorteio automático.\n\nPara adicionar: /fila Como foram construídas as pirâmides do Egito? (ou /fila historia: <tema>)',
        );
        return;
      }

      const lines = [
        `📌 Fila de temas agendados (${items.length}):`,
        ...items.map((item, idx) => {
          const catTag = item.category ? ` [${item.category}]` : '';
          return `${idx + 1}. (#${item.id})${catTag} ${truncateText(item.topic, 140)}`;
        }),
        '',
        'O item 1 será usado no próximo agendamento. Use /fila remover <id> ou /fila limpar.',
      ];
      await ctx.reply(truncateText(lines.join('\n'), TELEGRAM_MESSAGE_LIMIT));
      return;
    }

    if (/^(?:limpar|clear)$/i.test(rawArg)) {
      const removed = repo.clearQueuedTopics();
      await ctx.reply(
        removed > 0
          ? `🧹 Fila limpa (${removed} tema${removed > 1 ? 's' : ''} removido${removed > 1 ? 's' : ''}). Os próximos agendamentos voltarão ao modo automático.`
          : '📭 A fila já estava vazia.',
      );
      return;
    }

    const removeMatch = /^(?:remover|del|apagar|rm)\s+#?(\d+)$/i.exec(rawArg);
    if (removeMatch && removeMatch[1]) {
      const id = Number.parseInt(removeMatch[1], 10);
      const removed = repo.removeQueuedTopic(id);
      await ctx.reply(
        removed
          ? `🗑️ Tema #${id} removido da fila.`
          : `⚠️ Nenhum tema #${id} encontrado na fila. Use /fila para listar.`,
      );
      return;
    }

    const { category, customTopic } = parseGerarArgs(rawArg);
    if (!customTopic) {
      await ctx.reply(
        `⚠️ Informe também o tema após a categoria.\nExemplo: /fila ${category ?? 'historia'}: Como foram construídas as pirâmides do Egito?`,
      );
      return;
    }

    if (customTopic.length > 400) {
      await ctx.reply(
        `⚠️ O tema é longo demais (${customTopic.length} caracteres; máximo 400). Resuma um pouco e tente novamente.`,
      );
      return;
    }

    const queued = repo.enqueueTopic({ topic: customTopic, category: category ?? null });
    const position = repo.countQueuedTopics();
    const lines = [
      `📌 Tema adicionado à fila (#${queued.id} — posição ${position}):`,
      `• Categoria: ${queued.category ?? 'automática'}`,
      `• Tema: "${truncateText(queued.topic, 200)}"`,
      '',
      position === 1
        ? 'Ele será usado automaticamente no próximo agendamento.'
        : `Ele será usado no agendamento após os ${position - 1} tema${position - 1 > 1 ? 's' : ''} à frente. Use /fila para ver a ordem.`,
    ];
    await ctx.reply(lines.join('\n'));
  });

  bot.command('status', async (ctx) => {
    const pending = repo.countByStatus('AWAITING_APPROVAL');
    const failed = repo.countByStatus('FAILED');
    const published = repo.countByStatus('PUBLISHED');
    const uploadedPrivate = repo.countByStatus('UPLOADED_PRIVATE');
    const paused = scheduler.isPaused();
    const queuedCount = repo.countQueuedTopics();
    const nextQueued = queuedCount > 0 ? repo.peekNextQueuedTopic() : null;

    const lines = [
      '📊 Status do Casulo',
      `Agendador: ${paused ? '⏸️ Pausado' : '▶️ Ativo'}`,
      `Fila de temas agendados: ${queuedCount}${nextQueued ? ` (próximo: "${truncateText(nextQueued.topic, 70)}")` : ' (modo automático)'}`,
      `Pendentes de aprovação: ${pending}`,
      `Publicados: ${published}`,
      ...(uploadedPrivate > 0 ? [`Enviados como privados (UPLOADED_PRIVATE): ${uploadedPrivate}`] : []),
      `Falhas: ${failed}`,
    ];

    await ctx.reply(lines.join('\n'));
  });

  bot.command(['views', 'ranking'], async (ctx) => {
    if (syncYouTubeStats) {
      try {
        await syncYouTubeStats();
      } catch {
        // Fall back silently to latest cached YouTube stats in SQLite
      }
    }

    const videos = repo.listPublishedVideoViews();
    if (videos.length === 0) {
      await ctx.reply('📈 Nenhum vídeo publicado registrado ainda.');
      return;
    }

    const formatInt = (n: number): string => new Intl.NumberFormat('pt-BR').format(n);
    const totalViews = videos.reduce((acc, v) => acc + (v.viewCount ?? 0), 0);
    const totalLikes = videos.reduce((acc, v) => acc + (v.likeCount ?? 0), 0);

    const header = '<b>📈 Ranking de Views (maior → menor)</b>\n';
    const footer = `\n<b>Total:</b> ${formatInt(totalViews)} views • ${formatInt(totalLikes)} 👍 em ${videos.length} vídeo${videos.length > 1 ? 's' : ''}`;
    const maxBodyLen = TELEGRAM_MESSAGE_LIMIT - header.length - footer.length - 48;

    const itemLines: string[] = [];
    let bodyLen = 0;
    let omitted = 0;

    for (let i = 0; i < videos.length; i += 1) {
      const v = videos[i]!;
      const rank = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
      const safeTitle = escapeHtml(truncateText(v.title, 70));
      const titlePart = isHttpUrl(v.youtubeUrl)
        ? `<a href="${escapeHtml(v.youtubeUrl)}">${safeTitle}</a>`
        : safeTitle;
      const metricsPart =
        v.viewCount !== null
          ? `<b>${formatInt(v.viewCount)}</b> views${v.likeCount !== null ? ` • ${formatInt(v.likeCount)} 👍` : ''}`
          : '<i>sem sync</i>';
      const line = `${rank} ${titlePart} — ${metricsPart}`;
      if (bodyLen + line.length + 1 > maxBodyLen) {
        omitted = videos.length - i;
        break;
      }
      itemLines.push(line);
      bodyLen += line.length + 1;
    }

    if (omitted > 0) {
      itemLines.push(`<i>… e mais ${omitted} vídeo${omitted > 1 ? 's' : ''} (veja todos no dashboard)</i>`);
    }

    await ctx.reply(`${header}\n${itemLines.join('\n')}\n${footer}`, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command(['estrategia', 'lote'], async (ctx) => {
    if (syncYouTubeStats) {
      try {
        await syncYouTubeStats();
      } catch {
        // Fall back silently to latest cached YouTube stats
      }
    }

    const summary = repo.getChannelStrategySummary(10);
    const fmt = (n: number): string => new Intl.NumberFormat('pt-BR').format(n);
    const formatGroup = (rows: typeof summary.byStyle): string[] => {
      if (rows.length === 0) return ['• (sem vídeos publicados ainda)'];
      return rows.map((row) => {
        const avgStr =
          row.avgViews !== null ? `média ${fmt(row.avgViews)} views` : 'sem sync ainda';
        return `• ${row.label}: ${row.videoCount} vídeo${row.videoCount > 1 ? 's' : ''} — ${avgStr}`;
      });
    };

    const batchLine =
      summary.totalPublished > 0 && summary.currentBatchProgress === 0
        ? `Lote #${summary.currentBatchNumber - 1} completo (${summary.batchSize}/${summary.batchSize} vídeos)! Hora de revisar os campeões abaixo.`
        : `Lote #${summary.currentBatchNumber}: ${summary.currentBatchProgress}/${summary.batchSize} vídeos (faltam ${summary.remainingInBatch} para avaliar o lote).`;

    const lines = [
      '🧭 Estratégia do Canal (avaliação a cada 10 vídeos)',
      `📦 ${batchLine}`,
      `Publicados totais: ${summary.totalPublished}`,
      '',
      '🎨 Desempenho por estilo visual:',
      ...formatGroup(summary.byStyle),
      '',
      '🪝 Desempenho por formato:',
      ...formatGroup(summary.byFormat),
      '',
      '📂 Desempenho por categoria:',
      ...formatGroup(summary.byCategory),
      '',
      '💡 Regra prática: julgue o canal por lotes de 10 vídeos e reposte o mesmo MP4 no TikTok, Instagram Reels e Facebook.',
    ];

    await ctx.reply(lines.join('\n'));
  });

  bot.command('custos', async (ctx) => {
    const summary = repo.getCostSummary();
    const snap = getActivePricingSnapshot();
    const clipDur = config.falVideoDurationSec ?? 3.5;
    const clipRes = config.falVideoResolution ?? '768P';
    const activeFalPrice = snap.falModels[config.falVideoModel];
    const falClipCost = estimateFalVideoCostUsd(config.falVideoModel, clipDur, clipRes);
    const falUnitInfo = activeFalPrice
      ? `${clipRes} / ${clipDur}s (~${formatUsdAndBrl(falClipCost)} por cena)`
      : formatUsdAndBrl(falClipCost);

    const lines = [
      '💰 Resumo de custos (estimativa)',
      `Últimas 24h: ${formatUsdAndBrl(summary.todayUsd)}`,
      `Últimos 7 dias: ${formatUsdAndBrl(summary.last7DaysUsd)}`,
      `Total acumulado: ${formatUsdAndBrl(summary.totalUsd)} (${summary.totalRuns} execuções, ${summary.publishedRuns} publicados)`,
      '',
      `💱 Câmbio USD/BRL: R$ ${snap.usdToBrl.toFixed(4).replace('.', ',')} (${snap.fxSource})`,
      `🎞️ Vídeo IA ativo: ${config.falVideoModel} — ${falUnitInfo}`,
      `🕒 Tabela atualizada em: ${snap.updatedAt.slice(0, 16).replace('T', ' ')} UTC`,
    ];

    await ctx.reply(lines.join('\n'));
  });

  bot.command('config', async (ctx) => {
    const snap = getActivePricingSnapshot();
    const clipDur = config.falVideoDurationSec ?? 3.5;
    const clipRes = config.falVideoResolution ?? '768P';
    const falClipCost = estimateFalVideoCostUsd(config.falVideoModel, clipDur, clipRes);
    const lines = [
      '⚙️ Configuração atual',
      `LLM padrão: ${config.defaultLlmModel}`,
      `Imagem padrão: ${config.defaultImageModel}`,
      `TTS padrão: ${config.defaultTtsModel} (${config.defaultTtsVoice})`,
      `Cron: ${config.cronSchedules.join(', ')}`,
      `Timezone: ${config.timezone}`,
      `Duração-alvo: ${config.shortDurationMode ?? '60s'} (re-hooks a cada ~10s)`,
      `Estilo visual: ${config.visualStyleMode ?? 'auto'} (2D Cartoon | Pixel Art 8-bit | Minimalista 2.5D | 3D Cutaway)`,
      `Limite de pendentes: ${config.maxPendingApprovals}`,
      `Limite de substituições por slot: ${config.maxAutoReplacementsPerSlot}`,
      `Retenção de artefatos: ${config.retentionDays} dias`,
      `Modo Telegram: ${config.telegramMode}`,
      `Groq Whisper: ${config.groqApiKey ? 'ativo' : 'fallback proporcional'}`,
      `Paralaxe 2.5D: ${config.enable25dParallax && config.falApiKey ? 'ativo (BiRefNet v2 + FFmpeg 2.5D)' : 'somente FFmpeg 2.5D'}`,
      `Aprovação em 2 estágios: ${config.deferAiVideoToApproval ? 'ativo (preview 2.5D → botão IA)' : 'desativado (anima na v1)'}`,
      `fal.ai (vídeo IA): ${config.falApiKey ? `${config.falVideoModel} (${clipRes}, ${clipDur}s, máx ${config.maxHybridAiScenes} cena/vídeo, ~${formatUsdAndBrl(falClipCost)}/cena)` : 'não configurado'}`,
      `Câmbio USD/BRL: R$ ${snap.usdToBrl.toFixed(4).replace('.', ',')} (${snap.fxSource}, atualizado ${snap.updatedAt.slice(0, 10)})`,
    ];

    await ctx.reply(lines.join('\n'));
  });

  bot.command('pausar', async (ctx) => {
    scheduler.pause();
    await ctx.reply('⏸️ Agendador pausado. Nenhum novo Short automático será iniciado até /retomar.');
  });

  bot.command('retomar', async (ctx) => {
    scheduler.resume();
    await ctx.reply('▶️ Agendador retomado. Os próximos horários do cron voltarão a gerar Shorts.');
  });

  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data;
    const separatorIdx = data.indexOf(':');
    if (separatorIdx <= 0) {
      await ctx.answerCallbackQuery({ text: 'Ação desconhecida.' });
      return;
    }

    const action = data.slice(0, separatorIdx);
    const runId = data.slice(separatorIdx + 1).trim();
    if (!runId) {
      await ctx.answerCallbackQuery({ text: 'ID da execução inválido.' });
      return;
    }

    if (action === 'approve') {
      if (pendingRevisionRunId === runId) {
        pendingRevisionRunId = null;
      }
      await ctx.answerCallbackQuery({ text: 'Publicando no YouTube...' });
      try {
        const result = await orchestrator.approveAndPublishRun(runId);
        const published = repo.getPublishedByRunId(runId);
        const repostBlock = buildCrossPlatformRepostBlock({
          title: published?.title ?? result.topic ?? runId,
          category: result.category,
          topic: result.topic ?? runId,
        });

        if (result.status === 'UPLOADED_PRIVATE') {
          const studioUrl = published?.youtubeVideoId
            ? `https://studio.youtube.com/video/${published.youtubeVideoId}/edit`
            : 'https://studio.youtube.com';
          await ctx.reply(
            [
              `🔒 Short #${runId} enviado com status UPLOADED_PRIVATE.`,
              'Enquanto o app OAuth do YouTube estiver sem auditoria pública, o vídeo entra como privado.',
              `Abrir no YouTube Studio para publicar com 1 toque: ${studioUrl}`,
              '',
              repostBlock,
            ].join('\n'),
          );
          return;
        }

        const youtubeUrl = published?.youtubeUrl ?? '(URL não encontrada)';
        await ctx.reply(`✅ Short #${runId} publicado no YouTube!\n${youtubeUrl}\n\n${repostBlock}`);
      } catch (err) {
        if (wasOwnerNotified(err)) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        await ctx.reply(`❌ Falha ao publicar #${runId}: ${truncateText(message, 600)}`);
      }
      return;
    }

    if (action === 'animate_all') {
      if (pendingRevisionRunId === runId) {
        pendingRevisionRunId = null;
      }
      if (!orchestrator.animateAllScenesAndResubmit) {
        await ctx.answerCallbackQuery({ text: 'Ação indisponível nesta instância.' });
        return;
      }
      const existingRun = repo.getRun(runId);
      if (existingRun && existingRun.status !== 'AWAITING_APPROVAL') {
        await ctx.answerCallbackQuery({ text: `Execução #${runId} não está aguardando aprovação.` });
        return;
      }
      await ctx.answerCallbackQuery({ text: 'Animando todas as cenas com IA...' });
      await ctx.reply(
        `🎬 Animando TODAS as cenas de #${runId} em paralelo com vídeo IA (Modal/GPU). Pode levar ~3–5 min; a nova prévia chegará automaticamente...`,
      );
      try {
        const updated = await orchestrator.animateAllScenesAndResubmit(runId);
        if (updated.status !== 'AWAITING_APPROVAL') {
          await ctx.reply(
            `🎬 Todas as cenas de #${runId} animadas (v${updated.version} — status: ${updated.status}).`,
          );
        }
      } catch (err) {
        if (wasOwnerNotified(err)) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        await ctx.reply(
          `❌ Falha ao animar todas as cenas de #${runId}: ${truncateText(message, 600)}`,
        );
      }
      return;
    }

    if (action === 'animate_hook') {
      if (pendingRevisionRunId === runId) {
        pendingRevisionRunId = null;
      }
      if (!orchestrator.animateHookAndResubmit) {
        await ctx.answerCallbackQuery({ text: 'Ação indisponível nesta instância.' });
        return;
      }
      const existingRun = repo.getRun(runId);
      if (existingRun && existingRun.status !== 'AWAITING_APPROVAL') {
        await ctx.answerCallbackQuery({ text: `Execução #${runId} não está aguardando aprovação.` });
        return;
      }
      await ctx.answerCallbackQuery({ text: 'Animando gancho com IA...' });
      await ctx.reply(`✨ Animando o gancho de #${runId} com vídeo IA. A nova prévia chegará em instantes...`);
      try {
        const updated = await orchestrator.animateHookAndResubmit(runId);
        if (updated.status !== 'AWAITING_APPROVAL') {
          await ctx.reply(
            `✨ Gancho de #${runId} animado (v${updated.version} — status: ${updated.status}).`,
          );
        }
      } catch (err) {
        if (wasOwnerNotified(err)) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        await ctx.reply(`❌ Falha ao animar gancho de #${runId}: ${truncateText(message, 600)}`);
      }
      return;
    }

    if (action === 'revise') {
      pendingRevisionRunId = runId;
      await ctx.answerCallbackQuery({ text: 'Envie o ajuste desejado.' });
      await ctx.reply(
        `✏️ Envie o texto com o ajuste desejado para #${runId} (ex.: "troca a trilha", "deixa a cena 2 mais escura", "anima em vídeo IA").`,
      );
      return;
    }

    if (action === 'discard') {
      if (pendingRevisionRunId === runId) {
        pendingRevisionRunId = null;
      }
      await ctx.answerCallbackQuery({ text: 'Descartando...' });
      try {
        const result = await orchestrator.discardRun(runId);
        if (result.capReached) {
          await ctx.reply(
            `🗑️ Short #${runId} descartado. Limite de substituições automáticas atingido (${config.maxAutoReplacementsPerSlot}); nenhuma nova execução foi iniciada.`,
          );
          return;
        }
        if (result.replacement) {
          await ctx.reply(
            `🗑️ Short #${runId} descartado. Substituição automática #${result.replacement.id} criada (status: ${result.replacement.status}).`,
          );
          return;
        }
        await ctx.reply(`🗑️ Short #${runId} descartado.`);
      } catch (err) {
        if (wasOwnerNotified(err)) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        await ctx.reply(`❌ Falha ao descartar #${runId}: ${truncateText(message, 600)}`);
      }
      return;
    }

    if (action === 'retry') {
      await ctx.answerCallbackQuery({ text: 'Retomando execução...' });
      try {
        const retried = await orchestrator.retryFailedRun(runId);
        if (retried.status !== 'AWAITING_APPROVAL') {
          await ctx.reply(`🔁 Execução #${runId} retomada — status atual: ${retried.status}.`);
        }
      } catch (err) {
        if (wasOwnerNotified(err)) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        await ctx.reply(`❌ Falha ao retomar #${runId}: ${truncateText(message, 600)}`);
      }
      return;
    }

    await ctx.answerCallbackQuery({ text: 'Ação desconhecida.' });
  });

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (!text) {
      return;
    }
    if (text.startsWith('/')) {
      await ctx.reply(getHelpText());
      return;
    }

    const replyToMessageId = ctx.message.reply_to_message?.message_id;
    let targetRunId: string | null = null;

    if (replyToMessageId !== undefined) {
      const matchedRun = repo.getRunByTelegramMessageId(replyToMessageId);
      if (matchedRun) {
        targetRunId = matchedRun.id;
      }
    }

    if (!targetRunId && pendingRevisionRunId) {
      targetRunId = pendingRevisionRunId;
      pendingRevisionRunId = null;
    } else if (targetRunId && pendingRevisionRunId === targetRunId) {
      pendingRevisionRunId = null;
    }

    if (!targetRunId) {
      await ctx.reply(getHelpText());
      return;
    }

    try {
      const updated = await orchestrator.reviseRun(targetRunId, text);
      if (updated.status !== 'AWAITING_APPROVAL') {
        await ctx.reply(
          `✅ Revisão de #${targetRunId} concluída (v${updated.version} — status: ${updated.status}).`,
        );
      }
    } catch (err) {
      if (wasOwnerNotified(err)) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      await ctx.reply(`❌ Erro ao revisar #${targetRunId}: ${truncateText(message, 600)}`);
    }
  });

  async function sendApprovalPreview(runId: string): Promise<ApprovalPreviewResult> {
    const run = repo.getRun(runId);
    if (!run) {
      throw new Error(`Run not found for Telegram preview: ${runId}`);
    }

    const videoPath = store.getOutputVideoPath(runId, run.version);
    if (!store.exists(videoPath)) {
      throw new Error(
        `Rendered video not found for Telegram preview (${runId} v${run.version}): ${videoPath}`,
      );
    }

    const [script, research, captions] = await Promise.all([
      tryReadJson<ScriptStoryboard>(store, runId, 'script.json'),
      tryReadJson<ResearchDossier>(store, runId, 'research.json'),
      tryReadJson<CaptionTrack>(store, runId, 'captions.json'),
    ]);

    const topic = run.topic?.trim() || research?.topic?.trim() || run.id;
    const hookFormula = run.hookFormula?.trim() || '(não registrada)';
    const durationSec = captions?.durationSec ?? script?.estimatedSeconds ?? null;
    const musicTrack =
      repo.getSetting(`run:${runId}:music_track`) ||
      run.overridesJson?.musicTrackId ||
      'bed procedural + SFX';
    const llmModel = run.overridesJson?.llmModel ?? config.defaultLlmModel;
    const resolvedStyle: VisualStyle =
      run.overridesJson?.visualStyle ?? script?.visualStyle ?? '2d_cartoon';
    const isPixelArt = resolvedStyle === '8bit_code';
    const isMinimalPuppet = resolvedStyle === 'minimal_25d';
    const baseImageModel = run.overridesJson?.imageModel ?? config.defaultImageModel;
    const imageModel = `${baseImageModel} (${VISUAL_STYLE_LABELS[resolvedStyle]})`;
    const ttsLabel = `${run.overridesJson?.ttsProvider ?? 'gemini'} (${run.overridesJson?.ttsVoice ?? config.defaultTtsVoice})`;
    const aiClipCount = (script?.scenes ?? []).filter((scene) =>
      store.exists(store.getScenePath(runId, scene.index, 'mp4')),
    ).length;
    const fgCutoutCount = (script?.scenes ?? []).filter(
      (scene) =>
        !store.exists(store.getScenePath(runId, scene.index, 'mp4')) &&
        store.exists(store.getSceneForegroundPath(runId, scene.index)),
    ).length;
    const retroSuffix = isPixelArt
      ? ' + scanlines retrô'
      : isMinimalPuppet && aiClipCount === 0
        ? ' + Puppet 2.5D Lip-Sync'
        : '';
    const videoLabel =
      aiClipCount > 0
        ? `${run.overridesJson?.videoModel ?? config.falVideoModel} (${aiClipCount} cena${aiClipCount > 1 ? 's' : ''} IA${fgCutoutCount > 0 ? ` + ${fgCutoutCount} paralaxe 2.5D` : ' + 2.5D'}${retroSuffix})`
        : fgCutoutCount > 0
          ? `Animação 2.5D (${fgCutoutCount} cena${fgCutoutCount > 1 ? 's' : ''} paralaxe + SFX${retroSuffix})`
          : `Animação 2.5D (FFmpeg + SFX${retroSuffix})`;

    const videoCaption = truncateText(`#${run.id} • ${run.category} • ${topic}`, TELEGRAM_CAPTION_LIMIT);
    const videoMsg = await bot.api.sendVideo(config.telegramOwnerChatId, new InputFile(videoPath), {
      caption: videoCaption,
      width: 1080,
      height: 1920,
      supports_streaming: true,
      ...(durationSec !== null ? { duration: Math.max(1, Math.round(durationSec)) } : {}),
    });

    const summaryHtml = buildApprovalSummaryHtml({
      runId: run.id,
      version: run.version,
      category: run.category,
      topic,
      hookFormula,
      durationSec,
      script,
      research,
      musicTrack,
      llmModel,
      imageModel,
      ttsLabel,
      videoLabel,
      estimatedCostUsd: run.estimatedCostUsd,
    });

    const hasModalVideo =
      config.videoProvider !== 'fal' && Boolean(config.modalVideoUrl && config.modalApiToken);
    const hasAnyVideoAnimator = hasModalVideo || Boolean(config.falApiKey);
    const totalScenesCount = script?.scenes?.length ?? 0;
    const remainingStaticScenes = Math.max(0, totalScenesCount - aiClipCount);

    const canAnimateHookStage1 =
      aiClipCount === 0 &&
      hasAnyVideoAnimator &&
      Boolean(orchestrator.animateHookAndResubmit);
    const canAnimateAll =
      remainingStaticScenes > 0 &&
      hasAnyVideoAnimator &&
      Boolean(orchestrator.animateAllScenesAndResubmit);

    const unitClipCostUsd = hasModalVideo
      ? estimateCostUsd('modal_video_clip', 1)
      : estimateFalVideoCostUsd(
          run.overridesJson?.videoModel ?? config.falVideoModel,
          resolveFalBilledDurationSec(
            run.overridesJson?.videoModel ?? config.falVideoModel,
            config.falVideoDurationSec ?? 3.5,
            config.falVideoDurationSec ?? 3.5,
          ),
          config.falVideoResolution ?? '768P',
        );

    const keyboard = new InlineKeyboard();
    if (canAnimateHookStage1) {
      const maxHooks = Math.max(1, config.maxHybridAiScenes ?? 1);
      const markedCount = (script?.scenes ?? []).filter((scene) => scene.animateWithAi).length;
      const hookCount = Math.min(maxHooks, Math.max(1, markedCount));
      const hookBrl = formatBrl(convertUsdToBrl(unitClipCostUsd * hookCount));
      keyboard
        .text('✅ Publicar (2.5D)', `approve:${run.id}`)
        .row()
        .text(`✨ Animar gancho IA (+${hookBrl})`, `animate_hook:${run.id}`)
        .row();
      if (canAnimateAll) {
        const allBrl = formatBrl(convertUsdToBrl(unitClipCostUsd * remainingStaticScenes));
        const providerTag = hasModalVideo ? 'Modal' : 'IA';
        keyboard
          .text(`🎬 Animar TUDO ${providerTag} (+${allBrl})`, `animate_all:${run.id}`)
          .row();
      }
      keyboard
        .text('✏️ Reprovar / Ajustar', `revise:${run.id}`)
        .text('🗑️ Descartar', `discard:${run.id}`);
    } else {
      keyboard.text('✅ Aprovar e Publicar', `approve:${run.id}`).row();
      if (canAnimateAll) {
        const allBrl = formatBrl(convertUsdToBrl(unitClipCostUsd * remainingStaticScenes));
        const providerTag = hasModalVideo ? 'Modal' : 'IA';
        keyboard
          .text(`🎬 Animar restante ${providerTag} (+${allBrl})`, `animate_all:${run.id}`)
          .row();
      }
      keyboard
        .text('✏️ Reprovar / Ajustar', `revise:${run.id}`)
        .text('🗑️ Descartar', `discard:${run.id}`);
    }

    const summaryMsg = await bot.api.sendMessage(config.telegramOwnerChatId, summaryHtml, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard,
    });

    return {
      telegramMessageId: summaryMsg.message_id,
      telegramVideoMessageId: videoMsg.message_id,
    };
  }

  async function notifyText(message: string): Promise<void> {
    await bot.api.sendMessage(
      config.telegramOwnerChatId,
      truncateText(message, TELEGRAM_MESSAGE_LIMIT),
    );
  }

  async function notifyRunFailed(runId: string, errorMessage: string): Promise<void> {
    const keyboard = new InlineKeyboard().text('🔁 Tentar novamente', `retry:${runId}`);
    const body = truncateText(
      `❌ Falha na execução #${runId}\nErro: ${errorMessage}`,
      TELEGRAM_MESSAGE_LIMIT,
    );
    await bot.api.sendMessage(config.telegramOwnerChatId, body, {
      reply_markup: keyboard,
    });
  }

  function webhookMiddleware(): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
    const handleUpdate = webhookCallback(bot, 'http', {
      onTimeout: 'return',
      timeoutMilliseconds: 10_000,
    });

    return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Allow', 'POST');
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }

      const mustValidateSecret =
        config.telegramMode === 'webhook' || Boolean(config.telegramWebhookSecret);
      if (mustValidateSecret) {
        const providedSecret = req.headers['x-telegram-bot-api-secret-token'];
        if (!verifyTelegramWebhookSecret(providedSecret, config.telegramWebhookSecret)) {
          res.statusCode = 401;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }

      await handleUpdate(req, res);
    };
  }

  return {
    bot,
    sendApprovalPreview,
    notifyText,
    notifyRunFailed,
    webhookMiddleware,
  };
}
