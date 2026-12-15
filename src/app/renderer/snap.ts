/**
 * Привязки — одна служба для всех таймлайнов и Graph Editor. Кандидаты: метки, края шотов и аудиоклипов, ключи,
 * плейхед, вход и выход отрезка, начало и конец проекта; вдали от них — сетка долей (как раньше).
 * Чистая функция над документом: интерфейс только спрашивает «куда прилипнет время t» и рисует, к чему прилипло.
 */
import { clipSpan } from '../../core/audio.js';
import type { ParamT, ProjectDoc } from '../../core/schema.js';
import { rangeOf } from '../../core/range.js';
import { beatLength, resolveTime, timeContext } from '../../core/time.js';
import { shotSpans, snapTime } from './timeline-math.js';

export type SnapKind = 'marker' | 'edge' | 'key' | 'playhead' | 'range' | 'bounds' | 'beat' | 'frame';
export interface SnapTarget { t: number; kind: SnapKind; label: string }
/** Что не считать целью: то, что человек сейчас тянет. */
export interface SnapExclude { /** Целые виды целей: вход/выход отрезка и границы проекта, пока тянут их самих. */ kinds?: ReadonlySet<SnapKind>; shots?: ReadonlySet<string>; audio?: ReadonlySet<string>; markers?: ReadonlySet<string>; keys?: ReadonlySet<string> }
export interface SnapContext {
  doc: ProjectDoc;
  playhead: number;
  /** Длина файла звука (для края клипа «до конца файла»). */
  fileDur?: (file: string | null) => number | undefined;
}
export interface SnapQuery {
  /** Время, которое хотят поставить (положение захваченной точки). */
  t: number;
  /** Пикселей на секунду: радиус притяжения — 8 px. */
  zoom: number;
  /** Сетка долей, если рядом нет объектов: 1 — доли, 2 — восьмые, 4 — шестнадцатые; 0 — без сетки. */
  division: number;
  /**
   * Смещения других краёв перетаскиваемого объекта от захваченной точки: у клипа длиной L, схваченного за начало, это [0, L] —
   * тогда прилипнуть может и конец. По умолчанию [0].
   */
  offsets?: readonly number[];
  exclude?: SnapExclude;
  /** Ключи какого шота привязывать (в «Сцене»); null — ключи не берём (монтаж, где ключей не видно). */
  keysOfShot?: string | null;
  radiusPx?: number;
}
export interface SnapResult { t: number; hit: SnapTarget | null }

/** Порядок важности при одинаковом расстоянии: метка и край клипа важнее ключа, ключ — важнее плейхеда. */
const PRIORITY: Record<SnapKind, number> = { marker: 0, edge: 1, range: 2, bounds: 3, key: 4, playhead: 5, beat: 6, frame: 7 };

const instKeys = (params: Record<string, ParamT>, base: string, tc: ReturnType<typeof timeContext>, skip: ReadonlySet<string> | undefined, out: SnapTarget[], what: string) => {
  for (const [name, p] of Object.entries(params)) {
    for (const k of p.keys) {
      if (skip?.has(`${base}/params/${name}#${k.id}`)) continue;
      out.push({ t: resolveTime(tc, k.time), kind: 'key', label: `ключ · ${what}` });
    }
  }
};

