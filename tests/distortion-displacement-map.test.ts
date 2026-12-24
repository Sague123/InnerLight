import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { DISTORTION_SPECS } from '../src/core/distortion/params.js';
import { ctxOf, planEffect } from '../src/core/distortion/plan.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { checkValue, getSpec, listSpecs } from '../src/core/registry.js';
import { IMAGE_LAYER_TYPES, SECOND_INPUT_STATUS_TEXT, hasSecondInput, parseEffectPath, reaches, referencedLayerPath, scopeLayersOf, secondInputStatus, secondInputStatusAt, type ScopeLayer } from '../src/core/second-input.js';
import { Store } from '../src/core/store.js';
import { loadProject, saveProject } from '../src/node/project-file.js';

/** Сцена: карта m (текст как слой с картинкой) и слой a с Displacement Map. */
function project() {
  const s = new Store(createProject({ duration: 4 }));
  expect(s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 4 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'Картинка', type: 'text3d' } },
    { type: 'add_layer', shot: 's', layer: { id: 'm', name: 'Карта', type: 'text3d', params: { guide: true } } },
    { type: 'add_layer', shot: 's', layer: { id: 'cam', name: 'Камера', type: 'environment' } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm', type: 'displacementMap', params: { reference: 'm', amount: 30 } } },
  ] as never }).ok).toBe(true);
  return s;
}
const FX = 'shots/s/layers/a/stack/dm';
const layer = (s: Store, id: string) => s.doc.shots[0]!.layers.find((l) => l.id === id)!;

describe('Displacement Map: регистрация и общий контракт второго входа', () => {
  it('эффект зарегистрирован с вторым входом; «Размещение карты» не выносится; ссылка — выбор слоя', () => {
    const spec = getSpec('effect', 'displacementMap')!;
    expect(spec.fx).toMatchObject({ category: 'Искажение', targets: ['layer', 'shot-post'], pipeline: 'distortion-multipass', alpha: 'premultiplied', secondInput: { param: 'reference', role: 'map' } });
    expect(spec.params.reference).toMatchObject({ type: 'text', ref: 'layer', tier: 'main' });
    expect(spec.params.mapFit).toBeUndefined();
    expect(Object.keys(spec.params)).toEqual(Object.keys(DISTORTION_SPECS.displacementMap.params).filter((k) => k !== 'mapFit'));
    expect(listSpecs('effect').filter((x) => x.fx?.secondInput).map((x) => x.type).sort()).toEqual(['differenceMatte', 'displacementMap', 'hlaeOcclusion', 'hlaePair', 'trackMatte']);   // Track / Difference Matte — tests/matte-integration.test.ts
    expect(hasSecondInput('displacementMap')).toBe(true);
    expect(hasSecondInput('blur')).toBe(false);
  });
  it('слои с картинкой получили «Только как источник» (по умолчанию выключено); у камер и света параметра нет', () => {
    for (const t of ['media', 'text3d', 'text2d', 'emitter', 'solid', 'shape', 'comp', 'lightArcs']) expect(getSpec('layer', t)!.params.guide, t).toMatchObject({ type: 'bool', default: false, animatable: false });
    for (const t of ['environment', 'camera']) expect(getSpec('layer', t)?.params.guide, t).toBeUndefined();
    expect([...IMAGE_LAYER_TYPES].sort()).toEqual(['code', 'comp', 'emitter', 'lightArcs', 'media', 'model', 'shape', 'solid', 'text2d', 'text3d']);
  });
  it('значения по умолчанию проходят проверку реестра; проект с эффектом валиден', () => {
    const spec = getSpec('effect', 'displacementMap')!;
    for (const [k, p] of Object.entries(spec.params)) expect(checkValue(p, p.default), k).toBeNull();
    const s = project();
    expect(layer(s, 'a').stack[0]!.params.reference!.value).toBe('m');
    expect(layer(s, 'm').params.guide!.value).toBe(true);
  });
});

