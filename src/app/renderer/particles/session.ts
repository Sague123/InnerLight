/**
 * Сессия редактора частиц: состояние вида, общее для четырёх панелей пространства «Частицы»
 * (выбор, отрезок превью, вид камеры, игра превью, положение орбиты, замер fps).
 *
 * Живёт рядом с моделью приложения, а не в React: панели можно закрывать, переставлять, выносить в отдельное окно
 * и уходить в «Монтаж» / «Сцену» — при возврате всё на месте. В документ ничего из этого не попадает: кадр от вида не зависит.
 */
import type { AppModel } from '../model.js';
import { clampRange, loopTime, shotSpan, snapFrame, type EditorPick, type Span } from './editor-state.js';

export type ViewMode = 'orbit' | 'camera';

export class ParticleSession {
  pick: EditorPick | null = null;
  /** Отрезок превью (секунды клипа или открытой композиции); null — весь шот. */
  range: Span | null = null;
  /** Чьи это секунды: у главной и у каждой композиции время своё. */
  #rangeScene = 'main';
  mode: ViewMode = 'orbit';
  playing = false;
  /** Игра: с какого момента и когда (performance.now) пущены часы превью. */
  from = 0;
  started = 0;
  /** Орбита превью: позиция камеры и точка, вокруг которой крутимся. null — вписать систему. */
  orbit: { pos: [number, number, number]; target: [number, number, number] } | null = null;
  /** Кадров в секунду, которые превью действительно нарисовало за последнюю секунду (0 — стоит). */
  fps = 0;
  /** Что видно в превью сейчас: число частиц по id эмиттера. */
  counts: Record<string, number> = {};
  /** Время превью меняется каждый кадр — подписчики (таймлайн) двигают плейхед без перерисовки React. */
  readonly #frame = new Set<(t: number) => void>();

  constructor(readonly model: AppModel) {}

  /** Отрезок, по которому крутится превью: внутри открытого шота, не короче двух кадров. */
  span(shotId: string): { shot: Span; range: Span; fps: number } | null {
    const doc = this.model.renderDoc; // открытая композиция — как шот от нуля
    const shot = doc && shotSpan(doc, shotId);
    if (!doc || !shot) return null;
    const fps = doc.comp.fps;
    return { shot, range: clampRange(this.#rangeScene === this.model.compositionViewKey ? this.range : null, shot, fps), fps };
  }

  /** Время превью: при игре — свои часы по кругу в отрезке; иначе — плейхед проекта внутри шота. */
  time(shotId: string): number {
    const s = this.span(shotId);
    if (!s) return this.model.time;
    if (this.playing) return snapFrame(loopTime(s.range, this.from, (performance.now() - this.started) / 1000), s.fps);
    return Math.max(s.shot.a, Math.min(s.shot.b - 1 / s.fps, this.model.time));
  }

  /** Играть / пауза. Пауза ставит плейхед проекта на показанный кадр — ключи из инспектора лягут туда же. */
  toggle(shotId: string) {
    if (this.playing) {
      const t = this.time(shotId);
      this.playing = false;
      this.model.seek(t);
    } else {
      this.from = this.time(shotId);
      this.started = performance.now();
      this.playing = true;
    }
    this.model.changed();
  }
  /** К началу отрезка. */
  restart(shotId: string) {
    const s = this.span(shotId);
    if (!s) return;
    if (this.playing) { this.from = s.range.a; this.started = performance.now(); }
    else this.model.seek(s.range.a);
    this.model.renderNow();
  }
  /** Скраб: на кадр t (внутри шота). При игре часы превью продолжают с этого места. */
  seek(shotId: string, t: number) {
    const s = this.span(shotId);
    if (!s) return;
    const tt = snapFrame(Math.max(s.shot.a, Math.min(s.shot.b - 1 / s.fps, t)), s.fps);
    if (this.playing) { this.from = tt; this.started = performance.now(); }
    this.model.seek(tt);
    this.model.renderNow();
  }
  setRange(r: Span | null) { this.range = r; this.#rangeScene = this.model.compositionViewKey; this.model.changed(); this.model.renderNow(); }
  setMode(m: ViewMode) { this.mode = m; this.model.changed(); this.model.renderNow(); }
  setPick(p: EditorPick) { this.pick = p; this.model.changed(); }

  onFrame(fn: (t: number) => void) { this.#frame.add(fn); return () => { this.#frame.delete(fn); }; }
  frame(t: number) { for (const fn of this.#frame) fn(t); }
}

const sessions = new WeakMap<AppModel, ParticleSession>();
/** Сессия редактора частиц этой модели (одна на окно приложения). */
export function sessionOf(model: AppModel): ParticleSession {
  let s = sessions.get(model);
  if (!s) sessions.set(model, (s = new ParticleSession(model)));
  return s;
}
