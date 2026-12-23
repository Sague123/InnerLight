import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { BASE_FX_PRESETS, fxPresetCommands, listBuiltInFxPresets } from '../src/core/effect-presets.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { MOTION_SPECS } from '../src/core/motion/params.js';
import { launchMotionPreset, motionPresetShortId } from '../src/core/motion/launch.js';
import { planFor, isIdentityPlan } from '../src/core/motion/plan.js';
import { lastReads } from '../src/core/keying/liveness.js';
import { checkValue, getSpec, type ParamSpec } from '../src/core/registry.js';
import { Store } from '../src/core/store.js';
import { loadProject, saveProject } from '../src/node/project-file.js';

const validateValue = (p: ParamSpec, v: unknown): boolean => checkValue(p, v) === null;
const MOTION = ['shake', 'zoomPunch', 'directionalBlur', 'radialBlur', 'vectorMotionBlur'] as const;
const IDS = ['motion-bass-impact', 'motion-pulse-808', 'motion-snare-hit', 'motion-kill-impact', 'motion-whip-transition'];

function project() {
  const s = new Store(createProject({ duration: 8 }));
  expect(s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'l', name: 'l', type: 'text3d' } },
    { type: 'add_marker', marker: { id: 'k1', time: { s: 2 }, name: 'kick 1' } },
    { type: 'add_marker', marker: { id: 'k2', time: { s: 3.5 }, name: 'kick 2' } },
  ] }).ok).toBe(true);
  return s;
}
const stackOf = (s: Store) => s.doc.shots[0]!.layers[0]!.stack;
const age = (s: Store, id: string, t: number): number => Number(frameShot(evaluate(s.doc, t), 's')!.layers[0]!.stack.find((i) => i.id === id)!.params.time);

describe('Motion FX 25C в общем FX-реестре', () => {
  it('пять пространственных эффектов — новые ID, старые blur/zoomBlur не тронуты', () => {
    for (const type of MOTION) {
      const spec = getSpec('effect', type)!;
      expect(spec.fx, type).toMatchObject({ pipeline: 'motion-multipass', targets: ['layer', 'shot-post'], alpha: 'premultiplied', mix: false });
      for (const [k, p] of Object.entries(MOTION_SPECS[type].params)) expect(spec.params[k], `${type}.${k}`).toEqual(p);
    }
    for (const type of ['blur', 'zoomBlur']) expect(getSpec('effect', type)?.fx?.pipeline).toBe('legacy-hybrid');
    expect(getSpec('effect', 'motionBlur')).toBeDefined();   // временной — отдельный коммит, см. tests/motion-temporal.test.ts
    expect(getSpec('effect', 'shake')!.params.amount).toMatchObject({ min: 0, max: 600, work: [0, 120], unit: 'px @1080', hint: expect.any(String) });
  });
  it('значения параметров проверяются по реестру (в т.ч. vec2 и enum)', () => {
    expect(validateValue(getSpec('effect', 'radialBlur')!.params.center!, [0.2, 0.7])).toBe(true);
    expect(validateValue(getSpec('effect', 'shake')!.params.mode!, 'continuous')).toBe(true);
    expect(validateValue(getSpec('effect', 'shake')!.params.mode!, 'nope')).toBe(false);
    expect(validateValue(getSpec('effect', 'shake')!.params.amount!, 9999)).toBe(false);
  });
  it('пять пресетов лежат в BASE_FX_PRESETS и в общем списке (UI/MCP), помечены launch, ID не пересекаются', () => {
    const all = listBuiltInFxPresets(), motion = all.filter((p) => p.launch && p.id.startsWith('motion-'));   // ударные Distortion-пресеты тоже launch (tests/distortion-integration.test.ts)
    expect(motion.map((p) => p.id).sort()).toEqual([...IDS].sort());
    expect(motion.map((p) => p.name).sort()).toEqual(['808 Pulse', 'Bass Impact', 'Kill Impact', 'Snare Hit', 'Whip Transition']);
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    expect(Object.keys(BASE_FX_PRESETS).filter((k) => BASE_FX_PRESETS[k]!.some((p) => p.launch && p.id.startsWith('motion-'))).sort()).toEqual(['directionalBlur', 'shake', 'zoomPunch']);
    expect(all.every((p) => p.version === 2 && p.keyColorEncoding === 'screen')).toBe(true);
    for (const id of IDS) expect(motionPresetShortId(id)).toBe(id.replace('motion-', ''));
    expect(motionPresetShortId('glow-soft')).toBeNull();
  });
  it('параметры пресетов проходят проверку реестра', () => {
    for (const p of listBuiltInFxPresets().filter((x) => x.launch && x.id.startsWith('motion-'))) for (const it of p.items) {
      const spec = getSpec('effect', it.type)!;
      for (const [k, v] of Object.entries(it.params)) expect(validateValue(spec.params[k]!, v), `${p.id}.${it.type}.${k}`).toBe(true);
    }
  });
  it('обычное применение пресета — «спокойные» эффекты без ключей; тождественный план пропускается', () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: fxPresetCommands('motion-bass-impact', 'shots/s/layers/l')! }).ok).toBe(true);
    expect(stackOf(s).map((i) => i.type)).toEqual(['zoomPunch', 'shake']);
    expect(stackOf(s).every((i) => Object.values(i.params).every((p) => p.keys.length === 0))).toBe(true);
    for (const it of stackOf(s)) {
      const p = Object.fromEntries(Object.entries(it.params).map(([k, v]) => [k, v.value]));
      expect(isIdentityPlan(planFor(it.type as 'shake', p as never, { width: 640, height: 360, quality: 'final', fps: 30 }).passes), it.type).toBe(true);
    }
  });
});

