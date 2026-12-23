/**
 * Кадр последовательности записи для окна: байты файла как есть. PNG декодирует браузер, TGA — окно в отдельном потоке
 * (core/hlae/tga.ts): разбор большого кадра не занимает ни основной процесс, ни поток окна.
 * EXR в кадре не показывается: глубина — данные (читаются как float в frames.ts), цветной EXR — пока нет.
 * Только чтение исходников.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import type { DepthFrame } from '../../core/hlae/depth.js';
import { readExrChannel } from '../../core/hlae/exr.js';

export { decodeTga } from '../../core/hlae/tga.js';
export type SeqFrame = { kind: 'encoded' | 'tga'; bytes: Uint8Array };

/** Имя кадра — только имя файла внутри папки последовательности (без путей). */
export function frameFile(folder: string, name: string): string {
  if (!name || name !== path.basename(name) || name === '.' || name === '..' || /[\\/]/.test(name)) throw new Error('кадр — только имя файла в папке последовательности');
  return path.join(folder, name);
}

export async function readSequenceFrame(folder: string, name: string): Promise<SeqFrame> {
  const file = frameFile(folder, name);
  const ext = path.extname(name).slice(1).toLowerCase();
  const bytes = await fs.readFile(file);
  const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ext === 'png') return { kind: 'encoded', bytes: view };
  if (ext === 'tga') return { kind: 'tga', bytes: view };
  throw new Error(`кадры .${ext} в кадре пока не показываются`);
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
