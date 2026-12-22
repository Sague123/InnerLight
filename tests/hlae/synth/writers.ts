/** Писатели синтетических файлов HLAE: TGA, OpenEXR (float/half, NONE/ZIPS/ZIP), WAV, .cam. Только для тестов и демо. */
import { deflateSync } from 'node:zlib';
import type { SourceCamera } from '../../../src/core/hlae/coords.js';

/** TGA без сжатия, 24 или 32 бита, начало сверху слева. rgba — по 4 байта на пиксель (R, G, B, A). */
export function tga(w: number, h: number, rgba: Uint8Array, alpha: boolean): Buffer {
  const bpp = alpha ? 4 : 3;
  const out = Buffer.alloc(18 + w * h * bpp);
  out[2] = 2; out.writeUInt16LE(w, 12); out.writeUInt16LE(h, 14); out[16] = bpp * 8; out[17] = 0x20 | (alpha ? 8 : 0);
  for (let i = 0, o = 18; i < w * h; i++, o += bpp) {
    out[o] = rgba[i * 4 + 2]!; out[o + 1] = rgba[i * 4 + 1]!; out[o + 2] = rgba[i * 4]!;
    if (alpha) out[o + 3] = rgba[i * 4 + 3]!;
  }
  return out;
}

/** Прочитать TGA (тип 2, без сжатия) в RGBA — для проверки кадров в тестах. */
export function readTga(b: Buffer): { w: number; h: number; rgba: Uint8Array } {
  const w = b.readUInt16LE(12), h = b.readUInt16LE(14), bpp = b[16]! / 8, top = (b[17]! & 0x20) !== 0;
  const rgba = new Uint8Array(w * h * 4);
  const o0 = 18 + b[0]!;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sy = top ? y : h - 1 - y, o = o0 + (sy * w + x) * bpp, i = (y * w + x) * 4;
    rgba[i] = b[o + 2]!; rgba[i + 1] = b[o + 1]!; rgba[i + 2] = b[o]!; rgba[i + 3] = bpp === 4 ? b[o + 3]! : 255;
  }
  return { w, h, rgba };
}

const f2h = (() => {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  return (v: number) => {
    f[0] = v; const x = u[0]!;
    const s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 127 + 15, m = x & 0x7fffff;
    if (e <= 0) return s; if (e >= 31) return s | 0x7c00;
    return s | ((e << 10) + ((m + 0x1000) >>> 13));
  };
})();

export interface ExrChannelIn { name: string; type: 'half' | 'float'; data: Float32Array }

/** OpenEXR построчный, один слой. Каналы сортируются по имени, как требует формат. */
export function exr(w: number, h: number, channels: ExrChannelIn[], compression: 'none' | 'zips' | 'zip' = 'zip', extra: Record<string, string> = {}): Buffer {
  const chs = [...channels].sort((a, b) => (a.name < b.name ? -1 : 1));
  const parts: Buffer[] = [];
  const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
  const f32 = (v: number) => { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; };
  const attr = (name: string, type: string, val: Buffer) => parts.push(Buffer.from(`${name}\0${type}\0`, 'latin1'), u32(val.length), val);
  attr('channels', 'chlist', Buffer.concat([...chs.flatMap((c) => [Buffer.from(`${c.name}\0`, 'latin1'), u32(c.type === 'half' ? 1 : 2), Buffer.from([0, 0, 0, 0]), u32(1), u32(1)]), Buffer.from([0])]));
  attr('compression', 'compression', Buffer.from([{ none: 0, zips: 2, zip: 3 }[compression]]));
  const box = Buffer.concat([u32(0), u32(0), u32(w - 1), u32(h - 1)]);
  attr('dataWindow', 'box2i', box);
  attr('displayWindow', 'box2i', box);
  attr('lineOrder', 'lineOrder', Buffer.from([0]));
  attr('pixelAspectRatio', 'float', f32(1));
  attr('screenWindowCenter', 'v2f', Buffer.concat([f32(0), f32(0)]));
  attr('screenWindowWidth', 'float', f32(1));
  for (const [k, v] of Object.entries(extra)) attr(k, 'string', Buffer.from(v, 'utf8'));
  parts.push(Buffer.from([0]));
  const header = Buffer.concat([u32(20000630), u32(2), ...parts]);
  const lpb = compression === 'zip' ? 16 : 1;
  const nb = Math.ceil(h / lpb);
  const chunks: Buffer[] = [];
  for (let b = 0; b < nb; b++) {
    const y0 = b * lpb, lines = Math.min(lpb, h - y0);
    const raw: Buffer[] = [];
    for (let l = 0; l < lines; l++) for (const c of chs) {
      const row = Buffer.alloc(w * (c.type === 'half' ? 2 : 4));
      for (let x = 0; x < w; x++) { const v = c.data[(y0 + l) * w + x]!; if (c.type === 'half') row.writeUInt16LE(f2h(v), x * 2); else row.writeFloatLE(v, x * 4); }
      raw.push(row);
    }
    let data = Buffer.concat(raw);
    if (compression !== 'none') {
      // развязка половин + предиктор, затем zlib (как в OpenEXR)
      const t = Buffer.alloc(data.length), half = (data.length + 1) >> 1;
      for (let i = 0, a = 0, c = half; i < data.length; i++) { if (i & 1) t[c++] = data[i]!; else t[a++] = data[i]!; }
      for (let i = t.length - 1; i > 0; i--) t[i] = (t[i]! - t[i - 1]! + 128 + 256) & 0xff;
      const z = deflateSync(t);
      if (z.length < data.length) data = z;
    }
    chunks.push(Buffer.concat([u32(y0), u32(data.length), data]));
  }
  const table = Buffer.alloc(8 * nb);
  let off = header.length + table.length;
  chunks.forEach((c, i) => { table.writeBigUInt64LE(BigInt(off), i * 8); off += c.length; });
  return Buffer.concat([header, table, ...chunks]);
}

/** WAV 16 бит, тишина заданной длины. */
export function wav(seconds: number, rate = 48000, channels = 2): Buffer {
  const n = Math.round(seconds * rate) * channels * 2;
  const b = Buffer.alloc(44 + n);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * 2, 28); b.writeUInt16LE(channels * 2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1'); b.writeUInt32LE(n, 40);
  return b;
}

/** .cam как пишет HLAE (CamIO.cpp): заголовок версии 2 и строки с 6 знаками. fov — горизонтальный FOV кадра. */
export function camFile(rows: { time: number; cam: SourceCamera }[], o: { version?: number; scaleFov?: string; crlf?: boolean; channels?: string } = {}): string {
  const nl = o.crlf ? '\r\n' : '\n';
  const head = ['advancedfx Cam', `version ${o.version ?? 2}`];
  if (o.scaleFov) head.push(`scaleFov ${o.scaleFov}`);
  head.push(o.channels ?? 'channels time xPosition yPosition zPosition xRotation yRotation zRotation fov', 'DATA');
  const f = (v: number) => v.toFixed(6);
  const lines = rows.map(({ time, cam: c }) => [time, c.position[0], c.position[1], c.position[2], c.roll, c.pitch, c.yaw, c.hfov].map(f).join(' '));
  return head.concat(lines).join(nl) + nl;
}
