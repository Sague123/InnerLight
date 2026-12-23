/** Чистые функции таймлайна — без DOM, покрыты тестами. */
import type { GridT, ProjectDoc, ShotT, TimeRefT } from '../../core/schema.js';
import { clipSpan } from '../../core/audio.js';
import { beatLength, resolveTime, timeContext } from '../../core/time.js';

export interface Tick { t: number; bar: number; beat: number; major: boolean }

/** Доли и такты сетки на отрезке [from, to]. Такты считаются с 1. */
export function gridTicks(grid: GridT, from: number, to: number): Tick[] {
  const P = beatLength(grid.bpm), out: Tick[] = [];
  const k0 = Math.ceil((from - grid.downbeat) / P - 1e-9), k1 = Math.floor((to - grid.downbeat) / P + 1e-9);
  for (let k = k0; k <= k1; k++) {
    const beatIdx = ((k % grid.beatsPerBar) + grid.beatsPerBar) % grid.beatsPerBar;
    out.push({ t: grid.downbeat + k * P, bar: Math.floor(k / grid.beatsPerBar) + 1, beat: beatIdx + 1, major: beatIdx === 0 });
  }
  return out;
}

const RULER_STEPS = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];

/** Метки линейки в секундах: шаг подбирается по масштабу так, чтобы подписи стояли не теснее ~64 px. */
export function rulerMarks(zoom: number, from: number, to: number): { t: number; label: string }[] {
  const step = RULER_STEPS.find((s) => s * zoom >= 64) ?? RULER_STEPS[RULER_STEPS.length - 1]!;
  const out: { t: number; label: string }[] = [];
  const k0 = Math.max(0, Math.ceil(from / step - 1e-9)), k1 = Math.floor(to / step + 1e-9);
  for (let k = k0; k <= k1; k++) out.push({ t: Math.round(k * step * 1000) / 1000, label: rulerLabel(k * step, step) });
  return out;
}

/** «0:07» для целых секунд, «0:07.5» / «0:07.25» для дробных шагов. */
export function rulerLabel(t: number, step: number): string {
  const total = Math.round(t * 1000) / 1000, m = Math.floor(total / 60), r = total - m * 60;
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  return `${m}:${r.toFixed(digits).padStart(digits ? 3 + digits : 2, '0')}`;
}

/** Ближайшая доля (или её доля, division = 2 — восьмые). */
export function snapTime(grid: GridT, t: number, division = 1): number {
  const step = beatLength(grid.bpm) / division;
  return Math.max(0, grid.downbeat + Math.round((t - grid.downbeat) / step) * step);
}

export function formatTime(t: number): string {
  const s = Math.max(0, t), m = Math.floor(s / 60), r = s - m * 60;
  return `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`;
}

/** «такт 4 · доля 2» (доля с дробной частью, если между долями). */
export function barBeatLabel(grid: GridT, t: number): string {
  const k = (t - grid.downbeat) / beatLength(grid.bpm);
  const bar = Math.floor(k / grid.beatsPerBar) + 1;
  const beat = k - (bar - 1) * grid.beatsPerBar + 1;
  return `такт ${bar} · доля ${Math.abs(beat - Math.round(beat)) < 0.05 ? Math.round(beat) : beat.toFixed(1)}`;
}

export interface ShotSpan { shot: ShotT; start: number; end: number }

/** Шоты по времени; track — только шоты этой видеодорожки. */
export function shotSpans(doc: ProjectDoc, track?: string): ShotSpan[] {
  const tc = timeContext(doc);
  return doc.shots
    .filter((shot) => track === undefined || shot.track === track)
    .map((shot) => ({ shot, start: resolveTime(tc, shot.start), end: resolveTime(tc, shot.end) }))
    .sort((a, b) => a.start - b.start);
}

/** Шот под моментом t: на дорожке track, а без неё — самый верхний из видимых дорожек. */
export const shotAt = (doc: ProjectDoc, t: number, track?: string) => {
  if (track !== undefined) return shotSpans(doc, track).find((s) => t >= s.start && t < s.end);
  for (const vt of [...doc.videoTracks].reverse()) {
    if (vt.hidden) continue;
    const hit = shotSpans(doc, vt.id).find((s) => t >= s.start && t < s.end);
    if (hit) return hit;
  }
  return undefined;
};

/**
 * Где поставить новый шот от момента t: от t (со снапом) до следующего шота,
 * но не длиннее bars тактов и не за концом клипа. null — места нет.
 */
