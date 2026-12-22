/**
 * Кадр последовательности записи для окна: PNG — как есть (декодирует окно), TGA — в RGBA здесь (окно TGA не читает).
 * EXR в кадре не показывается: глубина — данные (читаются как float в frames.ts), цветной EXR — пока нет.
 * Только чтение исходников.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import type { DepthFrame } from '../../core/hlae/depth.js';
import { readExrChannel } from '../../core/hlae/exr.js';

export type SeqFrame =
  | { kind: 'encoded'; bytes: Uint8Array }
  | { kind: 'rgba'; w: number; h: number; data: Uint8Array };

/** Имя кадра — только имя файла внутри папки последовательности (без путей). */
export function frameFile(folder: string, name: string): string {
  if (!name || name !== path.basename(name) || name === '.' || name === '..' || /[\\/]/.test(name)) throw new Error('кадр — только имя файла в папке последовательности');
  return path.join(folder, name);
}

export async function readSequenceFrame(folder: string, name: string): Promise<SeqFrame> {
  const file = frameFile(folder, name);
  const ext = path.extname(name).slice(1).toLowerCase();
  const bytes = await fs.readFile(file);
  if (ext === 'png') return { kind: 'encoded', bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
  if (ext === 'tga') return { kind: 'rgba', ...decodeTga(bytes) };
  throw new Error(`кадры .${ext} в кадре пока не показываются`);
}

/**
 * TGA → RGBA сверху вниз. Типы 2 (truecolor), 3 (gray) и их RLE (10, 11); 8/24/32 бит. Альфа — если 32 бит, иначе 255.
 */
export function decodeTga(b: Uint8Array): { w: number; h: number; data: Uint8Array } {
  if (b.length < 18) throw new Error('TGA: файл короче заголовка');
  const idLen = b[0]!, cmapType = b[1]!, type = b[2]!;
  const cmapLen = b[5]! | (b[6]! << 8), cmapDepth = b[7]!;
  const w = b[12]! | (b[13]! << 8), h = b[14]! | (b[15]! << 8), bpp = b[16]!, desc = b[17]!;
  if (![2, 3, 10, 11].includes(type)) throw new Error(`TGA: тип ${type} не поддерживается`);
  const gray = type === 3 || type === 11, rle = type >= 10;
  const px = bpp >> 3;
  if (gray ? px !== 1 : px !== 3 && px !== 4) throw new Error(`TGA: ${bpp} бит не поддерживается`);
  if (!w || !h) throw new Error('TGA: пустой кадр');
  let o = 18 + idLen + (cmapType ? cmapLen * ((cmapDepth + 7) >> 3) : 0);
  const n = w * h, src = new Uint8Array(n * px);
  if (!rle) {
    if (o + n * px > b.length) throw new Error('TGA: файл обрезан');
    src.set(b.subarray(o, o + n * px));
  } else {
    let i = 0;
    while (i < n) {
      if (o >= b.length) throw new Error('TGA: файл обрезан');
      const head = b[o++]!, count = (head & 0x7f) + 1;
      if (i + count > n) throw new Error('TGA: повреждённые данные RLE');
      if (head & 0x80) {
        const v = b.subarray(o, o + px); o += px;
        for (let k = 0; k < count; k++) src.set(v, (i + k) * px);
      } else {
        src.set(b.subarray(o, o + count * px), i * px); o += count * px;
      }
      i += count;
    }
  }
  const top = (desc & 0x20) !== 0, right = (desc & 0x10) !== 0;
  const out = new Uint8Array(n * 4);
  for (let y = 0; y < h; y++) {
    const sy = top ? y : h - 1 - y;
    for (let x = 0; x < w; x++) {
      const sx = right ? w - 1 - x : x;
      const s = (sy * w + sx) * px, d = (y * w + x) * 4;
      if (gray) { out[d] = out[d + 1] = out[d + 2] = src[s]!; out[d + 3] = 255; }
      else { out[d] = src[s + 2]!; out[d + 1] = src[s + 1]!; out[d + 2] = src[s]!; out[d + 3] = px === 4 ? src[s + 3]! : 255; }
    }
  }
  return { w, h, data: out };
}

/**
 * Кадр глубины EXR — данными: значения канала как есть (float/half → Float32), без нормализации и тонмаппинга.
 * Строки сверху вниз (как пиксели кадра записи).
 */
export async function readDepthFrame(folder: string, name: string, channel: string): Promise<DepthFrame> {
  const file = frameFile(folder, name);
  if (path.extname(name).toLowerCase() !== '.exr') throw new Error('глубина данными — только из EXR');
  const buf = await fs.readFile(file);
  const ch = readExrChannel(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), channel, (d) => new Uint8Array(inflateSync(d)));
  return { width: ch.width, height: ch.height, data: ch.data };
}
