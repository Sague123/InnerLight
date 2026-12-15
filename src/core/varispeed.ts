/**
 * Звук видео «как пластинка»: связанный аудиоклип идёт за временем картинки — быстрее, медленнее, назад, стоп.
 * Высота меняется вместе со скоростью (как у пластинки или ленты). Чистые функции: плеер и экспорт считают одинаково.
 */
import { evalContext, mediaFileTime, shotSceneTime } from './evaluate.js';
import { mediaOf } from './media.js';
import type { AudioClipT, LayerT, ProjectDoc, ShotT } from './schema.js';
import { resolveTime } from './time.js';

/** Отрезок клипа во времени трека и момент файла в каждой его точке (null — тишина: за краями файла). */
export interface ClipWarp {
  start: number;
  end: number;
  at(t: number): number | null;
}

/** Слой «Медиа» связанного шота с тем же файлом, что у клипа. */
export function linkedMediaLayer(doc: ProjectDoc, clip: Pick<AudioClipT, 'link' | 'file'>): { shot: ShotT; layer: LayerT } | null {
  if (!clip.link || !clip.file) return null;
  const shot = doc.shots.find((s) => s.id === clip.link);
  const layer = shot?.layers.find((l) => l.type === 'media' && l.enabled && mediaOf(doc, l)?.file === clip.file);
  return shot && layer ? { shot, layer } : null;
}

const plain = (p: { value: unknown; keys: unknown[]; behaviors: unknown[]; expr: unknown } | undefined, v: number) =>
  !p || (p.value === v && !p.keys.length && !p.behaviors.length && !p.expr);

/**
 * Время файла для связанного клипа, если картинка идёт не 1:1 (скорость шота или слоя, ремап, сдвиг сцены).
 * null — клип играет как обычно (окно файла [in, in + dur] со сдвигом offset).
 */
export function clipWarp(doc: ProjectDoc, clip: AudioClipT): ClipWarp | null {
  const found = linkedMediaLayer(doc, clip);
  if (!found) return null;
  const { shot, layer } = found;
  const sp = shot.params, lp = layer.params;
  const identity = sp.timeMode?.value !== 'remap' && plain(sp.speed, 100) && plain(sp.timeOffset, 0)
    && lp.timeMode?.value !== 'remap' && plain(lp.speed, 100);
  if (identity) return null;
  const m = mediaOf(doc, layer)!;
  const ctx = evalContext(doc);
  const a = resolveTime(ctx.time, shot.start), b = resolveTime(ctx.time, shot.end);
  const start = Math.max(a, clip.offset + clip.in);
  const end = Math.min(b, clip.dur === null ? b : clip.offset + clip.in + clip.dur);
  const dur = m.dur ?? 0;
  const loop = (lp.end?.value ?? (m.kind === 'gif' ? 'loop' : 'hold')) === 'loop';
  return {
    start, end,
    at(t) {
      const f = mediaFileTime(ctx, shot, layer, shotSceneTime(ctx, shot, t), a);
      if (!(dur > 0)) return null;
      if (loop) return ((f % dur) + dur) % dur;
      return f >= 0 && f < dur ? f : null;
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
  for (let i = 0; i < nCtl; i++) { const f = warp.at(warp.start + i * CTL); ctl[i] = f === null ? NaN : f * srcRate; }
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
    const i0 = Math.max(0, x - 1), i2 = Math.min(n - 1, x + 1), i3 = Math.min(n - 1, x + 2);
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c]!;
      const y0 = ch[i0]!, y1 = ch[x]!, y2 = ch[i2]!, y3 = ch[i3]!;
      out[c]![i] = y1 + 0.5 * f * (y2 - y0 + f * (2 * y0 - 5 * y1 + 4 * y2 - y3 + f * (3 * (y1 - y2) + y3 - y0)));
    }
  }
  return out;
}
