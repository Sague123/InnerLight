/** Плашка и фигура: геометрия, общие команды, анимация, эффекты, отмена, сохранение, права Claude. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { buildShape, buildShapeMesh, flattenPath, outlineStroke, SHAPE_KINDS, shapePaths, shapeStyle, type Contour, type Pt, type ShapePath } from '../src/core/shape.js';
import { getSpec } from '../src/core/registry.js';
import { Store } from '../src/core/store.js';
import { loadProject, saveProject } from '../src/node/project-file.js';

const area = (p: readonly Pt[]) => p.reduce((a, x, i) => { const y = p[(i + 1) % p.length]!; return a + x[0] * y[1] - y[0] * x[1]; }, 0) / 2;
const box = (p: readonly Pt[]) => { const x = p.map((q) => q[0]), y = p.map((q) => q[1]); return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)]; };
const contour = (params: Record<string, unknown>) => shapePaths(shapeStyle('shape', params)).map((p) => flattenPath(p, 0.01));
/** Площадь сетки, если сдвинуть внутренние вершины на d0, внешние — на d1: проверяет, что полоса и середина не перекрываются. */
function meshArea(c: readonly Contour[], join: 'miter' | 'round' | 'bevel', d0: number, d1: number) {
  const m = buildShapeMesh(c, join);
  const at = (i: number): Pt => { const d = m.side[i] ? d1 : d0; return [m.position[i * 3]! + m.dir[i * 2]! * d, m.position[i * 3 + 1]! + m.dir[i * 2 + 1]! * d]; };
  let s = 0, abs = 0;
  for (let i = 0; i < m.index.length; i += 3) { const a = area([at(m.index[i]!), at(m.index[i + 1]!), at(m.index[i + 2]!)]); s += a; abs += Math.abs(a); }
  return { s, abs };
}

