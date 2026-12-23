/**
 * Слой «2D-текст» → плоскость с картинкой. Буквы рисует программный холст (text-raster.ts): сглаживание не зависит от видеокарты, поэтому
 * превью и экспорт совпадают. В видеопамять идёт только прямоугольник с чернилами, 8 бит на канал, а перевод в HDR делает шейдер плоскости.
 *
 * Поправка альфы: белый после обратной кривой ACES — очень большое число, и край буквы с альфой 3 % светился бы на 60 %. Светлый текст
 * над тёмным поэтому сходится так, как на обычном холсте; тёмный над светлым — по обычной альфе; между ними — по яркости цвета.
 */
import * as THREE from 'three';
import type { Mat, TextFrame } from '../../../core/text/animate.js';
import { geometryHash, textBox } from '../../../core/text/geometry.js';
import { ACES_INVERSE_GLSL } from './aces.js';
import { drawText, textSheet } from './text-raster.js';

export function textMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { map: { value: null }, uvMax: { value: new THREE.Vector2(1, 1) } },
    // строки картинки идут сверху вниз
    vertexShader: 'uniform vec2 uvMax; varying vec2 vUv;\nvoid main() { vUv = vec2(uv.x, 1.0 - uv.y) * uvMax; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
${ACES_INVERSE_GLSL}
vec3 lin(vec3 v) { return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v)); }
float grey(float v) { return max(0.0, ilAcesInverse(vec3(v)).g); }
void main() {
  vec4 c = texture2D(map, vUv);
  float k = c.a;
  if (k < 0.002) discard;
  vec3 s = clamp(c.rgb / k, 0.0, 1.0);
  float v = max(s.r, max(s.g, s.b));
  // при малой альфе цвет хранится грубо: разница каналов в этих пределах — шум, а не оттенок
  if (k < 0.5) s = mix(s, vec3(v), step(vec3(v) - s, vec3(0.753 / (255.0 * k))));
  float zero = grey(0.0), full = grey(max(lin(vec3(v)).r, 1e-4));
  float onBlack = full > zero ? clamp((grey(lin(vec3(v * k)).r) - zero) / (full - zero), 0.0, 1.0) : k;
  float a = k >= 0.998 ? 1.0 : k + (onBlack - k) * v;
  gl_FragColor = vec4(ilAcesInverse(lin(s)) * a, a);
}`,
  });
}

/** Картинка текста: где лежит её левый верхний угол (пиксели картинки, от центра слоя или кадра) и сколько занимают чернила. */
export interface TextImage { tex: THREE.DataTexture; x: number; y: number; w: number; h: number; tw: number; th: number }
interface Slot { key: string; img: TextImage | null; bytes: number; used: number }

/** Предел стороны картинки: в сцене огромный текст берётся реже, а не выходит за возможности видеокарты. */
const MAX_SIDE = 4096;
const up = (x: number, step: number) => Math.ceil(x / step) * step;

/** Картинки слоёв текста. Память ограничена: самые давние уходят, как только сумма больше budget. */
export class TextImages {
  #slots = new Map<string, Slot>();
  #tick = 0;
  #bytes = 0;
  /** Сколько раз рисовались буквы (замеры и тесты: неподвижный текст заново не рисуется). */
  rasters = 0;
  constructor(readonly renderer: THREE.WebGLRenderer, public budget = 256 * 1024 * 1024) {}
  get bytes() { return this.#bytes; }
  get size() { return this.#slots.size; }

  begin(): void { this.#tick++; }

  /**
   * Картинка текста f. L — матрица «пиксели слоя → пиксели картинки, начало в центре»; clip — половина кадра в пикселях картинки
   * (буквы за кадром не рисуются) или null; mips — картинку будут показывать под углом и в другом масштабе.
   */
  get(slot: string, f: TextFrame, L: Mat, clip: [number, number] | null, mips: boolean): TextImage | null {
    const key = `${geometryHash(f)}|${L.map((x) => x.toFixed(4)).join(',')}|${clip?.join('x') ?? ''}|${mips}`;
    let s = this.#slots.get(slot);
    if (s) { this.#slots.delete(slot); this.#slots.set(slot, s); s.used = this.#tick; if (s.key === key) return s.img; }
    else this.#slots.set(slot, (s = { key: '', img: null, bytes: 0, used: this.#tick }));
    s.key = key;
    const b = textBox(f, L, true);
    let x0 = b ? Math.floor(b[0]) - 2 : 0, y0 = b ? Math.floor(b[1]) - 2 : 0, x1 = b ? Math.ceil(b[2]) + 2 : 0, y1 = b ? Math.ceil(b[3]) + 2 : 0;
    if (clip) {
      // сетка пикселей картинки совпадает с сеткой кадра: при нечётном размере центр лежит посреди пикселя
      const fx = clip[0] % 1, fy = clip[1] % 1;
      x0 = Math.max(-clip[0], Math.floor(x0 + fx) - fx); y0 = Math.max(-clip[1], Math.floor(y0 + fy) - fy);
      x1 = Math.min(clip[0], Math.ceil(x1 + fx) - fx); y1 = Math.min(clip[1], Math.ceil(y1 + fy) - fy);
    }
    const w = Math.min(x1 - x0, clip ? Infinity : MAX_SIDE), h = Math.min(y1 - y0, clip ? Infinity : MAX_SIDE);
    if (!(w > 0 && h > 0)) { this.#free(s); return null; }
    const c = textSheet(w, h);
    drawText(c, f, [L[0], L[1], L[2], L[3], L[4] - x0, L[5] - y0], w, h);
    this.rasters++;
    // размер с запасом: у анимации рамка меняется каждый кадр, а память — нет
    let img = s.img;
    // мип-уровни зависят от размера картинки целиком, поэтому с ними запас от истории не зависит: превью и экспорт совпадают
    if (!img || (mips && (img.tw !== up(w, 64) || img.th !== up(h, 64))) || w > img.tw || h > img.th || img.tw * img.th > 4 * Math.max(w * h, 1 << 16) || (img.tex.generateMipmaps !== mips)) {
      this.#free(s);
      const tw = up(w, 64), th = up(h, 64), tex = new THREE.DataTexture(null, tw, th, THREE.RGBAFormat, THREE.UnsignedByteType);
      tex.colorSpace = THREE.NoColorSpace;
      tex.premultiplyAlpha = true;
      tex.generateMipmaps = mips;
      tex.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = mips ? 4 : 1;
      s.img = img = { tex, x: 0, y: 0, w: 0, h: 0, tw, th };
      s.bytes = Math.round(tw * th * 4 * (mips ? 4 / 3 : 1));
      this.#bytes += s.bytes;
    }
    Object.assign(img, { x: x0, y: y0, w, h });
    const t = img.tex;
    // за чернилами холст общий: там могли остаться буквы другого слоя, а мип-уровни захватывают и поля
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (img.tw > w) c.clearRect(w, 0, img.tw - w, img.th);
    if (img.th > h) c.clearRect(0, h, w, img.th - h);
    t.image = { data: c.getImageData(0, 0, img.tw, img.th).data as unknown as Uint8Array<ArrayBuffer>, width: img.tw, height: img.th };
    t.needsUpdate = true;
    // сразу в видеопамять: следующая выборка затвора или эха перепишет картинку, а копия в памяти не нужна
    this.renderer.initTexture(t);
    t.image = { data: null, width: img.tw, height: img.th };
    this.#trim();
    return img;
  }

  #free(s: Slot) { if (s.img) { s.img.tex.dispose(); this.#bytes -= s.bytes; s.img = null; s.bytes = 0; } }
  #trim() { for (const [k, s] of this.#slots) { if (this.#bytes <= this.budget) break; if (s.used < this.#tick) { this.#free(s); this.#slots.delete(k); } } }
  /** Отпустить то, чего давно нет в кадре. */
  sweep(age = 120): void { for (const [k, s] of this.#slots) if (s.used < this.#tick - age) { this.#free(s); this.#slots.delete(k); } }
  dispose(): void { for (const s of this.#slots.values()) this.#free(s); this.#slots.clear(); }
}