describe('запуск пресета на ударах: одна транзакция, один Undo', () => {
  it('на метках: эффекты + ключи, возраст удара считается общей системой анимации', () => {
    const s = project();
    const before = structuredClone(s.doc), seq = s.seq;
    const r = launchMotionPreset(s.doc, 'motion-kill-impact', 'shots/s/layers/l', [{ marker: 'k1' }, { marker: 'k2' }], { intensity: 1 });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(s.dispatch({ author: 'user', reason: 'Kill Impact', commands: r.commands }).ok).toBe(true);
    expect(s.seq).toBe(seq + 1);                                    // одна запись истории
    expect(stackOf(s).map((i) => i.type)).toEqual(['zoomPunch', 'shake', 'radialBlur']);
    const id = r.ids[0]!;
    expect(age(s, id, 1.0)).toBeLessThan(0);                        // до первого удара — выключено
    expect(age(s, id, 2.0)).toBeCloseTo(0, 6);                      // в момент метки — возраст 0
    expect(age(s, id, 2.25)).toBeCloseTo(0.25, 6);                  // растёт линейно
    expect(age(s, id, 3.5)).toBeCloseTo(0, 6);                      // второй удар сбрасывает
    expect(age(s, id, 3.6)).toBeCloseTo(0.1, 3);
    const radial = r.ids[2]!;
    const zoomAt = (t: number) => Number(frameShot(evaluate(s.doc, t), 's')!.layers[0]!.stack.find((i) => i.id === radial)!.params.zoom);
    expect(zoomAt(1)).toBe(0);
    expect(zoomAt(2)).toBeGreaterThan(0.3);                         // пик радиального смаза в момент удара
    expect(zoomAt(2.5)).toBeLessThan(zoomAt(2));
    expect(s.undo().ok).toBe(true);
    expect(s.doc).toEqual(before);                                  // один Undo возвращает проект целиком
    expect(s.redo().ok).toBe(true);
    expect(stackOf(s)).toHaveLength(3);
  });
  it('ключи привязаны к метке: сдвиг метки двигает удар', () => {
    const s = project();
    const r = launchMotionPreset(s.doc, 'bass-impact', 'shots/s/layers/l', [{ marker: 'k1' }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    s.dispatch({ author: 'user', commands: r.commands });
    expect(age(s, r.ids[0]!, 2.5)).toBeCloseTo(0.5, 6);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'k1', time: { s: 2.5 } }] }).ok).toBe(true);
    expect(age(s, r.ids[0]!, 2.5)).toBeCloseTo(0, 6);
    expect(age(s, r.ids[0]!, 3.0)).toBeCloseTo(0.5, 6);
  });
  it('на плейхеде (секунды) и у нуля: ключи не уходят в отрицательное время', () => {
    const s = project();
    const r = launchMotionPreset(s.doc, 'snare-hit', 'shots/s', [{ s: 0.4 }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(s.dispatch({ author: 'user', commands: r.commands }).ok).toBe(true);
    expect(s.doc.shots[0]!.post.map((i) => i.type)).toEqual(['shake', 'zoomPunch']);   // пост шота
    const keys = s.doc.shots[0]!.post[0]!.params.time!.keys;
    for (const k of keys) if ('s' in k.time) expect(k.time.s).toBeGreaterThanOrEqual(0);
    const t = (x: number) => Number(frameShot(evaluate(s.doc, x), 's')!.post[0]!.params.time);
    expect(t(0.4)).toBeCloseTo(0, 6);
    expect(t(0.0)).toBeLessThan(0);
    expect(t(0.9)).toBeCloseTo(0.5, 6);
  });
  it('повторный запуск не затирает прежний: id эффектов уникальны', () => {
    const s = project();
    for (const at of [1, 4]) {
      const r = launchMotionPreset(s.doc, 'pulse-808', 'shots/s/layers/l', [{ s: at }])!;
      expect(r.ok).toBe(true); if (!r.ok) return;
      expect(s.dispatch({ author: 'user', commands: r.commands }).ok).toBe(true);
    }
    const ids = stackOf(s).map((i) => i.id);
    expect(new Set(ids).size).toBe(2);
  });
  it('Whip: длина смаза — колокол вокруг метки; интенсивность и огибающая настраиваются', () => {
    const s = project();
    const weak = launchMotionPreset(s.doc, 'whip-transition', 'shots/s/layers/l', [{ marker: 'k1' }], { intensity: 0.5, attack: 0.2, decay: 0.3 })!;
    expect(weak.ok).toBe(true); if (!weak.ok) return;
    s.dispatch({ author: 'user', commands: weak.commands });
    const len = (t: number) => Number(frameShot(evaluate(s.doc, t), 's')!.layers[0]!.stack[0]!.params.length);
    expect(len(1)).toBe(0);
    expect(len(2)).toBeCloseTo(260, 3);                              // 520 · 0.5 — в момент метки
    expect(len(1.9)).toBeGreaterThan(0);                             // атака до метки
    expect(len(2.5)).toBe(0);                                        // спад 0.3 с закончен
  });
  it('ошибки: чужая цель, нет ударов, неизвестная метка, не пресет Motion', () => {
    const s = project();
    expect(launchMotionPreset(s.doc, 'bass-impact', 'shots/x', [{ s: 1 }]).ok).toBe(false);
    expect(launchMotionPreset(s.doc, 'bass-impact', 'shots/s', []).ok).toBe(false);
    expect(launchMotionPreset(s.doc, 'bass-impact', 'shots/s', [{ marker: 'нет' }]).ok).toBe(false);
    expect(launchMotionPreset(s.doc, 'glow-soft', 'shots/s', [{ s: 1 }]).ok).toBe(false);
  });
  it('права агента не обходятся: без пометки запуск отклоняется целиком', () => {
    const s = project();
    expect(s.startTask({ prompt: 'FX', marks: [] }).ok).toBe(true);
    const r = launchMotionPreset(s.doc, 'bass-impact', 'shots/s/layers/l', [{ s: 1 }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(s.dispatch({ author: 'claude', commands: r.commands }).ok).toBe(false);
    expect(stackOf(s)).toHaveLength(0);
  });
  it('проект с запущенным пресетом сохраняется и открывается без потерь', async () => {
    const s = project();
    const r = launchMotionPreset(s.doc, 'kill-impact', 'shots/s/layers/l', [{ marker: 'k1' }, { marker: 'k2' }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    s.dispatch({ author: 'user', commands: r.commands });
    const dir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-motion-')), 'проект');
    try {
      await saveProject(dir, s.doc, s.seq);
      const loaded = await loadProject(dir);
      expect(loaded.doc).toEqual(s.doc);
      expect(age(new Store(loaded.doc), r.ids[0]!, 2.25)).toBeCloseTo(0.25, 6);
    } finally { await fs.rm(path.dirname(dir), { recursive: true, force: true }); }
  });
});

describe('планы Motion FX в multipass-исполнителе', () => {
  for (const type of MOTION) it(`${type}: входы живут до последнего чтения, результат — 'out'`, () => {
    const params = type === 'shake' ? { mode: 'impact', time: 0.02, amount: 40, shutter: 180, samples: 16 } : type === 'zoomPunch' ? { time: 0.05, strength: 0.3 } : type === 'vectorMotionBlur' ? { velocityX: 2000, samples: 32 } : { samples: 32 };
    const passes = planFor(type, params as never, { width: 321, height: 181, quality: 'final', fps: 30 }).passes, last = lastReads(passes), live = new Set(['src']);
    passes.forEach((p, i) => {
      expect(live.has(p.output)).toBe(false);
      for (const v of Object.values(p.inputs)) expect(live.has(v)).toBe(true);
      live.add(p.output);
      for (const v of new Set(Object.values(p.inputs))) if (last.get(v) === i) live.delete(v);
    });
    expect(live.has('out')).toBe(true);
  });
});