export function newShotRange(doc: ProjectDoc, t: number, bars = 1, snap = true, track = doc.videoTracks[0]?.id): { start: number; end: number } | null {
  const start = snap ? snapTime(doc.grid, t) : t;
  const spans = shotSpans(doc, track);
  // допуск 1 мс: границы шотов хранятся с округлением до 0.1 мс
  if (spans.some((s) => start >= s.start - 1e-3 && start < s.end - 1e-3)) return null;
  const next = spans.find((s) => s.start > start + 1e-3)?.start ?? doc.comp.duration;
  const end = Math.min(next, doc.comp.duration, start + bars * doc.grid.beatsPerBar * beatLength(doc.grid.bpm));
  return end - start > 0.05 ? { start: round(start), end: round(end) } : null;
}

const round = (x: number) => Math.round(x * 10000) / 10000;

/** Новый момент в той же привязке, что и исходный: секунды → секунды, доли → доли, метка → сдвиг от метки. */
export function retime(doc: ProjectDoc, orig: TimeRefT, sec: number): TimeRefT {
  const r = (x: number) => Math.round(x * 10000) / 10000;
  if ('beat' in orig) return { beat: r((sec - doc.grid.downbeat) / beatLength(doc.grid.bpm)) };
  if ('marker' in orig) {
    const m = doc.markers.find((x) => x.id === orig.marker);
    if (m) return { marker: orig.marker, offset: r(sec - resolveTime(timeContext(doc), m.time)) };
  }
  return { s: r(Math.max(0, sec)) };
}

/** Диапазон значений для graph editor (с полями), по набору чисел. */
export function valueRange(values: number[]): [number, number] {
  if (!values.length) return [0, 1];
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
  const pad = (hi - lo) * 0.12;
  return [lo - pad, hi + pad];
}

export interface SpanPos { id: string; start: number; end: number }

/**
 * Куда встанут шоты, если тащить шот id так, чтобы он начинался в desired.
 * Шот свободно ездит в пустых местах, упирается в соседей, а если его середина
 * заходит за середину соседа — меняется с ним местами (сосед занимает его место).
 * Возвращает только изменившиеся шоты.
 */
export function arrangeShot(doc: ProjectDoc, id: string, desired: number, track?: string): SpanPos[] {
  const own = doc.shots.find((x) => x.id === id);
  if (!own) return [];
  // соседи — шоты той дорожки, куда тащат (по умолчанию своей); сам шот — всегда
  const on = track ?? own.track;
  const spans = shotSpans(doc).filter((s) => s.shot.track === on || s.shot.id === id).map((s) => ({ id: s.shot.id, start: s.start, end: s.end }));
  const orig = new Map(spans.map((s) => [s.id, { start: s.start, end: s.end }]));
  let i = spans.findIndex((s) => s.id === id);
  if (i < 0) return [];
  const me = spans[i]!, len = me.end - me.start;
  const c = desired + len / 2, mid = (s: SpanPos) => (s.start + s.end) / 2;
  while (i + 1 < spans.length && c > mid(spans[i + 1]!)) {
    const n = spans[i + 1]!, nlen = n.end - n.start, a = me.start, nEnd = n.end;
    n.start = a; n.end = a + nlen;
    me.end = nEnd; me.start = nEnd - len;
    spans[i] = n; spans[i + 1] = me; i++;
  }
  while (i > 0 && c < mid(spans[i - 1]!)) {
    const p = spans[i - 1]!, plen = p.end - p.start, b = me.end, pStart = p.start;
    p.end = b; p.start = b - plen;
    me.start = pStart; me.end = pStart + len;
    spans[i] = p; spans[i - 1] = me; i--;
  }
  const lo = spans[i - 1]?.end ?? 0, hi = (spans[i + 1]?.start ?? Math.max(doc.comp.duration, me.end)) - len;
  if (hi >= lo - 1e-9) { me.start = Math.min(Math.max(desired, lo), Math.max(lo, hi)); me.end = me.start + len; }
  return spans
    .map((s) => ({ id: s.id, start: round(s.start), end: round(s.end) }))
    .filter((s) => { const o = orig.get(s.id)!; return Math.abs(o.start - s.start) > 1e-4 || Math.abs(o.end - s.end) > 1e-4; });
}

export const ZOOM_MIN = 10, ZOOM_MAX = 3000;
export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

/** Масштаб колесом/щипком с точкой под курсором на месте: новый zoom и новая прокрутка. */
export function zoomAt(zoom: number, scrollLeft: number, cursorX: number, deltaY: number): { zoom: number; scrollLeft: number } {
  const t = (scrollLeft + cursorX) / zoom;
  const z = clampZoom(zoom * Math.exp(-deltaY * 0.01));
  return { zoom: z, scrollLeft: Math.max(0, t * z - cursorX) };
}

/* ───────────── Отрезок вход/выход ───────────── */

const r4 = (x: number) => Math.round(x * 10000) / 10000;

