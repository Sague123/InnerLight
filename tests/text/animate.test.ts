import { describe, expect, it } from 'vitest';
import type { ValueT } from '../../src/core/schema.js';
import { ANIMATOR_PARAMS, ANIMATORS } from '../../src/core/text/specs.js';
import { rankOf } from '../../src/core/text/animate.js';
import { geometryHash, geometryText } from '../../src/core/text/geometry.js';
import { textEase, TEXT_EASES } from '../../src/core/text/ease.js';
import { at, frame, must, project, run, T } from './kit.js';

const A = `${T}/stack/a1/params`;
/** Шот идёт со 2-й секунды; t — время от его начала. */
const anim = (type: string, params: Record<string, ValueT>, text: Record<string, ValueT> = {}) => { const s = project(text, { type, params }); return (t: number) => frame(s.doc, 2 + t); };
/** Диапазон на весь текст — «полное влияние»: удобно смотреть одно свойство. */
const full = (p: Record<string, ValueT>) => anim('textRange', { opacity: 1, ...p })(1);
const still = frame(project().doc, 3);

describe('свойства аниматора при полном влиянии', () => {
  it('сдвиг в кеглях, y вверх', () => { at(full({ position: [0.5, 0.25] })).forEach(([x, y], i) => { expect(x - at(still)[i]![0]).toBeCloseTo(50); expect(y - at(still)[i]![1]).toBeCloseTo(-25); }); });
  it('масштаб', () => { full({ scale: [2, 0.5] }).glyphs.forEach((g, i) => { expect(g.m[0]).toBeCloseTo(2 * still.glyphs[i]!.m[0]); expect(g.m[3]).toBeCloseTo(0.5 * still.glyphs[i]!.m[3]); }); });
  it('поворот положительный — против часовой стрелки', () => { const g = full({ rotation: 90 }).glyphs[0]!; expect(g.m[1]).toBeLessThan(-99); expect(g.m[0]).toBeCloseTo(0); });
  it('прозрачность, цвет, заливка и обводка по отдельности', () => {
    expect(full({ opacity: 0.4 }).glyphs[0]!.opacity).toBeCloseTo(0.4);
    expect(full({ color: '#00FF00', colorAmount: 1 }).glyphs[0]!.fill!.color.toUpperCase()).toBe('#00FF00');
    const s = project({ stroke: true }, { type: 'textRange', params: { opacity: 1, fillOpacity: 0, strokeOpacity: 0.5 } }), g = frame(s.doc, 3).glyphs[0]!;
    expect(g.fill).toBeNull(); expect(g.stroke!.alpha).toBeCloseTo(0.5);
    expect(full({ opacity: 0 }).glyphs).toEqual([]);
  });
  it('размытие и маска', () => { expect(full({ blur: 0.2 }).glyphs[0]!.blur).toBeCloseTo(20); expect(full({ mask: 'line' }).glyphs[0]!.clips.length).toBe(1); });
  it('трекинг раздвигает строку от выравнивания', () => {
    const c = at(full({ tracking: 0.5 })), n = c.length - 1;
    expect(c[0]![0] - at(still)[0]![0]).toBeCloseTo(-(c[n]![0] - at(still)[n]![0]), 3);
    const s = project({ align: 'left' }, { type: 'textRange', params: { opacity: 1, tracking: 0.5 } });
    expect(frame(s.doc, 3).glyphs[0]!.m[4]).toBeCloseTo(frame(project({ align: 'left' }).doc, 3).glyphs[0]!.m[4]);
  });
  it('подмена букв: место буквы сохраняется', () => { const f = full({ scramble: 1 }); expect(f.glyphs.length).toBe(still.glyphs.length); expect(f.glyphs.some((g, i) => g.gid !== still.glyphs[i]!.gid)).toBe(true); });
  it('по словам — слово движется целиком вокруг своего центра', () => {
    const f = full({ unit: 'word', scale: [2, 2] }), mid = (g: typeof f.glyphs, w: number) => { const q = g.filter((x) => x.word === w); return (q[0]!.m[4] + q.at(-1)!.m[4] + q.at(-1)!.m[0] * q.at(-1)!.face.shape(q.at(-1)!.gid, 400).advance) / 2; };
    for (const w of [0, 1]) expect(mid(f.glyphs, w)).toBeCloseTo(mid(still.glyphs, w), 3);
  });
  it('только акценты', () => {
    const s = project({ text: 'раз *два*' }, { type: 'textRange', params: { opacity: 0.5, only: 'accent' } });
    expect(frame(s.doc, 3).glyphs.map((g) => g.opacity)).toEqual([1, 1, 1, 0.5, 0.5, 0.5]);
  });
});

