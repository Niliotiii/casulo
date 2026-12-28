import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openDatabase } from '../../src/db/schema.js';
import { CasuloRepository } from '../../src/db/repository.js';
import { ArtifactStore } from '../../src/storage/artifacts.js';
import {
  createCasuloMcpServer,
  createMcpHttpHandler,
  type McpToolDeps,
} from '../../src/mcp/server.js';
import { InternalMcpClient, McpToolCallError } from '../../src/mcp/client.js';
import { HOOK_FORMULAS, type PickTopicOutput } from '../../src/mcp/tools/pick-topic.js';

const EXPECTED_TOOL_NAMES = [
  'pick_topic',
  'research_topic',
  'write_script_and_storyboard',
  'generate_narration',
  'generate_scene_visual',
  'render_short',
  'submit_for_approval',
  'publish_youtube_short',
] as const;

function createTestDeps(overrides: Partial<McpToolDeps> = {}): McpToolDeps {
  const repo = new CasuloRepository(openDatabase(':memory:'));
  const store = new ArtifactStore(path.join(os.tmpdir(), `casulo-mcp-test-${Date.now()}`));

  const gemini = {
    generateStructuredJson: vi.fn().mockResolvedValue({
      topic: 'O colapso da Internet por 24 horas',
      hookExample: `${HOOK_FORMULAS[0]} a internet global parasse por 24 horas?`,
      angle: 'Impacto imediato em pagamentos, hospitais e logística',
      rationale: 'Tema de alto apelo especulativo',
    }),
    researchWithSearch: vi.fn(),
    generateImage1k: vi.fn(),
  };

  return {
    repo,
    store,
    gemini: gemini as never,
    tts: { name: 'mock-tts', synthesize: vi.fn() } as never,
    youtube: { uploadShort: vi.fn() } as never,
    musicDir: path.join(os.tmpdir(), 'casulo-music-empty'),
    notifyOwner: vi.fn().mockResolvedValue({ telegramMessageId: 1 }),
    ...overrides,
  };
}

describe('casulo-mcp server and InternalMcpClient', () => {
  const cleanupCallbacks: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanupCallbacks.length > 0) {
      const fn = cleanupCallbacks.pop()!;
      await fn();
    }
  });

  it('registers all 8 exact tools when connected via InMemoryTransport', async () => {
    const server = createCasuloMcpServer(createTestDeps());
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanupCallbacks.push(async () => {
      await client.close();
      await server.close();
    });

    const { tools } = await client.listTools();
    const toolNames = tools.map((t) => t.name).sort();
    expect(toolNames).toEqual([...EXPECTED_TOOL_NAMES].sort());
  });

  it('executes tools end-to-end through InternalMcpClient and throws McpToolCallError on tool errors', async () => {
    const deps = createTestDeps();
    const mcpClient = new InternalMcpClient({
      mode: 'in-memory',
      server: createCasuloMcpServer(deps),
    });

    await mcpClient.connect();
    cleanupCallbacks.push(() => mcpClient.close());

    const listed = await mcpClient.listTools();
    expect(listed.map((t) => t.name)).toEqual(expect.arrayContaining([...EXPECTED_TOOL_NAMES]));

    const picked = await mcpClient.callTool<PickTopicOutput>('pick_topic', {
      category: 'tecnologia',
    });
    expect(picked.category).toBe('tecnologia');
    expect(picked.topic).toBe('O colapso da Internet por 24 horas');
    expect(HOOK_FORMULAS).toContain(picked.hookFormula);

    const failingDeps = createTestDeps({
      gemini: {
        generateStructuredJson: vi.fn().mockRejectedValue(new Error('Gemini upstream timeout')),
      } as never,
    });
    const failingClient = new InternalMcpClient({
      mode: 'in-memory',
      server: createCasuloMcpServer(failingDeps),
    });
    await failingClient.connect();
    cleanupCallbacks.push(() => failingClient.close());

    await expect(failingClient.callTool('pick_topic', {})).rejects.toThrow(McpToolCallError);
    await expect(failingClient.callTool('pick_topic', {})).rejects.toThrow(/Gemini upstream timeout/);
  });

  it('rejects requests without valid Bearer token with HTTP 401 and serves authorized MCP requests', async () => {
    const bearerToken = 'super-secret-casulo-token';
    const handler = createMcpHttpHandler(
      () => createCasuloMcpServer(createTestDeps()),
      bearerToken,
    );

    const httpServer = http.createServer((req, res) => {
      void handler(req, res);
    });

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    cleanupCallbacks.push(
      () =>
        new Promise<void>((resolve, reject) => {
          httpServer.close((err) => (err ? reject(err) : resolve()));
        }),
    );

    const address = httpServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected ephemeral TCP port');
    }
    const baseUrl = `http://127.0.0.1:${address.port}/mcp`;

    // Missing Authorization header -> 401
    const missingAuthRes = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(missingAuthRes.status).toBe(401);

    // Wrong scheme -> 401
    const wrongSchemeRes = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${bearerToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(wrongSchemeRes.status).toBe(401);

    // Wrong token (same length & different length) -> 401
    const wrongTokenRes = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-token-value',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(wrongTokenRes.status).toBe(401);

    // Valid Bearer token -> StreamableHTTPClientTransport connects and lists all 8 tools
    const client = new Client({ name: 'http-test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(baseUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      },
    });

    await client.connect(transport);
    cleanupCallbacks.push(async () => {
      await transport.close();
      await client.close();
    });

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOL_NAMES].sort());
  });

  it('connects over StdioClientTransport to casulo-mcp --stdio and lists all 8 tools', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'casulo-stdio-test-'));
    cleanupCallbacks.push(() => fs.rm(tmpDir, { recursive: true, force: true }));

    const stdioClient = InternalMcpClient.stdio({
      env: {
        GEMINI_API_KEY: 'test-gemini-key',
        TELEGRAM_BOT_TOKEN: 'test-telegram-token',
        TELEGRAM_OWNER_CHAT_ID: '123456',
        DATA_DIR: tmpDir,
      },
    });

    await expect(stdioClient.callTool('pick_topic', {})).rejects.toThrow(/not connected/i);

    await stdioClient.connect();
    cleanupCallbacks.push(async () => {
      await stdioClient.close();
      await stdioClient.close();
    });

    const tools = await stdioClient.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOL_NAMES].sort());
  }, 15_000);
});