describe('второй вход: ссылка на слой — пусто, нет слоя, сам, цикл, выключен, не картинка', () => {
  const L = (id: string, ...refs: string[]): ScopeLayer => ({ id, stack: refs.map((ref) => ({ type: 'displacementMap', ref })) });
  it('статусы по порядку правил', () => {
    const layers = [L('a', 'm'), L('m'), { ...L('off'), enabled: false }, { ...L('cam'), visual: false }];
    expect(secondInputStatus(layers, 'a', 'm')).toBe('ok');
    expect(secondInputStatus(layers, 'a', '')).toBe('empty');
    expect(secondInputStatus(layers, 'a', 'нет-такого')).toBe('missing');
    expect(secondInputStatus(layers, 'a', 'a')).toBe('self');
    expect(secondInputStatus(layers, 'a', 'off')).toBe('inactive');
    expect(secondInputStatus(layers, 'a', 'cam')).toBe('inactive');
    expect(secondInputStatus(layers, 'a', 'm', new Set(['a']))).toBe('inactive');      // нет в кадре в этот момент (вне интервала слоя)
    expect(secondInputStatus(layers, null, 'm')).toBe('ok');                           // пост шота: владельца-слоя нет
    for (const st of ['empty', 'missing', 'inactive', 'self', 'cycle'] as const) expect(SECOND_INPUT_STATUS_TEXT[st].length).toBeGreaterThan(10);
  });
  it('цикл: a → m → a, длинные цепочки a → b → c → a; выключенный эффект или тип без второго входа цикла не создают', () => {
    expect(secondInputStatus([L('a', 'm'), L('m', 'a')], 'a', 'm')).toBe('cycle');
    expect(secondInputStatus([L('a', 'm'), L('m', 'a')], 'm', 'a')).toBe('cycle');
    const ring = [L('a', 'b'), L('b', 'c'), L('c', 'a')];
    expect(secondInputStatus(ring, 'a', 'b')).toBe('cycle');
    expect(reaches(ring, 'b', 'a')).toBe(true);
    expect(secondInputStatus([L('a', 'm'), L('m', 'z'), L('z')], 'a', 'm')).toBe('ok');
    const offEdge: ScopeLayer[] = [L('a', 'm'), { id: 'm', stack: [{ type: 'displacementMap', ref: 'a', enabled: false }] }];
    expect(secondInputStatus(offEdge, 'a', 'm')).toBe('ok');
    expect(secondInputStatus([L('a', 'm'), { id: 'm', stack: [{ type: 'blur', ref: 'a' }] }], 'a', 'm')).toBe('ok');
  });
  it('по документу: эффект, слой-карта, пост, путь эффекта', () => {
    const s = project();
    expect(parseEffectPath(FX)).toEqual({ scope: 'shots/s', owner: 'a', effect: 'dm' });
    expect(parseEffectPath('shots/s/post/p1/params/x')).toEqual({ scope: 'shots/s', owner: null, effect: 'p1' });
    expect(parseEffectPath('shots/s/layers/a/params/x')).toBeNull();
    expect(secondInputStatusAt(s.doc, FX)).toBe('ok');
    expect(scopeLayersOf(s.doc, 'shots/s').map((l) => l.id)).toEqual(['a', 'm', 'cam']);
    expect(secondInputStatusAt(s.doc, 'shots/s/layers/a/stack/нет')).toBeNull();
  });
});

