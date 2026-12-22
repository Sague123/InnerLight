/**
 * Чтение кадров с диска по кадру источника: глубина (float из EXR как есть) и путь к файлу кадра последовательности.
 * Ничего не пишет рядом с исходниками.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { readExrChannel } from '../../core/hlae/exr.js';
import type { DepthFrame } from '../../core/hlae/depth.js';
import type { DepthEncoding } from '../../core/hlae/depth.js';
import type { SourceInfo } from '../../core/hlae/types.js';
import { run } from './ffmpeg.js';

const inflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));

/** Файл кадра последовательности по номеру. */
export function sequenceFile(s: Pick<SourceInfo, 'path' | 'pattern'>, fileNumber: number): string {
  const m = /%0(\d+)d/.exec(s.pattern!)!;
  const name = s.pattern!.replace(m[0], String(fileNumber).padStart(Number(m[1]), '0'));
  return path.join(path.dirname(s.path), name);
}

/** Кадр глубины по индексу кадра потока (0 — первый). */
export async function loadDepthFrame(s: SourceInfo, index: number, enc: DepthEncoding): Promise<DepthFrame> {
  if (s.kind === 'sequence' && s.format === 'exr') {
    const buf = await readFile(sequenceFile(s, (s.firstNumber ?? 0) + index));
    const ch = readExrChannel(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), enc.channel, inflate);
    return { width: ch.width, height: ch.height, data: ch.data };
  }
  // нормализованная глубина (видео/PNG/TGA): яркость 0…1 во float через ffmpeg, кадр по номеру — без поиска по времени
  const input = s.kind === 'sequence' ? sequenceFile(s, (s.firstNumber ?? 0) + index) : s.path;
  const sel = s.kind === 'video' ? ['-vf', `select=eq(n\\,${index})`, '-vsync', '0'] : [];
  const r = await run(['-v', 'error', '-i', input, ...sel, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'grayf32le', 'pipe:1']);
  if (r.code !== 0 || !r.stdout.length) throw new Error(`Не удалось прочитать кадр ${index} глубины: ${r.stderr.trim().split('\n').at(-1)}`);
  const w = s.w!, h = s.h!;
  const data = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + w * h * 4));
  return { width: w, height: h, data };
}
