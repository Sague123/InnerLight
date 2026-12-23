import * as opentype from 'opentype.js';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Project, type FontAssetT } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { BUNDLED_FONTS } from '../../src/core/text/bundled.js';
import { contentId, Face, facesOf, FontBook, MAX_SHAPES } from '../../src/core/text/font.js';
import { fontUses, usedFonts } from '../../src/core/text/fonts.js';
import { fontDirs, importFont, readProjectFont, scanFonts, SystemFonts } from '../../src/node/fonts.js';
import { book, bundledBook, fontFile, must, readFont, run, T, project } from './kit.js';
import { embedding, extractFace, readFaces } from '../../src/core/text/sfnt.js';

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
  const BUNDLED = BUNDLED_FONTS.map((f) => f.file);
  it('id встроенных шрифтов привязаны к содержимому файлов', async () => { for (const f of BUNDLED_FONTS) { const b = await readFont(f.file); expect(contentId(b), f.id).toBe(f.hash); expect(readFaces(b)[0]!.family).toBe(f.family); } });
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
    expect(facesOf(all).length).toBe(2);
    expect(facesOf(all, [1]).map((f) => f.info.family)).toEqual(['Oswald']);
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
    // 2 — запрет, 4 — только просмотр и печать, 0x200 — только растровые начертания
    for (const t of [2, 4, 6, 0x200, 0x208]) expect(embedding({ fsType: t }).allowed, String(t)).toBe(false);
    for (const t of [0, 8, 12]) expect(embedding({ fsType: t }).allowed).toBe(true);
  });
});

describe('подбор начертания', () => {
  it('нет гарнитуры — запасная, но об этом сказано', () => { const m = book.resolve('font_нет', 700, false); expect(m.missing).toBe(true); expect(m.face.info.family).toBe('Unbounded'); });
  it('нет курсива — наклон букв', () => {
    expect(book.resolve('bundled:oswald', 400, true).fauxItalic).toBe(true);
    expect(book.resolve('bundled:playfair-display', 400, true).fauxItalic).toBe(false);
  });
  it('тот же набор — та же версия (раскладки не считаются заново)', async () => {
    const b = await bundledBook(), v = b.version;
    b.set(b.entries); expect(b.version).toBe(v);
    b.set(b.entries.slice(1)); expect(b.version).toBe(v + 1);
  });
  it('память: контуров при любой анимации насыщенности — не больше предела', async () => {
    const face = new Face(await readFont('Unbounded-wght.ttf'));
    for (let w = 200; w <= 900; w += 4) for (const c of RU) face.shape(face.glyph(c), w);
    expect(face.cached).toBeLessThanOrEqual(MAX_SHAPES);
    expect(face.cached).toBeGreaterThan(MAX_SHAPES / 2);
  });
});

