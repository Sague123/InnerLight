/**
 * Быстрое чтение заголовка шрифта (TTF, OTF, TTC) без разбора контуров: имя, начертание, насыщенность, ось wght, право на встраивание.
 * Нужно для списка системных шрифтов (сотни файлов) и для импорта. Чистый TypeScript: байты даёт вызывающий.
 */

export interface FaceInfo {
  /** Номер внутри коллекции .ttc (у обычного файла — 0). */
  index: number;
  family: string;
  style: string;
  /** 1…1000 (OS/2 usWeightClass). */
  weight: number;
  italic: boolean;
  /** Ось насыщенности вариативного шрифта. */
  wght: { min: number; def: number; max: number } | null;
  format: 'ttf' | 'otf';
  /** Контуры glyf или CFF — только такие умеет opentype.js (CFF2 и растровые — нет). */
  outlines: 'glyf' | 'cff' | 'cff2' | 'none';
  /** OS/2 fsType: 0 — можно встраивать; 2 — запрещено правообладателем. */
  fsType: number;
  cyrillic: boolean;
}

export class FontError extends Error {
  constructor(message: string) { super(message); this.name = 'FontError'; }
}

const tagAt = (v: DataView, o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Начала таблиц шрифтов внутри файла. Бросает FontError с понятной причиной для чужих форматов. */
function faceOffsets(v: DataView): number[] {
  if (v.byteLength < 12) throw new FontError('файл слишком короткий для шрифта');
  const tag = tagAt(v, 0);
  if (tag === 'wOF2') throw new FontError('WOFF2 не поддерживается: нужен исходный TTF или OTF');
  if (tag === 'wOFF') throw new FontError('WOFF — формат для сайтов: нужен исходный TTF или OTF');
  if (tag === 'ttcf') {
    const n = v.getUint32(8);
    if (n < 1 || n > 1024) throw new FontError('повреждённая коллекция шрифтов');
    return Array.from({ length: n }, (_, i) => v.getUint32(12 + i * 4));
  }
  if (tag === 'OTTO' || tag === 'true' || v.getUint32(0) === 0x00010000) return [0];
  throw new FontError('это не шрифт TTF или OTF');
}

type Tables = Map<string, { offset: number; length: number }>;
function tablesOf(v: DataView, at: number): Tables {
  const n = v.getUint16(at + 4), out: Tables = new Map();
  for (let i = 0; i < n; i++) {
    const r = at + 12 + i * 16, offset = v.getUint32(r + 8), length = v.getUint32(r + 12);
    if (offset + length > v.byteLength) throw new FontError('шрифт обрезан или повреждён');
    out.set(tagAt(v, r), { offset, length });
  }
  return out;
}

function names(v: DataView, t: { offset: number; length: number } | undefined): Map<number, string> {
  const out = new Map<number, string>(), rank = new Map<number, number>();
  if (!t) return out;
  const n = v.getUint16(t.offset + 2), base = t.offset + v.getUint16(t.offset + 4);
  for (let i = 0; i < n; i++) {
    const r = t.offset + 6 + i * 12;
    const platform = v.getUint16(r), lang = v.getUint16(r + 4), id = v.getUint16(r + 6), len = v.getUint16(r + 8), o = base + v.getUint16(r + 10);
    if (![1, 2, 16, 17].includes(id) || o + len > v.byteLength) continue;
    // английское имя Windows — главное: оно одно и то же на всех системах
    const score = platform === 3 ? (lang === 0x409 ? 3 : 2) : platform === 1 && lang === 0 ? 1 : 0;
    if ((rank.get(id) ?? -1) >= score) continue;
    let s = '';
    if (platform === 1) for (let k = 0; k < len; k++) s += String.fromCharCode(v.getUint8(o + k));
    else for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(v.getUint16(o + k));
    if (s.trim()) { out.set(id, s.trim()); rank.set(id, score); }
  }
  return out;
}

const WEIGHT_WORDS: [RegExp, number][] = [[/thin|hairline/i, 100], [/extra ?light|ultra ?light/i, 200], [/semi ?bold|demi ?bold/i, 600], [/extra ?bold|ultra ?bold/i, 800], [/light/i, 300], [/medium/i, 500], [/black|heavy/i, 900], [/bold/i, 700]];

function readFace(v: DataView, at: number, index: number): FaceInfo {
  const t = tablesOf(v, at), nm = names(v, t.get('name')), os2 = t.get('OS/2'), head = t.get('head'), fvar = t.get('fvar');
  const family = nm.get(16) ?? nm.get(1) ?? 'Без имени', style = nm.get(17) ?? nm.get(2) ?? 'Regular';
  const sel = os2 && os2.length >= 64 ? v.getUint16(os2.offset + 62) : 0;
  const mac = head ? v.getUint16(head.offset + 44) : 0;
  let weight = os2 ? v.getUint16(os2.offset + 4) : 0;
  if (weight < 1 || weight > 1000) weight = WEIGHT_WORDS.find(([re]) => re.test(style))?.[1] ?? (mac & 1 ? 700 : 400);
  let wght: FaceInfo['wght'] = null;
  if (fvar) {
    const axes = fvar.offset + v.getUint16(fvar.offset + 4), n = v.getUint16(fvar.offset + 8), size = v.getUint16(fvar.offset + 10);
    for (let i = 0; i < n; i++) {
      const a = axes + i * size;
      if (tagAt(v, a) === 'wght') wght = { min: v.getInt32(a + 4) / 65536, def: v.getInt32(a + 8) / 65536, max: v.getInt32(a + 12) / 65536 };
    }
  }
  return {
    index, family, style, weight, italic: !!(sel & 1) || !!(mac & 2) || /italic|oblique|курсив/i.test(style), wght,
    format: tagAt(v, at) === 'OTTO' ? 'otf' : 'ttf',
    outlines: t.has('glyf') ? 'glyf' : t.has('CFF ') ? 'cff' : t.has('CFF2') ? 'cff2' : 'none',
    fsType: os2 && os2.length >= 10 ? v.getUint16(os2.offset + 8) : 0,
    // бит 9 — «Cyrillic» (OS/2 ulUnicodeRange1); точная проверка по букве — при раскладке
    cyrillic: !!os2 && os2.length >= 46 && !!(v.getUint32(os2.offset + 42) & (1 << 9)),
  };
}

/** Все начертания файла (в .ttc их несколько). */
export function readFaces(bytes: Uint8Array): FaceInfo[] {
  const v = view(bytes);
  try {
    return faceOffsets(v).map((o, i) => readFace(v, o, i));
  } catch (e) {
    throw e instanceof FontError ? e : new FontError('шрифт повреждён');
  }
}

/** Место таблицы в файле с одним начертанием (после extractFace). */
export function tableAt(bytes: Uint8Array, tag: string): { offset: number; length: number } | null { return tablesOf(view(bytes), 0).get(tag) ?? null; }

/** Одно начертание коллекции .ttc — отдельным файлом TTF/OTF (таблицы как есть). Обычный файл возвращается без изменений. */
export function extractFace(bytes: Uint8Array, index: number): Uint8Array {
  const v = view(bytes), offs = faceOffsets(v), at = offs[index];
  if (at === undefined) throw new FontError(`в файле нет начертания № ${index}`);
  if (offs.length === 1 && at === 0) return bytes;
  const list = [...tablesOf(v, at)], headLen = 12 + list.length * 16;
  const pad = (x: number) => (x + 3) & ~3;
  const out = new Uint8Array(headLen + list.reduce((a, [, t]) => a + pad(t.length), 0)), w = view(out);
  out.set(bytes.subarray(at, at + 12), 0);
  let pos = headLen;
  list.forEach(([, t], i) => {
    const src = at + 12 + i * 16, dst = 12 + i * 16;
    out.set(bytes.subarray(src, src + 16), dst);
    w.setUint32(dst + 8, pos);
    out.set(bytes.subarray(t.offset, t.offset + t.length), pos);
    pos += pad(t.length);
  });
  return out;
}

/** Можно ли класть копию шрифта в проект (по пометке правообладателя в файле). Лицензию самого шрифта это не заменяет. */
export function embedding(info: Pick<FaceInfo, 'fsType'>): { allowed: boolean; note: string } {
  const bits = info.fsType & 0xf;
  if (info.fsType & 0x200) return { allowed: false, note: 'правообладатель разрешил встраивать только растровые начертания' };
  if (bits === 2) return { allowed: false, note: 'правообладатель запретил встраивание' };
  // «просмотр и печать» — это документ только для чтения, а проект InnerLight правится
  if (bits & 4 && !(bits & 8)) return { allowed: false, note: 'правообладатель разрешил встраивание только для просмотра и печати' };
  if (bits & 8) return { allowed: true, note: 'разрешено редактируемое встраивание' };
  return { allowed: true, note: 'встраивание не ограничено' };
}