describe('Displacement Map в документе: Undo, удаление источника, цикл, сохранение, права MCP', () => {
  it('удаление слоя-карты делает эффект тождественным (статус missing); Undo возвращает карту', () => {
    const s = project();
    expect(secondInputStatusAt(s.doc, FX)).toBe('ok');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'remove_layer', shot: 's', layer: 'm' }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, FX)).toBe('missing');
    expect(layer(s, 'a').stack[0]!.params.reference!.value).toBe('m');                    // ссылка остаётся (человек увидит «слоя нет»)
    s.undo();
    expect(secondInputStatusAt(s.doc, FX)).toBe('ok');
  });
  it('выключенный слой-карта: inactive; включение возвращает ok. Вне кадра слой не попадает в Frame', () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_layer', shot: 's', layer: 'm', enabled: false }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, FX)).toBe('inactive');
    expect(frameShot(evaluate(s.doc, 1), 's')!.layers.map((l) => l.id)).toEqual(['a', 'cam']);
  });
  it('замыкание в цикл правкой ссылки: оба эффекта тождественны, Undo снимает цикл', () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_stack', target: 'shots/s/layers/m', item: { id: 'dm2', type: 'displacementMap', params: { reference: 'a' } } }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, FX)).toBe('cycle');
    expect(secondInputStatusAt(s.doc, 'shots/s/layers/m/stack/dm2')).toBe('cycle');
    s.undo();
    expect(secondInputStatusAt(s.doc, FX)).toBe('ok');
  });
  it('Frame несёт ссылку строкой (эффект читает её из params), анимации у ссылки нет', () => {
    const s = project();
    const fx = frameShot(evaluate(s.doc, 1), 's')!.layers.find((l) => l.id === 'a')!.stack[0]!;
    expect(fx.type).toBe('displacementMap');
    expect(fx.params.reference).toBe('m');
    expect(getSpec('effect', 'displacementMap')!.params.reference!.animatable).toBe(false);
  });
  it('смена ссылки — одна запись Undo; пустая ссылка допустима', () => {
    const s = project();
    const seq = s.seq;
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${FX}/params/reference`, value: 'cam' }] as never }).ok).toBe(true);
    expect(s.seq).toBe(seq + 1);
    expect(secondInputStatusAt(s.doc, FX)).toBe('inactive');
    s.undo();
    expect(secondInputStatusAt(s.doc, FX)).toBe('ok');
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${FX}/params/reference`, value: '' }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s.doc, FX)).toBe('empty');
  });
  it('MCP: Claude с пометкой только эффекта не может взять карту с чужого слоя; с пометкой слоя-карты — может; пустая и висячая ссылки не требуют доступа', () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${FX}/params/reference`, value: '' }] as never }).ok).toBe(true);
    expect(s.startTask({ prompt: 'карта', marks: [FX] }).ok).toBe(true);
    const set = (v: string) => s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: `${FX}/params/reference`, value: v }] as never });
    const denied = set('m');
    expect(denied.ok).toBe(false);
    expect(JSON.stringify(denied)).toContain('слою-карте');
    expect(secondInputStatusAt(s.doc, FX)).toBe('empty');
    expect(set('нет-такого').ok).toBe(true);                                              // слоя нет — читать нечего
    const s2 = project();
    expect(s2.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${FX}/params/reference`, value: '' }] as never }).ok).toBe(true);
    expect(s2.startTask({ prompt: 'карта', marks: [FX, 'shots/s/layers/m'] }).ok).toBe(true);
    expect(s2.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: `${FX}/params/reference`, value: 'm' }] as never }).ok).toBe(true);
    expect(secondInputStatusAt(s2.doc, FX)).toBe('ok');
  });
  it('MCP: add_stack с картой требует доступа к слою-карте так же', () => {
    const s = project();
    expect(s.startTask({ prompt: 'карта', marks: ['shots/s/layers/cam'] }).ok).toBe(true);
    const add = (target: string) => s.dispatch({ author: 'claude', commands: [{ type: 'add_stack', target, item: { type: 'displacementMap', params: { reference: 'm' } } }] as never });
    expect(add('shots/s/layers/cam').ok).toBe(false);
    expect(referencedLayerPath('shots/s/layers/cam/stack/x', 'm')).toBe('shots/s/layers/m');
    expect(referencedLayerPath('shots/s/post/p', 'm')).toBe('shots/s/layers/m');
    expect(referencedLayerPath('shots/s/layers/a/params/opacity', 'm')).toBeNull();
    expect(referencedLayerPath(FX, '')).toBeNull();
  });
  it('проект с картой сохраняется и открывается без потерь; ссылка и «Только как источник» на месте', async () => {
    const s = project();
    const dir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-dmap-')), 'проект');
    await saveProject(dir, s.doc, s.seq);
    try {
      const loaded = await loadProject(dir);
      expect(secondInputStatusAt(loaded.doc, FX)).toBe('ok');
      expect(loaded.doc.shots[0]!.layers.find((l) => l.id === 'm')!.params.guide!.value).toBe(true);
      expect(JSON.stringify(loaded.doc.shots)).toBe(JSON.stringify(s.doc.shots));
    } finally { await fs.rm(path.dirname(dir), { recursive: true, force: true }); }
  });
});

describe('план Displacement Map: второй вход и фиксированный порядок чтения', () => {
  const C = ctxOf(640, 360, 'final', 30);
  it('проход читает tex и map; map — внешний вход, размер карты равен кадру; тождественно при нулевой силе и без каналов', () => {
    const plan = planEffect('displacementMap', { amount: 40 }, C, { mapSize: [640, 360] });
    expect(plan.identity).toBe(false);
    expect(plan.passes).toHaveLength(1);
    expect(plan.passes[0]!.inputs).toEqual({ tex: 'src', map: 'map' });
    expect(plan.passes[0]!.uniforms.uMapRes).toEqual([640, 360]);
    expect(planEffect('displacementMap', { amount: 0 }, C, { mapSize: [640, 360] }).identity).toBe(true);
    expect(planEffect('displacementMap', { amount: 40, channelX: 'none', channelY: 'none' }, C, { mapSize: [640, 360] }).identity).toBe(true);
  });
  it('план детерминирован: два вызова дают одинаковые проходы и uniform-ы; масштаб px@1080 по высоте цели', () => {
    const a = planEffect('displacementMap', { amount: 40, balance: 0.3 }, C, { mapSize: [640, 360] }), b = planEffect('displacementMap', { amount: 40, balance: 0.3 }, C, { mapSize: [640, 360] });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const big = planEffect('displacementMap', { amount: 40 }, ctxOf(1920, 1080, 'final', 30), { mapSize: [1920, 1080] });
    const small = planEffect('displacementMap', { amount: 40 }, C, { mapSize: [640, 360] });
    const amp = (p: typeof big) => (p.passes[0]!.uniforms.uAmp as number[])[0]!;
    expect(amp(big) / amp(small)).toBeCloseTo(3, 6);
  });
});
