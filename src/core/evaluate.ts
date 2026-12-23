/**
 * Расчёт кадра: evaluate(doc, t) → всё, что нужно рендеру, уже посчитанным.
 * Чистая функция: одно и то же (doc, t) всегда даёт один и тот же результат.
 * Её используют превью, экспорт и замеры Claude.
 *
 * Порядок для каждого параметра: базовое значение (или макрос) → ключи → поведения → выражение.
 */
import { clipOnsets } from './audio.js';
import { evalExpr, type ExprScope } from './expr.js';
import { getSpec, stackKind as kindIn, type NodeKind, type ParamSpec } from './registry.js';
import type { BehaviorT, CompSyncT, InstanceT, KeyT, LayerT, LocalCompositionT, MediaT, ParamT, ProjectDoc, ShotT, ValueT } from './schema.js';
import { camTrackParams, frameMidTime, layerStream, takeFrames, type StreamFrame } from './take.js';
import { lineTimes, lyricText } from './lyrics.js';
import { pathPoint, segmentProgress } from './curves.js';
import { beatLength, resolveTime, timeContext, type TimeContext } from './time.js';
import { integrate } from './timewarp.js';
import type { TextClock } from './text/clock.js';
import { isTextAnimator, TEXT_LAYER } from './text/specs.js';

/* ───────────── Кривые ───────────── */

export { EASES } from './curves.js';

/* ───────────── Интерполяция ───────────── */

const hexToRgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgbToHex = (c: number[]) => '#' + c.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('');

export function lerpValue(a: ValueT, b: ValueT, u: number): ValueT {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * u;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((x, i) => x + (b[i]! - x) * u);
  if (typeof a === 'string' && typeof b === 'string' && /^#[0-9a-f]{6}$/i.test(a) && /^#[0-9a-f]{6}$/i.test(b)) {
    const ca = hexToRgb(a), cb = hexToRgb(b);
    return rgbToHex(ca.map((x, i) => x + (cb[i]! - x) * u));
  }
  return u >= 1 ? b : a; // текст, флаги, списки — ступенькой
}

/* ───────────── Детерминированный шум ───────────── */

