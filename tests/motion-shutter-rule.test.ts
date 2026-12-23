/** Конфликт затворов при экспорте: локальный Motion Blur слоёв + глобальный затвор — явное правило, молчаливых отключений нет. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { localMotionBlurLayers, resolveShutter } from '../src/core/motion/shutter-rule.js';
import { Store } from '../src/core/store.js';

function doc(local: boolean, enabled = true) {
  const s = new Store(createProject({ duration: 4 }));
  const cmds: unknown[] = [
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 4 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Слой', type: 'text3d' } },
  ];
  if (local) cmds.push({ type: 'add_stack', target: 'shots/s/layers/l', item: { id: 'mb', type: 'motionBlur', params: {} } });
  if (local && !enabled) cmds.push({ type: 'set_stack', target: 'shots/s/layers/l', item: 'mb', enabled: false });
  expect(s.dispatch({ author: 'user', commands: cmds as never }).ok).toBe(true);
  return s.doc;
}

describe('правило конфликта затворов', () => {
  it('нет локального Motion Blur или нет глобального затвора — конфликта нет, настройки не трогаются', () => {
    expect(resolveShutter(doc(false), 8, undefined)).toMatchObject({ mb: 8, localOff: false, conflict: false, error: null });
    expect(resolveShutter(doc(true), 1, undefined)).toMatchObject({ mb: 1, localOff: false, conflict: false, error: null });
    expect(resolveShutter(doc(true, false), 8, undefined)).toMatchObject({ conflict: false, error: null });   // выключенный эффект не в счёт
  });
  it('конфликт без выбора — отказ с объяснением (не молчаливое отключение)', () => {
    const r = resolveShutter(doc(true), 8, undefined);
    expect(r.conflict).toBe(true);
    expect(r.error).toMatch(/Конфликт затворов/);
    expect(r.error).toMatch(/Слой/);
    expect(r.mb).toBe(8); expect(r.localOff).toBe(false);
  });
  it("правило 'global': действует глобальный затвор, локальный не применяется", () => {
    expect(resolveShutter(doc(true), 8, 'global')).toMatchObject({ mb: 8, localOff: true, conflict: true, error: null });
  });
  it("правило 'local': глобальный затвор выключается, локальный применяется", () => {
    expect(resolveShutter(doc(true), 8, 'local')).toMatchObject({ mb: 1, localOff: false, conflict: true, error: null });
  });
  it('перечисляет слои с локальным Motion Blur', () => {
    expect(localMotionBlurLayers(doc(true))).toEqual(['Сцена/Слой']);
    expect(localMotionBlurLayers(doc(false))).toEqual([]);
  });
});
