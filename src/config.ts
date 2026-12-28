import { z } from 'zod';

const DEFAULT_CRON_SCHEDULES = ['0 9 * * *', '0 19 * * *'];

function emptyToUndefined(value: unknown): unknown {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
}

function optionalString() {
  return z.preprocess(emptyToUndefined, z.string().min(1).optional());
}

function parseBooleanEnv(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
      }
      if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
      }
    }
    return value;
  }, z.boolean());
}

function parseCronSchedules(value: unknown): string[] {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    return [...DEFAULT_CRON_SCHEDULES];
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    const parsed = value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    return parsed.length > 0 ? parsed : [...DEFAULT_CRON_SCHEDULES];
  }
  return [...DEFAULT_CRON_SCHEDULES];
}

const envSchema = z.object({
  GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY is required'),
  GROQ_API_KEY: optionalString(),
  FAL_API_KEY: optionalString(),
  VIDEO_PROVIDER: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : undefined),
    z.enum(['auto', 'fal', 'modal']).default('auto'),
  ),
  MODAL_VIDEO_URL: optionalString(),
  MODAL_API_TOKEN: optionalString(),
  MODAL_VIDEO_STEPS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(10).max(40).default(22),
  ),
  MODAL_VIDEO_CONCURRENCY: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(1).max(6).default(4),
  ),
  FAL_VIDEO_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().min(1).default('minimax/h3-max-turbo/image-to-video'),
  ),
  FAL_VIDEO_RESOLUTION: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toUpperCase() : undefined),
    z.enum(['480P', '768P', '1080P']).default('768P'),
  ),
  FAL_VIDEO_DURATION_SEC: z.preprocess(
    emptyToUndefined,
    z.coerce.number().min(1).max(15).default(3.5),
  ),
  TELEGRAM_BOT_TOKEN: z.string().min(1, 'TELEGRAM_BOT_TOKEN is required'),
  TELEGRAM_OWNER_CHAT_ID: z.string().min(1, 'TELEGRAM_OWNER_CHAT_ID is required'),
  TELEGRAM_MODE: z.preprocess(emptyToUndefined, z.enum(['polling', 'webhook']).default('polling')),
  TELEGRAM_WEBHOOK_URL: optionalString(),
  TELEGRAM_WEBHOOK_SECRET: optionalString(),
  YOUTUBE_CLIENT_ID: optionalString(),
  YOUTUBE_CLIENT_SECRET: optionalString(),
  YOUTUBE_REFRESH_TOKEN: optionalString(),
  CRON_SCHEDULES: z.preprocess(parseCronSchedules, z.array(z.string().min(1)).min(1)),
  TIMEZONE: z.preprocess(emptyToUndefined, z.string().min(1).default('America/Sao_Paulo')),
  DATA_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default('./data')),
  MUSIC_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default('./assets/music')),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(3000)),
  MCP_HTTP_ENABLED: parseBooleanEnv(false),
  MCP_HTTP_TOKEN: optionalString(),
  RETENTION_DAYS: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(7)),
  MAX_PENDING_APPROVALS: z.preprocess(emptyToUndefined, z.coerce.number().int().positive().default(6)),
  MAX_AUTO_REPLACEMENTS_PER_SLOT: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().nonnegative().default(2),
  ),
  DEFAULT_IMAGE_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().min(1).default('gemini-2.5-flash-image'),
  ),
  DEFAULT_LLM_MODEL: z.preprocess(emptyToUndefined, z.string().min(1).default('gemini-3.5-flash-lite')),
  DEFAULT_TTS_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().min(1).default('gemini-2.5-flash-preview-tts'),
  ),
  DEFAULT_TTS_VOICE: z.preprocess(emptyToUndefined, z.string().min(1).default('Puck')),
  TTS_TEMPO: z.preprocess(emptyToUndefined, z.coerce.number().min(0.8).max(1.4).default(1.06)),
  HYBRID_AI_VIDEO_ENABLED: parseBooleanEnv(true),
  MAX_HYBRID_AI_SCENES: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().nonnegative().max(10).default(1),
  ),
  ENABLE_25D_PARALLAX: parseBooleanEnv(true),
  DEFER_AI_VIDEO_TO_APPROVAL: parseBooleanEnv(true),
  SHORT_DURATION_MODE: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : undefined),
    z.enum(['30s', '60s', 'auto']).default('60s'),
  ),
  VISUAL_STYLE_MODE: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim().toLowerCase() : undefined),
    z.enum(['auto', '2d_cartoon', '8bit_code', 'minimal_25d', 'cutaway_3d']).default('auto'),
  ),
});