/**
 * I / O: новая граница отрезка в момент t. Со снапом граница привязывается к доле (едет вместе с BPM), без — секунды.
 * Вторая граница остаётся прежней (без отрезка — край клипа); если новая граница её перешла — та уходит на край клипа.
 */
export function rangeEdge(doc: ProjectDoc, edge: 'in' | 'out', t: number, snap: boolean): { in: TimeRefT; out: TimeRefT } | { error: string } {
  const tc = timeContext(doc), dur = doc.comp.duration;
  const at = Math.max(0, Math.min(dur, snap ? Math.min(dur, snapTime(doc.grid, t, 2)) : t));
  const ref: TimeRefT = snap ? { beat: r4((at - doc.grid.downbeat) / beatLength(doc.grid.bpm)) } : { s: r4(at) };
  const cur = doc.comp.range;
  let inRef: TimeRefT = cur?.in ?? { s: 0 }, outRef: TimeRefT = cur?.out ?? { s: r4(dur) };
  if (edge === 'in') {
    if (at >= dur - 1e-6) return { error: 'Вход не может стоять в самом конце клипа' };
    inRef = ref;
    if (resolveTime(tc, outRef) <= at + 1e-6) outRef = { s: r4(dur) };
  } else {
    if (at <= 1e-6) return { error: 'Выход не может стоять в самом начале клипа' };
    outRef = ref;
    if (resolveTime(tc, inRef) >= at - 1e-6) inRef = { s: 0 };
  }
  return { in: inRef, out: outRef };
}

/* ───────────── Аудиоклипы и длина клипа ───────────── */

const MIN_CLIP = 0.05;

/** Свободно ли место [a, b) на аудиодорожке (кроме клипа except). fileDur — длины файлов для клипов «до конца файла». */
export function trackFree(doc: ProjectDoc, track: string, a: number, b: number, except: string | null, fileDur: (file: string | null) => number | undefined): boolean {
  return doc.audio.every((c) => {
    if (c.track !== track || c.id === except) return true;
    const s = clipSpan(c, fileDur(c.file));
    return b <= s.a + 1e-6 || a >= s.b - 1e-6;
  });
}

/** Если звук заходит за конец клипа — команда удлинить клип (с запасом до сотых). */
function extendTo(doc: ProjectDoc, end: number): unknown[] {
  return end > doc.comp.duration + 1e-6 ? [{ type: 'set_comp', duration: Math.ceil(end * 100) / 100 }] : [];
}

export type ClipEdit = { commands: unknown[]; extended: boolean } | { error: string };

/**
 * Передвинуть клип: начало звучания на таймлайне — a, дорожка — track. Клип «до конца файла» получает явную длину.
 * Если клип уходит за конец клипа-композиции, та удлиняется той же записью истории.
 */
export function moveClip(doc: ProjectDoc, id: string, a: number, track: string, fileDur: number | undefined): ClipEdit {
  const c = doc.audio.find((x) => x.id === id);
  if (!c) return { error: 'клип не найден' };
  const s = clipSpan(c, fileDur), len = s.b - s.a;
  if (!Number.isFinite(len)) return { error: 'Файл клипа ещё не загружен' };
  if (!trackFree(doc, track, a, a + len, id, (f) => (f === c.file ? fileDur : undefined))) return { error: 'На дорожке здесь уже есть клип' };
  const ext = extendTo(doc, a + len);
  const offset = round(a - c.in);
  const cmd: Record<string, unknown> = { type: 'set_audio', clip: id, offset };
  if (track !== c.track) cmd.track = track;
  if (c.dur === null) cmd.dur = round(len);
  // сетка из анализа этого клипа едет вместе с ним, иначе доли разойдутся с ударами
  const grid: unknown[] = [];
  if (doc.grid.source === id && Math.abs(offset - c.offset) > 1e-9) {
    const P = beatLength(doc.grid.bpm);
    let d = doc.grid.downbeat + (offset - c.offset);
    if (d < 0) d = ((d % P) + P) % P;
    grid.push({ type: 'set_grid', downbeat: round(d) });
  }
  return { commands: [...ext, cmd, ...grid], extended: ext.length > 0 };
}

