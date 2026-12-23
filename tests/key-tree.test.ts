import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { getSpec } from '../src/core/registry.js';
import type { LayerT } from '../src/core/schema.js';
import { Store } from '../src/core/store.js';
import { fxColor, pathColor, TIME_COLOR } from '../src/app/renderer/fx-colors.js';
import { clipParams, clipTree, layerParams, layerTree, ROW_H, type TreeRow } from '../src/app/renderer/key-tree.js';

const L = 'shots/a/layers/l';
function doc(extra: unknown[] = []) {
  const s = new Store(createProject({ duration: 12 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'Клип', start: { s: 0 }, end: { s: 6 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'l', type: 'shape', name: 'Плашка' } },
    { type: 'add_stack', target: L, item: { id: 'g', type: 'deepGlow' } },
    { type: 'add_stack', target: L, item: { id: 'k', type: 'shake' } },
    ...extra,
  ] as never });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  return s.doc;
}
const key = (target: string, v: unknown, s = 1) => ({ type: 'set_keys', target, keys: [{ time: { s }, v, ease: 'linear' }] });
const shape = (rows: TreeRow[]) => rows.map((r) => `${'  '.repeat(r.depth)}${r.kind}:${r.label}`);
const opts = (closed: string[] = [], all = false, keep: string[] = []) => ({ all, closed: new Set(closed), keep: new Set(keep) });
const animated = [key(`${L}/params/position`, [0, 0, 0]), key('shots/a/params/speed', 100), key(`${L}/stack/g/params/intensity`, 1), key(`${L}/stack/g/params/radius`, 20), key(`${L}/stack/k/params/amount`, 5)];

describe('дерево параметров таймлайна', () => {
  it('клип с одним слоем: Основные → Время → Эффекты → эффект → параметры; только анимированные', () => {
    expect(shape(clipTree(doc(animated).shots[0]!, 1, opts()))).toEqual([
      '  group:Основные', '    param:Позиция', '  group:Время', '    param:Скорость', '  group:Эффекты',
      '    effect:Deep Glow', '      param:Интенсивность', '      param:Радиус', '    effect:Shake', '      param:Амплитуда',
    ]);
  });
  it('каждая группа и каждый эффект сворачиваются сами; у свёрнутой строки остаётся сводка ключей', () => {
    const shot = doc(animated).shots[0]!;
    const rows = clipTree(shot, 1, opts([`${L}/stack/g`, 'shots/a#main']));
    expect(shape(rows)).toEqual(['  group:Основные', '  group:Время', '    param:Скорость', '  group:Эффекты', '    effect:Deep Glow', '    effect:Shake', '      param:Амплитуда']);
    const glow = rows.find((r) => r.kind === 'effect' && r.label === 'Deep Glow');
    expect(glow?.kind === 'effect' && glow.sum.map((s) => s.color)).toEqual([fxColor('deepGlow'), fxColor('deepGlow')]);
  });
  it('«Все» показывает и параметры без ключей, «Ключи» — нет; открытый в графике виден всегда', () => {
    const shot = doc().shots[0]!, thr = `${L}/stack/g/params/threshold`;
    expect(shape(clipTree(shot, 1, opts()))).toEqual(['  hint:Нет анимации']);
    expect(clipTree(shot, 1, opts([], true)).some((r) => r.id === thr)).toBe(true);
    expect(clipTree(shot, 1, opts([], false, [thr])).map((r) => r.label)).toEqual(['Эффекты', 'Deep Glow', 'Порог']);
  });
  it('цвет параметра — цвет его эффекта; время — своё; высота строк одна', () => {
    const rows = clipTree(doc(animated).shots[0]!, 1, opts());
    const at = (id: string) => rows.find((r) => r.id === id)!.color;
    expect(at(`${L}/stack/g/params/intensity`)).toBe(at(`${L}/stack/g`));
    expect(at(`${L}/stack/k/params/amount`)).toBe(fxColor('shake'));
    expect(at('shots/a/params/speed')).toBe(TIME_COLOR);
    expect(new Set(rows.map((r) => r.h))).toEqual(new Set([ROW_H]));
  });
  it('из скорости и Time Remap видна только действующая', () => {
    const d = doc([{ type: 'set_time_mode', target: 'shots/a', mode: 'remap' }]);
    const names = clipParams(d.shots[0]!).map((p) => p.path);
    expect(names).toContain('shots/a/params/remap');
    expect(names).not.toContain('shots/a/params/speed');
  });
  it('несколько слоёв — у каждого своя строка; два одинаковых эффекта различимы', () => {
    const d = doc([...animated, { type: 'add_layer', shot: 'a', layer: { id: 'm', type: 'shape', name: 'Второй' } }, key('shots/a/layers/m/params/position', [1, 0, 0]),
      { type: 'add_stack', target: L, item: { id: 'g2', type: 'deepGlow' } }, key(`${L}/stack/g2/params/intensity`, 2)]);
    const rows = clipTree(d.shots[0]!, 1, opts());
    expect(rows.filter((r) => r.kind === 'layer').map((r) => r.label)).toEqual(['Плашка', 'Второй']);
    expect(rows.filter((r) => r.kind === 'effect').map((r) => r.label)).toEqual(['Deep Glow', 'Shake', 'Deep Glow 2']);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });
  it('слой в «Сцене» и в композиции: те же группы, id — от своего пути', () => {
    const l = doc(animated).shots[0]!.layers[0]!;
    const rows = layerTree('compositions/c/layers/l', l, 1, opts());
    expect(rows.map((r) => r.id)).toContain('compositions/c/layers/l/stack/g/params/intensity');
    expect(shape(rows)[0]).toBe('  group:Основные');
  });
  it('аниматоры текста — по общему правилу стека: у 2D-текста свои, у 3D-текста Reveal; чужой аниматор строкой не становится', () => {
    const T2 = 'shots/a/layers/t2', T3 = 'shots/a/layers/t3';
    const d = doc([
      { type: 'add_layer', shot: 'a', layer: { id: 't2', type: 'text2d', name: '2D' } }, { type: 'add_layer', shot: 'a', layer: { id: 't3', type: 'text3d', name: '3D' } },
      { type: 'add_stack', target: T2, item: { id: 'r', type: 'textRange' } }, { type: 'add_stack', target: T2, item: { id: 'e', type: 'deepGlow' } }, { type: 'add_stack', target: T3, item: { id: 'v', type: 'reveal' } },
    ]);
    const [t2, t3] = ['t2', 't3'].map((id) => d.shots[0]!.layers.find((l) => l.id === id)!) as [LayerT, LayerT];
    const all = (base: string, l: LayerT) => layerTree(base, l, 0, opts([], true)).filter((r) => r.kind === 'group' || r.kind === 'effect').map((r) => r.label);
    expect(all(T2, t2)).toEqual(['Основные', 'Аниматоры', getSpec('animator', 'textRange')!.label, 'Эффекты', 'Deep Glow']);
    expect(all(T3, t3)).toEqual(['Основные', 'Аниматоры', 'Появление']);
    // документ такого не пропустит; дерево, инспектор и расчёт кадра обязаны отвечать одинаково
    const alien = { ...t2, stack: [...t2.stack, t3.stack[0]!] };
    expect(all(T2, alien)).toEqual(all(T2, t2));
    expect(layerParams(T2, alien).some((p) => p.path.includes('/stack/v/'))).toBe(false);
    for (const p of [...layerParams(T2, t2), ...layerParams(T3, t3)]) expect(pathColor(d, p.path), p.path).toBe(p.color);
  });
});
