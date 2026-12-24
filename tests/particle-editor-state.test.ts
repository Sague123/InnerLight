/** Particle Editor: логика панели без DOM — что открыто, выбор, часы превью, линейка, панель в докинге. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { SPARKS_AND_DUST, systemPresetCommand } from '../src/core/particle-system.js';
import { Store } from '../src/core/store.js';
import { clampRange, editorTarget, emitterBar, fromX, isParticleLayer, loopTime, normalizePick, rulerTicks, shotSpan, snapFrame, stageRows, toX } from '../src/app/renderer/particles/editor-state.js';
import { defaultWorkspaces, normalizeWorkspaces, panelDef, stepsFor, workspaceForMode } from '../src/app/renderer/panels.js';
import { PARTICLE_PANEL_KINDS, PARTICLES_WS } from '../src/app/renderer/particles/workspace.js';

function store() {
  const s = new Store(createProject({ duration: 8, fps: 30 }));
  const cmd = systemPresetCommand('a', SPARKS_AND_DUST, { id: 'sys' });
  cmd.emitters[0]!.id = 'sparks'; cmd.emitters[1]!.id = 'dust';
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 2 }, end: { s: 6 }, camera: false },
    cmd,
    { type: 'add_layer', shot: 'a', layer: { id: 'solo', type: 'emitter', name: 'Одиночный' } },
    { type: 'add_layer', shot: 'a', layer: { id: 'txt', type: 'text3d', name: 'Текст' } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  return s;
}

describe('Particle Editor: что открыто', () => {
  it('идёт за выделенной системой или эмиттером, иначе — открытая последней', () => {
    const { doc } = store();
    expect(editorTarget(doc, { shot: 'a', id: 'sparks' }, null)!.system!.id).toBe('sys');
    expect(editorTarget(doc, { shot: 'a', id: 'sys' }, null)!.emitters.map((e) => e.id)).toEqual(['sparks', 'dust']);
    const solo = editorTarget(doc, { shot: 'a', id: 'solo' }, null)!;
    expect(solo.system).toBeNull();
    expect(solo.emitters.map((e) => e.id)).toEqual(['solo']);
    expect(editorTarget(doc, { shot: 'a', id: 'txt' }, { shot: 'a', layer: 'sys' })!.system!.id).toBe('sys');
    expect(editorTarget(doc, { shot: 'a', id: 'txt' }, null)).toBeNull();
    expect(isParticleLayer('particleSystem') && isParticleLayer('emitter') && !isParticleLayer('text3d')).toBe(true);
  });

  it('выбор переживает правки: пропавший модуль → его эмиттер, пропавший эмиттер → первый', () => {
    const s = store();
    const v = editorTarget(s.doc, { shot: 'a', id: 'sys' }, null)!;
    expect(normalizePick(v, null)).toEqual({ kind: 'emitter', emitter: 'sparks' });
    const mod = v.emitters[1]!.stack[0]!.id;
    expect(normalizePick(v, { kind: 'module', emitter: 'dust', module: mod })).toEqual({ kind: 'module', emitter: 'dust', module: mod });
    expect(normalizePick(v, { kind: 'module', emitter: 'dust', module: 'нет' })).toEqual({ kind: 'emitter', emitter: 'dust' });
    expect(normalizePick(v, { kind: 'emitter', emitter: 'нет' })).toEqual({ kind: 'emitter', emitter: 'sparks' });
    const solo = editorTarget(s.doc, { shot: 'a', id: 'solo' }, null)!;
    expect(normalizePick(solo, { kind: 'system' })).toEqual({ kind: 'emitter', emitter: 'solo' });
  });

  it('модули показываются по стадиям Spawn → Initialize → Update → Render', () => {
    const v = editorTarget(store().doc, { shot: 'a', id: 'sys' }, null)!;
    const rows = stageRows(v.emitters[0]!);
    expect(rows.map((r) => r.stage)).toEqual(['spawn', 'init', 'update', 'render']);
    expect(rows.map((r) => r.items.map((i) => i.type))).toEqual([['spawnBurst'], ['shape', 'init'], ['gravity', 'overLife'], ['render']]);
    expect(rows[2]!.items.map((i) => [i.index, i.of])).toEqual([[0, 2], [1, 2]]);
  });
});

describe('Particle Editor: время превью и линейка', () => {
  it('отрезок — внутри шота и не короче двух кадров; пустой — весь шот', () => {
    const shot = { a: 2, b: 6 };
    expect(clampRange(null, shot, 30)).toEqual(shot);
    expect(clampRange({ a: 0, b: 9 }, shot, 30)).toEqual(shot);
    const r = clampRange({ a: 4, b: 4 }, shot, 30);
    expect(r.a).toBe(4); expect(r.b).toBeCloseTo(4 + 2 / 30, 9);
  });

  it('игра превью — по кругу в отрезке, с места паузы', () => {
    const r = { a: 2, b: 3 };
    expect(loopTime(r, 2.5, 0)).toBeCloseTo(2.5, 9);
    expect(loopTime(r, 2.5, 0.75)).toBeCloseTo(2.25, 9);
    expect(loopTime(r, 9, 0.25)).toBeCloseTo(2.25, 9); // вне отрезка — с начала
    expect(snapFrame(2.2499, 30)).toBeCloseTo(2.2333, 3);
  });

  it('полоса эмиттера: начало, длительность, цикл; доля ↔ время', () => {
    const s = store();
    s.dispatch({ author: 'user', commands: [
      { type: 'set_param', target: 'shots/a/layers/dust/params/start', value: 1 },
      { type: 'set_param', target: 'shots/a/layers/dust/params/duration', value: 1.5 },
    ] });
    const span = shotSpan(s.doc, 'a')!;
    const v = editorTarget(s.doc, { shot: 'a', id: 'sys' }, null)!;
    expect(emitterBar(v.emitters[0]!, span)).toEqual({ a: 2, b: 6, loop: true, cycle: 1.2 });
    expect(emitterBar(v.emitters[1]!, span)).toEqual({ a: 3, b: 4.5, loop: false, cycle: 1.5 });
    expect(toX(4, span)).toBe(0.5);
    expect(fromX(0.25, span)).toBe(3);
    expect(fromX(2, span)).toBe(6);
  });

  it('пространство «Частицы»: четыре панели, своя раскладка, «Сцена» и «Монтаж» по режиму в него не уводят', () => {
    expect(PARTICLE_PANEL_KINDS.map((k) => panelDef(k).title)).toEqual(['Эмиттеры и модули', 'Вьюпорт частиц', 'Параметры модуля', 'Таймлайн эмиттеров']);
    const ws = defaultWorkspaces();
    expect(ws.items.map((w) => w.name)).toEqual(['Монтаж', 'Сцена', 'AI Агент', 'Частицы']);
    const particles = ws.items.find((w) => w.name === PARTICLES_WS)!;
    // слева дерево и модули, по центру вьюпорт, справа параметры, снизу таймлайн; ни слоёв, ни инспектора, ни основного вьюпорта
    const steps = stepsFor(particles);
    expect(steps.map((s) => [s.kind, s.ref ?? null, s.dir ?? null])).toEqual([
      ['particleView', null, null], ['particleTree', 'particleView', 'left'], ['particleParams', 'particleView', 'right'], ['particleTimeline', null, 'below'],
    ]);
    expect(steps.some((s) => s.kind === 'viewport' || s.kind === 'layers' || s.kind === 'inspector')).toBe(false);
    // режим «Сцена» из «Частиц» ведёт в «Сцену», а не остаётся в редакторе
    expect(workspaceForMode({ ...ws, active: PARTICLES_WS }, 'scene')).toBe('Сцена');
    expect(workspaceForMode({ ...ws, active: PARTICLES_WS }, 'montage')).toBe('Монтаж');
    // старые настройки без «Частиц» дополняются
    expect(normalizeWorkspaces({ active: 'Сцена', items: [{ name: 'Монтаж', mode: 'montage', layout: null }, { name: 'Сцена', mode: 'scene', layout: null }] }).items.map((w) => w.name)).toEqual(['Монтаж', 'Сцена', 'AI Агент', 'Частицы']);
  });

  it('деления линейки таймлайна не теснее заданного и с круглым шагом', () => {
    expect(rulerTicks({ a: 2, b: 8 }, 600)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(rulerTicks({ a: 0, b: 6 }, 900)).toEqual(Array.from({ length: 13 }, (_, i) => i * 0.5));
    expect(rulerTicks({ a: 0, b: 6 }, 0)).toEqual([]);
  });
});
