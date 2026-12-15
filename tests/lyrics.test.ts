import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate } from '../src/core/evaluate.js';
import { layoutByBeats, layoutByTaps, lyricText, parseLyrics } from '../src/core/lyrics.js';
import { Store } from '../src/core/store.js';
import { timeContext } from '../src/core/time.js';

// только заглушки — настоящий текст песни вставляет человек
const SRC = 'раз два *три*\n\n  четыре пять  \r\nшесть';

describe('текст песни', () => {
  it('разбор: строки, слова, акценты, пустые строки пропускаются', () => {
    const w = parseLyrics(SRC);
    expect(w.map((x) => x.text)).toEqual(['раз', 'два', '*три*', 'четыре', 'пять', 'шесть']);
    expect(w.map((x) => x.line)).toEqual([0, 0, 0, 1, 1, 2]);
    expect(w.map((x) => x.accent)).toEqual([false, false, true, false, false, false]);
  });

  it('по долям: шаг и пауза между строками, время в долях', () => {
    const grid = { bpm: 120, downbeat: 0.5, beatsPerBar: 4, source: 'manual' };
    const r = layoutByBeats(parseLyrics(SRC), grid, 1.5, 1, 2);
    expect(r.map((x) => x.t.beat)).toEqual([2, 3, 4, 7, 8, 11]);
    expect(r[0]!.d).toBeCloseTo(0.475, 4);
  });

  it('по нажатиям: слово до следующего нажатия, последнее в строке — короче', () => {
    const r = layoutByTaps(parseLyrics(SRC), [1, 1.4, 1.6, 3, 3.3], 1.2);
    expect(r).toHaveLength(5);
    expect(r.map((x) => x.d)).toEqual([0.4, 0.2, 0.6, 0.3, 0.6]);
  });

  it('слой текста из слов: одно слово, строка целиком, строка по мере пения; команды правки слов', () => {
    const s = new Store(createProject());
    const words = layoutByTaps(parseLyrics(SRC), [1, 1.4, 1.6, 3, 3.3, 5]).map((w) => ({ ...w }));
    expect(s.dispatch({ author: 'user', commands: [
      { type: 'set_words', words },
      { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 6 } },
      { type: 'add_layer', shot: 'a', layer: { id: 'l1', type: 'text3d', name: 'Строка', source: 'lyric:line' } },
      { type: 'add_layer', shot: 'a', layer: { id: 'l2', type: 'text3d', name: 'Нарастает', source: 'lyric:build' } },
    ] }).ok).toBe(true);
    const text = (t: number, id: string) => evaluate(s.doc, t).tracks[0]!.shots[0]!.layers.find((l) => l.id === id)!.params.text;
    expect(text(0.5, 'l1')).toBe('');
    expect(text(1.45, 'l1')).toBe('раз два три');
    expect(text(1.45, 'l2')).toBe('раз два');
    expect(text(2.5, 'l2')).toBe('раз два три'); // держится до следующей строки
    expect(text(3.1, 'l2')).toBe('четыре');
    const w3 = s.doc.words[2]!.id;
    expect(lyricText(s.doc, timeContext(s.doc), `lyric:${w3}`, 0)).toBe('три');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_word', word: w3, text: 'ТРИ', accent: false }] }).ok).toBe(true);
    expect(text(1.7, 'l1')).toBe('раз два ТРИ');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'remove_word', word: w3 }] }).ok).toBe(true);
    expect(text(1.7, 'l1')).toBe('раз два');
    s.undo();
    expect(s.doc.words).toHaveLength(6);
  });

  it('старые проекты без номера строки: строки по паузам', () => {
    const doc = { words: [
      { id: 'a', t: { s: 0 }, d: 0.3, text: 'x', accent: false }, { id: 'b', t: { s: 0.4 }, d: 0.3, text: 'y', accent: false },
      { id: 'c', t: { s: 3 }, d: 0.3, text: 'z', accent: false },
    ] };
    const tc = timeContext({ grid: { bpm: 120, downbeat: 0, beatsPerBar: 4, source: 'manual' }, markers: [] });
    expect(lyricText(doc, tc, 'lyric:line', 0.5)).toBe('x y');
    expect(lyricText(doc, tc, 'lyric:line', 3.1)).toBe('z');
  });
});
