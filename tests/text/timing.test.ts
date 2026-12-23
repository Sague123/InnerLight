/** Посадка слова на метку при любой скорости сцены: музыкальные аниматоры идут по родительскому таймлайну. */
import { describe, expect, it } from 'vitest';
import type { Store } from '../../src/core/store.js';
import { textPresetCommands } from '../../src/core/text/presets.js';
import { geometryHash } from '../../src/core/text/geometry.js';
import { frame, layerAt, must, project, run, T, type Cmd } from './kit.js';

const key = (time: unknown, v: number) => ({ time, v, ease: 'linear' });
const WARPS: [string, (p: string) => Cmd][] = [
  ['100 %', (p) => ({ type: 'set_param', target: `${p}/speed`, value: 99.999 })],
  ['400 %', (p) => ({ type: 'set_param', target: `${p}/speed`, value: 400 })],
  ['рамп 100 → 500 %', (p) => ({ type: 'set_keys', target: `${p}/speed`, keys: [key({ s: 2 }, 100), key({ s: 8 }, 500)] })],
  ['реверс', (p) => ({ type: 'set_param', target: `${p}/speed`, value: -100 })],
  ['стоп-кадр', (p) => ({ type: 'set_param', target: `${p}/speed`, value: 0 })],
];
/** Слова с меток 3, 4.5 и 6 с; пресет ставит их приземлением. */
const marked = (preset = 'text-word-slam-v1'): Store => {
  const s = project({ text: 'РАЗ ДВА ТРИ' });
  run(s, [3, 4.5, 6].map((t, i) => ({ type: 'add_marker', marker: { id: `m${i + 1}`, time: { s: t } } })));
  run(s, textPresetCommands(s.doc, preset, { scene: 'shots/s1', layer: 't1', markers: ['m1', 'm2', 'm3'] })!.commands);
  return s;
};
/** Размер слова: 1 — стоит на месте. null — его ещё нет. */
const word = (s: Store, t: number, w: number, id = 't1') => { const g = frame(s.doc, t, id).glyphs.find((x) => x.word === w); return g ? Math.hypot(g.m[0], g.m[1]) / 100 : null; };
/** Слово w садится на момент T: за кадр до — ещё летит, в момент — видно, удар «Триггера» и всплеск начались именно тут. */
const lands = (s: Store, w: number, T0: number, id = 't1') => {
  expect(word(s, T0 - 0.05, w, id) ?? 9, `слово ${w} до ${T0}`).toBeGreaterThan(1.05);
  expect(word(s, T0 + 0.45, w, id), `слово ${w} после ${T0}`).toBeCloseTo(1, 1);
  expect(word(s, T0 - 0.26, w, id), `слово ${w} ещё не вылетело`).toBeNull();
};
const WHERE: [string, (s: Store) => { path: string }][] = [
  ['шот', () => ({ path: 'shots/s1/params' })],
  ['прекомпозиция', (s) => { run(s, [{ type: 'precompose', id: 'c', item: 'pre', shot: 's1', layers: ['t1'] }]); return { path: 'shots/s1/layers/pre/params' }; }],
  ['прекомпозиция внутри прекомпозиции', (s) => { run(s, [{ type: 'precompose', id: 'c', item: 'pre', shot: 's1', layers: ['t1'] }]); run(s, [{ type: 'precompose', id: 'c2', item: 'pre2', comp: 'c', layers: ['t1'] }]); return { path: 'compositions/c/layers/pre2/params' }; }],
];

describe('слово садится на метку', () => {
  for (const [where, setup] of WHERE) for (const [name, warp] of WARPS) it(`${where}, ${name}; метку перенесли — слово за ней`, () => {
    const s = marked(), { path } = setup(s);
    run(s, [warp(path)]);
    lands(s, 0, 3); lands(s, 1, 4.5); lands(s, 2, 6);
    run(s, [{ type: 'set_marker', marker: 'm2', time: { s: 5.1 } }]);
    lands(s, 0, 3); lands(s, 1, 5.1); lands(s, 2, 6);
    expect(word(s, 4.6, 1)).toBeNull();
  });
  it('кадр слова на метке одинаков при любой скорости (движение задаёт музыка, а не сцена)', () => {
    const shape = (s: Store) => [2.9, 3, 3.1, 4.45, 4.5, 6.02].map((t) => geometryHash(frame(s.doc, t)));
    const plain = shape(marked());
    for (const [name, warp] of WARPS) { const s = marked(); run(s, [warp('shots/s1/params')]); expect(shape(s), name).toEqual(plain); }
  });
});

