/**
 * Минимальный MCP-сервер (Streamable HTTP, ответы JSON) на 127.0.0.1 со случайным токеном.
 * Нужен один клиент — Claude Code, которого запускает само приложение; поэтому без SSE и без сессий-подписок.
 * Методы: initialize, notifications/*, ping, tools/list, tools/call.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
/** Содержимое ответа инструмента: текст и картинки (PNG base64). */
export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface ToolResult { content: ToolContent[]; isError?: boolean }
export type ToolHandler = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;

const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 4 * 1024 * 1024;

export class McpHttpServer {
  readonly token = randomBytes(24).toString('hex');
  #server: Server | null = null;
  #port = 0;

  constructor(readonly name: string, readonly version: string, readonly tools: ToolDef[], readonly handler: ToolHandler, readonly instructions = '') {}

  get url() { return `http://127.0.0.1:${this.#port}/mcp`; }

  /** Конфиг для `claude --mcp-config`. */
  config(serverName = this.name) {
    return { mcpServers: { [serverName]: { type: 'http', url: this.url, headers: { Authorization: `Bearer ${this.token}` } } } };
  }

  async start(): Promise<void> {
    if (this.#server) return;
    this.#server = createServer((req, res) => void this.#handle(req, res));
    await new Promise<void>((resolve, reject) => {
      this.#server!.once('error', reject);
      this.#server!.listen(0, '127.0.0.1', () => resolve());
    });
    this.#port = (this.#server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const s = this.#server;
    this.#server = null;
    if (s) await new Promise<void>((r) => { s.closeAllConnections?.(); s.close(() => r()); });
  }

  #authorized(req: IncomingMessage): boolean {
    const got = Buffer.from(String(req.headers.authorization ?? ''));
    const want = Buffer.from(`Bearer ${this.token}`);
    return got.length === want.length && timingSafeEqual(got, want);
  }

  async #handle(req: IncomingMessage, res: ServerResponse) {
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (!req.url?.startsWith('/mcp')) return send(404, { error: 'not found' });
    // защита от запросов из браузера: только локальный Host и токен
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(String(req.headers.host ?? ''))) return send(403, { error: 'host' });
    if (!this.#authorized(req)) return send(401, { error: 'unauthorized' });
    if (req.method === 'GET') return send(405, undefined, { Allow: 'POST, DELETE' }); // потока от сервера нет
    if (req.method === 'DELETE') return send(200);
    if (req.method !== 'POST') return send(405);
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) return send(413, { error: 'too large' });
    }
    let msg: unknown;
    try { msg = JSON.parse(raw); } catch { return send(400, rpcError(null, -32700, 'parse error')); }
    const batch = Array.isArray(msg);
    const items = (batch ? msg : [msg]) as Rpc[];
    const out: unknown[] = [];
    for (const m of items) {
      const r = await this.#rpc(m);
      if (r) out.push(r);
    }
    if (!out.length) return send(202);
    send(200, batch ? out : out[0], { 'Mcp-Session-Id': 'innerlight' });
  }

  async #rpc(m: Rpc): Promise<unknown | null> {
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return rpcError(null, -32600, 'invalid request');
    const isNotification = m.id === undefined || m.id === null;
    if (typeof m.method !== 'string') return isNotification ? null : rpcError(m.id, -32600, 'no method'); // ответы клиента нам не нужны
    if (isNotification) return null;
    try {
      switch (m.method) {
        case 'initialize': {
          const asked = String((m.params as { protocolVersion?: string } | undefined)?.protocolVersion ?? '');
          return ok(m.id, {
            protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: this.name, version: this.version },
            ...(this.instructions ? { instructions: this.instructions } : {}),
          });
        }
        case 'ping': return ok(m.id, {});
        case 'tools/list': return ok(m.id, { tools: this.tools });
        case 'tools/call': {
          const p = (m.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
          if (!p.name || !this.tools.some((t) => t.name === p.name)) return rpcError(m.id, -32602, `нет инструмента ${p.name}`);
          try {
            return ok(m.id, await this.handler(p.name, p.arguments ?? {}));
          } catch (e) {
            return ok(m.id, { content: [{ type: 'text', text: `Ошибка: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
          }
        }
        default: return rpcError(m.id, -32601, `метод ${m.method} не поддерживается`);
      }
    } catch (e) {
      return rpcError(m.id, -32603, e instanceof Error ? e.message : String(e));
    }
  }
}

interface Rpc { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown }
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
