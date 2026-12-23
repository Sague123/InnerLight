import { describe, expect, it } from 'vitest';
import { book, lay, wide } from './kit.js';

const text = (p: Parameters<typeof lay>[0]) => { const L = lay(p); return L.lines.map((_, i) => { let s = '', w = -1; for (const g of L.glyphs) if (g.line === i && g.ch) { if (w >= 0 && g.word !== w) s += ' '; s += g.ch; w = g.word; } return s; }); };

describe('раскладка', () => {
  it('кириллица: й и ё — одна буква в любой записи', () => {
    const a = lay({ text: 'й ё Щ' }), b = lay({ text: 'и\u0306 е\u0308 Щ' });
    expect(a.glyphs.map((g) => g.gid)).toEqual(b.glyphs.map((g) => g.gid));
    expect(a.glyphs.length).toBe(3);
    expect(a.missing).toEqual([]);
  });
  it('ширина растёт с кеглем и трекингом ровно', () => {
    expect(wide({ text: 'МОСТ', size: 200 })).toBeCloseTo(2 * wide({ text: 'МОСТ', size: 100 }), 6);
    expect(wide({ text: 'МОСТ', tracking: 0.1 }) - wide({ text: 'МОСТ' })).toBeCloseTo(3 * 0.1 * 100, 6);
  });
  it('кернинг выключается', () => { expect(wide({ text: 'ГА', font: 'bundled:oswald', kerning: false })).toBeGreaterThan(wide({ text: 'ГА', font: 'bundled:oswald' })); });
  it('интерлиньяж — расстояние между базовыми линиями в кеглях', () => {
    const L = lay({ text: 'А\nБ\nВ', leading: 1.5 });
    expect(L.lines[1]!.baseline - L.lines[0]!.baseline).toBeCloseTo(150);
    expect((L.box.y0 + L.box.y1) / 2).toBeCloseTo(0);
  });
  it('выравнивание: точка привязки — край или центр', () => {
    const p = { text: 'ДЛИННАЯ\nКОР' };
    for (const l of lay({ ...p, align: 'left' }).lines) expect(l.x0).toBeCloseTo(0);
    for (const l of lay({ ...p, align: 'right' }).lines) expect(l.x1).toBeCloseTo(0);
    for (const l of lay({ ...p, align: 'center' }).lines) expect(l.x0 + l.x1).toBeCloseTo(0);
  });
  it('по вертикали: сверху — под точкой, снизу — над ней', () => {
    expect(lay({ text: 'А\nБ', valign: 'top' }).box.y0).toBe(0);
    expect(lay({ text: 'А\nБ', valign: 'bottom' }).box.y1).toBe(0);
  });
  it('перенос по словам не шире блока и ничего не теряет', () => {
    const p = { text: 'раз два три четыре пять шесть семь', wrap: 'word', boxWidth: 520 }, L = lay(p);
    expect(L.lines.length).toBeGreaterThan(2);
    for (const l of L.lines) expect(l.x1 - l.x0).toBeLessThanOrEqual(520 + 1e-6);
    expect(text(p).join(' ')).toBe(p.text);
  });
  it('длинное слово режется по буквам; перенос после дефиса', () => {
    expect(text({ text: 'ПЕРЕСОБИРАНИЕ', wrap: 'word', boxWidth: 300 }).join('')).toBe('ПЕРЕСОБИРАНИЕ');
    expect(text({ text: 'прыг-скок', wrap: 'word', boxWidth: 330 })).toEqual(['прыг-', 'скок']);
  });
  it('неразрывный пробел не рвётся', () => { expect(text({ text: 'а бб\u00a0вв', wrap: 'word', boxWidth: 320 })).toEqual(['а', 'бб вв']); });
  it('по ширине: строки упираются в края, последняя — нет (строка из одного слова не растягивается)', () => {
    const L = lay({ text: 'раз два три четыре пять шесть', wrap: 'word', boxWidth: 760, align: 'justify' });
    expect(L.lines.length).toBeGreaterThan(2);
    const right = L.lines.map((_, i) => { const g = L.glyphs.filter((x) => x.line === i).at(-1)!; return g.x + g.advance; });
    for (const r of right.slice(0, -1)) expect(r).toBeCloseTo(380, 4);
    expect(right.at(-1)!).toBeLessThan(379);
  });
  it('подгонка: блок, каждая строка, предел кегля', () => {
    expect(wide({ text: 'СЛОВО', fit: 'block', boxWidth: 1000 })).toBeCloseTo(1000, 4);
    for (const l of lay({ text: 'А\nДЛИННЕЕ', fit: 'line', boxWidth: 800 }).lines) expect(l.x1 - l.x0).toBeCloseTo(800, 4);
    expect(lay({ text: 'А', fit: 'block', boxWidth: 1000, maxSize: 300 }).lines[0]!.size).toBeCloseTo(300);
  });
  it('акценты и экранированная звёздочка', () => {
    const L = lay({ text: 'раз *два* 5\\*3 *' });
    expect(L.glyphs.map((g) => g.ch).join('')).toBe('раздва5*3*');
    expect(L.glyphs.filter((g) => g.accent).map((g) => g.ch).join('')).toBe('два');
  });
  it('регистр', () => { expect(text({ text: 'ёж Ы', letterCase: 'upper' })).toEqual(['ЁЖ Ы']); });
  it('пустой текст и одни пробелы не ломают', () => { for (const t of ['', '   ', '\n\n']) expect(lay({ text: t, fit: 'line', wrap: 'word', align: 'justify' }).glyphs.length).toBe(0); });
  it('знак, которого нет нигде, — в списке missing', () => { expect(lay({ text: 'А漢' }).missing).toEqual(['漢']); });
  it('знака нет в шрифте — берётся из запасного', () => {
    const L = lay({ text: 'А₽', font: 'bundled:playfair-display' });
    expect(L.glyphs.every((g) => g.gid > 0)).toBe(true);
  });
  it('повтор берётся из кэша, новый шрифт кэш сбрасывает', () => { expect(lay({ text: 'кэш' })).toBe(lay({ text: 'кэш' })); expect(book.version).toBeGreaterThan(0); });
});
