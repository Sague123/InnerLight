/**
 * OpenEXR: заголовок и один канал однослойного scanline-файла — ровно то, что пишет HLAE для глубины (depthF / depthFZIP).
 * Значения отдаются как есть (Float32Array, half → float без нормализации). Сжатия: NONE, RLE, ZIPS, ZIP.
 * Чистый модуль: распаковку zlib передаёт вызывающий (в Node — zlib.inflateSync), чтобы файл годился для src/core.
 */
import { issue, type Issue } from './issues.js';

export const EXR_COMPRESSIONS = ['none', 'rle', 'zips', 'zip', 'piz', 'pxr24', 'b44', 'b44a', 'dwaa', 'dwab'] as const;
export type ExrCompression = (typeof EXR_COMPRESSIONS)[number];
const LINES_PER_BLOCK: Record<ExrCompression, number> = { none: 1, rle: 1, zips: 1, zip: 16, piz: 32, pxr24: 16, b44: 32, b44a: 32, dwaa: 32, dwab: 256 };
const SUPPORTED: readonly ExrCompression[] = ['none', 'rle', 'zips', 'zip'];
export const EXR_PIXEL_TYPES = ['uint', 'half', 'float'] as const;
export type ExrPixelType = (typeof EXR_PIXEL_TYPES)[number];
const BYTES: Record<ExrPixelType, number> = { uint: 4, half: 2, float: 4 };

export interface ExrChannel { name: string; type: ExrPixelType; xSampling: number; ySampling: number }
export interface ExrHeader {
  channels: ExrChannel[];
  compression: ExrCompression;
  dataWindow: { xMin: number; yMin: number; xMax: number; yMax: number };
  displayWindow: { xMin: number; yMin: number; xMax: number; yMax: number } | null;
  lineOrder: 'increasingY' | 'decreasingY' | 'randomY';
  width: number;
  height: number;
  /** Все атрибуты заголовка (строки, числа, векторы; неизвестные типы — размер в байтах). Метаданные кодирования сохраняем. */
  attributes: Record<string, { type: string; value: unknown }>;
  /** Конец заголовка (начало таблицы смещений). */
  headerEnd: number;
  issues: Issue[];
}

export type Inflate = (data: Uint8Array) => Uint8Array;

const MAGIC = 20000630;

