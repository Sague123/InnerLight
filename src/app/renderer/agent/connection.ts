import { AgentBridge, type BeatTitlesTarget } from '../../../core/agent/bridge.js';
import type { InnerlightApi } from '../../preload/preload.js';

/** Trusted in-window controller. No provider gets the ability to approve its own scope. */
export class AgentConnection {
  #unsubscribe: (() => void) | null = null;
  #starting: Promise<unknown> | null = null;
  #closed = false;
  constructor(readonly bridge: AgentBridge, private readonly api: InnerlightApi) {}
  async start() {
    if (this.#closed || this.#unsubscribe) throw new Error('Сессия уже закрыта или запущена');
    const state = this.bridge.state();
    if (!state.ok || !state.task) throw new Error('Сначала начните задачу и подтвердите область доступа');
    this.#unsubscribe = this.api.onAgentCall(({ id, method, args }) => {
      let result: unknown;
      try {
        switch (method) {
          case 'state': result = this.bridge.state(); break;
          case 'catalog': result = this.bridge.catalog(); break;
          case 'commandsDryRun': result = this.bridge.commandsDryRun(args[0]); break;
          case 'commandsApply': result = this.bridge.commandsApply(args[0], args[1] as number); break;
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
    this.bridge.stop();
    try { if (this.#starting) await this.#starting.catch(() => {}); await this.api.agentStop(); }
    finally { this.#unsubscribe?.(); this.#unsubscribe = null; }
  }
}