describe('порядок и случайность', () => {
  it('очередь', () => {
    const r = (o: string, n: number) => Array.from({ length: n }, (_, i) => rankOf(o, i, n, () => []));
    expect(r('forward', 4)).toEqual([0, 1, 2, 3]);
    expect(r('backward', 4)).toEqual([3, 2, 1, 0]);
    expect(r('center', 5)).toEqual([2, 1, 0, 1, 2]);
    expect(r('center', 4)).toEqual([1, 0, 0, 1]);
    expect(r('edges', 5)).toEqual([0, 1, 2, 1, 0]);
  });
  it('seed меняет случайный порядок, тот же seed повторяет кадр', () => {
    const p = { order: 'random', stagger: 0.1, duration: 0.1 };
    const h = (seed: number) => geometryHash(anim('textStagger', { ...p, seed })(0.35));
    expect(h(1)).toBe(h(1));
    expect(new Set([1, 2, 3, 4, 5].map(h)).size).toBeGreaterThan(3);
  });
  it('зерно клипа тоже влияет', () => {
    const s = project({}, { type: 'textWiggle' }), a = geometryHash(frame(s.doc, 3)), d = structuredClone(s.doc);
    d.comp.seed++;
    expect(geometryHash(frame(d, 3))).not.toBe(a);
  });
});

describe('по очереди', () => {
  it('буквы стартуют с задержкой и встают ровно на место', () => {
    const f = anim('textStagger', { stagger: 0.1, duration: 0.2, ease: 'linear', position: [0, -1], opacity: 1 });
    const dy = (t: number) => at(f(t)).map((p, i) => Math.round((p[1] - at(still)[i]![1]) * 1000) / 1000);
    expect(dy(0)).toEqual([100, 100, 100, 100, 100, 100, 100]);
    expect(dy(0.2)).toEqual([0, 50, 100, 100, 100, 100, 100]);
    expect(geometryText(f(2))).toBe(geometryText(still));
  });
  it('уход к концу шота: последняя буква гаснет точно в конце', () => {
    const f = anim('textStagger', { phase: 'out', sync: 'end', stagger: 0.1, duration: 0.4, ease: 'linear', position: [0, 0], opacity: 0 });
    expect(f(4.9).glyphs.length).toBe(7);
    expect(f(4.9).glyphs.every((g) => g.opacity === 1)).toBe(true);
    expect(f(5.95).glyphs.map((g) => g.letter)).toEqual([6]);
    expect(f(5.999).glyphs.every((g) => g.opacity < 0.01)).toBe(true);
  });
  const marks = (extra: Record<string, ValueT> = {}) => {
    const s = project({}, { type: 'textStagger', params: { sync: 'markers', unit: 'word', per: 'word', stagger: 0, duration: 0.2, ease: 'linear', position: [0, 0], opacity: 0, ...extra } });
    run(s, [{ type: 'add_marker', marker: { id: 'm1', time: { s: 3 } } }, { type: 'add_marker', marker: { id: 'm2', time: { s: 5 } } }]);
    return s;
  };
  const words = (s: ReturnType<typeof marks>, t: number) => [0, 1].map((w) => +(frame(s.doc, t).glyphs.find((g) => g.word === w)?.opacity ?? 0).toFixed(3));
  it('слово на своей метке', () => { const s = marks(); expect(words(s, 2.99)).toEqual([0, 0]); expect(words(s, 3.1)).toEqual([0.5, 0]); expect(words(s, 4.99)).toEqual([1, 0]); expect(words(s, 5.2)).toEqual([1, 1]); });
  it('приземление: движение кончается на метке', () => { const s = marks({ land: 1 }); expect(words(s, 2.9)).toEqual([0.5, 0]); expect(words(s, 3)).toEqual([1, 0]); expect(words(s, 5)).toEqual([1, 1]); });
  it('метку передвинули — слово за ней', () => { const s = marks(); run(s, [{ type: 'set_marker', marker: 'm2', time: { s: 6 } }]); expect(words(s, 5.5)).toEqual([1, 0]); expect(words(s, 6.2)).toEqual([1, 1]); });
  it('меток меньше, чем слов, — текст не теряется', () => { const s = marks(); run(s, [{ type: 'remove_marker', marker: 'm2' }]); expect(words(s, 7)).toEqual([1, 1]); });
  it('доли сетки', () => { const s = project({}, { type: 'textStagger', params: { sync: 'beat', unit: 'word', per: 'word', stagger: 0, duration: 0.1, ease: 'linear', position: [0, 0], opacity: 0 } }); expect(words(s, 2.2)).toEqual([1, 0]); expect(words(s, 2.65)).toEqual([1, 1]); });
});