/** Все цели привязки (без сетки долей). */
export function snapTargets(ctx: SnapContext, ex: SnapExclude = {}, keysOfShot: string | null = null): SnapTarget[] {
  const { doc } = ctx;
  const tc = timeContext(doc), out: SnapTarget[] = [];
  out.push({ t: 0, kind: 'bounds', label: 'начало проекта' }, { t: doc.comp.duration, kind: 'bounds', label: 'конец проекта' });
  out.push({ t: ctx.playhead, kind: 'playhead', label: 'плейхед' });
  const r = rangeOf(doc);
  if (r) out.push({ t: r.a, kind: 'range', label: 'вход отрезка' }, { t: r.b, kind: 'range', label: 'выход отрезка' });
  for (const m of doc.markers) if (!ex.markers?.has(m.id)) out.push({ t: resolveTime(tc, m.time), kind: 'marker', label: `метка${m.name ? ` «${m.name}»` : ''}` });
  for (const { shot, start, end } of shotSpans(doc)) {
    if (ex.shots?.has(shot.id)) continue;
    out.push({ t: start, kind: 'edge', label: `начало «${shot.name}»` }, { t: end, kind: 'edge', label: `конец «${shot.name}»` });
  }
  for (const c of doc.audio) {
    if (ex.audio?.has(c.id)) continue;
    const sp = clipSpan(c, ctx.fileDur?.(c.file));
    out.push({ t: sp.a, kind: 'edge', label: `начало «${c.name}»` });
    if (Number.isFinite(sp.b)) out.push({ t: sp.b, kind: 'edge', label: `конец «${c.name}»` });
  }
  if (keysOfShot) {
    const shot = doc.shots.find((s) => s.id === keysOfShot);
    if (shot) {
      const base = `shots/${shot.id}`;
      instKeys(shot.params, base, tc, ex.keys, out, shot.name);
      for (const i of shot.post) instKeys(i.params, `${base}/post/${i.id}`, tc, ex.keys, out, `${shot.name} · пост`);
      for (const l of shot.layers) {
        instKeys(l.params, `${base}/layers/${l.id}`, tc, ex.keys, out, l.name);
        for (const i of l.stack) instKeys(i.params, `${base}/layers/${l.id}/stack/${i.id}`, tc, ex.keys, out, l.name);
      }
    }
  }
  return ex.kinds ? out.filter((x) => !ex.kinds!.has(x.kind)) : out;
}

/** Куда прилипнет время q.t. hit — к чему прилипло (для подсказки на таймлайне); null — свободно. */
export function snapTo(ctx: SnapContext, q: SnapQuery): SnapResult {
  const offsets = q.offsets?.length ? q.offsets : [0];
  const radius = (q.radiusPx ?? 8) / Math.max(1e-6, q.zoom);
  const targets = snapTargets(ctx, q.exclude, q.keysOfShot ?? null);
  let best: { d: number; target: SnapTarget; off: number } | null = null;
  for (const off of offsets) {
    for (const tg of targets) {
      const d = Math.abs(q.t + off - tg.t);
      if (d > radius) continue;
      if (!best || d < best.d - 1e-9 || (Math.abs(d - best.d) <= 1e-9 && PRIORITY[tg.kind] < PRIORITY[best.target.kind])) best = { d, target: tg, off };
    }
  }
  if (best) return { t: Math.max(0, best.target.t - best.off), hit: best.target };
  // сильно приблизили (кадр шире 14 px) — вдали от объектов привязка к кадрам, долями уже не поймать точно
  if (q.zoom / ctx.doc.comp.fps >= 14) {
    const f = Math.round(q.t * ctx.doc.comp.fps) / ctx.doc.comp.fps;
    return { t: Math.max(0, f), hit: { t: f, kind: 'frame', label: `кадр ${Math.round(f * ctx.doc.comp.fps)}` } };
  }
  if (q.division > 0) {
    let g: { d: number; t: number; off: number } | null = null;
    for (const off of offsets) {
      const gt = snapTime(ctx.doc.grid, q.t + off, q.division);
      const d = Math.abs(gt - (q.t + off));
      if (!g || d < g.d) g = { d, t: gt, off };
    }
    const grid = ctx.doc.grid, k = (g!.t - grid.downbeat) / beatLength(grid.bpm);
    const whole = Math.abs(k - Math.round(k)) < 1e-6;
    return { t: Math.max(0, g!.t - g!.off), hit: { t: g!.t, kind: 'beat', label: whole ? 'доля' : 'сетка' } };
  }
  return { t: Math.round(q.t * 1000) / 1000, hit: null };
}
