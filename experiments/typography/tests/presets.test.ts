import { describe, expect, it } from 'vitest';
import { TEXT_PRESETS, listTextPresets, textPresetCommands, unknownPresetParams } from '../src/text/presets.js';
import { BUNDLED, bundledBook } from '../src/node/bundled-fonts.js';
import { geometryHash, frameBox } from '../src/text/geometry.js';
import { Store } from '../../../src/core/store.js';
import { Project } from '../../../src/core/schema.js';
import { evalContext, evaluate } from '../../../src/core/evaluate.js';
import { evalText } from '../src/text/drive.js';
import { book, frame, must, project, run, T } from './kit.js';

const withMarks = () => { const s = project(); run(s, [3, 4, 5, 6].map((t, i) => ({ type: 'add_marker', marker: { id: `m${i + 1}`, time: { s: t } } }))); return s; };
const MARKS = ['m1', 'm2', 'm3', 'm4'];
const LAYER = { scene: 'shots/s1', layer: 't1' };
const apply = (s: Store, id: string, o: object = {}, author: 'user' | 'claude' = 'user') => { const r = textPresetCommands(s.doc, id, { ...LAYER, markers: MARKS, ...o })!; must(s.dispatch({ author, reason: id, commands: r.commands })); return r; };

describe('набор', () => {
  it('8–12 пресетов, свои id, нужные теги, все параметры есть в реестре', () => {
    expect(TEXT_PRESETS.length).toBeGreaterThanOrEqual(8); expect(TEXT_PRESETS.length).toBeLessThanOrEqual(12);
    expect(new Set(TEXT_PRESETS.map((p) => p.id)).size).toBe(TEXT_PRESETS.length);
    expect(listTextPresets().filter((p) => p.tags.includes('cs2')).length).toBeGreaterThanOrEqual(5);
    expect(unknownPresetParams()).toEqual([]);
  });
  it('шрифты пресетов — только встроенные открытые', async () => {
    const own = (await bundledBook()).families;
    for (const p of TEXT_PRESETS) expect(own, p.id).toContain(p.style.font);
    expect(own.length).toBe(BUNDLED.length);
  });
});

describe.each(TEXT_PRESETS.map((p) => p.id))('%s', (id) => {
  it('новый слой: одна команда — одно изменение — один Undo, документ возвращается точно', () => {
    const s = withMarks(), before = structuredClone(s.doc), n = s.history.length;
    const r = apply(s, id, { layer: undefined, exit: true });
    expect(s.history.length).toBe(n + 1);
    const after = structuredClone(s.doc);
    expect(s.doc.shots[0]!.layers.some((l) => l.id === r.layer && l.type === 'text2d')).toBe(true);
    must(s.undo()); expect(s.doc).toEqual(before);
    must(s.redo()); expect(s.doc).toEqual(after);
  });
  it('на готовом слое: текст и вид человека целы, движение есть, надпись помещается в кадр', () => {
    const s = withMarks();
    apply(s, id);
    const l = s.doc.shots[0]!.layers.find((x) => x.id === 't1')!;
    if (id !== 'text-word-flash-v1') expect(l.params.text!.value).toBe('ОДИН ДВА');
    expect(l.params.font!.value).toBe('Russo One');
    const hashes = new Set<string>();
    for (let t = 2; t < 8; t += 1 / 30) hashes.add(geometryHash(frame(s.doc, t)));
    expect(hashes.size).toBeGreaterThan(10);
  });
  it('вид пресета с его образцом стоит внутри кадра 1920×1080', () => {
    const s = withMarks(), p = TEXT_PRESETS.find((x) => x.id === id)!;
    apply(s, id, { restyle: true, text: p.sample });
    // после последней метки и её отголосков движение закончено
    const b = frameBox(frame(s.doc, 7.9), 1920, 1080)!;
    expect(b[0]).toBeGreaterThanOrEqual(0); expect(b[1]).toBeGreaterThanOrEqual(0); expect(b[2]).toBeLessThanOrEqual(1920); expect(b[3]).toBeLessThanOrEqual(1080);
    expect(frame(s.doc, 7.9).missing).toEqual([]);
  });
  it('повторно и поверх другого пресета: следов прежнего не остаётся', () => {
    const s = withMarks(), one = withMarks();
    apply(one, id, { restyle: true });
    apply(s, 'text-kick-wave-v1', { restyle: true }); apply(s, id, { restyle: true });
    const l = (x: Store) => x.doc.shots[0]!.layers.find((y) => y.id === 't1')!;
    expect(l(s).stack.map((i) => i.type)).toEqual(l(one).stack.map((i) => i.type));
    const live = (x: Store) => Object.fromEntries(Object.entries(l(x).params).filter(([, p]) => p.keys.length || p.behaviors.length).map(([k, p]) => [k, [p.keys.length, p.behaviors.length]]));
    expect(live(s)).toEqual(live(one));
  });
});