describe('диапазон', () => {
  const op = (p: Record<string, ValueT>) => anim('textRange', { opacity: 0, unit: 'letter', ...p }, { text: 'АБВГ' })(1);
  const by = (p: Record<string, ValueT>) => { const f = op(p); return [0, 1, 2, 3].map((i) => +(f.glyphs.find((g) => g.letter === i)?.opacity ?? 0).toFixed(3)); };
  it('начало, конец, сдвиг, инверсия', () => {
    expect(by({ start: 0, end: 0.5 })).toEqual([0, 0, 1, 1]);
    expect(by({ start: 0, end: 0.5, offset: 0.25 })).toEqual([1, 0, 0, 1]);
    expect(by({ start: 0, end: 0.5, invert: true })).toEqual([1, 1, 0, 0]);
    expect(by({ start: 0.5, end: 0 })).toEqual([0, 0, 1, 1]);
  });
  it('край движется плавно: буква включается долей', () => { expect(by({ start: 0, end: 0.375 })).toEqual([0, 0.5, 1, 1]); });
  it('формы', () => {
    expect(by({ shape: 'rampUp' })).toEqual([0.875, 0.625, 0.375, 0.125]);
    expect(by({ shape: 'triangle' })).toEqual([0.75, 0.25, 0.25, 0.75]);
    for (const shape of ['round', 'smooth']) { const v = by({ shape }); expect(v[0]).toBeCloseTo(v[3]!); expect(v[1]).toBeLessThan(v[0]!); }
  });
  it('с конца', () => { expect(by({ order: 'backward', start: 0, end: 0.25 })).toEqual([1, 1, 1, 0]); });
});

describe('удар и дрожание', () => {
  it('удар волной по моментам: пик на событии, спад, задержка по очереди', () => {
    const f = anim('textPulse', { source: 'times', times: [3], order: 'forward', stagger: 0.1, attack: 0, release: 0.1, position: [0, 1], scale: [1, 1] });
    const up = (t: number) => at(f(t)).map((p, i) => at(still)[i]![1] - p[1]);
    expect(up(0.99).every((v) => Math.abs(v) < 1e-9)).toBe(true);
    expect(up(1)[0]).toBeCloseTo(100); expect(up(1)[1]).toBeCloseTo(0);
    expect(up(1.1)[0]).toBeCloseTo(100 / Math.E, 1); expect(up(1.1)[1]).toBeCloseTo(100);
  });
  it('по очереди: первое событие — первое слово', () => {
    const f = anim('textPulse', { source: 'times', times: [3, 4, 5], hits: 'turn', unit: 'word', order: 'forward', attack: 0, release: 0.1, position: [0, 1], scale: [1, 1] });
    const up = (t: number) => { const g = f(t).glyphs; return [0, 1].map((w) => Math.round(still.glyphs.find((x) => x.word === w)!.m[5] - g.find((x) => x.word === w)!.m[5])); };
    expect(up(1)).toEqual([100, 0]); expect(up(2)).toEqual([0, 100]); expect(up(3)).toEqual([100, 0]);
  });
  it('рывками — значение держится между тиками, размах не больше заданного', () => {
    const f = anim('textWiggle', { mode: 'step', freq: 10, position: [0.2, 0.2], rotation: 0 });
    expect(geometryHash(f(1.01))).toBe(geometryHash(f(1.09)));
    expect(geometryHash(f(1.01))).not.toBe(geometryHash(f(1.11)));
    for (let t = 0; t < 3; t += 0.1) at(f(t)).forEach((p, i) => expect(Math.abs(p[0] - at(still)[i]![0])).toBeLessThanOrEqual(20 + 1e-6));
  });
  it('вместе с соседями 100 % — весь текст одним куском', () => {
    const d = at(anim('textWiggle', { correlation: 1, mode: 'step', rotation: 0, position: [0.3, 0.3] })(1)).map((p, i) => p[0] - at(still)[i]![0]);
    for (const x of d) expect(x).toBeCloseTo(d[0]!);
  });
  it('перелёт кривой двигает букву, но не гасит её', () => {
    const f = anim('textStagger', { ease: 'back-out', stagger: 0, duration: 1, position: [0, -1], opacity: 0 })(0.6);
    expect(f.glyphs[0]!.opacity).toBe(1);
    expect(at(f)[0]![1]).toBeLessThan(at(still)[0]![1]);
  });
});