describe('геометрия фигур', () => {
  it('контуры: размер, площадь и обход против часовой у всех замкнутых видов', () => {
    const size = [200, 100];
    expect(area(contour({ kind: 'rect', size })[0]!.points)).toBeCloseTo(20000, 6);
    expect(area(contour({ kind: 'roundRect', size, radius: 20 })[0]!.points)).toBeCloseTo(20000 - (4 - Math.PI) * 400, 0);
    expect(area(contour({ kind: 'ellipse', size })[0]!.points) / (Math.PI * 5000)).toBeCloseTo(1, 3);
    // правильный многоугольник вписан в окружность размера, первая вершина сверху
    const hex = contour({ kind: 'polygon', size: [200, 200], sides: 6 })[0]!.points;
    expect(hex).toHaveLength(6);
    expect(hex[0]![0]).toBeCloseTo(0); expect(hex[0]![1]).toBeCloseTo(100);
    expect(area(hex)).toBeCloseTo(3 * Math.sqrt(3) / 2 * 10000, 3);
    const star = contour({ kind: 'star', size: [200, 200], sides: 5, inner: 0.4 })[0]!.points;
    expect(star).toHaveLength(10);
    expect(Math.hypot(...star[1]!)).toBeCloseTo(40);
    for (const kind of ['rect', 'roundRect', 'ellipse', 'polygon', 'star']) expect(area(contour({ kind, size })[0]!.points), kind).toBeGreaterThan(0);
  });

  it('скругление не больше половины стороны, нулевой размер — пустая фигура', () => {
    const full = contour({ kind: 'roundRect', size: [200, 100], radius: 500 })[0]!.points;
    expect(box(full).map((x) => Math.round(x))).toEqual([-100, -50, 100, 50]);
    expect(area(full)).toBeCloseTo(100 * 100 + Math.PI * 2500, -1);
    for (const kind of SHAPE_KINDS) expect(buildShape(shapeStyle('shape', { kind, size: [0, 0], stroke: true, strokeWidth: 4 })).mesh.index.length, kind).toBe(0);
  });

  it('кривые: точнее допуск — точнее контур; произвольный путь Безье разворачивается тем же кодом', () => {
    const err = (tol: number) => Math.max(...flattenPath(shapePaths(shapeStyle('shape', { kind: 'ellipse', size: [1000, 1000] }))[0]!, tol).points.map((p, i, a) => { const q = a[(i + 1) % a.length]!; return 500 - Math.hypot((p[0] + q[0]) / 2, (p[1] + q[1]) / 2); }));
    expect(err(0.1)).toBeLessThan(0.3);
    expect(err(1)).toBeGreaterThan(err(0.1));
    const pen: ShapePath = { closed: false, nodes: [{ p: [0, 0], out: [0, 50] }, { p: [100, 0], in: [0, 50] }] };
    const line = flattenPath(pen, 0.05);
    expect(line.closed).toBe(false);
    expect(Math.max(...line.points.map((p) => p[1]))).toBeCloseTo(37.5, 1);
    const o = outlineStroke(line, 10, 'round', 'round').points;
    expect(area(o)).toBeGreaterThan(0);
    expect(Math.max(...o.map((p) => p[1]))).toBeCloseTo(42.5, 1);
  });

  it('линия: концы ровные, с выступом и круглые', () => {
    const outline = (cap: string) => outlineStroke({ closed: false, points: [[-50, 0], [50, 0]] }, 20, cap as 'butt', 'miter').points;
    expect(box(outline('butt'))).toEqual([-50, -10, 50, 10]);
    expect(box(outline('square'))).toEqual([-60, -10, 60, 10]);
    expect(area(outline('round'))).toBeCloseTo(2000 + Math.PI * 100, -1);
    // линия без обводки не исчезает — берёт цвет заливки
    expect(shapeStyle('shape', { kind: 'line', size: [100, 1], strokeWidth: 6, fillColor: '#FF0000' }).stroke).toMatchObject({ color: '#FF0000', width: 6 });
    expect(buildShape(shapeStyle('shape', { kind: 'line', size: [100, 1], strokeWidth: 6, fill: false })).mesh.index.length).toBe(0);
  });

  it('сетка: внутренность и полоса не перекрываются, обводка нужной толщины при любых углах', () => {
    const rect = contour({ kind: 'rect', size: [100, 60] });
    const m = meshArea(rect, 'miter', -5, 5);
    expect(m.s).toBeCloseTo(110 * 70, 3);
    expect(m.abs).toBeCloseTo(m.s, 3);
    expect(meshArea(rect, 'bevel', -5, 5).s).toBeCloseTo(110 * 70 - 4 * 12.5, 3);
    expect(meshArea(rect, 'round', -5, 5).s).toBeCloseTo(110 * 70 - (4 - Math.PI) * 25, -1);
    const star = contour({ kind: 'star', size: [200, 200], sides: 5, inner: 0.5 });
    for (const join of ['miter', 'round', 'bevel'] as const) { const x = meshArea(star, join, -4, 4); expect(x.abs, join).toBeCloseTo(x.s, 2); }
    // внутрь — не дальше, чем помещается: сетка схлопывается, а не выворачивается
    const thick = buildShapeMesh(rect);
    expect(thick.inset).toBeCloseTo(30, 0);
    const x = meshArea(rect, 'miter', -thick.inset, 5);
    expect(x.abs).toBeCloseTo(x.s, 2);
  });

  it('положение обводки: по контуру, внутри, снаружи', () => {
    const d = (strokeAlign: string) => { const s = buildShape(shapeStyle('shape', { size: [100, 100], stroke: true, strokeWidth: 10, strokeAlign })); return [s.from, s.to]; };
    expect([d('center'), d('inside'), d('outside')]).toEqual([[-5, 5], [-10, 0], [0, 10]]);
    expect(buildShape(shapeStyle('solid', { size: [100, 50], color: '#123456' }))).toMatchObject({ fill: { color: '#123456', opacity: 1 }, stroke: null });
  });
});