export interface AppConfig {
  geminiApiKey: string;
  groqApiKey?: string;
  falApiKey?: string;
  videoProvider: 'auto' | 'fal' | 'modal';
  modalVideoUrl?: string;
  modalApiToken?: string;
  modalVideoSteps: number;
  modalVideoConcurrency: number;
  falVideoModel: string;
  falVideoResolution: '480P' | '768P' | '1080P';
  falVideoDurationSec: number;
  telegramBotToken: string;
  telegramOwnerChatId: string;
  telegramMode: 'polling' | 'webhook';
  telegramWebhookUrl?: string;
  telegramWebhookSecret?: string;
  youtubeClientId?: string;
  youtubeClientSecret?: string;
  youtubeRefreshToken?: string;
  cronSchedules: string[];
  timezone: string;
  dataDir: string;
  musicDir: string;
  port: number;
  mcpHttpEnabled: boolean;
  mcpHttpToken?: string;
  retentionDays: number;
  maxPendingApprovals: number;
  maxAutoReplacementsPerSlot: number;
  defaultImageModel: string;
  defaultLlmModel: string;
  defaultTtsModel: string;
  defaultTtsVoice: string;
  ttsTempo: number;
  hybridAiVideoEnabled: boolean;
  maxHybridAiScenes: number;
  enable25dParallax: boolean;
  deferAiVideoToApproval: boolean;
  shortDurationMode: '30s' | '60s' | 'auto';
  visualStyleMode: 'auto' | '2d_cartoon' | '8bit_code' | 'minimal_25d' | 'cutaway_3d';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  return {
    geminiApiKey: parsed.GEMINI_API_KEY,
    groqApiKey: parsed.GROQ_API_KEY,
    falApiKey: parsed.FAL_API_KEY,
    videoProvider: parsed.VIDEO_PROVIDER,
    modalVideoUrl: parsed.MODAL_VIDEO_URL,
    modalApiToken: parsed.MODAL_API_TOKEN,
    modalVideoSteps: parsed.MODAL_VIDEO_STEPS,
    modalVideoConcurrency: parsed.MODAL_VIDEO_CONCURRENCY,
    falVideoModel: parsed.FAL_VIDEO_MODEL,
    falVideoResolution: parsed.FAL_VIDEO_RESOLUTION,
    falVideoDurationSec: parsed.FAL_VIDEO_DURATION_SEC,
    telegramBotToken: parsed.TELEGRAM_BOT_TOKEN,
    telegramOwnerChatId: parsed.TELEGRAM_OWNER_CHAT_ID,
    telegramMode: parsed.TELEGRAM_MODE,
    telegramWebhookUrl: parsed.TELEGRAM_WEBHOOK_URL,
    telegramWebhookSecret: parsed.TELEGRAM_WEBHOOK_SECRET,
    youtubeClientId: parsed.YOUTUBE_CLIENT_ID,
    youtubeClientSecret: parsed.YOUTUBE_CLIENT_SECRET,
    youtubeRefreshToken: parsed.YOUTUBE_REFRESH_TOKEN,
    cronSchedules: parsed.CRON_SCHEDULES,
    timezone: parsed.TIMEZONE,
    dataDir: parsed.DATA_DIR,
    musicDir: parsed.MUSIC_DIR,
    port: parsed.PORT,
    mcpHttpEnabled: parsed.MCP_HTTP_ENABLED,
    mcpHttpToken: parsed.MCP_HTTP_TOKEN,
    retentionDays: parsed.RETENTION_DAYS,
    maxPendingApprovals: parsed.MAX_PENDING_APPROVALS,
    maxAutoReplacementsPerSlot: parsed.MAX_AUTO_REPLACEMENTS_PER_SLOT,
    defaultImageModel: parsed.DEFAULT_IMAGE_MODEL,
    defaultLlmModel: parsed.DEFAULT_LLM_MODEL,
    defaultTtsModel: parsed.DEFAULT_TTS_MODEL,
    defaultTtsVoice: parsed.DEFAULT_TTS_VOICE,
    ttsTempo: parsed.TTS_TEMPO,
    hybridAiVideoEnabled: parsed.HYBRID_AI_VIDEO_ENABLED,
    maxHybridAiScenes: parsed.MAX_HYBRID_AI_SCENES,
    enable25dParallax: parsed.ENABLE_25D_PARALLAX,
    deferAiVideoToApproval: parsed.DEFER_AI_VIDEO_TO_APPROVAL,
    shortDurationMode: parsed.SHORT_DURATION_MODE,
    visualStyleMode: parsed.VISUAL_STYLE_MODE,
  };
}
