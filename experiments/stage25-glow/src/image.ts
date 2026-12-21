/**
 * Изображения для эталона и тестов. RGBA float32, строка 0 — ВЕРХНЯЯ (как в файлах).
 * GL-текстуры хранят строку 0 снизу (v = 0): раннер переворачивает при загрузке и чтении, а операции
 * проходов (min/max/размытие по осям) симметричны, так что ориентация на результат не влияет.
 */
import { deflateSync } from 'node:zlib';
import { srgbEncode, type Vec3 } from './color.js';

export interface Img { w: number; h: number; data: Float32Array }

export const newImg = (w: number, h: number, fill: [number, number, number, number] = [0, 0, 0, 0]): Img => {
  const data = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(fill, i * 4);
  return { w, h, data };
};
export const cloneImg = (a: Img): Img => ({ w: a.w, h: a.h, data: new Float32Array(a.data) });

/** Пиксель с зажимом координат к краю (как CLAMP_TO_EDGE). */
export function px(img: Img, x: number, y: number): [number, number, number, number] {
  const xi = Math.min(Math.max(x, 0), img.w - 1);
  const yi = Math.min(Math.max(y, 0), img.h - 1);
  const i = (yi * img.w + xi) * 4;
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!, img.data[i + 3]!];
}

/** straight → premultiplied и обратно (RGB в той же кодировке). */
export function premultiply(img: Img): Img {
  const o = cloneImg(img);
  const d = o.data;
  for (let i = 0; i < o.w * o.h; i++) { const a = d[i * 4 + 3]!; for (let c = 0; c < 3; c++) d[i * 4 + c] = d[i * 4 + c]! * a; }
  return o;
}
export function unpremultiply(img: Img): Img {
  const o = cloneImg(img);
  for (let i = 0; i < o.w * o.h; i++) {
    const a = o.data[i * 4 + 3]!;
    for (let c = 0; c < 3; c++) o.data[i * 4 + c] = a > 1e-5 ? o.data[i * 4 + c]! / a : 0;
  }
  return o;
}

/** Положить premultiplied-кадр поверх непрозрачного фона (оба в одной кодировке). Результат непрозрачный. */
export function overPremul(fg: Img, bg: Img): Img {
  const o = newImg(fg.w, fg.h);
  for (let i = 0; i < fg.w * fg.h; i++) {
    const a = Math.min(Math.max(fg.data[i * 4 + 3]!, 0), 1);
    for (let c = 0; c < 3; c++) o.data[i * 4 + c] = fg.data[i * 4 + c]! + bg.data[i * 4 + c]! * (1 - a);
    o.data[i * 4 + 3] = 1;
  }
  return o;
}

/**
 * То же, но смешение — в ЛИНЕЙНОМ свете (физически верное наложение): входы кодированные, выход кодированный.
 * fg — premultiplied в кодировке sRGB; смешивать premultiplied-значения в кодировке нельзя, поэтому
 * разворачиваем в straight, декодируем, смешиваем, кодируем обратно.
 */
export function overPremulLinear(fg: Img, bg: Img, decode: (x: number) => number): Img {
  const o = newImg(fg.w, fg.h);
  for (let i = 0; i < fg.w * fg.h; i++) {
    const a = Math.min(Math.max(fg.data[i * 4 + 3]!, 0), 1);
    for (let c = 0; c < 3; c++) {
      const f = a > 1e-5 ? fg.data[i * 4 + c]! / a : 0;
      const lin = decode(f) * a + decode(bg.data[i * 4 + c]!) * (1 - a);
      o.data[i * 4 + c] = srgbEncode(lin);
    }
    o.data[i * 4 + 3] = 1;
  }
  return o;
}

/** Серое изображение из канала альфы (непрозрачное). */
export function alphaToGray(img: Img): Img {
  const o = newImg(img.w, img.h, [0, 0, 0, 1]);
  for (let i = 0; i < img.w * img.h; i++) { const a = img.data[i * 4 + 3]!; o.data[i * 4] = a; o.data[i * 4 + 1] = a; o.data[i * 4 + 2] = a; }
  return o;
}

/** Залить сплошным цветом (непрозрачный фон). */
export const solid = (w: number, h: number, c: Vec3): Img => newImg(w, h, [c[0], c[1], c[2], 1]);

/* ───────────── PNG (8 бит RGB/RGBA, без зависимостей) ───────────── */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (buf: Uint8Array): number => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Кодировать Img в PNG. Значения кадрируются в 0…1 и округляются; alpha=false — RGB без альфы (A отбрасывается). */
export function encodePng(img: Img, alpha = false): Buffer {
  const ch = alpha ? 4 : 3;
  const raw = Buffer.alloc((img.w * ch + 1) * img.h);
  for (let y = 0; y < img.h; y++) {
    raw[y * (img.w * ch + 1)] = 0;
    for (let x = 0; x < img.w; x++) {
      const i = (y * img.w + x) * 4;
      for (let c = 0; c < ch; c++) raw[y * (img.w * ch + 1) + 1 + x * ch + c] = Math.round(Math.min(Math.max(img.data[i + c]!, 0), 1) * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0); ihdr.writeUInt32BE(img.h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', new Uint8Array(0))]);
}

/** Увеличить в целое число раз (nearest) — для показа мелких деталей. */
export function upscale(img: Img, k: number): Img {
  const o = newImg(img.w * k, img.h * k);
  for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) o.data.set(px(img, Math.floor(x / k), Math.floor(y / k)), (y * o.w + x) * 4);
  return o;
}
export function crop(img: Img, x0: number, y0: number, w: number, h: number): Img {
  const o = newImg(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o.data.set(px(img, x0 + x, y0 + y), (y * w + x) * 4);
  return o;
}

/** Склеить изображения в строку с зазором gap (фон — тёмно-серый). */
export function hstack(imgs: Img[], gap = 4, bg: Vec3 = [0.1, 0.1, 0.1]): Img {
  const h = Math.max(...imgs.map((i) => i.h));
  const w = imgs.reduce((s, i) => s + i.w, 0) + gap * (imgs.length - 1);
  const o = solid(w, h, bg);
  let ox = 0;
  for (const im of imgs) { for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) o.data.set(im.data.subarray((y * im.w + x) * 4, (y * im.w + x) * 4 + 4), (y * w + ox + x) * 4); ox += im.w + gap; }
  return o;
}
export function vstack(imgs: Img[], gap = 4, bg: Vec3 = [0.1, 0.1, 0.1]): Img {
  const w = Math.max(...imgs.map((i) => i.w));
  const h = imgs.reduce((s, i) => s + i.h, 0) + gap * (imgs.length - 1);
  const o = solid(w, h, bg);
  let oy = 0;
  for (const im of imgs) { for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) o.data.set(im.data.subarray((y * im.w + x) * 4, (y * im.w + x) * 4 + 4), ((oy + y) * w + x) * 4); oy += im.h + gap; }
  return o;
}

/** Уменьшить в k раз усреднением коробкой (k — целое; для показа кадров 1080p в виде листа). */
export function boxDown(img: Img, k: number): Img {
  const w = Math.floor(img.w / k), h = Math.floor(img.h / k), o = newImg(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
    let s = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += img.data[((y * k + j) * img.w + x * k + i) * 4 + c]!;
    o.data[(y * w + x) * 4 + c] = s / (k * k);
  }
  return o;
}