describe('импорт в проект', () => {
  const src = fontFile('RussoOne-Regular.ttf');
  it('копия по содержимому; повтор ничего не меняет; временных файлов не остаётся', async () => {
    const p = path.join(dir, 'Проект с пробелом'), [a] = await importFont(p, src), [b] = await importFont(p, src);
    expect(b).toEqual(a);
    expect(a!.id).toBe('font_0032a636fdfe2ba5');
    expect(a!.files[0]!.file).toBe('fonts/russo-one-0032a636fdfe2ba5.ttf');
    expect(await fs.readdir(path.join(p, 'fonts'))).toEqual(['russo-one-0032a636fdfe2ba5.ttf']);
    expect(Buffer.from((await readProjectFont(p, a!.files[0]!.file!))!).equals(await fs.readFile(src))).toBe(true);
    await fs.rm(path.join(p, a!.files[0]!.file!));
    expect(await readProjectFont(p, a!.files[0]!.file!)).toBeNull();
  });
  it('запрет встраивания и битый файл — отказ, папка проекта не тронута', async () => {
    const p = path.join(dir, 'p2'), closed = path.join(dir, 'closed.ttf'), view = path.join(dir, 'view.ttf'), broken = path.join(dir, 'broken.otf');
    await fs.writeFile(closed, withFsType(await readFont('RussoOne-Regular.ttf'), 2));
    await fs.writeFile(view, withFsType(await readFont('RussoOne-Regular.ttf'), 4));
    await fs.writeFile(broken, (await readFont('RussoOne-Regular.ttf')).slice(0, 9000));
    await expect(importFont(p, closed)).rejects.toThrow(/запретил.*«Системные»/);
    await expect(importFont(p, view)).rejects.toThrow(/просмотра и печати/);
    await expect(importFont(p, broken)).rejects.toThrow();
    await expect(importFont(p, path.join(dir, 'нет.ttf'))).rejects.toThrow(/не найден/);
    expect(await fs.stat(p).catch(() => null)).toBeNull();
  });
  it('путь шрифта из документа не выходит за папку проекта', async () => {
    for (const file of ['../secret.ttf', 'fonts/../../secret.ttf', 'project.json', 'fonts']) await expect(readProjectFont(dir, file)).rejects.toThrow(/выходит/);
    const [a] = await importFont(path.join(dir, 'p4'), src), d = createProject();
    for (const file of ['../secret.ttf', 'fonts/../x.ttf', '/etc/passwd', 'C:\\x.ttf', 'media/x.ttf']) expect(Project.safeParse({ ...d, fonts: [{ ...a!, files: [{ ...a!.files[0]!, file }] }] }).success, file).toBe(false);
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
    const r = await scanFonts([path.join(dir, 'sys'), path.join(dir, 'нет такой')]);
    expect(r.faces.map((f) => f.family)).toEqual(['Oswald', 'Russo One']);
    expect(r.skipped).toBe(1);
  });
  it('разрешённый копируется в проект, запрещённый — только ссылка на эту машину; файл находится по отпечатку', async () => {
    const d = path.join(dir, 'sys2'), p = path.join(dir, 'p5');
    await fs.mkdir(d, { recursive: true });
    await fs.copyFile(fontFile('Oswald-wght.ttf'), path.join(d, 'Oswald.ttf'));
    const closed = withFsType(await readFont('RussoOne-Regular.ttf'), 2);
    await fs.writeFile(path.join(d, 'Russo.ttf'), closed);
    const sys = new SystemFonts(() => [d]);
    expect((await sys.list()).map((f) => [f.family, f.copyable])).toEqual([['Oswald', true], ['Russo One', false]]);
    const [open] = await sys.use(p, 'Oswald'), [local] = await sys.use(p, 'Russo One');
    expect(open).toMatchObject({ source: 'project', files: [{ file: 'fonts/oswald-d329625b9b32e569.ttf' }] });
    expect(local).toMatchObject({ source: 'local', files: [{ file: null, name: 'Russo.ttf' }] });
    expect(local!.note).toMatch(/запретил/);
    expect(await fs.readdir(path.join(p, 'fonts'))).toEqual(['oswald-d329625b9b32e569.ttf']);
    const r = await sys.read('Russo One', local!.files[0]!);
    expect(r!.exact).toBe(true); expect(Buffer.from(r!.bytes).equals(Buffer.from(closed))).toBe(true);
    // другая версия шрифта с тем же именем — работает, но об этом сказано
    await fs.writeFile(path.join(d, 'Russo.ttf'), withFsType(await readFont('RussoOne-Regular.ttf'), 4));
    const sys2 = new SystemFonts(() => [d]);
    expect((await sys2.read('Russo One', local!.files[0]!))!.exact).toBe(false);
    expect(await new SystemFonts(() => []).read('Russo One', local!.files[0]!)).toBeNull();
    await expect(sys2.use(p, 'Нет')).rejects.toThrow(/не найден/);
  });
  it('настоящая система читается без ошибок', async () => { for (const f of (await scanFonts()).faces) expect(f.family.length).toBeGreaterThan(0); });
});

