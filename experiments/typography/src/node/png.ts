/** PNG без зависимостей: RGBA → файл. flip — строки снизу вверх (так отдаёт WebGL). */
import { promises as fs } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

export function png(rgba: Uint8Array, w: number, h: number, flip = false): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgba.buffer, rgba.byteOffset + (flip ? h - 1 - y : y) * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  const chunk = (type: string, data: Buffer) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'ascii'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
export const writePng = (file: string, rgba: Uint8Array, w: number, h: number, flip = false) => fs.writeFile(file, png(rgba, w, h, flip));