describe('старт от начала слоя', () => {
  const start = () => project({}, { type: 'textStagger', params: { unit: 'all', stagger: 0, duration: 1, ease: 'linear', position: [0, 0], opacity: 0 } });
  const op = (s: Store, t: number, id = 't1') => +(frame(s.doc, t, id).glyphs[0]?.opacity ?? 0).toFixed(3);
  it('часы сцены: движение ускоряется и замирает вместе с шотом; часы таймлайна — нет', () => {
    const s = start();
    expect(op(s, 2.5)).toBe(0.5);
    run(s, [{ type: 'set_param', target: 'shots/s1/params/speed', value: 200 }]);
    expect(op(s, 2.25)).toBe(0.5);
    run(s, [{ type: 'set_param', target: 'shots/s1/params/speed', value: 0 }]);
    expect([op(s, 2.25), op(s, 7)]).toEqual([0, 0]);
    run(s, [{ type: 'set_param', target: `${T}/stack/a1/params/clock`, value: 'track' }]);
    expect([op(s, 2.25), op(s, 2.5), op(s, 7)]).toEqual([0.25, 0.5, 1]);
  });
  it('внутри прекомпозиции — тот же кадр; у экземпляра со сдвигом и скоростью начало слоя находится по часам', () => {
    const s = start(), ts = [2.1, 2.5, 2.9, 4], before = ts.map((t) => op(s, t));
    run(s, [{ type: 'precompose', id: 'c', item: 'pre', shot: 's1', layers: ['t1'] }]);
    expect(ts.map((t) => op(s, t))).toEqual(before);
    // слой виден в композиции с 2-й секунды; экземпляр ×2 — на таймлайне это 3-я
    run(s, [{ type: 'set_local_layer_range', comp: 'c', layer: 't1', start: 2, end: 6 }, { type: 'set_param', target: 'shots/s1/layers/pre/params/speed', value: 200 }, { type: 'set_param', target: 'compositions/c/layers/t1/stack/a1/params/clock', value: 'track' }]);
    expect(layerAt(s.doc, 2.9)).toBeNull();
    expect(op(s, 3.5)).toBeCloseTo(0.5, 3);
    expect(layerAt(s.doc, 3.5)!.text!.track.dur).toBeCloseTo(2, 3);
  });
  it('разрез шота не начинает анимацию заново — и на обычной, и на двойной скорости', () => {
    for (const speed of [100, 200]) {
      const s = start();
      run(s, [{ type: 'set_param', target: 'shots/s1/params/speed', value: speed }]);
      const ts = [2.1, 2.24, 2.26, 2.4, 2.9, 5], before = ts.map((t) => op(s, t)), doc = structuredClone(s.doc);
      run(s, [{ type: 'split_shot', shot: 's1', at: 2.25, newId: 's2' }]);
      const right = s.doc.shots.find((x) => x.id === 's2')!.layers.find((l) => l.type === 'text2d')!.id;
      expect(ts.map((t) => op(s, t, t < 2.25 ? 't1' : right)), `${speed} %`).toEqual(before);
      must(s.undo()); expect(s.doc).toEqual(doc);
    }
  });
  it('уход к концу: у прекомпозиции конец слоя — конец её длины', () => {
    const s = project({}, { type: 'textStagger', params: { phase: 'out', sync: 'end', unit: 'all', stagger: 0, duration: 1, ease: 'linear', position: [0, 0], opacity: 0 } });
    expect([op(s, 6.9), op(s, 7.5)]).toEqual([1, 0.5]);
    run(s, [{ type: 'precompose', id: 'c', item: 'pre', shot: 's1', layers: ['t1'] }]);
    expect([op(s, 6.9), op(s, 7.5)]).toEqual([1, 0.5]);
  });
});

