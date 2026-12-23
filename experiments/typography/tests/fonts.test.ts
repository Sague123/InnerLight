import * as opentype from 'opentype.js';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPatches } from '../../../src/core/patch.js';
import { BUNDLED, fontFile, readFont } from '../src/node/bundled-fonts.js';
import { importFont, readProjectFont } from '../src/node/import-font.js';
import { fontDirs, systemFonts } from '../src/node/system-fonts.js';
import { addFontPatches, removeFontPatches, type FontAsset } from '../src/text/font-asset.js';
import { Face, FontBook } from '../src/text/font.js';
import { embedding, extractFace, readFaces } from '../src/text/sfnt.js';

const RU = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя';
let dir = '';
beforeAll(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'il-typo-')); });
afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }); });

/** Маленький OTF (контуры CFF): квадрат на букву «Ж». */
function tinyOtf(): Uint8Array {
  const g = (name: string, unicode: number | undefined, w: number) => {
    const p = new (opentype as never as { Path: new () => { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; close(): void } }).Path();
    if (w) { p.moveTo(50, 0); p.lineTo(50, 700); p.lineTo(w - 50, 700); p.lineTo(w - 50, 0); p.close(); }
    return new (opentype as never as { Glyph: new (o: object) => unknown }).Glyph({ name, unicode, advanceWidth: w || 300, path: p });
  };
  const F = (opentype as never as { Font: new (o: object) => { toArrayBuffer(): ArrayBuffer } }).Font;
  return new Uint8Array(new F({ familyName: 'Tiny Cyr', styleName: 'Bold', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: [g('.notdef', undefined, 500), g('space', 32, 0), g('H', 72, 640), g('uni0416', 0x416, 900)] }).toArrayBuffer());
}
/** Склеить TTF в коллекцию .ttc: таблицы как есть, смещения — от начала файла. */
function ttc(files: Uint8Array[]): Uint8Array {
  const head = 12 + files.length * 4, out = new Uint8Array(head + files.reduce((a, f) => a + ((f.length + 3) & ~3), 0)), v = new DataView(out.buffer);
  out.set([0x74, 0x74, 0x63, 0x66]); v.setUint32(4, 0x00010000); v.setUint32(8, files.length);
  let at = head;
  files.forEach((f, i) => {
    out.set(f, at); v.setUint32(12 + i * 4, at);
    for (let k = 0, n = v.getUint16(at + 4); k < n; k++) { const r = at + 12 + k * 16 + 8; v.setUint32(r, v.getUint32(r) + at); }
    at += (f.length + 3) & ~3;
  });
  return out;
}
const withFsType = (bytes: Uint8Array, type: number) => {
  const out = bytes.slice(), v = new DataView(out.buffer);
  for (let i = 0; i < v.getUint16(4); i++) if (String.fromCharCode(...out.subarray(12 + i * 16, 16 + i * 16)) === 'OS/2') v.setUint16(v.getUint32(12 + i * 16 + 8) + 8, type);
  return out;
};