describe('команды шрифтов', () => {
  const font = async (name: string, over: Partial<FontAssetT> = {}): Promise<FontAssetT> => ({ ...(await importFont(path.join(dir, 'cmd'), fontFile(name)))[0]!, ...over });
  const code = (r: ReturnType<Store['dispatch']>) => (r.ok ? 'ok' : r.error.code);

  it('первый шрифт: поле появляется, Undo возвращает документ точно; повтор — отказ', async () => {
    const s = project(), before = structuredClone(s.doc), f = await font('Oswald-wght.ttf');
    expect('fonts' in s.doc).toBe(false);
    run(s, [{ type: 'add_font', font: f }]);
    expect(s.doc.fonts).toEqual([f]);
    expect(code(s.dispatch({ author: 'user', commands: [{ type: 'add_font', font: f }] }))).toBe('conflict');
    must(s.undo()); expect(s.doc).toEqual(before);
    must(s.redo()); expect(s.doc.fonts).toEqual([f]);
  });
  it('новое начертание той же гарнитуры дописывается к ней, то же начертание другой версии — отдельный шрифт', async () => {
    const s = project(), f = await font('RussoOne-Regular.ttf'), x = f.files[0]!;
    run(s, [{ type: 'add_font', font: f }]);
    const bold: FontAssetT = { ...f, id: 'font_b', files: [{ ...x, hash: 'b'.repeat(16), faces: [{ ...x.faces[0]!, style: 'Bold', weight: 700 }] }] };
    run(s, [{ type: 'add_font', font: bold }]);
    expect(s.doc.fonts!.map((y) => [y.id, y.files.length])).toEqual([[f.id, 2]]);
    run(s, [{ type: 'add_font', font: { ...f, id: 'font_v2', files: [{ ...x, hash: 'c'.repeat(16) }] } }]);
    expect(s.doc.fonts!.map((y) => y.id)).toEqual([f.id, 'font_v2']);
  });
  it('используемый шрифт не удаляется без замены; замена и удаление — один Undo; ключи и композиции тоже', async () => {
    const s = project(), f = await font('Oswald-wght.ttf'), fontParam = `${T}/params/font`;
    run(s, [{ type: 'add_font', font: f }, { type: 'set_param', target: fontParam, value: f.id },
      { type: 'set_keys', target: fontParam, keys: [{ id: 'k1', time: { s: 3 }, v: f.id, ease: 'hold' }, { id: 'k2', time: { s: 4 }, v: 'bundled:oswald', ease: 'hold' }] },
      { type: 'add_composition', id: 'c1', name: 'К', kind: '2d', duration: 4 }, { type: 'add_local_layer', comp: 'c1', layer: { id: 't2', type: 'text2d', name: 'В композиции', params: { font: f.id } } }]);
    expect(fontUses(s.doc, f.id).map((u) => [u.layer, u.value, u.keys])).toEqual([['t1', true, ['k1']], ['t2', true, []]]);
    expect(usedFonts(s.doc)).toEqual(new Set([f.id, 'bundled:oswald']));
    const refused = s.dispatch({ author: 'user', commands: [{ type: 'remove_font', font: f.id }] });
    expect(refused.ok ? '' : refused.error.message).toMatch(/используют.*замену/);
    const before = structuredClone(s.doc), n = s.history.length;
    run(s, [{ type: 'remove_font', font: f.id, replace: 'bundled:jetbrains-mono' }]);
    expect(s.history.length).toBe(n + 1);
    expect(fontUses(s.doc, f.id)).toEqual([]);
    expect('fonts' in s.doc).toBe(false);
    must(s.undo()); expect(s.doc).toEqual(before);
    run(s, [{ type: 'replace_font', from: f.id, to: 'bundled:russo-one' }]);
    expect(s.doc.fonts!.length).toBe(1); expect(fontUses(s.doc, f.id)).toEqual([]);
    run(s, [{ type: 'remove_font', font: f.id }]);
    must(s.undo()); must(s.undo()); expect(s.doc).toEqual(before);
  });
  it('на несуществующий шрифт не сослаться — ни значением, ни ключом, ни заменой', () => {
    const s = project(), t = `${T}/params/font`;
    expect(code(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: t, value: 'Arial' }] }))).not.toBe('ok');
    expect(code(s.dispatch({ author: 'user', commands: [{ type: 'set_key', target: t, key: { time: { s: 3 }, v: 'font_нет', ease: 'hold' } }] }))).not.toBe('ok');
    expect(code(s.dispatch({ author: 'user', commands: [{ type: 'replace_font', from: 'bundled:russo-one', to: 'font_net' }] }))).toBe('not_found');
  });
  it('Claude: шрифты не добавляет и не убирает; замена — только в пределах пометки', async () => {
    const s = project(), f = await font('Oswald-wght.ttf');
    run(s, [{ type: 'add_font', font: f }, { type: 'add_layer', shot: 's1', layer: { id: 'other', type: 'text2d', name: 'Чужой', params: { font: 'bundled:russo-one' } } }]);
    s.startTask({ prompt: 'смени шрифт', marks: [T] });
    const go = (c: object) => code(s.dispatch({ author: 'claude', commands: [c] }));
    expect(go({ type: 'add_font', font: { ...f, id: 'font_z' } })).toBe('not_granted');
    expect(go({ type: 'remove_font', font: f.id })).toBe('not_granted');
    expect(go({ type: 'replace_font', from: 'bundled:russo-one', to: f.id })).toBe('not_granted');
    expect(go({ type: 'set_param', target: `${T}/params/font`, value: f.id })).toBe('ok');
  });
});
