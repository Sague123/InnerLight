import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { cubicBezier, EASES, PRESET_HANDLES, pathPoint, segmentProgress } from '../src/core/curves.js';
import { evaluate } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';

describe('кривые ключей', () => {
  it('пресеты в виде ручек совпадают с функциями (кроме «плавно» — там приближение)', () => {
    for (const name of ['linear', 'ease-in', 'ease-out', 'anticipate', 'overshoot'] as const) {
      const [p1, p2] = PRESET_HANDLES[name];
      for (let i = 0; i <= 20; i++) expect(cubicBezier(p1, p2, i / 20)).toBeCloseTo(EASES[name](i / 20), 6);
    }
    const [p1, p2] = PRESET_HANDLES.ease;
    for (let i = 0; i <= 20; i++) expect(Math.abs(cubicBezier(p1, p2, i / 20) - EASES.ease(i / 20))).toBeLessThan(0.06);
  });

  it('Безье: концы на месте, монотонно при ручках внутри, решатель точен', () => {
    const p1: [number, number] = [0.8, 0.05], p2: [number, number] = [0.2, 0.95];
    expect(cubicBezier(p1, p2, 0)).toBe(0);
    expect(cubicBezier(p1, p2, 1)).toBe(1);
    let prev = -1;
    for (let i = 0; i <= 100; i++) { const y = cubicBezier(p1, p2, i / 100); expect(y).toBeGreaterThanOrEqual(prev - 1e-9); prev = y; }
    // крайняя ручка по x (0 и 1) — решатель не ломается
    expect(cubicBezier([0, 1], [1, 0], 0.5)).toBeCloseTo(0.5, 5);
  });

  it('отрезок: ease=bezier берёт out начала и in конца, недостающее — из линейного', () => {
    expect(segmentProgress({ ease: 'bezier', out: [0.5, 0] }, { in: [0.5, 1] }, 0.5)).toBeCloseTo(0.5, 6);
    expect(segmentProgress({ ease: 'bezier', out: [1 / 3, 0] }, {}, 0.5)).toBeCloseTo(cubicBezier([1 / 3, 0], [2 / 3, 2 / 3], 0.5), 9);
    // у пресета ручки игнорируются — старые проекты считаются как раньше
    expect(segmentProgress({ ease: 'ease-in', out: [0.1, 1] }, { in: [0.9, 0] }, 0.5)).toBeCloseTo(0.125, 9);
    expect(segmentProgress({ ease: 'hold' }, {}, 0.99)).toBe(0);
  });

  it('путь: без ручек — прямая, с ручками — дуга с равномерной скоростью по длине', () => {
    expect(pathPoint([0, 0, 0], [2, 0, 0], undefined, undefined, 0.5)).toEqual([1, 0, 0]);
    const mid = pathPoint([0, 0, 0], [2, 0, 0], [0, 2, 0], [0, 2, 0], 0.5);
    expect(mid[0]).toBeCloseTo(1, 3);
    expect(mid[1]).toBeCloseTo(1.5, 2);
    // равные доли пути — равные куски дуги
    const pts = [0, 0.25, 0.5, 0.75, 1].map((s) => pathPoint([0, 0, 0], [2, 0, 0], [0, 2, 0], [0, 2, 0], s));
    const d = pts.slice(1).map((p, i) => Math.hypot(p[0]! - pts[i]![0]!, p[1]! - pts[i]![1]!));
    for (const x of d) expect(x).toBeCloseTo(d[0]!, 1);
    // перелёт продолжается по касательной
    expect(pathPoint([0, 0, 0], [2, 0, 0], undefined, undefined, 1.1)[0]).toBeCloseTo(2.2, 3);
  });

  it('в документе: ручки сохраняются при set_key, null убирает; позиция идёт по дуге', () => {
    const s = new Store(createProject());
    const P = 'shots/a/layers/t/params/position';
    expect(s.dispatch({ author: 'user', commands: [
      { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 } },
      { type: 'add_layer', shot: 'a', layer: { id: 't', type: 'text3d', name: 'Т' } },
      { type: 'set_key', target: P, key: { id: 'k1', time: { s: 0 }, v: [0, 0, 0], ease: 'linear', sOut: [0, 2, 0] } },
      { type: 'set_key', target: P, key: { id: 'k2', time: { s: 2 }, v: [2, 0, 0], sIn: [0, 2, 0] } },
    ] }).ok).toBe(true);
    const pos = (t: number) => evaluate(s.doc, t).tracks[0]!.shots[0]!.layers.find((l) => l.id === 't')!.params.position as number[];
    expect(pos(1)[1]).toBeCloseTo(1.5, 2);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_key', target: P, key: { id: 'k1', time: { s: 0 }, v: [0, 0, 0], ease: 'bezier', out: [0.6, 0] } }] }).ok).toBe(true);
    const k1 = s.doc.shots[0]!.layers.find((l) => l.id === 't')!.params.position!.keys[0]!;
    expect(k1.sOut).toEqual([0, 2, 0]);
    expect(k1.out).toEqual([0.6, 0]);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_key', target: P, key: { id: 'k1', time: { s: 0 }, v: [0, 0, 0], sOut: null } }, { type: 'set_key', target: P, key: { id: 'k2', time: { s: 2 }, v: [2, 0, 0], sIn: null } }] }).ok).toBe(true);
    expect(s.doc.shots[0]!.layers.find((l) => l.id === 't')!.params.position!.keys[0]!.sOut).toBeUndefined();
    expect(pos(1)[1]).toBeCloseTo(0, 6);
  });
});