class Reader {
  pos = 0;
  readonly buf: Uint8Array;
  readonly dv: DataView;
  constructor(buf: Uint8Array) { this.buf = buf; this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  need(n: number) { if (this.pos + n > this.buf.length) throw new Error('файл обрезан'); }
  i32() { this.need(4); const v = this.dv.getInt32(this.pos, true); this.pos += 4; return v; }
  u8() { this.need(1); return this.buf[this.pos++]!; }
  f32() { this.need(4); const v = this.dv.getFloat32(this.pos, true); this.pos += 4; return v; }
  u64() { this.need(8); const v = Number(this.dv.getBigUint64(this.pos, true)); this.pos += 8; return v; }
  str() {
    const start = this.pos;
    while (this.pos < this.buf.length && this.buf[this.pos] !== 0) this.pos++;
    if (this.pos >= this.buf.length) throw new Error('файл обрезан');
    const s = new TextDecoder().decode(this.buf.subarray(start, this.pos));
    this.pos++;
    return s;
  }
}

const box = (r: Reader) => ({ xMin: r.i32(), yMin: r.i32(), xMax: r.i32(), yMax: r.i32() });

/** Разобрать заголовок. Бросает только на совсем не-EXR; остальное — в issues. */
export function parseExrHeader(buf: Uint8Array, file = '.exr'): ExrHeader {
  const r = new Reader(buf);
  if (buf.length < 8 || r.i32() !== MAGIC) throw new Error(`${file}: не OpenEXR (нет сигнатуры)`);
  const ver = r.i32();
  const issues: Issue[] = [];
  if ((ver & 0xff) !== 2) issues.push(issue('warning', 'exr.version', `Версия OpenEXR ${ver & 0xff} (ожидалась 2)`, file));
  if (ver & 0x200) issues.push(issue('error', 'exr.tiled', 'Тайловый EXR не поддерживается прототипом (HLAE пишет построчный)', file));
  if (ver & 0x800) issues.push(issue('error', 'exr.deep', 'Deep EXR не поддерживается', file));
  if (ver & 0x1000) issues.push(issue('error', 'exr.multipart', 'Многочастный EXR не поддерживается прототипом', file));
  const attributes: ExrHeader['attributes'] = {};
  let channels: ExrChannel[] = [], compression: ExrCompression = 'none', lineOrder: ExrHeader['lineOrder'] = 'increasingY';
  let dataWindow: ExrHeader['dataWindow'] | null = null, displayWindow: ExrHeader['displayWindow'] = null;
  for (;;) {
    const name = r.str();
    if (!name) break;
    const type = r.str();
    const size = r.i32();
    const end = r.pos + size;
    r.need(size);
    let value: unknown = { bytes: size };
    if (type === 'chlist') {
      channels = [];
      for (;;) {
        const cn = r.str();
        if (!cn) break;
        const pt = r.i32();
        r.u8(); r.pos += 3; // pLinear + reserved
        const xs = r.i32(), ys = r.i32();
        channels.push({ name: cn, type: EXR_PIXEL_TYPES[pt] ?? 'float', xSampling: xs, ySampling: ys });
        if (!EXR_PIXEL_TYPES[pt]) issues.push(issue('error', 'exr.pixelType', `Канал ${cn}: неизвестный тип пикселя ${pt}`, file));
      }
      value = channels.map((c) => `${c.name}:${c.type}`);
    } else if (type === 'compression') {
      const c = r.u8();
      compression = EXR_COMPRESSIONS[c] ?? 'none';
      if (!EXR_COMPRESSIONS[c]) issues.push(issue('error', 'exr.compression', `Неизвестное сжатие EXR ${c}`, file));
      value = compression;
    } else if (type === 'box2i') {
      const b = box(r);
      if (name === 'dataWindow') dataWindow = b;
      if (name === 'displayWindow') displayWindow = b;
      value = b;
    } else if (type === 'lineOrder') {
      lineOrder = (['increasingY', 'decreasingY', 'randomY'] as const)[r.u8()] ?? 'increasingY';
      value = lineOrder;
    } else if (type === 'float') value = r.f32();
    else if (type === 'int') value = r.i32();
    else if (type === 'string') value = new TextDecoder().decode(buf.subarray(r.pos, end));
    else if (type === 'v2f') value = [r.f32(), r.f32()];
    r.pos = end;
    attributes[name] = { type, value };
  }
  if (!dataWindow) throw new Error(`${file}: в заголовке EXR нет dataWindow`);
  if (!channels.length) issues.push(issue('error', 'exr.channels', 'В EXR нет каналов', file));
  if (!SUPPORTED.includes(compression)) {
    issues.push(issue('error', 'exr.compression', `Сжатие EXR «${compression}» прототип не читает (умеет none/rle/zips/zip; HLAE depthF/depthFZIP пишет их)`, file));
  }
  if (channels.some((c) => c.xSampling !== 1 || c.ySampling !== 1)) issues.push(issue('error', 'exr.sampling', 'Каналы с прореживанием не поддерживаются', file));
  const width = dataWindow.xMax - dataWindow.xMin + 1, height = dataWindow.yMax - dataWindow.yMin + 1;
  return { channels, compression, dataWindow, displayWindow, lineOrder, width, height, attributes, headerEnd: r.pos, issues };
}

/** Какой канал считать глубиной: Z (так пишет HLAE и ждёт EXtractoR), затем Y, R, единственный канал. */
export function depthChannel(h: Pick<ExrHeader, 'channels'>): string | null {
  const names = h.channels.map((c) => c.name);
  for (const want of ['Z', 'depth.Z', 'depth', 'Y', 'R']) if (names.includes(want)) return want;
  const z = names.find((n) => /(^|\.)Z$/.test(n));
  if (z) return z;
  return names.length === 1 ? names[0]! : null;
}

/** half → float. */
export function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (m / 1024);
  if (e === 31) return m ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + m / 1024);
}

