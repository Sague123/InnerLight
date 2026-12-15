/** Выражения: синтаксис, векторы, функции от музыки, встраивание в evaluate и команды. */
import { describe, expect, it } from 'vitest';
import { evalContext, evaluate, evaluateParam, exprRuntimeError, noise1 } from '../src/core/evaluate.js';
import { checkExpr, evalExpr, type ExprScope } from '../src/core/expr.js';
import type { ParamT } from '../src/core/schema.js';
import { fixtureStore, L, POS, SCALE } from './helpers.js';

const scope = (o: Partial<ExprScope> = {}): ExprScope => ({
  value: 1, t: 1, local: 0.5, dur: 2, bpm: 120, downbeat: 0, beatsPerBar: 4, fps: 60, seed: 7,
  events: (kind, div) => (kind === 'beat' ? [0, 0.5 * div, 1 * div, 1.5 * div] : kind === 'kick' ? [0.9] : []),
  marker: (n) => (n === 'drop' ? 3 : NaN), noise: noise1, ...o,
});
const ev = (src: string, o?: Partial<ExprScope>) => evalExpr(src, scope(o));

describe('выражения', () => {
  it('арифметика, приоритеты, степень справа налево, тернарный оператор', () => {
    expect(ev('1 + 2 * 3')).toBe(7);
    expect(ev('-2 ^ 2')).toBe(-4);
    expect(ev('2 ^ 3 ^ 2')).toBe(512);
    expect(ev('(1 + 2) * 3 % 4')).toBe(1);
    expect(ev('t > 0.5 ? 10 : 20')).toBe(10);
    expect(ev('t < 0.5 || local == 0.5')).toBe(1);
    expect(ev('1e-1 * 10 + .5')).toBeCloseTo(1.5);
  });
  it('векторы: поэлементно, индексы, размножение числа по осям', () => {
    expect(ev('value + [0, 1, 0]', { value: [1, 2, 3] })).toEqual([1, 3, 3]);
    expect(ev('value * 2', { value: [1, 2, 3] })).toEqual([2, 4, 6]);
    expect(ev('[value[0], value[2]]', { value: [1, 2, 3] })).toEqual([1, 3, 0]);
    expect(ev('5', { value: [1, 2, 3] })).toEqual([5, 5, 5]);
    expect(ev('len([3, 4])')).toBe(5);
  });
  it('время и музыка: local, progress, beat, bar, pulse, kick, marker', () => {
    expect(ev('progress')).toBe(0.25);
    expect(ev('beat')).toBe(2);
    expect(ev('bar')).toBe(0.5);
    expect(ev('pulse(0.2)')).toBeCloseTo(1); // доля ровно в t = 1
    expect(ev('pulse(0.2)', { t: 1.2 })).toBeCloseTo(Math.exp(-1));
    expect(ev('kick(0.1)')).toBeCloseTo(Math.exp(-1));
    expect(ev('marker("drop") - t')).toBe(2);
    expect(ev('linear(t, 0, 2, 0, 10)')).toBe(5);
    expect(ev('smoothstep(0, 2, t)')).toBe(0.5);
    expect(ev('clamp(5, 0, 1)')).toBe(1);
  });
  it('шум и wiggle детерминированы', () => {
    expect(ev('wiggle(2, 0.5)')).toBe(ev('wiggle(2, 0.5)'));
    expect(ev('wiggle(2, 0.5)')).not.toBe(1);
    expect(ev('random()')).toBe(ev('random()'));
    expect(ev('random()', { seed: 8 })).not.toBe(ev('random()'));
  });
  it('ошибки: синтаксис, неизвестные имена, не число', () => {
    expect(checkExpr('value +')).toMatch(/оборвалось/);
    expect(checkExpr('foo(1)')).toMatch(/нет функции foo/);
    expect(checkExpr('x + 1')).toMatch(/нет переменной x/);
    expect(checkExpr('1 $ 2')).toMatch(/лишний символ/);
    expect(checkExpr('value * (1 + pulse(0.2))')).toBeNull();
    expect(() => ev('marker("нет")')).toThrow(/не число/);
    expect(() => ev('"текст"')).toThrow(/строку/);
    expect(checkExpr('1+'.repeat(900) + '1')).toMatch(/длинное/);
  });
  it('нет доступа к JS: имена вроде constructor и process — неизвестные переменные', () => {
    for (const bad of ['constructor', 'process', 'globalThis', 'value.constructor', 'this']) expect(checkExpr(bad)).not.toBeNull();
  });
});

describe('выражения в проекте', () => {
  it('evaluate применяет выражение после ключей и поведений', () => {
    const s = fixtureStore();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_expr', target: SCALE, expr: 'value * 2 + local' }] }).ok).toBe(true);
    const f = evaluate(s.doc, 4.72);
    const txt = f.tracks[0]!.shots[0]!.layers.find((l) => l.id === 'txt3')!;
    expect(txt.params.scale).toBeCloseTo(2 + 1);
    expect(L(s.doc, 'txt3').params.scale?.expr).toBe('value * 2 + local');
  });
  it('ошибочное выражение не принимается командой; ошибка во время расчёта не роняет кадр', () => {
    const s = fixtureStore();
    const r = s.dispatch({ author: 'user', commands: [{ type: 'set_expr', target: POS, expr: 'value +' }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_expr', target: POS, expr: 'value + marker("нет")' }] }).ok).toBe(true);
    const ctx = evalContext(s.doc);
    const p = L(s.doc, 'txt3').params.position as ParamT;
    expect(evaluateParam(ctx, p, 4, POS)).toEqual([0, 0, 0]);
    expect(exprRuntimeError(ctx, p.expr!, p.value, 4, POS)).toMatch(/не число/);
  });
  it('выражение на цвете работает в 0…1', () => {
    const s = fixtureStore();
    const target = 'shots/s3/layers/txt3/params/color';
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_expr', target, expr: '[1, 0, 0.5]' }] }).ok).toBe(true);
    expect(evaluate(s.doc, 4).tracks[0]!.shots[0]!.layers.find((l) => l.id === 'txt3')!.params.color).toBe('#ff0080');
  });
  it('на тексте выражение запрещено; reset_param убирает всё и отменяется', () => {
    const s = fixtureStore();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_expr', target: 'shots/s3/layers/txt3/params/text', expr: '1' }] }).ok).toBe(false);
    s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: SCALE, value: 3 }, { type: 'set_expr', target: SCALE, expr: 'value + 1' }] });
    expect(s.dispatch({ author: 'user', commands: [{ type: 'reset_param', target: SCALE }] }).ok).toBe(true);
    expect(L(s.doc, 'txt3').params.scale).toBeUndefined();
    s.undo();
    expect(L(s.doc, 'txt3').params.scale).toMatchObject({ value: 3, expr: 'value + 1' });
  });
  it('правка значения ключа сохраняет его кривую', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'user', commands: [{ type: 'set_key', target: SCALE, key: { id: 'k1', time: { s: 4 }, v: 1, ease: 'overshoot' } }] });
    s.dispatch({ author: 'user', commands: [{ type: 'set_key', target: SCALE, key: { id: 'k1', time: { s: 4 }, v: 2 } }] });
    expect(L(s.doc, 'txt3').params.scale?.keys[0]).toMatchObject({ v: 2, ease: 'overshoot' });
  });
});
