/**
 * Звук видео «как пластинка»: связанный аудиоклип идёт за временем картинки — быстрее, медленнее, назад, стоп.
 * Высота меняется вместе со скоростью (как у пластинки или ленты). Чистые функции: плеер и экспорт считают одинаково.
 */
import { clipGain } from './audio.js';
import { childScene, evalContext, mediaFileTime, plainTime, sceneRef, type EvalContext, type SceneRef } from './evaluate.js';
import { mediaOf } from './media.js';
import type { AudioClipT, LayerT, LocalAudioT, ProjectDoc } from './schema.js';

/** Отрезок клипа во времени трека и момент файла в каждой его точке (null — тишина: за краями файла). */
export interface ClipWarp {
  start: number;
  end: number;
  at(t: number): number | null;
  /** Громкость в момент t (плавные края клипа внутри композиции: они идут по времени файла). Нет — 1. */
  gain?(t: number): number;
}

/** Слой «Медиа» с файлом file в сцене или во вложенных в неё композициях. */
function mediaIn(ctx: EvalContext, scene: SceneRef, file: string): { scene: SceneRef; layer: LayerT } | null {
  const own = scene.layers.find((l) => l.type === 'media' && l.enabled && mediaOf(ctx.doc, l)?.file === file);
  if (own) return { scene, layer: own };
  for (const l of scene.layers) if (l.type === 'comp' && l.enabled) {
    const kid = childScene(ctx, scene, l.id), found = kid && mediaIn(ctx, kid, file);
    if (found) return found;
  }
  return null;
}

/** Время файла медиа-слоя сцены в момент трека t: с правилом «после конца». */
function fileClock(ctx: EvalContext, scene: SceneRef, layer: LayerT): (t: number) => number | null {
  const m = mediaOf(ctx.doc, layer)!, dur = m.dur ?? 0;
  const loop = (layer.params.end?.value ?? (m.kind === 'gif' ? 'loop' : 'hold')) === 'loop';
  const path = `${scene.base}/layers/${layer.id}`, base = scene.zero + (layer.localOrigin ?? 0);
  return (t) => {
    const x = scene.visible(t);
    if (x === null || !(dur > 0)) return null;
    const f = mediaFileTime(ctx, path, layer, x, base);
    if (loop) return ((f % dur) + dur) % dur;
    return f >= 0 && f < dur ? f : null;
  };
}

/**
 * Время файла для связанного клипа, если картинка идёт не 1:1 (скорость шота, композиции или слоя, ремап, сдвиг сцены).
 * null — клип играет как обычно (окно файла [in, in + dur] со сдвигом offset).
 */
export function clipWarp(doc: ProjectDoc, clip: AudioClipT): ClipWarp | null {
  if (!clip.link || !clip.file) return null;
  const ctx = evalContext(doc);
  const root = sceneRef(ctx, clip.link), found = root && mediaIn(ctx, root, clip.file);
  if (!root || !found) return null;
  const shot = doc.shots.find((s) => s.id === root.id)!;
  // сцена без замедления и сдвига (вложенная — ещё и без своих краёв): звук стоит на таймлайне сам
  if (found.scene.shift !== null && !(shot.params.timeOffset?.value) && plainTime(found.layer.params)) return null;
  return {
    start: Math.max(root.start, clip.offset + clip.in),
    end: Math.min(root.end, clip.dur === null ? root.end : clip.offset + clip.in + clip.dur),
    at: fileClock(ctx, found.scene, found.layer),
  };
}

/* ───────────── Что звучит ───────────── */

/** Один звук сведения: клип таймлайна или звук внутри композиции, уже во времени трека. */
export interface PlayClip {
  /** Уникально для экземпляра: у звука композиции — с путём 'шот/слой/…'. */
  key: string;
  /** Дорожка таймлайна (для solo) — у звука композиции её нет. */
  track: string | null;
  file: string;
  /** Подписи хватает, чтобы заново не считать warp: меняется вместе со всем, от чего он зависит. */
  sig: string;
  gain: number;
  offset: number;
  in: number;
  dur: number | null;
  fadeIn: number;
  fadeOut: number;
  /** Не null — звук считается по кривой времени (окно и края уже учтены в ней). */
  warp: ClipWarp | null;
}

/**
 * Все слышимые звуки клипа: аудиоклипы дорожек и звук вложенных композиций (в каждом их экземпляре).
 * Плеер и экспорт берут список отсюда — поэтому звучат одинаково.
 */
export function playClips(doc: ProjectDoc): PlayClip[] {
  const out: PlayClip[] = [];
  const timing = JSON.stringify([doc.shots.map((s) => [s.id, s.start, s.end, s.comp, s.params, s.layers.filter((l) => l.type === 'comp' || l.type === 'media')]),
    doc.compositions.map((c) => [c.id, c.duration, c.origin, c.audio, c.layers.filter((l) => l.type === 'comp' || l.type === 'media')]), doc.grid, doc.markers, doc.macros, doc.media]);
  for (const c of doc.audio) {
    const gain = clipGain(doc, c);
    if (!c.file || gain <= 0) continue;
    const warp = clipWarp(doc, c);
    if (warp && warp.end <= warp.start) continue;
    out.push({ key: c.id, track: c.track, file: c.file, sig: warp ? JSON.stringify([c.offset, c.in, c.dur, timing]) : '', gain, offset: c.offset, in: c.in, dur: c.dur, fadeIn: c.fadeIn, fadeOut: c.fadeOut, warp });
  }
  if (!doc.compositions.some((c) => c.audio?.length)) return out;
  const ctx = evalContext(doc);
  const walk = (scene: SceneRef) => {
    for (const a of scene.comp?.audio ?? []) if (a.file && !a.muted && a.gain > 0) { const p = nested(ctx, scene, a, timing); if (p) out.push(p); }
    for (const l of scene.layers) if (l.type === 'comp' && l.enabled) { const kid = childScene(ctx, scene, l.id); if (kid) walk(kid); }
  };
  for (const s of doc.shots) { const root = sceneRef(ctx, s.id); if (root) walk(root); }
  return out;
}