function rleDecode(src: Uint8Array, expected: number): Uint8Array {
  const out = new Uint8Array(expected);
  let i = 0, o = 0;
  while (i < src.length && o < expected) {
    const c = (src[i++]! << 24) >> 24;
    if (c < 0) { const n = -c; out.set(src.subarray(i, i + n), o); i += n; o += n; }
    else { out.fill(src[i++]!, o, o + c + 1); o += c + 1; }
  }
  if (o !== expected) throw new Error('RLE: неверная длина блока');
  return out;
}

/** Обратный предиктор + развязка половин (общая часть RLE/ZIP в OpenEXR). */
function unpredict(t: Uint8Array): Uint8Array {
  for (let i = 1; i < t.length; i++) t[i] = (t[i - 1]! + t[i]! - 128) & 0xff;
  const out = new Uint8Array(t.length);
  const half = (t.length + 1) >> 1;
  for (let i = 0, a = 0, b = half; i < t.length; i++) out[i] = i & 1 ? t[b++]! : t[a++]!;
  return out;
}

export interface ExrChannelData {
  width: number;
  height: number;
  channel: string;
  type: ExrPixelType;
  /** Значения канала построчно сверху вниз (y = 0 — верхняя строка dataWindow), без нормализации. */
  data: Float32Array;
}

/** Прочитать один канал целиком. */
export function readExrChannel(buf: Uint8Array, channel: string, inflate: Inflate, header = parseExrHeader(buf)): ExrChannelData {
  const errs = header.issues.filter((i) => i.level === 'error');
  if (errs.length) throw new Error(errs.map((e) => e.message).join('; '));
  const ch = header.channels.find((c) => c.name === channel);
  if (!ch) throw new Error(`В EXR нет канала «${channel}» (есть: ${header.channels.map((c) => c.name).join(', ')})`);
  const { width, height, dataWindow } = header;
  const lpb = LINES_PER_BLOCK[header.compression];
  const blocks = Math.ceil(height / lpb);
  const r = new Reader(buf);
  r.pos = header.headerEnd;
  const offsets = Array.from({ length: blocks }, () => r.u64());
  const lineBytes = header.channels.reduce((s, c) => s + BYTES[c.type] * width, 0);
  let chOff = 0;
  for (const c of header.channels) { if (c.name === channel) break; chOff += BYTES[c.type] * width; }
  const data = new Float32Array(width * height);
  for (const off of offsets) {
    r.pos = off;
    const y0 = r.i32(), size = r.i32();
    r.need(size);
    const lines = Math.min(lpb, dataWindow.yMax - y0 + 1);
    const expected = lines * lineBytes;
    let raw = buf.subarray(r.pos, r.pos + size);
    if (size < expected) {
      if (header.compression === 'rle') raw = unpredict(rleDecode(raw, expected));
      else if (header.compression === 'zip' || header.compression === 'zips') raw = unpredict(new Uint8Array(inflate(raw)));
      else throw new Error(`Сжатие ${header.compression} не поддерживается`);
    }
    if (raw.length !== expected) throw new Error(`Блок EXR y=${y0}: ${raw.length} байт вместо ${expected}`);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let l = 0; l < lines; l++) {
      const row = y0 + l - dataWindow.yMin;
      const base = l * lineBytes + chOff;
      for (let x = 0; x < width; x++) {
        const v = ch.type === 'float' ? dv.getFloat32(base + x * 4, true)
          : ch.type === 'half' ? halfToFloat(dv.getUint16(base + x * 2, true))
          : dv.getUint32(base + x * 4, true);
        data[row * width + x] = v;
      }
    }
  }
  return { width, height, channel, type: ch.type, data };
}
