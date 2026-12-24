import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import dotenv from 'dotenv';
import type { z } from 'zod';
import { loadConfig } from '../config.js';
import { CasuloRepository } from '../db/repository.js';
import { openDatabase } from '../db/schema.js';
import { FalCutoutProvider, type ForegroundCutoutProvider } from '../providers/fal-cutout.js';
import { FalVideoAnimator, type VideoAnimator } from '../providers/fal-video.js';
import { GeminiProvider } from '../providers/gemini.js';
import { GeminiTtsProvider, type TtsProvider } from '../providers/tts.js';
import { YouTubePublisher } from '../providers/youtube.js';
import { ArtifactStore } from '../storage/artifacts.js';
import {
  generateNarration,
  generateNarrationInputSchema,
} from './tools/generate-narration.js';
import {
  generateSceneVisual,
  generateSceneVisualInputSchema,
} from './tools/generate-scene.js';
import { pickTopic, pickTopicInputSchema } from './tools/pick-topic.js';
import {
  publishYoutubeShort,
  publishYoutubeShortInputSchema,
} from './tools/publish-youtube.js';
import {
  renderShort,
  renderShortInputSchema,
  type RenderShortDeps,
} from './tools/render-short.js';
import {
  researchTopic,
  researchTopicInputSchema,
} from './tools/research-topic.js';
import {
  submitForApproval,
  submitForApprovalInputSchema,
  type ApprovalNotifier,
} from './tools/submit-approval.js';
import {
  writeScriptAndStoryboard,
  writeScriptInputSchema,
} from './tools/write-script.js';

export interface McpToolDeps {
  repo: CasuloRepository;
  store: ArtifactStore;
  gemini: GeminiProvider;
  tts: TtsProvider;
  youtube: YouTubePublisher;
  musicDir: string;
  notifyOwner: ApprovalNotifier;
  groqApiKey?: string;
  videoAnimator?: VideoAnimator | null;
  cutoutProvider?: ForegroundCutoutProvider | null;
  enable25dParallax?: boolean;
  llmModel?: string;
  probeDuration?: (audioPath: string) => Promise<number>;
  renderVideo?: RenderShortDeps['renderVideo'];
}

function registerJsonTool<TSchema extends z.ZodTypeAny, TResult>(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: TSchema,
  handler: (args: z.infer<TSchema>) => Promise<TResult>,
): void {
  const schema: z.ZodTypeAny = inputSchema;
  server.registerTool(
    name,
    {
      description,
      inputSchema: schema,
    },
    async (args) => {
      try {
        const result = await handler(args as z.infer<TSchema>);
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: message }],
        };
      }
    },
  );
}

export function createCasuloMcpServer(deps: McpToolDeps): McpServer {
  const server = new McpServer({
    name: 'casulo-mcp',
    version: '1.0.0',
  });

  registerJsonTool(
    server,
    'pick_topic',
    'Pick an original Brazilian Portuguese YouTube Shorts speculative topic balanced across categories and recent hooks.',
    pickTopicInputSchema,
    (args) => pickTopic(deps, args),
  );

  registerJsonTool(
    server,
    'research_topic',
    'Research verifiable facts with sources for a topic using Gemini Google Search grounding and persist research.json.',
    researchTopicInputSchema,
    (args) => researchTopic(deps, args),
  );

  registerJsonTool(
    server,
    'write_script_and_storyboard',
    'Write a fact-anchored 4-act YouTube Short narration script and 5-7 scene storyboard and persist script.json.',
    writeScriptInputSchema,
    (args) => writeScriptAndStoryboard(deps, args),
  );

  registerJsonTool(
    server,
    'generate_narration',
    'Synthesize pt-BR narration audio and generate word-level timestamps in captions.json.',
    generateNarrationInputSchema,
    (args) => generateNarration(deps, args),
  );

  registerJsonTool(
    server,
    'generate_scene_visual',
    'Generate a vertical 9:16 scene image (and optional AI video animation) for a storyboard scene.',
    generateSceneVisualInputSchema,
    (args) => generateSceneVisual(deps, args),
  );

  registerJsonTool(
    server,
    'render_short',
    'Assemble scenes, narration, burned-in ASS captions, and ducked background music into an H.264/AAC MP4.',
    renderShortInputSchema,
    (args) => renderShort(deps, args),
  );

  registerJsonTool(
    server,
    'submit_for_approval',
    'Submit a rendered YouTube Short run for owner approval via Telegram and transition status to AWAITING_APPROVAL.',
    submitForApprovalInputSchema,
    (args) => submitForApproval(deps, args),
  );

  registerJsonTool(
    server,
    'publish_youtube_short',
    'Upload an approved YouTube Short with generated or custom metadata and record publication history.',
    publishYoutubeShortInputSchema,
    (args) => publishYoutubeShort(deps, args),
  );

  return server;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB) && a.length === b.length;
}

