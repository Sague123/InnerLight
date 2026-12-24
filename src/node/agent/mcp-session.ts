import { z } from 'zod';
import { AgentBridge, BeatTitlesSettings } from '../../core/agent/bridge.js';
import { McpHttpServer, type ToolDef, type ToolResult } from '../mcp-http.js';

/** A local, short-lived MCP facade for the in-process bridge. It does not launch a provider. */
const Target = z.object({ scene: z.string().min(1).max(256), layers: z.array(z.string().min(1).max(128)).min(1).max(100), marker: z.string().min(1).max(128) }).strict();
const Envelope = z.object({ settings: BeatTitlesSettings, target: Target }).strict();
const Apply = Envelope.extend({ expectedSeq: z.number().int().nonnegative() }).strict();
const Request = z.object({ path: z.string().min(1).max(512), reason: z.string().min(1).max(500) }).strict();
const Empty = z.object({}).strict();
const Commands = z.object({ commands: z.array(z.unknown()).min(1).max(100) }).strict();
const ApplyCommands = Commands.extend({ expectedSeq: z.number().int().nonnegative() }).strict();
const Frame = z.object({ time: z.number().finite().min(0), width: z.number().int().min(160).max(768).default(480) }).strict();
const schema = (value: z.ZodType): Record<string, unknown> => z.toJSONSchema(value) as Record<string, unknown>;
const invalid = () => ({ ok: false as const, error: { code: 'invalid', message: 'Неверные параметры инструмента' } });
const defs: ToolDef[] = [
  { name: 'get_state', description: 'Текущее состояние открытого проекта и задачи.', inputSchema: schema(Empty) },
  { name: 'command_catalog', description: 'Версионируемый каталог разрешённых команд и параметров.', inputSchema: schema(Empty) },
  { name: 'commands_dry_run', description: 'Проверить пакет без изменения проекта.', inputSchema: schema(Commands) },
  { name: 'commands_apply', description: 'Применить проверенный пакет одной транзакцией.', inputSchema: schema(ApplyCommands) },
  { name: 'render_frame', description: 'По явному запросу вернуть локальный PNG кадра главного таймлайна; время в секундах.', inputSchema: schema(Frame) },
  { name: 'request_access', description: 'Попросить пользователя разрешить конкретный путь.', inputSchema: schema(Request) },
  { name: 'beat_titles_dry_run', description: 'Проверить типизированный инструмент без изменения проекта.', inputSchema: schema(Envelope) },
  { name: 'beat_titles_apply', description: 'Одна транзакция, только после проверки с той же версией проекта.', inputSchema: schema(Apply) },
];
const result = (value: { ok: boolean }): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }], ...(!value.ok ? { isError: true } : {}) });
type Awaitable<T> = T | Promise<T>;
export interface AgentEndpoint {
  state(): Awaitable<ReturnType<AgentBridge['state']>>;
  catalog(): Awaitable<ReturnType<AgentBridge['catalog']>>;
  commandsDryRun(...args: Parameters<AgentBridge['commandsDryRun']>): Awaitable<ReturnType<AgentBridge['commandsDryRun']>>;
  commandsApply(...args: Parameters<AgentBridge['commandsApply']>): Awaitable<ReturnType<AgentBridge['commandsApply']>>;
  renderFrame?(time: number, width: number): Awaitable<{ ok: true; png: string } | { ok: false; error: { code: string; message: string } }>;
  requestAccess(...args: Parameters<AgentBridge['requestAccess']>): Awaitable<ReturnType<AgentBridge['requestAccess']>>;
  dryRun(...args: Parameters<AgentBridge['dryRun']>): Awaitable<ReturnType<AgentBridge['dryRun']>>;
  apply(...args: Parameters<AgentBridge['apply']>): Awaitable<ReturnType<AgentBridge['apply']>>;
  stop(): Awaitable<void>;
}
export class AgentMcpSession {
  readonly #server: McpHttpServer;
  #closed = false;
  #started = false;
  constructor(readonly bridge: AgentEndpoint) {
    this.#server = new McpHttpServer('innerlight-agent', '1', defs, async (name, args) => {
      if (this.#closed) return result({ ok: false });
      if (name === 'get_state') {
        const p = Empty.safeParse(args); return result(p.success ? await bridge.state() : invalid());
      }
      if (name === 'command_catalog') {
        const p = Empty.safeParse(args); return result(p.success ? await bridge.catalog() : invalid());
      }
      if (name === 'commands_dry_run') {
        const p = Commands.safeParse(args); return result(p.success ? await bridge.commandsDryRun(p.data.commands) : invalid());
      }
      if (name === 'commands_apply') {
        const p = ApplyCommands.safeParse(args); return result(p.success ? await bridge.commandsApply(p.data.commands, p.data.expectedSeq) : invalid());
      }
      if (name === 'render_frame') {
        const p = Frame.safeParse(args);
        if (!p.success) return result(invalid());
        if (!bridge.renderFrame) { const unavailable = { ok: false, error: { code: 'unavailable', message: 'Рендерер недоступен' } }; return result(unavailable); }
        const frame = await bridge.renderFrame(p.data.time, p.data.width);
        return frame.ok ? { content: [{ type: 'image', data: frame.png, mimeType: 'image/png' }, { type: 'text', text: `Кадр главного таймлайна ${p.data.time} с` }] } : result(frame);
      }
      if (name === 'request_access') {
        const p = Request.safeParse(args); return result(p.success ? await bridge.requestAccess(p.data.path, p.data.reason) : invalid());
      }
      if (name === 'beat_titles_dry_run') {
        const p = Envelope.safeParse(args); return result(p.success ? await bridge.dryRun(p.data.settings, p.data.target) : invalid());
      }
      if (name === 'beat_titles_apply') {
        const p = Apply.safeParse(args); return result(p.success ? await bridge.apply(p.data.settings, p.data.target, p.data.expectedSeq) : invalid());
      }
      return result({ ok: false });
    });
  }
  async start() { if (this.#closed) throw new Error('Сессия закрыта'); await this.#server.start(); this.#started = true; }
  /** Only the trusted caller may hand this configuration to an authorized local client. */
  config() { if (this.#closed || !this.#started) throw new Error('Сессия не запущена'); return this.#server.config(); }
  async stop() { if (this.#closed) return; this.#closed = true; try { await this.bridge.stop(); } finally { await this.#server.stop(); } }
}
