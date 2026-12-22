/** Заголовки кадров (только начало файла): размер, альфа, каналы EXR. Неверный формат — ошибка с понятным текстом. */
import { open } from 'node:fs/promises';
import { depthChannel, parseExrHeader } from '../../core/hlae/exr.js';
import { probeVideo } from './ffmpeg.js';

export interface ImageHeader {
  w: number;
  h: number;
  alpha: boolean;
  codec: string;
  exr?: { channels: string[]; compression: string; depthChannel: string | null; pixelType: string | null; attributes: Record<string, unknown> };
}

export async function readHead(file: string, n: number): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/** Быстрая проверка сигнатуры кадра по первым байтам (для каждого файла последовательности). */
export function looksValid(b: Buffer, ext: string): boolean {
  if (ext === 'tga') return b.length >= 18 && [1, 2, 3, 9, 10, 11].includes(b[2]!) && b.readUInt16LE(12) > 0 && b.readUInt16LE(14) > 0 && [8, 15, 16, 24, 32].includes(b[16]!);
  if (ext === 'png') return b.length >= 8 && b.readUInt32BE(0) === 0x89504e47;
  if (ext === 'exr') return b.length >= 8 && b.readInt32LE(0) === 20000630;
  if (ext === 'bmp') return b.length >= 2 && b.toString('latin1', 0, 2) === 'BM';
  if (ext === 'jpg' || ext === 'jpeg') return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8;
  return b.length > 0;
}

export async function imageHeader(file: string, ext: string): Promise<ImageHeader> {
  if (ext === 'tga') {
    const b = await readHead(file, 18);
    if (b.length < 18 || ![1, 2, 3, 9, 10, 11].includes(b[2]!) || b.readUInt16LE(12) === 0 || b.readUInt16LE(14) === 0) throw new Error('не TGA (неверный заголовок)');
    return { w: b.readUInt16LE(12), h: b.readUInt16LE(14), alpha: b[16] === 32 || (b[17]! & 0x0f) > 0, codec: 'tga' };
  }
  if (ext === 'png') {
    const b = await readHead(file, 33);
    if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('latin1', 12, 16) !== 'IHDR') throw new Error('не PNG (нет сигнатуры)');
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), alpha: [4, 6].includes(b[25]!), codec: 'png' };
  }
  if (ext === 'bmp') {
    const b = await readHead(file, 30);
    if (b.length < 30 || b.toString('latin1', 0, 2) !== 'BM') throw new Error('не BMP');
    return { w: b.readInt32LE(18), h: Math.abs(b.readInt32LE(22)), alpha: b.readUInt16LE(28) === 32, codec: 'bmp' };
  }
  if (ext === 'exr') {
    const b = await readHead(file, 1 << 20);
    const h = parseExrHeader(new Uint8Array(b.buffer, b.byteOffset, b.length), file);
    const dc = depthChannel(h);
    const err = h.issues.find((i) => i.level === 'error');
    if (err) throw new Error(err.message);
    return {
      w: h.width, h: h.height, alpha: h.channels.some((c) => c.name === 'A'), codec: `exr/${h.compression}`,
      exr: {
        channels: h.channels.map((c) => c.name), compression: h.compression, depthChannel: dc,
        pixelType: dc ? h.channels.find((c) => c.name === dc)!.type : h.channels[0]?.type ?? null,
        attributes: Object.fromEntries(Object.entries(h.attributes).map(([k, v]) => [k, v.value])),
      },
    };
  }
  const v = await probeVideo(file);
  if (!v || !v.w) throw new Error('ffmpeg не открыл файл как изображение');
  return { w: v.w, h: v.h, alpha: v.alpha, codec: v.codec };
}

/** WAV: частота, каналы, длительность — из заголовка RIFF. */
export async function wavHeader(file: string, size: number): Promise<{ sampleRate: number; channels: number; duration: number } | null> {
  const b = await readHead(file, 4096);
  if (b.length < 12 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return null;
  let p = 12, rate = 0, ch = 0, byteRate = 0, dataSize = -1;
  while (p + 8 <= b.length) {
    const id = b.toString('latin1', p, p + 4), n = b.readUInt32LE(p + 4);
    if (id === 'fmt ') { ch = b.readUInt16LE(p + 10); rate = b.readUInt32LE(p + 12); byteRate = b.readUInt32LE(p + 16); }
    if (id === 'data') { dataSize = n === 0xffffffff || n === 0 ? size - p - 8 : n; break; }
    p += 8 + n + (n & 1);
  }
  if (!rate || !byteRate) return null;
  return { sampleRate: rate, channels: ch, duration: dataSize >= 0 ? dataSize / byteRate : (size - 44) / byteRate };
}