function hash(n: number): number {
  let x = Math.imul(n | 0, 0x27d4eb2d) ^ 0x165667b1;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
export function strHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
/** Гладкий 1D-шум в [-1, 1]. */
export function noise1(x: number, seed: number): number {
  const i = Math.floor(x), f = x - i;
  const a = hash(i * 7919 + seed) * 2 - 1, b = hash((i + 1) * 7919 + seed) * 2 - 1;
  const s = f * f * (3 - 2 * f);
  return a + (b - a) * s;
}

/* ───────────── Контекст расчёта ───────────── */

export interface EvalContext {
  doc: ProjectDoc;
  time: TimeContext;
  /** Значения макросов по пути параметра. */
  macroDrives: Map<string, number>;
  /** Кэш моментов событий для поведений-триггеров. */
  events: Map<string, number[]>;
  /** Кэш границ шотов (для local/dur в выражениях). */
  shotSpan: Map<string, [number, number]>;
  comps: Map<string, LocalCompositionT>;
  /** Файлы медиа по id (потоки записи: видео, последовательности, треки камеры). */
  media: Map<string, MediaT>;
  /** Когда начинаются и кончаются слои текста (по пути экземпляра). */
  textSpans: Map<string, TextSpan>;
}

export function evalContext(doc: ProjectDoc): EvalContext {
  const macroDrives = new Map<string, number>();
  for (const m of doc.macros) for (const d of m.drives) macroDrives.set(d.path, d.min + (d.max - d.min) * m.value);
  return { doc, time: timeContext(doc), macroDrives, events: new Map(), shotSpan: new Map(), comps: new Map(doc.compositions.map((c) => [c.id, c])), media: new Map(doc.media.map((m) => [m.id, m])), textSpans: new Map() };
}

/**
 * Откуда считать процедурное движение параметра: прежний путь (зерно шума) и сдвиг до времени клипа.
 * У обычных путей сдвига нет; у содержимого собранной композиции — из её origin и salt слоя.
 */
function phaseOf(ctx: EvalContext, path: string, track = false): { path: string; dt: number; lead: number; zero: number } {
  if (!path.startsWith('compositions/')) return { path, dt: 0, lead: 0, zero: 0 };
  const segs = path.split('/');
  const comp = ctx.comps.get(segs[1]!), o = comp?.origin;
  const salt = segs[2] === 'layers' ? comp?.layers.find((l) => l.id === segs[3])?.salt : undefined;
  const at = salt ? [salt, ...segs.slice(4)].join('/') : o ? [o.path, ...segs.slice(2)].join('/') : path;
  // эффект с часами трека получает уже время трека: сдвигать его не надо, а начало исходного шота — там же, на треке
  const dt = o?.time ?? 0, lead = o?.lead ?? 0;
  return track ? { path: at, dt: 0, lead, zero: dt + lead } : { path: at, dt, lead, zero: lead };
}

/**
 * «Часы: track» (контракт 25C): параметры эффекта идут по времени родительского таймлайна — там, где метки и плейхед, — а не
 * по времени сцены. На любой глубине вложенности это один и тот же реальный момент, поэтому и ключи хранятся во времени трека.
 */
export const onTrackClock = (inst: { params: Record<string, ParamT> }): boolean => inst.params.clock?.value === 'track';

/** Моменты событий для триггера: доли сетки, удары анализа, метки или заданные моменты. Отсортированы. */
export function eventTimes(ctx: EvalContext, params: Record<string, ValueT | undefined>): number[] {
  const source = (params.source as string) ?? 'beat';
  const key = JSON.stringify([source, params.division, params.markers, params.times, params.track]);
  const cached = ctx.events.get(key);
  if (cached) return cached;
  const { doc } = ctx;
  let out: number[] = [];
  if (source === 'beat') {
    const step = beatLength(doc.grid.bpm) * Math.max(0.125, Number(params.division ?? 1));
    for (let t = doc.grid.downbeat; t <= doc.comp.duration + 1e-9; t += step) out.push(t);
  } else if (source === 'kick' || source === 'snare' || source === 'hat' || source === 'bass') {
    const trackId = (params.track as string) || doc.grid.source;
    const tr = doc.audio.find((a) => a.id === trackId) ?? doc.audio.find((a) => a.analysis);
    out = tr?.analysis ? clipOnsets(tr, source) : [];
  } else if (source === 'markers') {
    const ids = String(params.markers ?? '').split(',').map((x) => x.trim()).filter(Boolean);
    out = doc.markers.filter((m) => !ids.length || ids.includes(m.id)).map((m) => resolveTime(ctx.time, m.time));
  } else if (source === 'times') {
    out = Array.isArray(params.times) ? [...params.times] : [];
  } else if (source === 'words') {
    out = doc.words.map((w) => resolveTime(ctx.time, w.t));
  }
  out.sort((a, b) => a - b);
  ctx.events.set(key, out);
  return out;
}

/** Последнее событие не позже t (двоичный поиск). */
function lastEvent(times: number[], t: number): number | undefined {
  let lo = 0, hi = times.length - 1, ans: number | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) { ans = times[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

function withDefaults(kind: NodeKind, type: string, params: Record<string, ValueT>): Record<string, ValueT> {
  const spec = getSpec(kind, type);
  const out: Record<string, ValueT> = {};
  if (spec) for (const [k, p] of Object.entries(spec.params)) out[k] = p.default as ValueT;
  return Object.assign(out, params);
}

/** Огибающая поведения в момент t: число (триггер 0…1) или смещение (wiggle). */
function applyBehavior(ctx: EvalContext, b: BehaviorT, v: ValueT, t: number, salt: string, real: number): ValueT {
  const p = withDefaults('behavior', b.type, b.params);
  const mask = (p.mask as number[]) ?? [1, 1, 1];
  const amount = Number(p.amount ?? 0);
  if (b.type === 'trigger') {
    // реакция на звук — по реальному времени трека, даже в замедленном шоте
    const ev = lastEvent(eventTimes(ctx, p), real);
    if (ev === undefined) return v;
    const dt = real - ev, attack = Number(p.attack), release = Number(p.release);
    const env = dt < attack ? dt / attack : Math.exp(-(dt - attack) / release);
    const k = env * amount;
    const mul = p.mode === 'multiply';
    if (typeof v === 'number') return mul ? v * (1 + k) : v + k;
    if (Array.isArray(v)) return v.map((x, i) => (mul ? x * (1 + k * (mask[i] ?? 1)) : x + k * (mask[i] ?? 1)));
    return v;
  }
  if (b.type === 'wiggle') {
    const seed = ctx.doc.comp.seed + strHash(salt + b.id);
    const freq = Number(p.freq), oct = Math.max(1, Math.min(4, Math.round(Number(p.octaves))));
    const sample = (axis: number) => {
      let s = 0, a = 1, f = freq, norm = 0;
      for (let o = 0; o < oct; o++) { s += a * noise1(t * f, seed + axis * 1013 + o * 7); norm += a; a *= 0.5; f *= 2; }
      return (s / norm) * amount;
    };
    if (typeof v === 'number') return v + sample(0);
    if (Array.isArray(v)) return v.map((x, i) => x + sample(i) * (mask[i] ?? 1));
    return v;
  }
  return v;
}

/**
 * Значение параметра в момент t. t — время сцены (ключи, wiggle, выражения); real — реальное время трека
 * (триггеры на доли, удары и метки). Вне замедленного шота они совпадают.
 */
export function evaluateParam(ctx: EvalContext, param: ParamT, t: number, path: string, realT?: number, track = false): ValueT {
  let v: ValueT = param.value;
  const macro = ctx.macroDrives.get(path);
  if (macro !== undefined && typeof v === 'number') v = macro;
  if (param.keys.length) {
    const keys = param.keys.map((k) => ({ k, s: resolveTime(ctx.time, k.time) })).sort((a, b) => a.s - b.s);
    const first = keys[0]!, last = keys[keys.length - 1]!;
    if (t <= first.s) v = first.k.v;
    else if (t >= last.s) v = last.k.v;
    else {
      let i = 0;
      while (keys[i + 1]!.s <= t) i++;
      const a = keys[i]!, b = keys[i + 1]!;
      const u = b.s > a.s ? (t - a.s) / (b.s - a.s) : 1;
      const p = segmentProgress(a.k, b.k, u);
      // путь в пространстве: у векторов с пространственными ручками — по кривой, иначе по прямой
      v = Array.isArray(a.k.v) && Array.isArray(b.k.v) && (a.k.sOut || b.k.sIn) && a.k.v.length === b.k.v.length
        ? pathPoint(a.k.v, b.k.v, a.k.sOut, b.k.sIn, p)
        : lerpValue(a.k.v, b.k.v, p);
    }
  }
  if (!param.behaviors.length && !param.expr) return v;
  const ph = phaseOf(ctx, path, track), real = realT ?? t + ph.dt;
  for (const b of param.behaviors) if (b.enabled) v = applyBehavior(ctx, b, v, t + ph.dt, ph.path, real);
  if (param.expr) v = applyExpr(ctx, param.expr, v, t, path, real, track);
  return v;
}

/** Выражение поверх значения. При ошибке — значение без выражения (кадр не падает). */
function applyExpr(ctx: EvalContext, src: string, v: ValueT, t: number, path: string, real?: number, track = false): ValueT {
  const isColor = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  if (typeof v !== 'number' && !Array.isArray(v) && !isColor) return v;
  try {
    const value = isColor ? hexToRgb(v as string).map((x) => x / 255) : (v as number | number[]);
    const r = evalExpr(src, exprScope(ctx, t, path, value, real, track));
    return isColor ? rgbToHex((r as number[]).map((x) => x * 255)) : r;
  } catch {
    return v;
  }
}

/** Ошибка выражения параметра в момент t (для инспектора) или null. */
export function exprRuntimeError(ctx: EvalContext, src: string, v: ValueT, t: number, path: string): string | null {
  if (typeof v !== 'number' && !Array.isArray(v) && !(typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v))) return 'выражения — только для чисел, векторов и цветов';
  try {
    const value = typeof v === 'string' ? hexToRgb(v).map((x) => x / 255) : (v as number | number[]);
    evalExpr(src, exprScope(ctx, t, path, value));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function exprScope(ctx: EvalContext, t: number, path: string, value: number | number[], realT?: number, track = false): ExprScope {
  const { doc } = ctx;
  const ph = phaseOf(ctx, path, track), real = realT ?? t + ph.dt;
  const shotId = /^(?:shots|compositions)\/([^/]+)/.exec(path)?.[1] ?? '';
  let span = ctx.shotSpan.get(shotId);
  if (!span) {
    const shot = doc.shots.find((s) => s.id === shotId);
    span = shot ? [resolveTime(ctx.time, shot.start), resolveTime(ctx.time, shot.end)] : [0, ctx.comps.get(shotId)?.duration ?? doc.comp.duration];
    ctx.shotSpan.set(shotId, span);
  }
  return {
    value, t: t + ph.dt, real, local: t - span[0] - ph.zero, dur: span[1] - span[0] - ph.lead,
    bpm: doc.grid.bpm, downbeat: doc.grid.downbeat, beatsPerBar: doc.grid.beatsPerBar, fps: doc.comp.fps,
    seed: doc.comp.seed + (strHash(ph.path) % 100000),
    events: (kind, division) => eventTimes(ctx, { source: kind, division }),
    marker: (name) => {
      const m = doc.markers.find((x) => x.id === name) ?? doc.markers.find((x) => x.name === name);
      return m ? resolveTime(ctx.time, m.time) : NaN;
    },
    noise: noise1,
  };
}

/* ───────────── Время: скорость и ремап ───────────── */

const num = (v: ValueT | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Подпись кривой времени для кэша таблицы интеграла: сама кривая и всё, от чего зависят её моменты. */
function warpSig(ctx: EvalContext, param: ParamT, path: string, base: number): string {
  const { doc } = ctx;
  const deps = param.behaviors.length || param.expr
    ? [doc.comp.seed, doc.comp.duration, doc.audio.map((a) => [a.id, a.offset, a.in, a.dur, a.analysis?.onsets.kick.length, a.analysis?.onsets.snare.length, a.analysis?.onsets.hat.length, a.analysis?.onsets.bass?.length]), doc.shots.map((s) => [s.id, s.start, s.end]), phaseOf(ctx, path), ctx.comps.get(path.split('/')[1]!)?.duration]
    : 0;
  return JSON.stringify([path, base, param, doc.grid, doc.markers, doc.macros, deps]);
}

/**
 * Время владельца (шот или медиа) с учётом «Времени»: в момент base + u (u — с от начала владельца)
 * показывается момент источника, который возвращает функция.
 * Скорость: интеграл скорости от начала (с учётом знака: минус — назад, 0 — стоп-кадр).
 * Ремап: значение кривой «момент источника» в этот момент. null — время не меняется (100 %).
 */
export function timeWarp(ctx: EvalContext, params: Record<string, ParamT>, path: string, base: number): ((u: number) => number) | null {
  const mode = params.timeMode?.value === 'remap' ? 'remap' : 'speed';
  if (mode === 'remap') {
    const p = params.remap;
    if (!p) return () => 0;
    const at = `${path}/params/remap`;
    return (u) => num(evaluateParam(ctx, p, base + u, at), 0);
  }
  const p = params.speed;
  if (!p) return null;
  const at = `${path}/params/speed`;
  if (!p.keys.length && !p.behaviors.some((b) => b.enabled) && !p.expr && !ctx.macroDrives.has(at)) {
    const k = num(p.value, 100) / 100;
    return k === 1 ? null : (u) => u * k;
  }
  const sig = warpSig(ctx, p, at, base);
  const f = (x: number) => num(evaluateParam(ctx, p, base + x, at), 100) / 100;
  const breaks = p.keys.map((k) => resolveTime(ctx.time, k.time) - base).sort((a, b) => a - b);
  return (u) => integrate(sig, f, u, breaks);
}

/** Время сцены шота в момент трека t (с учётом «Времени» шота). */
export function shotSceneTime(ctx: EvalContext, shot: ShotT, t: number): number {
  const start = resolveTime(ctx.time, shot.start);
  const w = timeWarp(ctx, shot.params, `shots/${shot.id}`, start);
  const off = num(shot.params.timeOffset?.value, 0);
  return (w ? start + w(t - start) : t) + off;
}

/**
 * Момент файла медиа-слоя при времени сцены ts: «Начало в файле» + интеграл скорости слоя от начала base,
 * или ремап (момент файла напрямую). До правила «после конца» (см. mediaTime). path — путь слоя, base — его начало во времени сцены.
 */
export function mediaFileTime(ctx: EvalContext, path: string, l: LayerT, ts: number, base: number): number {
  const w = timeWarp(ctx, l.params, path, base);
  if (l.params.timeMode?.value === 'remap') return w ? w(ts - base) : 0;
  return num(l.params.start?.value, 0) + (w ? w(ts - base) : ts - base);
}

/**
 * Время внутри вложенной композиции при времени сцены ts: «С какого момента» + интеграл скорости (или ремап) от начала слоя.
 * raw — без правила «За краями»; t — с ним (null — композиции в этот момент не видно).
 */
export function compLayerTime(ctx: EvalContext, path: string, l: LayerT, ts: number, base: number): { raw: number; t: number | null } {
  const w = timeWarp(ctx, l.params, path, base);
  const raw = (w ? w(ts - base) : ts - base) + num(l.params.start?.value, 0);
  const dur = compOfLayer(ctx, l)?.duration ?? 0;
  switch (l.params.end?.value) {
    case 'hold': return { raw, t: Math.min(dur, Math.max(0, raw)) };
    case 'loop': return { raw, t: dur > 0 ? ((raw % dur) + dur) % dur : 0 };
    case 'stop': return { raw, t: raw >= 0 && raw < dur ? raw : null };
    default: return { raw, t: raw };
  }
}

/** Композиция слоя «Композиция» (source 'comp:<id>'). */
export const compOfLayer = (ctx: Pick<EvalContext, 'comps'>, l: Pick<LayerT, 'type' | 'source'>): LocalCompositionT | undefined =>
  l.type === 'comp' && l.source?.startsWith('comp:') ? ctx.comps.get(l.source.slice(5)) : undefined;

/* ───────────── Сцена в цепочке экземпляров ───────────── */

/** Глубже не считаем: циклы запрещает схема, это только страховка. */
const MAX_DEPTH = 32;

/**
 * Одна сцена — шот или вложенная композиция — со временем от реального времени трека.
 * id — путь экземпляров: 'шот' или 'шот/слой/слой'. По нему рендер, частицы и звук находят одно и то же место.
 */
export interface SceneRef {
  id: string;
  /** Путь содержимого в документе: shots/<id> или compositions/<id>. */
  base: string;
  comp: LocalCompositionT | null;
  layers: LayerT[];
  /** Реальное время, когда сцена видна: от начала до конца (без учёта дырок). */
  start: number;
  end: number;
  /** Время сцены, от которого идут слои без своего начала: у шота — его начало, у композиции — 0. */
  zero: number;
  /** Сцена идёт 1:1 со временем трека, только со сдвигом: время сцены = t + shift. null — скорость, ремап, края. */
  shift: number | null;
  /** Время сцены в момент t — всегда число, даже когда её не видно (для разгона частиц). */
  clock(t: number): number;
  /** То же, но null, если сцены в этот момент нет. */
  visible(t: number): number | null;
}

const plainParam = (p: ParamT | undefined, v: number) => !p || (p.value === v && !p.keys.length && !p.behaviors.length && !p.expr);
/** «Время» не тронуто: 100 %, без ремапа. */
export const plainTime = (params: Record<string, ParamT>) => params.timeMode?.value !== 'remap' && plainParam(params.speed, 100);

export function sceneRef(ctx: EvalContext, id: string): SceneRef | null {
  const [shotId, ...path] = id.split('/');
  const shot = ctx.doc.shots.find((s) => s.id === shotId);
  if (!shot) return null;
  const start = resolveTime(ctx.time, shot.start), end = resolveTime(ctx.time, shot.end);
  const comp = (shot.comp ? ctx.comps.get(shot.comp) : undefined) ?? null;
  const off = comp ? start : 0;
  const shotClock = (t: number) => shotSceneTime(ctx, shot, t) - off;
  let ref: SceneRef = {
    id: shot.id, base: comp ? `compositions/${comp.id}` : `shots/${shot.id}`, comp, layers: comp?.layers ?? shot.layers,
    start, end, zero: comp ? 0 : start,
    shift: plainTime(shot.params) && !ctx.macroDrives.has(`shots/${shot.id}/params/speed`) ? num(shot.params.timeOffset?.value, 0) - off : null,
    clock: shotClock, visible: (t) => (t >= start && t < end ? shotClock(t) : null),
  };
  for (const lid of path) { const next = childScene(ctx, ref, lid); if (!next) return null; ref = next; }
  return ref;
}

/** Вложенная сцена слоя «Композиция» внутри up. */
export function childScene(ctx: EvalContext, up: SceneRef, layerId: string): SceneRef | null {
  const l = up.layers.find((x) => x.id === layerId), comp = l && compOfLayer(ctx, l);
  if (!l || !comp || up.id.split('/').length > MAX_DEPTH) return null;
  const lp = `${up.base}/layers/${l.id}`, base = up.zero + (l.localOrigin ?? 0), r = l.localRange;
  const clock = (t: number) => compLayerTime(ctx, lp, l, up.clock(t), base).raw;
  const end = l.params.end?.value ?? 'run';
  let a = up.start, b = up.end;
  if (r) {
    const inside = (t: number) => { const x = up.clock(t); return x >= r.start - 1e-9 && x < r.end - 1e-9; };
    if (up.shift !== null) { a = Math.max(a, r.start - up.shift); b = Math.min(b, r.end - up.shift); }
    else {
      // время родителя идёт не 1:1 — момент появления ищем шагами и уточняем делением пополам
      const STEP = 1 / 60;
      let first = NaN, last = NaN;
      for (let t = up.start; t <= up.end + 1e-9; t += STEP) if (inside(t)) { if (Number.isNaN(first)) first = t; last = t; }
      if (Number.isNaN(first)) { a = up.end; b = up.end; }
      else {
        const edge = (out: number, inn: number) => { for (let i = 0; i < 40; i++) { const m = (out + inn) / 2; if (inside(m)) inn = m; else out = m; } return Math.round(inn * 1e6) / 1e6; };
        if (first > up.start) a = edge(first - STEP, first);
        if (last + STEP <= up.end) b = edge(last + STEP, last);
      }
    }
  }
  return {
    id: `${up.id}/${l.id}`, base: `compositions/${comp.id}`, comp, layers: comp.layers, start: a, end: Math.max(a, b), zero: 0,
    shift: up.shift !== null && plainTime(l.params) && end === 'run' && !ctx.macroDrives.has(`${lp}/params/speed`) ? up.shift - base + num(l.params.start?.value, 0) : null,
    clock,
    visible: (t) => {
      const x = l.enabled ? up.visible(t) : null;
      return x === null || (r && (x < r.start || x >= r.end)) ? null : compLayerTime(ctx, lp, l, x, base).t;
    },
  };
}

/* ───────────── Время слоя 2D-текста ───────────── */

/** Начало и конец слоя: по часам сцены (start, end) и на таймлайне (from, to). */
export interface TextSpan { start: number; end: number; from: number; to: number }

/**
 * Когда слой текста начинается и кончается. Начало — начало видимого интервала, иначе — начало слоя (у правой части разрезанного шота оно
 * раньше его края: анимация продолжается, а не начинается заново). Моменты таймлайна при ускорении, ремапе и вложенности ищутся по часам
 * сцены; у стоп-кадра и реверса это края экземпляра — события при этом стоят на таймлайне и попадают в свой момент всегда.
 */
export function textSpan(ctx: EvalContext, sceneId: string, l: LayerT): TextSpan {
  const key = `${sceneId}|${l.id}`, hit = ctx.textSpans.get(key);
  if (hit) return hit;
  const up = sceneRef(ctx, sceneId);
  let out: TextSpan;
  if (!up) out = { start: 0, end: ctx.doc.comp.duration, from: 0, to: ctx.doc.comp.duration };
  else {
    const start = l.localRange?.start ?? up.zero + (l.localOrigin ?? 0);
    const last = up.comp ? up.comp.duration : up.clock(up.end);
    const natural = last > up.zero + 1e-6 ? last : up.zero + (up.end - up.start);
    const end = Math.max(start + 1e-3, l.localRange?.end ?? natural);
    if (up.shift !== null) out = { start, end, from: start - up.shift, to: Math.min(up.end, end - up.shift) };
    else {
      const STEP = 1 / 60, at = up.start, x0 = up.clock(at), slope = (up.clock(at + 1e-3) - x0) / 1e-3;
      /** Первый момент, когда часы сцены дошли до x. */
      const reach = (x: number): number | null => {
        for (let t = at; t < up.end; t += STEP) {
          let hi = Math.min(up.end, t + STEP), lo = t;
          if (up.clock(hi) < x) continue;
          for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (up.clock(m) >= x) hi = m; else lo = m; }
          return Math.round(hi * 1e6) / 1e6;
        }
        return null;
      };
      // сцена уже шла (левая часть отрезана): начало было раньше края — на той же скорости
      const from = x0 > start + 1e-6 ? (slope > 1e-6 ? at - (x0 - start) / slope : at) : x0 > start - 1e-6 ? at : reach(start) ?? up.end;
      out = { start, end, from, to: (slope >= 0 && x0 < end ? reach(end) : null) ?? up.end };
    }
  }
  ctx.textSpans.set(key, out);
  return out;
}

/** Часы и события слоя текста в момент t. */
function textClock(ctx: EvalContext, sc: { id: string; base: string }, l: LayerT, stack: readonly InstanceFrame[], sceneTime: number, t: number): TextClock {
  // строка песни меняется целиком: каждая новая начинается со своего первого слова
  const line = l.source === 'lyric:line' ? lineTimes(ctx.doc, ctx.time, t) : null;
  const span = textSpan(ctx, sc.id, l), from = line?.[0] ?? span.from, events: Record<string, readonly number[]> = {};
  for (const i of stack) {
    if (!isTextAnimator(i.type)) continue;
    const source = i.params.source ?? i.params.sync;
    if (typeof source !== 'string' || source === 'start' || source === 'end') continue;
    events[i.id] = source === 'words' && line ? line : eventTimes(ctx, { ...i.params, source });
  }
  const path = l.salt ?? phaseOf(ctx, `${sc.base}/layers/${l.id}`).path;
  return {
    local: sceneTime - span.start, dur: span.end - span.start, track: { local: t - from, dur: span.to - from },
    real: t, realStart: from, seed: (ctx.doc.comp.seed + strHash(path)) | 0, events,
  };
}

/* ───────────── Кадр ───────────── */

export interface InstanceFrame { id: string; type: string; params: Record<string, ValueT> }
export interface LayerFrame {
  id: string;
  type: string;
  name: string;
  parent: string | null;
  source: string | null;
  params: Record<string, ValueT>;
  stack: InstanceFrame[];
  /** Только у медиа: момент файла, с (до правила «после конца»; может быть меньше 0 при реверсе). */
  time?: number;
  /** Только у «Композиции»: её сцена в этот момент (null — за краями, показывать нечего). */
  scene?: ShotFrame | null;
  /**
   * Поток записи (видео, последовательность, трек камеры): какой его кадр показан — с удержанием пропуска (heldFrom) и краем.
   * У медиа time — середина этого кадра, поэтому превью, пререндер и экспорт берут именно его.
   */
  frame?: StreamFrame;
  /** Камера с треком записи: трек ещё не прочитан из файла — поза не та, кадр не готов. */
  pending?: boolean;
  /** Прежний путь слоя (зерно шума), если он отличается от нынешнего. */
  salt?: string;
  /** Только у 2D-текста: часы слоя и моменты событий его аниматоров. */
  text?: TextClock;
}
/** Сцена в кадре: шот или вложенная композиция (тогда id — путь экземпляров 'шот/слой/…', comp и size заданы). */
export interface ShotFrame {
  id: string;
  name: string;
  /** Видеодорожка шота. */
  track: string;
  /** Непрозрачность шота 0…1 (с ключами) и режим наложения на нижние дорожки. */
  opacity: number;
  blend: string;
  start: number;
  end: number;
  /** Время сцены шота: с учётом его «Времени» (скорость, ремап). Без замедления = t кадра. */
  time: number;
  /** Время внутри шота (по времени сцены): time − start. */
  local: number;
  layers: LayerFrame[];
  post: InstanceFrame[];
  /** Композиция, чьё содержимое в сцене. */
  comp?: string;
  /** Размер кадра вложенной композиции, px (у шота — размер клипа). */
  size?: { w: number; h: number };
  /** Композиция собрана из клипов монтажа: где клипов нет — тот же фон, что у пустого места на монтаже. */
  montage?: boolean;
  /** Переход на склейке клипов внутри композиции. */
  transition?: TransitionFrame | null;
}
export interface TransitionFrame {
  type: string;
  params: Record<string, ValueT>;
  from: string;
  to: string;
  /** 0 → 1 через весь переход; 0.5 — момент склейки. */
  progress: number;
}
/** Одна видеодорожка в кадре. */
export interface TrackFrame {
  id: string;
  /** Шоты дорожки в этот момент: один, или два во время перехода (сначала уходящий). */
  shots: ShotFrame[];
  transition: TransitionFrame | null;
}
export interface Frame {
  t: number;
  /** Видеодорожки, на которых что-то есть в этот момент, снизу вверх (верхняя рисуется поверх). Скрытые дорожки не входят. */
  tracks: TrackFrame[];
}

/** Шот дорожки, который виден в кадре (во время перехода — до склейки уходящий, после — входящий). */
export function visibleShot(track: TrackFrame): ShotFrame | undefined {
  const tr = track.transition;
  return tr ? track.shots[tr.progress < 0.5 ? 0 : 1] : track.shots[0];
}
/** Видимые шоты кадра снизу вверх. */
export const visibleShots = (frame: Frame): ShotFrame[] => frame.tracks.map(visibleShot).filter((x): x is ShotFrame => !!x);
/** Шот кадра по id (или вложенная сцена по пути экземпляров) на любой дорожке (в том числе уходящий или входящий в переходе). */
export const frameShot = (frame: Frame, shotId: string): ShotFrame | undefined => {
  const [root, ...path] = shotId.split('/');
  for (const tr of frame.tracks) for (const s of tr.shots) if (s.id === root) {
    let cur: ShotFrame | undefined = s;
    for (const id of path) cur = cur?.layers.find((l) => l.id === id)?.scene ?? undefined;
    return cur;
  }
  return undefined;
};
/** Сцена и все вложенные в неё (сначала она сама). */
export function* scenesOf(shot: ShotFrame): Generator<ShotFrame> {
  yield shot;
  for (const l of shot.layers) if (l.scene) yield* scenesOf(l.scene);
}
/** Дорожка кадра, на которой виден шот (для правки шота в «Сцене»). */
export const trackOfShot = (frame: Frame, shotId: string): TrackFrame | undefined => frame.tracks.find((tr) => tr.shots.some((s) => s.id === shotId));

function evalParams(ctx: EvalContext, kind: NodeKind, type: string, params: Record<string, ParamT>, t: number, base: string, real = t, track = false): Record<string, ValueT> {
  const out = withDefaults(kind, type, {});
  for (const [name, p] of Object.entries(params)) out[name] = evaluateParam(ctx, p, t, `${base}/params/${name}`, real, track);
  return out;
}

function stackKind(layerType: string, instType: string): NodeKind {
  return kindIn(layerType, instType) ?? 'effect';
}

function evalInstance(ctx: EvalContext, kind: NodeKind, inst: InstanceT, t: number, base: string, real = t): InstanceFrame {
  // «Часы: track» (эффекты Motion): параметры идут по времени родительского таймлайна, а не сцены шота — удар на метке не зависит от скорости шота и вложенных композиций
  const track = onTrackClock(inst);
  return { id: inst.id, type: inst.type, params: evalParams(ctx, kind, inst.type, inst.params, track ? real : t, `${base}/${inst.id}`, real, track) };
}

/** Слои сцены в момент её времени sceneTime. id — путь экземпляров, base — путь содержимого, zero — начало слоёв. */
function evalLayers(ctx: EvalContext, sc: { id: string; base: string; zero: number; layers: LayerT[]; depth: number; sync?: CompSyncT }, sceneTime: number, t: number): LayerFrame[] {
  const shown = (l: LayerT) => l.enabled && (!l.localRange || (sceneTime >= l.localRange.start && sceneTime < l.localRange.end));
  // кадры потоков записи: по показанному кадру ведущего слоя (sync) или по времени сцены
  const frames = sc.layers.some((l) => { const m = layerStream(ctx.media, l); return m && (sc.sync || m.kind !== 'video'); }) ? takeFrames(sc.layers, ctx.media, sc.sync, sceneTime, sc.zero) : null;
  return sc.layers.filter(shown).map((l) => {
    const lb = `${sc.base}/layers/${l.id}`;
    const params = evalParams(ctx, 'layer', l.type, l.params, sceneTime, lb, t);
    // текст из слов песни (одно слово, строка или строка по мере пения)
    const lyric = l.type === 'text3d' || l.type === TEXT_LAYER ? lyricText(ctx.doc, ctx.time, l.source, t) : null;
    if (lyric !== null) params.text = lyric;
    const out: LayerFrame = {
      id: l.id, type: l.type, name: l.name, parent: l.parent, source: l.source,
      params,
      stack: l.stack.filter((i) => i.enabled).map((i) => evalInstance(ctx, stackKind(l.type, i.type), i, sceneTime, `${lb}/stack`, t)),
      ...(l.salt ? { salt: l.salt } : {}),
    };
    const from = sc.zero + (l.localOrigin ?? 0);
    if (l.type === TEXT_LAYER) out.text = textClock(ctx, sc, l, out.stack, sceneTime, t);
    if (l.type === 'media') out.time = mediaFileTime(ctx, lb, l, sceneTime, from);
    const fr = frames?.get(l.id), stream = fr && layerStream(ctx.media, l);
    if (fr && stream) {
      out.frame = fr;
      if (l.type === 'media') out.time = frameMidTime(stream, fr.index);
      else {
        // камера с треком записи: поза из файла на кадр трека; толчок, тряска и фокус слоя — поверх
        const pose = camTrackParams(stream, fr.index);
        if (pose) Object.assign(out.params, pose.params);
        else out.pending = true;
      }
    }
    if (l.type === 'comp') {
      const comp = compOfLayer(ctx, l), at = comp && sc.depth < MAX_DEPTH ? compLayerTime(ctx, lb, l, sceneTime, from).t : null;
      out.scene = !comp || at === null ? null : {
        ...evalComp(ctx, comp, `${sc.id}/${l.id}`, l.name, at, t, sc.depth + 1),
        transition: layerTransition(sc, l, sceneTime),
      };
    }
    return out;
  });
}

/** Переход на склейке двух клипов внутри композиции: те же границы, что на дорожке — [край − dur/2, край + dur/2). */
function layerTransition(sc: { id: string; layers: LayerT[] }, l: LayerT, x: number): TransitionFrame | null {
  const frame = (from: LayerT, to: LayerT): TransitionFrame | null => {
    const tr = from.transition!, cut = from.localRange?.end;
    if (cut === undefined || Math.abs((to.localRange?.start ?? NaN) - cut) > 1e-6) return null;
    const a = cut - tr.dur / 2;
    return x >= a && x < cut + tr.dur / 2
      ? { type: tr.type, params: withDefaults('transition', tr.type, tr.params), from: `${sc.id}/${from.id}`, to: `${sc.id}/${to.id}`, progress: (x - a) / tr.dur }
      : null;
  };
  const prev = sc.layers.find((o) => o.transition?.to === l.id && o.enabled);
  const next = l.transition ? sc.layers.find((o) => o.id === l.transition!.to && o.enabled) : undefined;
  return (prev ? frame(prev, l) : null) ?? (next ? frame(l, next) : null);
}

/** Композиция в момент своего времени at. */
function evalComp(ctx: EvalContext, comp: LocalCompositionT, id: string, name: string, at: number, t: number, depth: number): ShotFrame {
  const base = `compositions/${comp.id}`;
  return {
    id, name, track: '', start: 0, end: comp.duration, comp: comp.id, size: { w: comp.w, h: comp.h },
    ...(comp.layers.some((l) => l.type === 'comp' && l.params.mix?.value === 'track') ? { montage: true } : {}),
    time: at + (comp.origin?.time ?? 0), local: at - (comp.origin?.lead ?? 0), opacity: 1, blend: 'normal',
    layers: evalLayers(ctx, { id, base, zero: 0, layers: comp.layers, depth, ...(comp.sync ? { sync: comp.sync } : {}) }, at, t),
    post: comp.post.filter((i) => i.enabled).map((i) => evalInstance(ctx, 'effect', i, at, `${base}/post`, t)),
  };
}

function evalShot(ctx: EvalContext, shot: ShotT, t: number): ShotFrame {
  const start = resolveTime(ctx.time, shot.start), end = resolveTime(ctx.time, shot.end);
  const base = `shots/${shot.id}`;
  // время сцены: ключи, камера, частицы, текст идут по нему; реакции на звук и слова песни — по реальному t
  const ts = shotSceneTime(ctx, shot, t);
  const own = evalParams(ctx, 'shot', 'shot', shot.params, t, base);
  const head = {
    id: shot.id, name: shot.name, track: shot.track, start, end,
    opacity: Math.min(1, Math.max(0, Number(own.opacity ?? 1))), blend: String(own.blend ?? 'normal'),
  };
  const comp = shot.comp ? ctx.comps.get(shot.comp) : undefined;
  if (comp) {
    // шот-экземпляр: кадр — размером с клип, время сцены — как у шота (для материалов и тряски камеры)
    const { size: _size, ...inner } = evalComp(ctx, comp, shot.id, shot.name, ts - start, t, 0);
    return { ...inner, ...head, time: comp.origin ? inner.time : ts };
  }
  return {
    ...head, time: ts, local: ts - start,
    layers: evalLayers(ctx, { id: shot.id, base, zero: start, layers: shot.layers, depth: 0 }, ts, t),
    post: shot.post.filter((i) => i.enabled).map((i) => evalInstance(ctx, 'effect', i, ts, `${base}/post`, t)),
  };
}

/** Кадр одной дорожки: шот под временем или два шота перехода. */
function evalTrack(ctx: EvalContext, id: string, list: ShotT[], t: number): TrackFrame | null {
  const shots = list
    .map((s) => ({ s, a: resolveTime(ctx.time, s.start), b: resolveTime(ctx.time, s.end) }))
    .sort((x, y) => x.a - y.a);
  // Переход центрирован на склейке: [конец − dur/2, конец + dur/2), если следующий шот начинается ровно на склейке.
  for (let i = 0; i < shots.length - 1; i++) {
    const cur = shots[i]!, next = shots[i + 1]!;
    const tr = cur.s.transition;
    if (!tr || tr.type === 'cut' || Math.abs(next.a - cur.b) > 1e-6) continue;
    const a = cur.b - tr.dur / 2, b = cur.b + tr.dur / 2;
    if (t >= a && t < b) {
      return {
        id,
        shots: [evalShot(ctx, cur.s, t), evalShot(ctx, next.s, t)],
        transition: { type: tr.type, params: withDefaults('transition', tr.type, tr.params), from: cur.s.id, to: next.s.id, progress: (t - a) / (b - a) },
      };
    }
  }
  const active = shots.find((x) => t >= x.a && t < x.b);
  return active ? { id, shots: [evalShot(ctx, active.s, t)], transition: null } : null;
}

export function evaluate(doc: ProjectDoc, t: number, ctx: EvalContext = evalContext(doc)): Frame {
  const tracks: TrackFrame[] = [];
  for (const vt of doc.videoTracks) {
    if (vt.hidden) continue;
    const tf = evalTrack(ctx, vt.id, doc.shots.filter((s) => s.track === vt.id), t);
    if (tf) tracks.push(tf);
  }
  return { t, tracks };
}