/** Звук композиции во времени трека. Композиция идёт 1:1 — обычное окно файла, иначе — по кривой её времени. */
function nested(ctx: EvalContext, scene: SceneRef, a: LocalAudioT, timing: string): PlayClip | null {
  const head = { key: `${scene.id}/${a.id}`, track: null, file: a.file!, gain: a.gain, sig: '' };
  const layer = a.link ? scene.layers.find((l) => l.id === a.link && l.type === 'media') : undefined;
  if (scene.shift !== null && (!layer || plainTime(layer.params))) {
    const offset = a.offset - scene.shift;
    const from = Math.max(offset + a.in, scene.start), to = Math.min(a.dur === null ? Infinity : offset + a.in + a.dur, scene.end);
    if (!(to > from + 1e-6)) return null;
    const cutIn = from > offset + a.in + 1e-6, cutOut = a.dur === null || to < offset + a.in + a.dur - 1e-6;
    // плавные края — только если композиция не обрезала их
    if (!(cutIn && a.fadeIn > 0) && !(cutOut && a.fadeOut > 0))
      return { ...head, offset, in: from - offset, dur: to - from, fadeIn: a.fadeIn, fadeOut: a.fadeOut, warp: null };
  }
  if (!(scene.end > scene.start)) return null;
  const linked = layer && ctx.doc.media.find((m) => m.file === a.file) ? fileClock(ctx, scene, layer) : null;
  const own = (t: number) => { const x = scene.visible(t); return x === null ? null : x - a.offset; };
  const end = a.dur === null ? Infinity : a.in + a.dur;
  const file = linked ?? own;
  return {
    ...head, sig: JSON.stringify([a, scene.id, timing]), offset: 0, in: 0, dur: null, fadeIn: 0, fadeOut: 0,
    warp: {
      start: scene.start, end: scene.end,
      // окно клипа — по времени композиции: за ним тишина, даже если картинка идёт
      at: (t) => { const x = own(t); return x === null || x < a.in || x >= end ? null : file(t); },
      gain: (t) => {
        const x = own(t);
        if (x === null) return 0;
        return Math.max(0, Math.min(1, a.fadeIn > 0 ? (x - a.in) / a.fadeIn : 1, a.fadeOut > 0 ? (end - x) / a.fadeOut : 1));
      },
    },
  };
}

/** Шаг опорных точек времени файла, с (между ними — линейно). */
const CTL = 1 / 1000;

/**
 * Звук клипа во времени трека: каждый выходной сэмпл берётся из файла в момент warp.at(t)
 * (кубическая интерполяция Катмулла — Рома). Скорость 50 % — вдвое длиннее и на октаву ниже, минус — задом наперёд.
 */
export function renderVarispeed(channels: readonly Float32Array[], srcRate: number, warp: ClipWarp, outRate: number): Float32Array[] {
  const len = Math.max(0, Math.round((warp.end - warp.start) * outRate));
  const nCtl = Math.ceil((warp.end - warp.start) / CTL) + 2;
  const ctl = new Float64Array(nCtl);
  const vol = warp.gain ? new Float32Array(nCtl) : null;
  for (let i = 0; i < nCtl; i++) { const f = warp.at(warp.start + i * CTL); ctl[i] = f === null ? NaN : f * srcRate; if (vol) vol[i] = warp.gain!(warp.start + i * CTL); }
  const out = channels.map(() => new Float32Array(len));
  const n = channels[0]?.length ?? 0;
  const k = 1 / (outRate * CTL);
  for (let i = 0; i < len; i++) {
    const u = i * k, j = Math.floor(u), fr = u - j;
    const p0 = ctl[j]!, p1 = ctl[Math.min(nCtl - 1, j + 1)]!;
    if (Number.isNaN(p0) || Number.isNaN(p1)) continue;
    const pos = p0 + (p1 - p0) * fr;
    const x = Math.floor(pos), f = pos - x;
    if (x < 0 || x >= n) continue;
    const g = vol ? vol[j]! + (vol[Math.min(nCtl - 1, j + 1)]! - vol[j]!) * fr : 1;
    const i0 = Math.max(0, x - 1), i2 = Math.min(n - 1, x + 1), i3 = Math.min(n - 1, x + 2);
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c]!;
      const y0 = ch[i0]!, y1 = ch[x]!, y2 = ch[i2]!, y3 = ch[i3]!;
      out[c]![i] = g * (y1 + 0.5 * f * (y2 - y0 + f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0))));
    }
  }
  return out;
}
