/**
 * Время исходника → время таймлайна.
 *
 * Прямую функцию «таймлайн → файл» считают те же публичные функции, что и кадр (sceneRef, childScene, mediaFileTime,
 * clipWarp): обрезка, сдвиг, скорость, реверс, ремап, стоп-кадр и вложенность уже внутри них. Здесь она только
 * обращается: по таблице с шагом и уточнением делением пополам. Если решений не одно — отказ, а не догадка.
 */
import { childScene, compOfLayer, evalContext, mediaFileTime, sceneRef, type EvalContext, type SceneRef } from '../../evaluate.js';
import { clipSpan } from '../../audio.js';
import { mediaIdOf } from '../../media.js';
import type { AudioClipT, LayerT, ProjectDoc } from '../../schema.js';
import { clipWarp } from '../../varispeed.js';
import { round4, type MappingRefusal, type Placement } from './types.js';

export interface Instance {
  id: string;
  /** Шот верхнего уровня; у аудиоклипа null. */
  shot: string | null;
  start: number;
  end: number;
  /** Момент файла (с) в момент таймлайна t или NaN — исходник там не виден. */
  fileAt(t: number): number;
}

/** Все экземпляры медиа на таймлайне: слои «Медиа» и «Камера», на любой глубине вложенности. */
export function mediaInstances(doc: ProjectDoc, mediaId: string, ctx: EvalContext = evalContext(doc)): Instance[] {
  const media = doc.media.find((m) => m.id === mediaId);
  if (!media) return [];
  const dur = media.dur ?? Infinity;
  const hidden = new Set(doc.videoTracks.filter((t) => t.hidden).map((t) => t.id));
  const out: Instance[] = [];
  const walk = (scene: SceneRef, shot: string) => {
    for (const l of scene.layers) {
      if (!l.enabled) continue;
      if (mediaIdOf(l) === mediaId && (l.type === 'media' || l.type === 'camera')) out.push(layerInstance(ctx, scene, l, shot, dur, media.kind === 'gif'));
      else if (l.type === 'comp' && compOfLayer(ctx, l)) { const kid = childScene(ctx, scene, l.id); if (kid) walk(kid, shot); }
    }
  };
  for (const s of doc.shots) {
    if (hidden.has(s.track)) continue;
    const root = sceneRef(ctx, s.id);
    if (root) walk(root, s.id);
  }
  return out;
}

function layerInstance(ctx: EvalContext, scene: SceneRef, l: LayerT, shot: string, dur: number, gif: boolean): Instance {
  const path = `${scene.base}/layers/${l.id}`, base = scene.zero + (l.localOrigin ?? 0), r = l.localRange;
  const loop = (l.params.end?.value ?? (gif ? 'loop' : 'hold')) === 'loop';
  return {
    id: `${scene.id}/${l.id}`, shot, start: scene.start, end: scene.end,
    fileAt: (t) => {
      const x = scene.visible(t);
      if (x === null || (r && (x < r.start || x >= r.end))) return NaN;
      const f = mediaFileTime(ctx, path, l, x, base);
      if (loop && Number.isFinite(dur)) return ((f % dur) + dur) % dur;
      return f >= -1e-6 && f < dur ? f : NaN;
    },
  };
}

/** Аудиоклип как экземпляр: окно файла со сдвигом или кривая связанного видео. */
export function audioInstance(doc: ProjectDoc, clip: AudioClipT): Instance {
  const warp = clipWarp(doc, clip);
  if (warp) return { id: clip.id, shot: null, start: warp.start, end: warp.end, fileAt: (t) => (t >= warp.start && t < warp.end ? warp.at(t) ?? NaN : NaN) };
  const span = clipSpan(clip);
  const start = Math.max(0, span.a), end = Math.min(doc.comp.duration, span.b);
  return { id: clip.id, shot: null, start, end, fileAt: (t) => (t >= start && t < end ? t - clip.offset : NaN) };
}

export interface Inverter {
  /** s — момент файла; range — длина события в файле, с. */
  find(s: number, length?: number): { placement: Placement } | { reason: MappingRefusal; detail: string };
}

const MAX_POINTS = 600_000;

export function inverter(inst: Instance, fps: number): Inverter {
  const rate = fps > 0 ? fps : 60;
  const len = Math.max(0, inst.end - inst.start);
  const h = Math.max(1 / Math.min(960, Math.max(480, rate * 2)), len / MAX_POINTS);
  const n = Math.ceil(len / h);
  const ts = new Float64Array(n), g = new Float64Array(n);
  for (let i = 0; i < n; i++) { ts[i] = inst.start + i * h; g[i] = inst.fileAt(ts[i]!); }

  return {
    find(s, length = 0) {
      const frame = 1 / rate;
      // стоп-кадр: на экране кадр с этим моментом, а время файла не идёт
      let still = 0, stillAt = NaN;
      for (let i = 1; i < n; i++) {
        if (Math.abs(g[i]! - s) < frame && Math.abs(g[i]! - g[i - 1]!) / h < 0.02) {
          if (!still) stillAt = ts[i - 1]!;
          if (++still * h >= 0.05) return { reason: 'freeze', detail: `кадр стоит с ${stillAt.toFixed(3)} с таймлайна — точного момента нет` };
        } else still = 0;
      }
      const roots: number[] = [];
      const add = (t: number) => { if (!roots.some((r) => Math.abs(r - t) <= 2 * h)) roots.push(t); };
      for (let i = 0; i < n; i++) {
        const a = g[i]! - s;
        if (Math.abs(a) <= 1e-6) { add(ts[i]!); continue; }
        const b = i + 1 < n ? g[i + 1]! - s : NaN;
        if (!(a * b < 0)) continue;
        let lo = ts[i]!, hi = ts[i + 1]!;
        for (let k = 0; k < 40; k++) {
          const m = (lo + hi) / 2, v = inst.fileAt(m) - s;
          if (v * a > 0) lo = m; else hi = m;
        }
        const t = (lo + hi) / 2;
        // смена знака прыжком (ремап скачком, шов цикла) — не решение
        if (Math.abs(inst.fileAt(t) - s) < 1e-3) add(t);
      }
      if (!roots.length) return { reason: 'not_on_timeline', detail: 'обрезано или не показывается на этом экземпляре' };
      if (roots.length > 1) return { reason: 'multiple', detail: `показывается ${roots.length} раза: ${roots.slice(0, 4).map((r) => r.toFixed(3)).join(', ')} с` };
      const t = roots[0]!;
      const before = inst.fileAt(t - h), here = inst.fileAt(t), after = inst.fileAt(t + h);
      const slope = Number.isFinite(before) && Number.isFinite(after) ? (after - before) / (2 * h) : Number.isFinite(after) ? (after - here) / h : (here - before) / h;
      if (!(Math.abs(slope) >= 0.02)) return { reason: 'freeze', detail: `время файла стоит в ${t.toFixed(3)} с таймлайна` };
      const span = length / Math.abs(slope);
      const reverse = slope < 0;
      return {
        placement: {
          instance: inst.id, shot: inst.shot, parentTimelineTime: round4(t),
          parentRange: reverse ? [round4(t - span), round4(t)] : [round4(t), round4(t + span)],
          direction: reverse ? 'reverse' : 'forward', rate: round4(Math.abs(slope)),
        },
      };
    },
  };
}