describe('кривые', () => {
  it.each(TEXT_EASES)('%s: концы ровно 0 и 1', (n) => { expect(textEase(n, 0)).toBe(0); expect(textEase(n, 1)).toBe(1); expect(textEase(n, -5)).toBe(0); expect(Number.isFinite(textEase(n, 0.37))).toBe(true); });
});

describe('ключи, звук и выражения', () => {
  const numeric = ANIMATORS.flatMap((a) => Object.entries(ANIMATOR_PARAMS[a].params).filter(([, p]) => ['number', 'vec2'].includes(p.type) && p.animatable !== false).map(([k, p]) => ({ a, k, p })));
  it('у каждого числового параметра аниматоров работают ключи, «Триггер» и «Дрожание»', () => {
    expect(numeric.length).toBeGreaterThan(70);
    for (const { a, k, p } of numeric) {
      const s = project({}, { type: a }), v = p.default as ValueT, target = `${A}/${k}`;
      run(s, [{ type: 'set_keys', target, keys: [{ time: { s: 2 }, v }, { time: { s: 4 }, v }] }]);
      run(s, [{ type: 'add_behavior', target, behavior: { type: 'trigger', params: { source: 'beat', amount: 0.1 } } }, { type: 'add_behavior', target, behavior: { type: 'wiggle', params: { amount: 0.05, freq: 3 } } }]);
      for (const t of [2, 3.1, 7.9]) for (const g of frame(s.doc, t).glyphs) expect(g.m.every(Number.isFinite), `${a}.${k}`).toBe(true);
    }
  });
  it('флаги, варианты и текст переключаются ключами', () => {
    const s = project({}, { type: 'textRange', params: { opacity: 1 } });
    run(s, [{ type: 'set_keys', target: `${T}/params/text`, keys: [{ time: { s: 2 }, v: 'РАЗ', ease: 'hold' }, { time: { s: 4 }, v: 'ТРИ ЧЕТЫРЕ', ease: 'hold' }] },
      { type: 'set_keys', target: `${T}/params/align`, keys: [{ time: { s: 2 }, v: 'left', ease: 'hold' }, { time: { s: 4 }, v: 'right', ease: 'hold' }] }]);
    expect(frame(s.doc, 3.9).glyphs.length).toBe(3);
    expect(frame(s.doc, 4).glyphs.length).toBe(9);
    expect(frame(s.doc, 3.9).layout.box.x0).toBe(0); expect(frame(s.doc, 4).layout.box.x1).toBeCloseTo(0);
  });
  it('цвет — ключами', () => {
    const s = project();
    run(s, [{ type: 'set_keys', target: `${T}/params/fillColor`, keys: [{ time: { s: 2 }, v: '#000000', ease: 'linear' }, { time: { s: 4 }, v: '#ffffff' }] }]);
    const c = frame(s.doc, 3).glyphs[0]!.fill!.color;
    expect(c).not.toMatch(/^#(000000|ffffff)$/i);
  });
  it('удар бочки качает «Влияние»: в момент удара — сдвиг, между ударами — тишина', () => {
    const s = project({}, { type: 'textRange', params: { opacity: 1, position: [0, 1], amount: 0 } });
    run(s, [{ type: 'add_behavior', target: `${A}/amount`, behavior: { type: 'trigger', params: { source: 'times', times: [3], amount: 1, attack: 0.001, release: 0.05 } } }]);
    const y = (t: number) => at(still)[0]![1] - at(frame(s.doc, t))[0]![1];
    expect(y(2.9)).toBeCloseTo(0); expect(y(3.002)).toBeGreaterThan(80); expect(y(3.6)).toBeLessThan(1);
  });
  it('выражение', () => {
    const s = project({}, { type: 'textRange', params: { opacity: 1, position: [0, 1] } });
    must(s.dispatch({ author: 'user', commands: [{ type: 'set_expr', target: `${A}/amount`, expr: 'local * 0.5' }] }));
    expect(at(still)[0]![1] - at(frame(s.doc, 3))[0]![1]).toBeCloseTo(50, 3);
  });
});

it('кадр не зависит от того, что считали до него (перемотка)', () => {
  const s = project({}, { type: 'textWiggle' }), ts = [2, 2.5, 3.3, 4.4, 7.9], a = ts.map((t) => geometryHash(frame(s.doc, t)));
  expect([...ts].reverse().map((t) => geometryHash(frame(structuredClone(s.doc), t))).reverse()).toEqual(a);
});