describe('чтение шрифтов', () => {
  it.each(BUNDLED)('%s: кириллица, контуры, право на встраивание', async (name) => {
    const bytes = await readFont(name), [info] = readFaces(bytes), face = new Face(bytes);
    expect(info!.cyrillic).toBe(true);
    expect(info!.fsType).toBe(0);
    for (const c of RU) { expect(face.has(c), c).toBe(true); expect(face.shape(face.glyph(c), 500).path.length, c).toBeGreaterThan(3); }
  });
  it('у каждого встроенного шрифта рядом лежит текст лицензии OFL', async () => {
    const list = await fs.readdir(path.dirname(fontFile('x')));
    const texts = await Promise.all(list.filter((f) => f.startsWith('OFL')).map((f) => fs.readFile(fontFile(f), 'utf8')));
    expect(texts.length).toBe(BUNDLED.length);
    for (const t of texts) expect(t).toContain('SIL OPEN FONT LICENSE');
  });
  it('вариативный шрифт: насыщенность меняет ширину и контур всех букв, в том числе составных', async () => {
    const face = new Face(await readFont('Unbounded-wght.ttf')), area = (c: string, w: number) => {
      let a = 0, x = 0, y = 0, sx = 0, sy = 0;
      for (const p of face.shape(face.glyph(c), w).path) { if (p[0] === 'Z') { a += x * sy - sx * y; continue; } const [nx, ny] = p.slice(-2) as [number, number]; if (p[0] === 'M') { sx = nx; sy = ny; } else a += x * ny - nx * y; x = nx; y = ny; }
      return Math.abs(a / 2);
    };
    for (const c of RU) expect(area(c, 900) / area(c, 200), c).toBeGreaterThan(1.8);
    for (const c of RU) { const b = face.shape(face.glyph(c), 900).box!; expect(b[3] - b[1], c).toBeLessThan(1.5); }
    expect(face.weightFor(5000)).toBe(900);
  });
  it('OTF с контурами CFF', () => {
    const bytes = tinyOtf(), [info] = readFaces(bytes), face = new Face(bytes);
    expect(info).toMatchObject({ format: 'otf', outlines: 'cff', family: 'Tiny Cyr' });
    expect(face.shape(face.glyph('Ж'), 400).advance).toBeCloseTo(0.9);
    [0.05, 0, 0.85, 0.7].forEach((v, i) => expect(face.shape(face.glyph('Ж'), 400).box![i]).toBeCloseTo(v, 9));
  });
  it('коллекция TTC: каждое начертание рисуется так же, как отдельный файл', async () => {
    const files = [await readFont('RussoOne-Regular.ttf'), await readFont('Oswald-wght.ttf')], all = ttc(files);
    expect(readFaces(all).map((f) => f.family)).toEqual(['Russo One', 'Oswald']);
    files.forEach((f, i) => {
      const a = new Face(f), b = new Face(all, i);
      expect(b.shape(b.glyph('Щ'), 600)).toEqual(a.shape(a.glyph('Щ'), 600));
      expect(readFaces(extractFace(all, i))[0]!.family).toBe(i ? 'Oswald' : 'Russo One');
    });
    expect(new FontBook().add(all).length).toBe(2);
  });
  it('чужие и битые файлы — понятная ошибка, а не падение', async () => {
    const good = await readFont('RussoOne-Regular.ttf'), tag = (s: string) => { const b = new Uint8Array(64); b.set([...s].map((c) => c.charCodeAt(0))); return b; };
    expect(() => readFaces(tag('wOF2'))).toThrow(/WOFF2/);
    expect(() => readFaces(tag('wOFF'))).toThrow(/WOFF/);
    expect(() => readFaces(tag('%PDF'))).toThrow(/не шрифт/);
    expect(() => readFaces(new Uint8Array(3))).toThrow(/короткий/);
    expect(() => new Face(good.slice(0, 5000))).toThrow(/обрезан|повреждён|не читается/);
  });
  it('право на встраивание', () => {
    expect(embedding({ fsType: 2 }).allowed).toBe(false);
    for (const t of [0, 4, 8]) expect(embedding({ fsType: t }).allowed).toBe(true);
  });
});

describe('подбор начертания', () => {
  const book = new FontBook();
  beforeAll(async () => { for (const f of BUNDLED) book.add(await readFont(f), 'bundled'); });
  it('нет гарнитуры — запасная, но об этом сказано', () => { expect(book.resolve('Нет Такой', 700, false).missing).toBe(true); });
  it('нет курсива — наклон букв', () => {
    expect(book.resolve('Oswald', 400, true).fauxItalic).toBe(true);
    expect(book.resolve('Playfair Display', 400, true).fauxItalic).toBe(false);
  });
  it('шрифт проекта важнее системного с тем же именем', async () => {
    const b = new FontBook(), bytes = await readFont('Oswald-wght.ttf'), other = bytes.slice();
    other[other.length - 1]! ^= 1;
    b.add(other, 'system'); const [own] = b.add(bytes, 'project');
    expect(b.resolve('oswald', 400, false).face).toBe(own);
  });
  it('тот же файл второй раз не добавляется', async () => {
    const v = book.version;
    book.add(await readFont('Oswald-wght.ttf'), 'bundled');
    expect(book.version).toBe(v);
  });
});

