/** OpenEXR: float/half как есть, сжатия NONE/ZIPS/ZIP, выбор канала глубины; писатель сверяется с декодером ffmpeg. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { depthChannel, halfToFloat, parseExrHeader, readExrChannel } from '../../src/core/hlae/exr.js';
import { resolveFfmpeg } from '../../src/node/hlae/ffmpeg.js';
import { exr } from './synth/writers.js';

const inflate = (d: Uint8Array) => new Uint8Array(inflateSync(d));
const u8 = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.length);
const ramp = (w: number, h: number, f: (x: number, y: number) => number) => Float32Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w)));

describe('OpenEXR', () => {
  it('глубина float: значения возвращаются бит в бит, при любом сжатии и высоте не кратной блоку', () => {
    const w = 33, h = 37;
    const z = ramp(w, h, (x, y) => 7 + x * 123.456 + y * 0.001 + (x === 5 && y === 5 ? 8192 : 0));
    for (const c of ['none', 'zips', 'zip'] as const) {
      const buf = u8(exr(w, h, [{ name: 'Z', type: 'float', data: z }], c, { software: 'synthetic HLAE' }));
      const hd = parseExrHeader(buf);
      expect(hd.compression).toBe(c);
      expect([hd.width, hd.height]).toEqual([w, h]);
      expect(hd.attributes.software?.value).toBe('synthetic HLAE'); // метаданные заголовка сохраняются
      const r = readExrChannel(buf, 'Z', inflate, hd);
      expect(r.type).toBe('float');
      expect(Array.from(r.data)).toEqual(Array.from(z));
    }
  });

  it('несколько каналов (B, G, R, Z): берём Z; half → float без нормализации', () => {
    const w = 16, h = 20;
    const z = ramp(w, h, (x, y) => 100 + x + y * 16);
    const rch = ramp(w, h, () => 0.5);
    const buf = u8(exr(w, h, [{ name: 'R', type: 'half', data: rch }, { name: 'Z', type: 'half', data: z }, { name: 'B', type: 'half', data: rch }, { name: 'G', type: 'half', data: rch }], 'zip'));
    const hd = parseExrHeader(buf);
    expect(hd.channels.map((c) => c.name)).toEqual(['B', 'G', 'R', 'Z']);
    expect(depthChannel(hd)).toBe('Z');
    const r = readExrChannel(buf, 'Z', inflate);
    expect(r.type).toBe('half');
    r.data.forEach((v, i) => expect(Math.abs(v - z[i]!)).toBeLessThanOrEqual(z[i]! * 2 ** -11));
    expect(halfToFloat(0x7c00)).toBe(Infinity);
    expect(halfToFloat(0x3c00)).toBe(1);
    expect(depthChannel({ channels: [{ name: 'Y', type: 'float', xSampling: 1, ySampling: 1 }] })).toBe('Y');
    expect(depthChannel({ channels: [{ name: 'R', type: 'float', xSampling: 1, ySampling: 1 }, { name: 'G', type: 'float', xSampling: 1, ySampling: 1 }] })).toBe('R');
  });

  it('писатель совпадает с декодером ffmpeg (канал Y, float)', () => {
    const w = 24, h = 18;
    const y = ramp(w, h, (x, yy) => (x + yy * w) / (w * h));
    const dir = mkdtempSync(path.join(os.tmpdir(), 'exr-'));
    for (const c of ['none', 'zip'] as const) {
      const f = path.join(dir, `y-${c}.exr`);
      writeFileSync(f, exr(w, h, [{ name: 'Y', type: 'float', data: y }], c));
      const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'grayf32le', 'pipe:1'], { maxBuffer: 1 << 24 });
      expect(r.status, r.stderr.toString()).toBe(0);
      const out = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + w * h * 4));
      out.forEach((v, i) => expect(v).toBeCloseTo(y[i]!, 5));
    }
  });

  it('неверные файлы: не EXR, обрезанный, тайловый, сжатие PIZ, нет канала', () => {
    expect(() => parseExrHeader(u8(Buffer.from('garbage!garbage')))).toThrow(/не OpenEXR/);
    const good = exr(8, 8, [{ name: 'Z', type: 'float', data: new Float32Array(64) }], 'zip');
    expect(() => readExrChannel(u8(good.subarray(0, good.length - 20)), 'Z', inflate)).toThrow();
    expect(() => parseExrHeader(u8(good.subarray(0, 40)))).toThrow(/обрезан/);
    const tiled = Buffer.from(good); tiled.writeInt32LE(2 | 0x200, 4);
    expect(parseExrHeader(u8(tiled)).issues.map((i) => i.code)).toContain('exr.tiled');
    const piz = Buffer.from(good);
    const at = piz.indexOf(Buffer.from('compression\0compression\0', 'latin1')) + 'compression\0compression\0'.length + 4;
    piz[at] = 4;
    const ph = parseExrHeader(u8(piz));
    expect(ph.compression).toBe('piz');
    expect(ph.issues.find((i) => i.code === 'exr.compression')?.level).toBe('error');
    expect(() => readExrChannel(u8(piz), 'Z', inflate)).toThrow(/piz/);
    expect(() => readExrChannel(u8(good), 'Q', inflate)).toThrow(/нет канала/);
  });
});
