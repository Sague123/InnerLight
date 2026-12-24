import { AgentBridge, type BeatTitlesTarget } from '../../../core/agent/bridge.js';
import type { InnerlightApi } from '../../preload/preload.js';

/** Trusted in-window controller. No provider gets the ability to approve its own scope. */
export class AgentConnection {
  #unsubscribe: (() => void) | null = null;
  #starting: Promise<unknown> | null = null;
  #closed = false;
  constructor(readonly bridge: AgentBridge, private readonly api: InnerlightApi,
    private readonly renderFrame: (time: number, width: number) => Promise<{ status: 'ready'; frame: string } | { status: 'stale' } | { status: 'error'; message: string }>,
    private readonly cancelFrame: () => void) {}
  async start() {
    if (this.#closed || this.#unsubscribe) throw new Error('Сессия уже закрыта или запущена');
    const state = this.bridge.state();
    if (!state.ok || !state.task) throw new Error('Сначала начните задачу и подтвердите область доступа');
    this.#unsubscribe = this.api.onAgentCall(async ({ id, method, args }) => {
      let result: unknown;
      try {
        switch (method) {
          case 'state': result = this.bridge.state(); break;
          case 'catalog': result = this.bridge.catalog(); break;
          case 'commandsDryRun': result = this.bridge.commandsDryRun(args[0]); break;
          case 'commandsApply': result = this.bridge.commandsApply(args[0], args[1] as number); break;
          case 'renderFrame': {
            const before = this.bridge.state(), time = args[0] as number, width = args[1] as number;
            if (!before.ok) { result = before; break; }
            if (time > before.project.duration) { result = { ok: false, error: { code: 'invalid', message: 'Время за пределами проекта' } }; break; }
            const frame = await this.renderFrame(time, width);
            const after = this.bridge.state();
            if (!after.ok || after.seq !== before.seq || frame.status === 'stale') { result = { ok: false, error: { code: 'conflict', message: 'Кадр устарел или задача завершена' } }; break; }
            if (frame.status === 'error') { result = { ok: false, error: { code: 'invalid', message: frame.message } }; break; }
            const prefix = 'data:image/png;base64,';
            result = frame.frame.startsWith(prefix) ? { ok: true, png: frame.frame.slice(prefix.length) } : { ok: false, error: { code: 'invalid', message: 'Не удалось получить PNG' } };
            break;
          }
          case 'requestAccess': result = this.bridge.requestAccess(args[0] as string, args[1] as string); break;
          case 'dryRun': result = this.bridge.dryRun(args[0], args[1] as BeatTitlesTarget); break;
          case 'apply': result = this.bridge.apply(args[0], args[1] as BeatTitlesTarget, args[2] as number); break;
          default: result = { ok: false, error: { code: 'invalid', message: 'Неизвестная операция' } };
        }
      } catch { result = { ok: false, error: { code: 'invalid', message: 'Не удалось выполнить операцию' } }; }
      void this.api.agentResult(id, result);
    });
    const starting = this.api.agentStart(); this.#starting = starting;
    try {
      const config = await starting;
      if (this.#closed) { await this.api.agentStop(); throw new Error('Сессия остановлена'); }
      return config;
    } catch (error) {
      this.bridge.stop(); this.#unsubscribe?.(); this.#unsubscribe = null;
      throw error;
    } finally { this.#starting = null; }
  }
  async stop() {
    if (this.#closed) return;
    this.#closed = true;
    this.cancelFrame();
    this.bridge.stop();
    try { if (this.#starting) await this.#starting.catch(() => {}); await this.api.agentStop(); }
    finally { this.#unsubscribe?.(); this.#unsubscribe = null; }
  }
}
