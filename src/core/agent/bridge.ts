import { z } from 'zod';
import type { Store } from '../store.js';
import { resolveTime, timeContext } from '../time.js';
import { commandCatalog, validateAgentCommands } from './command-catalog.js';

/** The provider-independent first bridge; all mutations use the existing Store task boundary. */
export type AgentProvider = 'claude' | 'test';
export type BridgeError = { ok: false; error: { code: string; message: string } };
export type BridgeResult<T> = ({ ok: true } & T) | BridgeError;
const bad = (code: string, message: string): BridgeError => ({ ok: false, error: { code, message } });

// Only the reusable settings are stored; project-specific targets are supplied on each invocation.
export const BeatTitlesSettings = z.object({
  version: z.literal(1), kind: z.literal('beat-titles'),
  strength: z.number().finite().min(0).max(1), returnSeconds: z.number().finite().min(0.02).max(5),
}).strict();
export type BeatTitlesSettings = z.infer<typeof BeatTitlesSettings>;
export interface BeatTitlesTarget { scene: string; layers: string[]; marker: string }

export class AgentBridge {
  #taskId: string | null = null;
  #closed = false;
  #checkedBatch: { seq: number; value: string } | null = null;
  readonly #store: Store;
  constructor(readonly provider: AgentProvider, private readonly currentStore: () => Store | null, private readonly view: () => { time: number; composition: string | null; selection: unknown } = () => ({ time: 0, composition: null, selection: null })) {
    const store = currentStore();
    if (!store) throw new Error('Проект не открыт');
    this.#store = store;
  }
  private active(): BridgeError | null {
    if (this.#closed) return bad('stopped', 'Сессия остановлена');
    if (this.currentStore() !== this.#store) return bad('project_changed', 'Проект изменился; начните новую сессию');
    if (this.#taskId && this.#store.task?.id !== this.#taskId) return bad('task_changed', 'Задача уже закончена');
    return null;
  }
  state() {
    const error = this.active(); if (error) return error;
    const d = this.#store.doc;
    const layerState = (layer: typeof d.shots[number]['layers'][number]) => ({ id: layer.id, name: layer.name, type: layer.type,
      params: structuredClone(layer.params), effects: layer.stack.map(({ id, type, enabled, params }) => ({ id, type, enabled, params: structuredClone(params) })) });
    // No file paths, credentials, token, or raw project object cross this boundary.
    return { ok: true as const, seq: this.#store.seq, task: this.#store.task, view: structuredClone(this.view()),
      project: { duration: d.comp.duration, fps: d.comp.fps,
        markers: d.markers.map(({ id, name, time }) => ({ id, name, time })),
        shots: d.shots.map(({ id, name, start, end, comp, params, post, layers }) => ({ id, name, start, end, comp, params: structuredClone(params), post: structuredClone(post), layers: layers.map(layerState) })),
        compositions: d.compositions.map(({ id, name, kind, w, h, fps, duration, layers }) => ({ id, name, kind, w, h, fps, duration, layers: layers.map(layerState) })) } };
  }
  subscribe(listener: (event: { type: string; seq: number }) => void): () => void {
    return this.#store.subscribe((event) => { if (!this.active()) listener({ type: event.type, seq: this.#store.seq }); });
  }
  start(prompt: string, approvedPaths: string[] = []): BridgeResult<{ taskId: string }> {
    const error = this.active(); if (error) return error;
    if (this.#taskId) return bad('conflict', 'Задача уже запущена');
    const r = this.#store.startTask({ prompt, marks: approvedPaths });
    if (r.ok) this.#taskId = r.taskId;
    return r;
  }
  requestAccess(path: string, reason: string) {
    const error = this.active(); if (error) return error;
    if (!this.#taskId) return bad('no_task', 'Нет задачи');
    return this.#store.requestAccess({ path, reason });
  }
  private build(settings: unknown, target: BeatTitlesTarget): BridgeResult<{ commands: unknown[] }> {
    const parsed = BeatTitlesSettings.safeParse(settings);
    if (!parsed.success) return bad('invalid', 'Неверные параметры инструмента');
    if (!target || !/^(shots|compositions)\/[^/]+$/.test(target.scene) || !Array.isArray(target.layers) || !target.layers.length || target.layers.length > 100 || new Set(target.layers).size !== target.layers.length || typeof target.marker !== 'string') return bad('invalid', 'Выберите композицию, титры и метку');
    const [kind, id] = target.scene.split('/');
    const scene = kind === 'shots' ? this.#store.doc.shots.find((s) => s.id === id) : this.#store.doc.compositions.find((c) => c.id === id);
    const marker = this.#store.doc.markers.find((m) => m.id === target.marker);
    if (!scene || !marker) return bad('not_found', 'Композиция или метка не найдена');
    const markerTime = resolveTime(timeContext(this.#store.doc), marker.time);
    const commands: unknown[] = [];
    for (const layerId of target.layers) {
      const layer = scene.layers.find((l) => l.id === layerId);
      if (!layer || layer.type !== 'text2d') return bad('invalid', 'Инструмент поддерживает только существующие 2D-титры');
      const opacity = layer.params.opacity;
      if (opacity && (opacity.keys.length || opacity.behaviors.length || opacity.expr)) return bad('conflict', 'Прозрачность уже анимирована: сначала выберите другой параметр или слой');
      const base = typeof opacity?.value === 'number' ? opacity.value : 1;
      const targetPath = `${target.scene}/layers/${layer.id}/params/opacity`;
      const end = 'end' in scene ? resolveTime(timeContext(this.#store.doc), scene.end) : scene.duration;
      const start = 'start' in scene ? resolveTime(timeContext(this.#store.doc), scene.start) : 0;
      if (markerTime < start || markerTime + parsed.data.returnSeconds > end) return bad('invalid', 'Метка и возврат должны находиться внутри сцены');
      const lead = Math.min(0.1, markerTime - start);
      if (lead > 1e-6) commands.push({ type: 'set_key', target: targetPath, key: { time: { marker: marker.id, offset: -lead }, v: base, ease: 'linear' } });
      commands.push({ type: 'set_key', target: targetPath, key: { time: { marker: marker.id, offset: 0 }, v: base * (1 - parsed.data.strength), ease: 'linear' } },
        { type: 'set_key', target: targetPath, key: { time: { marker: marker.id, offset: parsed.data.returnSeconds }, v: base, ease: 'linear' } });
    }
    return { ok: true, commands };
  }
  dryRun(settings: unknown, target: BeatTitlesTarget): BridgeResult<{ seq: number; commandCount: number }> {
    const error = this.active(); if (error) return error;
    if (!this.#taskId) return bad('no_task', 'Нет задачи');
    const built = this.build(settings, target); if (!built.ok) return built;
    const result = this.#store.check({ author: 'claude', reason: 'Титры по битам', commands: built.commands });
    return result.ok ? { ok: true, seq: result.seq, commandCount: built.commands.length } : result;
  }
  catalog() { const error = this.active(); return error ?? { ok: true as const, catalog: commandCatalog() }; }
  commandsDryRun(input: unknown) {
    this.#checkedBatch = null;
    const error = this.active(); if (error) return error;
    if (!this.#taskId) return bad('no_task', 'Нет задачи');
    const parsed = validateAgentCommands(input); if (!parsed.ok) return parsed;
    const result = this.#store.check({ author: 'claude', reason: 'Пакет команд', commands: parsed.commands });
    if (!result.ok) return result;
    this.#checkedBatch = { seq: result.seq, value: JSON.stringify(parsed.commands) };
    return { ok: true as const, seq: result.seq, commandCount: parsed.commands.length };
  }
  commandsApply(input: unknown, expectedSeq: number) {
    const error = this.active(); if (error) return error;
    if (!this.#taskId) return bad('no_task', 'Нет задачи');
    if (this.#store.seq !== expectedSeq) return bad('conflict', 'Проект изменился: повторите проверку');
    const parsed = validateAgentCommands(input); if (!parsed.ok) return parsed;
    if (!this.#checkedBatch || this.#checkedBatch.seq !== expectedSeq || this.#checkedBatch.value !== JSON.stringify(parsed.commands)) return bad('conflict', 'Состав команд изменился: повторите проверку');
    this.#checkedBatch = null;
    return this.#store.dispatch({ author: 'claude', reason: 'Пакет команд', commands: parsed.commands });
  }
  /** Trusted UI only: an uncommitted project snapshot, never an MCP result. */
  preview(settings: unknown, target: BeatTitlesTarget, expectedSeq: number) {
    const error = this.active(); if (error) return error;
    if (!this.#taskId) return bad('no_task', 'Нет задачи');
    if (this.#store.seq !== expectedSeq) return bad('conflict', 'Проект изменился: повторите проверку');
    const built = this.build(settings, target); if (!built.ok) return built;
    return this.#store.preview({ author: 'claude', reason: 'Титры по битам', commands: built.commands });
  }
  apply(settings: unknown, target: BeatTitlesTarget, expectedSeq: number): BridgeResult<{ txId: string }> {
    const error = this.active(); if (error) return error;
    if (!this.#taskId) return bad('no_task', 'Нет задачи');
    if (this.#store.seq !== expectedSeq) return bad('conflict', 'Проект изменился: повторите проверку');
    const built = this.build(settings, target); if (!built.ok) return built;
    return this.#store.dispatch({ author: 'claude', reason: 'Титры по битам', commands: built.commands });
  }
  stop() {
    this.#checkedBatch = null;
    const error = this.active();
    if ((!error || error.error.code === 'project_changed') && this.#taskId && this.#store.task?.id === this.#taskId) this.#store.endTask();
    this.#closed = true;
  }
}