/** Обрезать клип: край 'in' (начало) или 'out' (конец) в момент t клипа; не дальше границ файла и соседей. */
export function trimClip(doc: ProjectDoc, id: string, edge: 'in' | 'out', t: number, fileDur: number | undefined): ClipEdit {
  const c = doc.audio.find((x) => x.id === id);
  if (!c) return { error: 'клип не найден' };
  const s = clipSpan(c, fileDur);
  if (!Number.isFinite(s.b)) return { error: 'Файл клипа ещё не загружен' };
  let a = s.a, b = s.b;
  if (edge === 'in') a = Math.max(c.offset, Math.min(t, b - MIN_CLIP)); // не раньше начала файла
  else b = Math.max(a + MIN_CLIP, Math.min(t, fileDur !== undefined ? c.offset + fileDur : Infinity));
  if (!trackFree(doc, c.track, a, b, id, (f) => (f === c.file ? fileDur : undefined))) return { error: 'Упирается в соседний клип' };
  const dur = round(b - a);
  // плавные края не длиннее клипа
  let fi = c.fadeIn, fo = c.fadeOut;
  if (fi + fo > dur) { const k = dur / (fi + fo); fi = round(fi * k); fo = round(fo * k); }
  const ext = extendTo(doc, b);
  const cmd: Record<string, unknown> = { type: 'set_audio', clip: id, in: round(a - c.offset), dur };
  if (fi !== c.fadeIn) cmd.fadeIn = fi;
  if (fo !== c.fadeOut) cmd.fadeOut = fo;
  return { commands: [...ext, cmd], extended: ext.length > 0 };
}

/** Плавное появление ('in') или затухание ('out') длиной d; клип «до конца файла» получает явную длину. */
export function fadeClip(doc: ProjectDoc, id: string, edge: 'in' | 'out', d: number, fileDur: number | undefined): ClipEdit {
  const c = doc.audio.find((x) => x.id === id);
  if (!c) return { error: 'клип не найден' };
  const s = clipSpan(c, fileDur), len = s.b - s.a;
  if (!Number.isFinite(len)) return { error: 'Файл клипа ещё не загружен' };
  const other = edge === 'in' ? c.fadeOut : c.fadeIn;
  const v = round(Math.max(0, Math.min(d, len - other)));
  const cmd: Record<string, unknown> = { type: 'set_audio', clip: id, [edge === 'in' ? 'fadeIn' : 'fadeOut']: v };
  if (c.dur === null) cmd.dur = round(len);
  return { commands: [cmd], extended: false };
}

/** Самое позднее, где кончается что-то, привязанное к клипу: шоты (их нельзя оставить за концом). */
export function minDuration(doc: ProjectDoc): number {
  return Math.max(0.1, ...shotSpans(doc).map((s) => s.end));
}

/**
 * Куда положить шот длиной len с момента start: на выбранную дорожку, если там свободно, иначе — на первую свободную выше;
 * все заняты — track: null (нужна новая дорожка сверху).
 */
export function mediaPlacement(doc: ProjectDoc, start: number, len: number, prefer = doc.videoTracks[0]?.id): { track: string | null; start: number; end: number } {
  const end = start + len;
  const order = doc.videoTracks.map((t) => t.id);
  const from = Math.max(0, prefer ? order.indexOf(prefer) : 0);
  for (const id of order.slice(from)) {
    if (doc.videoTracks.find((t) => t.id === id)?.locked) continue;
    if (shotSpans(doc, id).every((s) => end <= s.start + 1e-3 || start >= s.end - 1e-3)) return { track: id, start, end };
  }
  return { track: null, start, end };
}

/** Свободная аудиодорожка под звук видео (иначе null — новая). */
export function freeAudioTrack(doc: ProjectDoc, a: number, b: number, fileDur: (file: string | null) => number | undefined): string | null {
  return doc.audioTracks.find((t) => trackFree(doc, t.id, a, b, null, fileDur))?.id ?? null;
}

/** Звук по расширению: такие файлы — на аудиодорожки, остальные — как медиа. */
/** Тянут файлы или одну строку браузера с медиа или звуком. */
export const isMediaDrag = (d: { types: readonly string[] }) => d.types.some((t) => t === 'Files' || t === 'application/x-innerlight-media' || t === 'application/x-innerlight-audio');
export const isAudioPath = (p: string) => /\.(wav|mp3|m4a|aac|flac|ogg|oga|opus|aif|aiff)$/i.test(p);
/** Файл шрифта: перетащенный уходит в шрифты проекта. */
export const isFontPath = (p: string) => /\.(ttf|otf|ttc|otc)$/i.test(p);

/** Подпись времени шота на клипе: «50%», «~%» (кривая скорости), «ремап»; пусто — 100 %. */
export function speedLabel(shot: ShotT): string {
  const p = shot.params;
  if (p.timeMode?.value === 'remap') return ' ⟲ ремап';
  const sp = p.speed;
  if (!sp) return '';
  if (sp.keys.length || sp.behaviors.length || sp.expr) return ' ~%';
  const v = typeof sp.value === 'number' ? sp.value : 100;
  return v === 100 ? '' : ` ${Math.round(v * 10) / 10}%`;
}
