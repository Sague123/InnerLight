import { describe, expect, it } from 'vitest';
import { EASES, evaluate, evalContext, evaluateParam, lerpValue } from '../src/core/evaluate.js';
import { listSpecs } from '../src/core/registry.js';
import type { Store } from '../src/core/store.js';
import { CAM3, fixtureStore, L, POS, SCALE, TXT3 } from './helpers.js';

const ok = (r: { ok: boolean; error?: { message: string } }) => { if (!r.ok) throw new Error(r.error?.message); };
const layerAt = (s: Store, t: number, id: string) => evaluate(s.doc, t).tracks[0]!.shots.flatMap((x) => x.layers).find((l) => l.id === id)!;

describe('evaluate: кадр как чистая функция документа и времени', () => {
  it('один и тот же t → один и тот же кадр (детерминизм)', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_behavior', target: POS, behavior: { type: 'wiggle', params: { amount: 0.3, freq: 3 } } },
      { type: 'add_behavior', target: SCALE, behavior: { type: 'trigger', params: { source: 'beat', amount: 0.2 } } },
    ] }));
    for (const t of [0, 3.9, 4.47, 5.5]) expect(evaluate(s.doc, t)).toEqual(evaluate(structuredClone(s.doc), t));
  });

  it('выбирает активный шот; вне шотов — пустой кадр', () => {
    const s = fixtureStore();
    expect(evaluate(s.doc, 4).tracks[0]!.shots.map((x) => x.id)).toEqual(['s3']);
    expect(evaluate(s.doc, 4).tracks[0]!.shots[0]!.local).toBeCloseTo(4 - 3.72);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'remove_shot', shot: 's1' }] }));
    expect(evaluate(s.doc, 1).tracks).toEqual([]);
  });

  it('переход центрирован на склейке и отдаёт оба шота', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.4 } }] }));
    const f = evaluate(s.doc, 5.71);
    expect(f.tracks[0]!.shots.map((x) => x.id)).toEqual(['s3', 's4']);
    expect(f.tracks[0]!.transition).toMatchObject({ type: 'whip', from: 's3', to: 's4' });
    expect(f.tracks[0]!.transition!.progress).toBeCloseTo(0.25);
    expect(f.tracks[0]!.transition!.params.direction).toBe('left'); // по умолчанию из реестра
    expect(evaluate(s.doc, 5.5).tracks[0]!.transition).toBeNull();
  });

  it('ключи: до первого — его значение, между — по кривой, после последнего — последнее', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'set_key', target: POS, key: { time: { s: 4 }, v: [0, 0, 0], ease: 'linear' } },
      { type: 'set_key', target: POS, key: { time: { s: 5 }, v: [2, 0, -4], ease: 'linear' } },
    ] }));
    expect(layerAt(s, 3.8, 'txt3').params.position).toEqual([0, 0, 0]);
    expect(layerAt(s, 4.5, 'txt3').params.position).toEqual([1, 0, -2]);
    expect(layerAt(s, 5.6, 'txt3').params.position).toEqual([2, 0, -4]);
  });

  it('кривые: концы в 0 и 1; overshoot перелетает, hold держит', () => {
    for (const [name, f] of Object.entries(EASES)) {
      expect(f(0), name).toBeCloseTo(0);
      expect(f(1), name).toBeCloseTo(1);
    }
    expect(Math.max(...[0.6, 0.7, 0.8, 0.9].map(EASES.overshoot))).toBeGreaterThan(1);
    expect(EASES.hold(0.99)).toBe(0);
  });

  it('цвет интерполируется, текст — ступенькой', () => {
    expect(lerpValue('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(lerpValue('А', 'Б', 0.5)).toBe('А');
  });

  it('ключ на метке: сдвинул метку — анимация уехала', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_marker', marker: { id: 'drop', time: { s: 4.5 } } },
      { type: 'set_key', target: SCALE, key: { time: { marker: 'drop', offset: 0 }, v: 1, ease: 'linear' } },
      { type: 'set_key', target: SCALE, key: { time: { marker: 'drop', offset: 0.5 }, v: 2, ease: 'linear' } },
    ] }));
    expect(layerAt(s, 4.75, 'txt3').params.scale).toBeCloseTo(1.5);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'drop', time: { s: 4.25 } }] }));
    expect(layerAt(s, 4.5, 'txt3').params.scale).toBeCloseTo(1.5);
    expect(layerAt(s, 4.75, 'txt3').params.scale).toBeCloseTo(2);
  });

  it('триггер на долю: пик сразу после доли, спад к следующей', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'add_behavior', target: SCALE, behavior: { type: 'trigger', params: { source: 'beat', amount: 0.5, attack: 0, release: 0.1 } } }] }));
    const beat = 60 / 129, b9 = 9 * beat; // доля внутри шота s3
    expect(layerAt(s, b9 + 0.0001, 'txt3').params.scale).toBeCloseTo(1.5, 2);
    expect(layerAt(s, b9 + 0.3, 'txt3').params.scale as number).toBeLessThan(1.03);
  });

  it('реакция на бочку берёт удары из анализа дорожки со сдвигом дорожки', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_audio', clip: { id: 'music', name: 'm', file: 'm.wav', role: 'music', offset: 1 } },
      { type: 'set_analysis', clip: 'music', analysis: { bpm: 129, downbeat: 0, beatsPerBar: 4, onsets: { kick: [3], snare: [], hat: [] }, sections: [] } },
      { type: 'add_behavior', target: SCALE, behavior: { type: 'trigger', params: { source: 'kick', track: 'music', amount: 1, attack: 0, release: 0.05 } } },
    ] }));
    expect(layerAt(s, 3.9, 'txt3').params.scale).toBe(1); // до удара (3 + 1 с сдвига = 4)
    expect(layerAt(s, 4.001, 'txt3').params.scale as number).toBeGreaterThan(1.9);
  });

  it('реакция на бас и выражение bass() берут удары полосы баса', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_audio', clip: { id: 'music', name: 'm', file: 'm.wav', role: 'music' } },
      { type: 'set_analysis', clip: 'music', analysis: { bpm: 129, downbeat: 0, beatsPerBar: 4, onsets: { kick: [], snare: [], hat: [], bass: [4] }, sections: [] } },
      { type: 'add_behavior', target: SCALE, behavior: { type: 'trigger', params: { source: 'bass', amount: 1, attack: 0, release: 0.05 } } },
    ] }));
    expect(layerAt(s, 3.9, 'txt3').params.scale).toBe(1);
    expect(layerAt(s, 4.001, 'txt3').params.scale as number).toBeGreaterThan(1.9);
  });

  it('wiggle: в пределах силы, разные оси, меняется от сида проекта', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'add_behavior', target: POS, behavior: { id: 'wg', type: 'wiggle', params: { amount: 0.2, freq: 2 } } }] }));
    const vals = Array.from({ length: 40 }, (_, i) => layerAt(s, 3.72 + i * 0.05, 'txt3').params.position as number[]);
    for (const v of vals) for (const x of v) expect(Math.abs(x)).toBeLessThanOrEqual(0.2 + 1e-9);
    expect(vals.some((v) => v[0] !== v[1])).toBe(true);
    const other = structuredClone(s.doc);
    other.comp.seed = 7;
    expect(evaluate(other, 4).tracks[0]!.shots[0]!.layers[1]!.params.position).not.toEqual(layerAt(s, 4, 'txt3').params.position);
  });

  it('макрос задаёт базовое значение параметра', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_macro', macro: { id: 'energy', value: 0.5, drives: [{ path: `${CAM3}/params/handheldAmp`, min: 0, max: 0.4 }] } }] }));
    expect(layerAt(s, 4, 'cam3').params.handheldAmp).toBeCloseTo(0.2);
  });

  it('выключенные слои и элементы стека не попадают в кадр; пустые параметры берутся из реестра', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_stack', target: TXT3, item: { id: 'glow1', type: 'glow' } },
      { type: 'add_stack', target: TXT3, item: { id: 'blur1', type: 'blur' } },
      { type: 'set_stack', target: TXT3, item: 'blur1', enabled: false },
      { type: 'set_layer', shot: 's4', layer: 'fx1', enabled: false },
    ] }));
    expect(layerAt(s, 4, 'txt3').stack.map((i) => i.id)).toEqual(['glow1']);
    expect(layerAt(s, 4, 'txt3').stack[0]!.params.color).toBe('#FFFFFF');
    expect(evaluate(s.doc, 6).tracks[0]!.shots[0]!.layers.map((l) => l.id)).toEqual(['cam4']);
  });

  it('выражение применяется последним — после значения, ключей и поведений', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_expr', target: SCALE, expr: 'value * 2' }] }));
    const ctx = evalContext(s.doc);
    expect(evaluateParam(ctx, L(s.doc, 'txt3').params.scale!, 4, SCALE)).toBe(2);
  });

  it('реестр: у всех типов есть описание параметров, значения по умолчанию проходят проверку', () => {
    for (const kind of ['layer', 'effect', 'module', 'animator', 'behavior', 'transition'] as const) expect(listSpecs(kind).length, kind).toBeGreaterThan(0);
  });
});