describe('импорт в проект', () => {
  const src = fontFile('RussoOne-Regular.ttf');
  it('копия по содержимому; повтор ничего не меняет; временных файлов не остаётся', async () => {
    const p = path.join(dir, 'Проект с пробелом'), a = await importFont(p, src), b = await importFont(p, src);
    expect(b).toEqual(a);
    expect(a.file).toMatch(/^fonts\/russo-one-[0-9a-f]{12}\.ttf$/);
    expect(await fs.readdir(path.join(p, 'fonts'))).toEqual([path.posix.basename(a.file)]);
    expect(Buffer.from(await readProjectFont(p, a)).equals(await fs.readFile(src))).toBe(true);
  });
  it('запрет встраивания и битый файл — отказ, папка проекта не тронута', async () => {
    const p = path.join(dir, 'p2'), closed = path.join(dir, 'closed.ttf'), broken = path.join(dir, 'broken.otf');
    await fs.writeFile(closed, withFsType(await readFont('RussoOne-Regular.ttf'), 2));
    await fs.writeFile(broken, (await readFont('RussoOne-Regular.ttf')).slice(0, 9000));
    await expect(importFont(p, closed)).rejects.toThrow(/запретил/);
    await expect(importFont(p, broken)).rejects.toThrow();
    await expect(importFont(p, path.join(dir, 'нет.ttf'))).rejects.toThrow(/не найден/);
    expect(await fs.stat(p).catch(() => null)).toBeNull();
  });
  it('путь шрифта из документа не выходит за папку проекта', async () => {
    for (const file of ['../secret.ttf', 'fonts/../../secret.ttf', 'project.json', 'fonts']) await expect(readProjectFont(dir, { file })).rejects.toThrow(/выходит/);
  });
  it('add_font и remove_font — обычные патчи: обратные возвращают документ точно', async () => {
    const asset = await importFont(path.join(dir, 'p3'), src), doc: { fonts: FontAsset[] } = { fonts: [] }, empty = structuredClone(doc);
    const undoAdd = applyPatches(doc, addFontPatches(doc, asset)), full = structuredClone(doc);
    expect(addFontPatches(doc, asset)).toEqual([]);
    const undoRemove = applyPatches(doc, removeFontPatches(doc, asset.id));
    expect(doc).toEqual(empty);
    applyPatches(doc, undoRemove); expect(doc).toEqual(full);
    applyPatches(doc, undoAdd); expect(doc).toEqual(empty);
    expect(() => removeFontPatches(doc, asset.id)).toThrow();
  });
});

describe('системные шрифты', () => {
  it('папки на каждой системе', () => {
    expect(fontDirs('win32', { WINDIR: 'D:\\Win', LOCALAPPDATA: 'D:\\L' }, 'D:\\u')).toEqual(['D:\\Win\\Fonts', 'D:\\L\\Microsoft\\Windows\\Fonts']);
    expect(fontDirs('darwin', {}, '/Users/u')).toContain('/Users/u/Library/Fonts');
    expect(fontDirs('linux', {}, '/home/u')).toContain('/home/u/.local/share/fonts');
  });
  it('обход папки: вложенные, коллекции, битые пропущены', async () => {
    const d = path.join(dir, 'sys', 'вложенная');
    await fs.mkdir(d, { recursive: true });
    await fs.writeFile(path.join(d, 'pair.ttc'), ttc([await readFont('RussoOne-Regular.ttf'), await readFont('Oswald-wght.ttf')]));
    await fs.writeFile(path.join(d, 'bad.ttf'), 'не шрифт, а текст');
    await fs.writeFile(path.join(d, 'readme.txt'), 'x');
    const r = await systemFonts([path.join(dir, 'sys'), path.join(dir, 'нет такой')]);
    expect(r.fonts.map((f) => f.family)).toEqual(['Oswald', 'Russo One']);
    expect(r.skipped).toBe(1);
  });
  it('настоящая система читается без ошибок', async () => {
    const r = await systemFonts();
    console.log(`  системных начертаний: ${r.fonts.length}, с кириллицей: ${r.fonts.filter((f) => f.cyrillic).length}, пропущено файлов: ${r.skipped}`);
    for (const f of r.fonts) expect(f.family.length).toBeGreaterThan(0);
  });
});