describe('по одному', () => {
  const step = (p: object, text = 'РАЗ *ДВА* ТРИ') => { const s = project({ text }, { type: 'textStep', params: { source: 'times', times: [3, 4, 5, 6], ...p } }); return (t: number) => frame(s.doc, t).layout.glyphs.map((g) => g.ch).join(''); };
  it('первое событие показывает первое слово, дальше — по порядку; последнее держится', () => {
    const f = step({});
    expect([2.5, 3, 3.9, 4, 5, 6, 7].map(f)).toEqual(['РАЗ', 'РАЗ', 'РАЗ', 'ДВА', 'ТРИ', 'ТРИ', 'ТРИ']);
    expect(step({ before: 'none' })(2.5)).toBe('');
    expect(step({ after: 'loop' })(6)).toBe('РАЗ');
    expect(step({ after: 'none' })(6)).toBe('');
  });
  it('строки, акцент и сами звёздочки сохраняются', () => {
    const s = project({ text: 'раз *два три*\n5\\*3' }, { type: 'textStep', params: { unit: 'line', source: 'times', times: [3, 4], colorAmount: 1, color: '#00FF00' } });
    const a = frame(s.doc, 3).layout;
    expect(a.glyphs.filter((g) => g.accent).map((g) => g.ch).join('')).toBe('дватри');
    expect(frame(s.doc, 4).layout.glyphs.map((g) => g.ch).join('')).toBe('5*3');
    expect(frame(s.doc, 4).glyphs[0]!.fill!.color.toUpperCase()).toBe('#00FF00');
  });
  it('правка текста сразу видна: пресет слов не запоминает', () => {
    const s = marked('text-word-flash-v1'), at = (t: number) => frame(s.doc, t).layout.glyphs.map((g) => g.ch).join('');
    expect([3.1, 4.6, 6.1].map(at)).toEqual(['РАЗ', 'ДВА', 'ТРИ']);
    run(s, [{ type: 'set_param', target: `${T}/params/text`, value: 'ДРУГИЕ СЛОВА ТУТ' }]);
    expect([3.1, 4.6, 6.1].map(at)).toEqual(['ДРУГИЕ', 'СЛОВА', 'ТУТ']);
  });
  it('насыщенность аниматором: буква толще, строка не разъезжается', () => {
    const s = project({ font: 'bundled:unbounded', weight: 400 }, { type: 'textRange', params: { opacity: 1, weight: 300 } }), p = project({ font: 'bundled:unbounded', weight: 400 });
    const a = frame(s.doc, 3).glyphs, b = frame(p.doc, 3).glyphs;
    expect(a.every((g) => g.weight === 700)).toBe(true);
    a.forEach((g, i) => { const w = (x: typeof g) => x.m[4] + (x.face.shape(x.gid, x.weight).advance * 100) / 2; expect(w(g)).toBeCloseTo(w(b[i]!), 3); });
  });
});

describe('слова песни', () => {
  it('у «строки в момент» каждая новая строка начинается со своих слов', () => {
    const s = project({}, { type: 'textStagger', params: { sync: 'words', unit: 'word', per: 'word', stagger: 0, duration: 0.1, ease: 'linear', position: [0, 0], opacity: 0 } });
    run(s, [{ type: 'set_words', words: [['а', 2.5, 0], ['б', 3, 0], ['в', 5, 1], ['г', 5.5, 1]].map(([text, t, line], i) => ({ id: `w${i}`, text, t: { s: t }, d: 0.3, line })) }, { type: 'set_layer', layer: 't1', shot: 's1', source: 'lyric:line' }]);
    const seen = (t: number) => { const f = frame(s.doc, t); return f.glyphs.map((g) => f.layout.glyphs.find((x) => x.letter === g.letter)!.ch).join(''); };
    expect([2.7, 3.2, 4.9, 5.2, 5.7].map(seen)).toEqual(['а', 'аб', 'аб', 'в', 'вг']);
  });
});