describe('слои «Плашка» и «Фигура» в документе', () => {
  const make = () => {
    const st = new Store(createProject({ duration: 4 }));
    const run = (author: 'user' | 'claude', ...commands: unknown[]) => st.dispatch({ author, commands });
    const ok = (...c: unknown[]) => { const r = run('user', ...c); expect(r.ok, r.ok ? '' : r.error.message).toBe(true); };
    ok({ type: 'add_shot', id: 's', name: 'Шот', start: { s: 0 }, end: { s: 4 } },
      { type: 'add_layer', shot: 's', layer: { id: 'bg', type: 'solid', name: 'Фон', params: { color: '#102030', size: [1920, 1080] } } },
      { type: 'add_layer', shot: 's', layer: { id: 'st', type: 'shape', name: 'Звезда', params: { kind: 'star', stroke: true } } });
    return { st, run, ok };
  };

  it('обычные ключи, выражения и эффекты; отмена возвращает документ, файл открывается тем же', async () => {
    const { st, ok } = make();
    const before = JSON.stringify(st.doc);
    ok({ type: 'set_keys', target: 'shots/s/layers/st/params/size', keys: [{ time: { s: 0 }, v: [100, 100], ease: 'linear' }, { time: { s: 2 }, v: [300, 200], ease: 'linear' }] },
      { type: 'set_keys', target: 'shots/s/layers/st/params/fillColor', keys: [{ time: { s: 0 }, v: '#000000', ease: 'linear' }, { time: { s: 2 }, v: '#FFFFFF', ease: 'linear' }] },
      { type: 'set_expr', target: 'shots/s/layers/st/params/strokeWidth', expr: 'value + t' },
      { type: 'add_stack', target: 'shots/s/layers/st', item: { type: 'blur' } });
    const l = frameShot(evaluate(st.doc, 1), 's')!.layers.find((x) => x.id === 'st')!;
    expect(l.params.size).toEqual([200, 150]);
    expect(l.params.strokeWidth).toBeCloseTo(9);
    expect(l.stack.map((i) => i.type)).toEqual(['blur']);
    const style = shapeStyle('shape', l.params);
    expect(style.kind).toBe('star');
    expect(style.fill!.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight фигуры '));
    try {
      await saveProject(dir, st.doc, st.seq);
      expect((await loadProject(dir)).doc).toEqual(st.doc);
    } finally { await rm(dir, { recursive: true, force: true }); }
    expect(st.undo()).toBeTruthy();
    expect(JSON.stringify(st.doc)).toBe(before);
  });

  it('Claude: создаёт фигуру только в отданном шоте; значения вне реестра отклоняются', () => {
    const { st, run } = make();
    expect(st.startTask({ prompt: 'фигуры', marks: ['shots/s'] }).ok).toBe(true);
    expect(run('claude', { type: 'add_layer', shot: 's', layer: { id: 'c', type: 'shape', name: 'Линия', params: { kind: 'line' } } }).ok).toBe(true);
    expect(run('claude', { type: 'set_param', target: 'shots/s/layers/c/params/kind', value: 'cube' }).ok).toBe(false);
    expect(run('claude', { type: 'set_param', target: 'shots/s/layers/c/params/strokeWidth', value: -1 }).ok).toBe(false);
  });

  it('фигуры и их эффекты живут и в локальных композициях — теми же командами', () => {
    const { st, ok, run } = make();
    ok({ type: 'extract_composition', shot: 's', id: 'c1', kind: '2d' });
    ok({ type: 'add_local_layer', comp: 'c1', layer: { id: 'e1', type: 'shape', name: 'Круг', params: { kind: 'ellipse' } } },
      { type: 'add_stack', target: 'compositions/c1/layers/e1', item: { id: 'g1', type: 'glow' } },
      { type: 'set_param', target: 'compositions/c1/layers/e1/stack/g1/params/intensity', value: 2 },
      { type: 'duplicate_local_layer', comp: 'c1', layer: 'e1' });
    const f = frameShot(evaluate(st.doc, 1), 's')!;
    expect(f.layers.filter((l) => l.params.kind === 'ellipse').map((l) => l.stack[0]!.params.intensity)).toEqual([2, 2]);
    expect(run('user', { type: 'add_local_layer', comp: 'c1', layer: { type: 'light', name: 'Свет' } }).ok).toBe(false); // свет — только в 3D
  });

  it('реестр описывает фигуру целиком: подписи есть у каждого варианта', () => {
    const p = getSpec('layer', 'shape')!.params;
    for (const o of p.kind!.options!) expect(p.kind!.optionLabels![o]).toBeTruthy();
  });
});