describe('метки', () => {
  it.each(TEXT_PRESETS.filter((p) => p.timing === 'markers').map((p) => p.id))('%s: сдвиг метки меняет движение', (id) => {
    const s = withMarks();
    apply(s, id);
    const scan = () => { const out: string[] = []; for (let t = 2; t < 8; t += 0.05) out.push(geometryHash(frame(s.doc, t))); return out; };
    const a = scan();
    run(s, [{ type: 'set_marker', marker: 'm1', time: { s: 3.4 } }]);
    const b = scan(), first = a.findIndex((h, i) => h !== b[i]);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(2 + first * 0.05).toBeGreaterThan(1.99);
  });
  it('«Удар словом»: слово приземляется на метку с точностью до кадра', () => {
    const s = withMarks();
    apply(s, 'text-word-slam-v1');
    const scale = (t: number) => { const g = frame(s.doc, t).glyphs.find((x) => x.word === 0); return g ? Math.hypot(g.m[0], g.m[1]) / 100 : 0; };
    expect(scale(3 - 1 / 60)).toBeGreaterThan(1.1);
    expect(scale(3.9)).toBeCloseTo(1, 2);
  });
  it('неизвестная метка не попадает в документ; нет пресета, сцены или не тот слой — null', () => {
    const s = withMarks();
    run(s, [{ type: 'add_layer', shot: 's1', layer: { id: 'old', type: 'text3d', name: '3D' } }]);
    expect(JSON.stringify(textPresetCommands(s.doc, 'text-word-slam-v1', { ...LAYER, markers: ['нет'] }))).not.toContain('нет');
    expect(textPresetCommands(s.doc, 'нет', LAYER)).toBeNull();
    expect(textPresetCommands(s.doc, 'text-word-slam-v1', { scene: 'shots/нет' })).toBeNull();
    expect(textPresetCommands(s.doc, 'text-word-slam-v1', { scene: 'shots/s1', layer: 'old' })).toBeNull();
  });
});

describe('человек и Claude', () => {
  it('чужие ключи, поведения и эффекты пресет не трогает', () => {
    const s = withMarks();
    run(s, [
      { type: 'set_key', target: `${T}/params/opacity`, key: { id: 'mine', time: { s: 3 }, v: 0.5 } },
      { type: 'add_behavior', target: `${T}/params/scale`, behavior: { id: 'mineB', type: 'trigger', params: { source: 'beat', amount: 0.1 } } },
      { type: 'add_stack', target: T, item: { id: 'mineFx', type: 'deepGlow' } },
    ]);
    apply(s, 'text-word-flash-v1'); apply(s, 'text-mask-rise-v1');
    const l = s.doc.shots[0]!.layers.find((x) => x.id === 't1')!;
    expect(l.params.opacity!.keys.map((k) => k.id)).toEqual(['mine']);
    expect(l.params.scale!.behaviors.map((b) => b.id)).toEqual(['mineB']);
    expect(l.stack.some((i) => i.id === 'mineFx')).toBe(true);
  });
  it('Claude: без задачи нельзя, вне пометки нельзя, по пометке — одна правка, человек отменяет её целиком', () => {
    const s = withMarks(), r = textPresetCommands(s.doc, 'text-word-slam-v1', { ...LAYER, markers: MARKS })!;
    const go = () => s.dispatch({ author: 'claude', commands: r.commands }), code = (x: ReturnType<typeof go>) => (x.ok ? 'ok' : x.error.code);
    expect(code(go())).toBe('no_task');
    s.startTask({ prompt: 'другое', marks: [`${T}/params/fillColor`] });
    expect(code(go())).toBe('not_granted');
    must(s.endTask() as never);
    const before = structuredClone(s.doc);
    s.startTask({ prompt: 'оживи текст', marks: [T] });
    expect(code(go())).toBe('ok');
    must(s.undo());
    expect(s.doc.shots).toEqual(before.shots);
  });
  it('схема не пускает мусор: чужой параметр, вариант вне списка, неизвестный аниматор', () => {
    const s = project(), bad = (c: object) => s.dispatch({ author: 'user', commands: [c] }).ok;
    expect(bad({ type: 'add_stack', target: T, item: { type: 'textStagger', params: { нет: 1 } } })).toBe(false);
    expect(bad({ type: 'add_stack', target: T, item: { type: 'textStagger', params: { unit: 'абзац' } } })).toBe(false);
    expect(bad({ type: 'add_stack', target: T, item: { type: 'textНет' } })).toBe(false);
    expect(bad({ type: 'set_param', target: `${T}/params/size`, value: 'крупно' })).toBe(false);
  });
});

describe('внутри композиции', () => {
  // add_local_layer пока не знает text2d (список в ядре), поэтому слой кладётся в копию документа, минуя команды, и проходит проверку схемы
  const nested = (id: string) => {
    const s = withMarks();
    run(s, [{ type: 'add_composition', id: 'c1', name: 'Титр', kind: '2d', duration: 6 }, { type: 'add_layer', shot: 's1', layer: { id: 'in', type: 'comp', name: 'Титр', source: 'comp:c1' } }]);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_local_layer', comp: 'c1', layer: { type: 'text2d', name: 'Т' } }] }).ok).toBe(false);
    apply(s, id);
    const d = structuredClone(s.doc), shot = d.shots[0]!, i = shot.layers.findIndex((l) => l.id === 't1');
    d.compositions[0]!.layers.push(...shot.layers.splice(i, 1));
    return { doc: Project.parse(d), flat: s.doc };
  };
  it('пресет на событиях попадает на ту же метку, что и в шоте', () => {
    const { doc, flat } = nested('text-word-slam-v1'), ctx = evalContext(doc);
    for (let t = 2.02; t < 8; t += 0.07) {
      const scene = evaluate(doc, t, ctx).tracks.flatMap((x) => x.shots)[0]!.layers.find((l) => l.id === 'in')!.scene!, l = scene.layers.find((x) => x.id === 't1')!;
      const a = evalText(ctx, scene, l, t, book), b = frame(flat, t), size = (f: typeof a) => f.glyphs.map((g) => [g.word, +g.opacity.toFixed(3), +g.blur.toFixed(2)]);
      expect(size(a), `t = ${t}`).toEqual(size(b));
    }
  });
});