function hasValidBearerToken(req: IncomingMessage, expectedToken: string): boolean {
  if (!expectedToken) {
    return false;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string') {
    return false;
  }
  const prefix = 'Bearer ';
  if (!authHeader.startsWith(prefix)) {
    return false;
  }
  const providedToken = authHeader.slice(prefix.length);
  if (!providedToken) {
    return false;
  }
  return timingSafeStringEqual(providedToken, expectedToken);
}

export function createMcpHttpHandler(
  serverFactory: () => McpServer,
  bearerToken: string,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!hasValidBearerToken(req, bearerToken)) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const server = serverFactory();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    let closed = false;
    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      void transport.close();
      void server.close();
    };

    res.on('close', cleanup);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      cleanup();
      if (!res.headersSent) {
        const message = err instanceof Error ? err.message : String(err);
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: message }));
      }
    }
  };
}

export function createDepsFromEnv(env: NodeJS.ProcessEnv = process.env): {
  deps: McpToolDeps;
  close: () => void;
} {
  const config = loadConfig(env);
  const db = openDatabase(path.join(config.dataDir, 'casulo.db'));
  const repo = new CasuloRepository(db);
  const store = new ArtifactStore(config.dataDir);
  const gemini = new GeminiProvider(config.geminiApiKey, {
    defaultLlmModel: config.defaultLlmModel,
    defaultImageModel: config.defaultImageModel,
  });
  const tts = new GeminiTtsProvider(config.geminiApiKey, {
    defaultModel: config.defaultTtsModel,
    defaultVoice: config.defaultTtsVoice,
    defaultTempo: config.ttsTempo,
  });
  const youtube = new YouTubePublisher({
    clientId: config.youtubeClientId,
    clientSecret: config.youtubeClientSecret,
    refreshToken: config.youtubeRefreshToken,
  });
  const videoAnimator = config.falApiKey
    ? new FalVideoAnimator(config.falApiKey, {
        defaultModel: config.falVideoModel,
        defaultResolution: config.falVideoResolution,
        defaultDurationSec: config.falVideoDurationSec,
      })
    : null;
  const cutoutProvider =
    config.falApiKey && config.enable25dParallax ? new FalCutoutProvider(config.falApiKey) : null;

  const deps: McpToolDeps = {
    repo,
    store,
    gemini,
    tts,
    youtube,
    musicDir: config.musicDir,
    groqApiKey: config.groqApiKey,
    videoAnimator,
    cutoutProvider,
    enable25dParallax: config.enable25dParallax,
    llmModel: config.defaultLlmModel,
    notifyOwner: async () => {
      throw new Error(
        'submit_for_approval is unavailable in standalone stdio mode without a running Telegram bot',
      );
    },
  };

  return {
    deps,
    close: () => db.close(),
  };
}

async function runStdioCli(): Promise<void> {
  dotenv.config();
  const { deps, close } = createDepsFromEnv(process.env);
  const server = createCasuloMcpServer(deps);
  const transport = new StdioServerTransport();

  const shutdown = async (): Promise<void> => {
    await server.close();
    close();
  };

  process.once('SIGINT', () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0));
  });

  await server.connect(transport);
}

if (process.argv.includes('--stdio')) {
  runStdioCli().catch((err) => {
    console.error('[casulo-mcp] fatal stdio error:', err);
    process.exit(1);
  });
}
