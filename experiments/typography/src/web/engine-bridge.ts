/**
 * Мост к настоящему рендеру без правки src/: слой `text2d` подаётся в FrameRenderer как медиа-слой, чья текстура — холст с текстом.
 * Так текст получает всё, что есть у плоских слоёв: порядок, наложение, стек эффектов (свечение, глитч…), пост, переходы, точный цвет.
 *
 * Чего мост не может (рендер внутри сам зовёт evaluate): эффект «Эхо» и точки для частиц из текста. При интеграции этих границ нет.
 */
import * as THREE from 'three';
import { evalContext, evaluate, type EvalContext, type Frame, type LayerFrame, type ShotFrame } from '../../../../src/core/evaluate.js';
import type { MediaT, ProjectDoc, ValueT } from '../../../../src/core/schema.js';
import { SHAPE_PX_PER_M } from '../../../../src/core/shape.js';
import { MediaTextures } from '../../../../src/app/renderer/render/media.js';
import type { TextFrame } from '../text/animate.js';
import { evalText } from '../text/drive.js';
import type { FontBook } from '../text/font.js';
import { geometryHash } from '../text/geometry.js';
import { isTextAnimator, TEXT_LAYER } from '../text/specs.js';
import { context, drawText } from './raster.js';
import { toLinear } from './hdr.js';

const PREFIX = 'text2d_';
interface Slot { canvas: HTMLCanvasElement; tex: THREE.DataTexture; key: string; used: number }

/** Поставщик текстур: обычные медиа — как в движке, тексты — свои холсты (по месту показа). */
export class TextMedia extends MediaTextures {
  #slots = new Map<string, Slot>();
  #tick = 0;
  begin2d() { this.#tick++; }
  put(slot: string, f: TextFrame, W: number, H: number, view: number, place: boolean): void {
    let s = this.#slots.get(slot);
    const w = Math.max(1, Math.round(W * view)), h = Math.max(1, Math.round(H * view));
    if (s && (s.canvas.width !== w || s.canvas.height !== h)) { s.tex.dispose(); s = undefined; }
    if (!s) {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const tex = new THREE.DataTexture(new Uint16Array(w * h * 4), w, h, THREE.RGBAFormat, THREE.HalfFloatType);
      tex.colorSpace = THREE.LinearSRGBColorSpace;
      tex.minFilter = tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      s = { canvas, tex, key: '', used: 0 };
      this.#slots.set(slot, s);
    }
    s.used = this.#tick;
    const key = `${geometryHash(f)}|${place}`;
    if (s.key !== key) { drawText(context(s.canvas), f, W, H, view, place); toLinear(context(s.canvas), s.tex.image.data as Uint16Array); s.tex.needsUpdate = true; s.key = key; }
  }
  sweep() { for (const [k, s] of this.#slots) if (s.used < this.#tick - 2) { s.tex.dispose(); this.#slots.delete(k); } }
  override texture(m: MediaT, t: number, slot: string, clock?: number): THREE.Texture | null {
    return m.id.startsWith(PREFIX) ? this.#slots.get(slot)?.tex ?? null : super.texture(m, t, slot, clock);
  }
  disposeText() { for (const s of this.#slots.values()) s.tex.dispose(); this.#slots.clear(); }
}

export interface Bridged { frame: Frame; doc: ProjectDoc; texts: { scene: string; layer: string; frame: TextFrame }[] }

/** evaluate + тексты: кадр и документ, которые понимает нынешний FrameRenderer. view — пикселей картинки на пиксель композиции. */
export function bridge(doc: ProjectDoc, t: number, book: FontBook, media: TextMedia, view: number, ctx: EvalContext = evalContext(doc)): Bridged {
  const src = evaluate(doc, t, ctx), extra = new Map<string, MediaT>(), texts: Bridged['texts'] = [];
  media.begin2d();
  const scene = (s: ShotFrame): ShotFrame => {
    const size = s.size ?? doc.comp;
    return { ...s, layers: s.layers.map((l): LayerFrame => {
      if (l.scene) return { ...l, scene: scene(l.scene) };
      if (l.type !== TEXT_LAYER) return l;
      const f = evalText(ctx, s, l, t, book), inFrame = l.params.space !== 'scene';
      texts.push({ scene: s.id, layer: l.id, frame: f });
      media.put(`${s.id}/${l.id}`, f, size.w, size.h, view, inFrame);
      const id = `${PREFIX}${size.w}x${size.h}`;
      extra.set(id, { id, name: 'текст', file: id, kind: 'image', w: size.w, h: size.h, dur: null, fps: null, alpha: true, audio: false });
      const params: Record<string, ValueT> = inFrame
        // место, поворот и масштаб уже в картинке: буквы резкие при любом наезде
        ? { ...MEDIA, space: 'frame', opacity: 1, guide: l.params.guide ?? false }
        : { ...MEDIA, space: 'scene', position: l.params.position ?? [0, 0, 0], rotation: l.params.rotation ?? [0, 0, 0], scale: (Number(l.params.scale ?? 1) * size.h) / SHAPE_PX_PER_M, opacity: 1, guide: l.params.guide ?? false };
      return { ...l, type: 'media', source: `media:${id}`, params, stack: l.stack.filter((i) => !isTextAnimator(i.type)), time: 0 };
    }) };
  };
  const frame: Frame = { ...src, tracks: src.tracks.map((tr) => ({ ...tr, shots: tr.shots.map(scene) })) };
  media.sweep();
  return { frame, doc: extra.size ? { ...doc, media: [...doc.media, ...extra.values()] } : doc, texts };
}
const MEDIA: Record<string, ValueT> = { fit: 'none', position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, opacity: 1, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0, frameBlend: 'nearest', end: 'hold', lit: false, role: 'image', timeMode: 'speed', speed: 100, remap: 0, start: 0 };
