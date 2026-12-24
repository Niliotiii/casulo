import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

export type McpToolList = Awaited<ReturnType<Client['listTools']>>['tools'];

export interface ClientInfo {
  name: string;
  version: string;
}

export type InternalMcpClientOptions =
  | {
      mode: 'in-memory';
      server: McpServer;
      clientInfo?: ClientInfo;
    }
  | {
      mode: 'stdio';
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
      clientInfo?: ClientInfo;
    }
  | {
      mode: 'custom';
      transport: Transport;
      clientInfo?: ClientInfo;
    };

export class McpToolCallError extends Error {
  readonly toolName: string;
  readonly rawText: string;

  constructor(toolName: string, message: string, rawText = message) {
    super(`MCP tool "${toolName}" failed: ${message}`);
    this.name = 'McpToolCallError';
    this.toolName = toolName;
    this.rawText = rawText;
  }
}

function resolveDefaultStdioLaunch(): { command: string; args: string[] } {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const siblingJs = path.join(currentDir, 'server.js');
  if (fs.existsSync(siblingJs)) {
    return { command: process.execPath, args: [siblingJs, '--stdio'] };
  }
  const siblingTs = path.join(currentDir, 'server.ts');
  return { command: process.execPath, args: ['--import', 'tsx', siblingTs, '--stdio'] };
}

function extractTextFromContent(content: unknown): string {
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const item of content) {
    if (
      item &&
      typeof item === 'object' &&
      'type' in item &&
      item.type === 'text' &&
      'text' in item &&
      typeof item.text === 'string'
    ) {
      parts.push(item.text);
    }
  }
  return parts.join('\n');
}

const DEFAULT_TOOL_TIMEOUT_MS = 300_000;

export class InternalMcpClient {
  private readonly options: InternalMcpClientOptions;
  private readonly client: Client;
  private clientTransport?: Transport;
  private serverTransport?: Transport;
  private connected = false;

  constructor(options: InternalMcpClientOptions) {
    this.options = options;
    this.client = new Client(
      options.clientInfo ?? { name: 'casulo-internal-client', version: '1.0.0' },
    );
  }

  static inMemory(server: McpServer, clientInfo?: ClientInfo): InternalMcpClient {
    return new InternalMcpClient({ mode: 'in-memory', server, clientInfo });
  }

  static stdio(
    opts: Omit<Extract<InternalMcpClientOptions, { mode: 'stdio' }>, 'mode'> = {},
  ): InternalMcpClient {
    return new InternalMcpClient({ mode: 'stdio', ...opts });
  }

  async connect(): Promise<void> {
    if (this.connected) {
      return;
    }

    if (this.options.mode === 'in-memory') {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      this.clientTransport = clientTransport;
      this.serverTransport = serverTransport;
      await this.options.server.connect(serverTransport);
      await this.client.connect(clientTransport);
      this.connected = true;
      return;
    }

    if (this.options.mode === 'stdio') {
      const defaults = resolveDefaultStdioLaunch();
      const command = this.options.command ?? defaults.command;
      const args = this.options.args ?? defaults.args;
      const env = this.options.env
        ? { ...getDefaultEnvironment(), ...this.options.env }
        : undefined;
      const transport = new StdioClientTransport({
        command,
        args,
        ...(env ? { env } : {}),
        ...(this.options.cwd ? { cwd: this.options.cwd } : {}),
      });
      this.clientTransport = transport;
      await this.client.connect(transport);
      this.connected = true;
      return;
    }

    this.clientTransport = this.options.transport;
    await this.client.connect(this.options.transport);
    this.connected = true;
  }

  async listTools(): Promise<McpToolList> {
    this.assertConnected();
    const response = await this.client.listTools();
    return response.tools;
  }

  async callTool<T = unknown>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    this.assertConnected();
    const result = await this.client.callTool(
      {
        name,
        arguments: args,
      },
      undefined,
      { timeout: DEFAULT_TOOL_TIMEOUT_MS },
    );

    if (!('content' in result)) {
      return result.toolResult as T;
    }

    const text = extractTextFromContent(result.content);
    if (result.isError === true) {
      throw new McpToolCallError(name, text || 'Unknown tool execution error', text);
    }

    if (!text) {
      if (result.structuredContent !== undefined) {
        return result.structuredContent as T;
      }
      throw new McpToolCallError(name, 'Tool returned empty text content', '');
    }

    try {
      return JSON.parse(text) as T;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new McpToolCallError(name, `Invalid JSON tool response: ${message}`, text);
    }
  }

  async close(): Promise<void> {
    if (!this.connected && !this.clientTransport) {
      return;
    }
    this.connected = false;
    try {
      await this.client.close();
    } finally {
      if (this.options.mode === 'in-memory') {
        await this.options.server.close();
      }
      if (this.serverTransport) {
        await this.serverTransport.close();
      }
      this.clientTransport = undefined;
      this.serverTransport = undefined;
    }
  }

  private assertConnected(): void {
    if (!this.connected) {
      throw new Error('InternalMcpClient is not connected; call connect() first');
    }
  }
}
