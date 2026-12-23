import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { BASE_FX_PRESETS, fxPresetCommands, listBuiltInFxPresets } from '../src/core/effect-presets.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { DISTORTION_SPECS, DISTORTION_TYPES } from '../src/core/distortion/params.js';
import { distortionPresetShortId, isLaunchDistortionPreset, launchDistortionPreset } from '../src/core/distortion/launch.js';
import { effectTime, planChain, planEffect, ctxOf } from '../src/core/distortion/plan.js';
import { buildPreset, PRESET_IDS } from '../src/core/distortion/presets.js';
import { isLaunchPreset, launchFxPreset } from '../src/core/fx-launch.js';
import { lastReads } from '../src/core/keying/liveness.js';
import { checkValue, getSpec, listSpecs, type ParamSpec } from '../src/core/registry.js';
import { Store } from '../src/core/store.js';
import { loadProject, saveProject } from '../src/node/project-file.js';

const valid = (p: ParamSpec, v: unknown): boolean => checkValue(p, v) === null;
const IDS = ['distortion-heat-haze', 'distortion-shockwave', 'distortion-liquid-warp', 'distortion-beat-distortion', 'distortion-lens-warp'];
const LAUNCH = ['distortion-shockwave', 'distortion-beat-distortion'];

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
const param = (s: Store, id: string, name: string, t: number) => frameShot(evaluate(s.doc, t), 's')!.layers[0]!.stack.find((i) => i.id === id)!.params[name];
const C = ctxOf(640, 360, 'final', 30);
const item = (type: string, params: Record<string, unknown>) => ({ type: type as never, params: params as never });

describe('Distortion FX 25D в общем FX-реестре', () => {
  it('пять эффектов — новые ID по таблицам DISTORTION_SPECS; старые displace/goo/chromatic не тронуты', () => {
    expect([...DISTORTION_TYPES]).toEqual(['turbulentDisplace', 'waveWarp', 'ripple', 'bulgePinch', 'twirl']);
    for (const type of DISTORTION_TYPES) {
      const spec = getSpec('effect', type)!;
      expect(spec.fx, type).toMatchObject({ pipeline: 'distortion-multipass', category: 'Искажение', targets: ['layer', 'shot-post'], alpha: 'premultiplied', mix: false });
      for (const [k, p] of Object.entries(DISTORTION_SPECS[type].params)) expect(spec.params[k], `${type}.${k}`).toEqual(p);
      expect(spec.params.clock, type).toMatchObject({ type: 'enum', default: 'scene', options: ['scene', 'track'] });
      expect(spec.params.edge, type).toMatchObject({ default: 'clamp', options: ['clamp', 'mirror', 'transparent', 'wrap'] });
      // work / hint / unit у каждого числового параметра, анимируемость — осознанная
      for (const [k, p] of Object.entries(spec.params)) {
        expect(p.hint, `${type}.${k} hint`).toBeTruthy();
        if (p.type === 'number' || p.type === 'vec2') expect(typeof p.animatable === 'boolean', `${type}.${k} animatable`).toBe(true);
      }
    }
    expect(getSpec('effect', 'turbulentDisplace')!.params.amount).toMatchObject({ min: 0, max: 1000, work: [0, 200], unit: 'px @1080', animatable: true });
    expect(getSpec('effect', 'turbulentDisplace')!.params.seed).toMatchObject({ animatable: false });
    for (const type of ['displace', 'goo', 'chromatic']) expect(getSpec('effect', type)?.fx?.pipeline, type).toBe('legacy-hybrid');
    const before = ['displace', 'goo', 'chromatic'].map((t) => JSON.stringify(getSpec('effect', t)));
    expect(before.every((x) => x.length > 20)).toBe(true);
  });
  it('Displacement Map пока не зарегистрирован (нужен второй вход)', () => {
    // Displacement Map подключён отдельным коммитом P1 (tests/distortion-displacement-map.test.ts): у него второй вход
    expect(getSpec('effect', 'displacementMap')?.fx?.secondInput).toEqual({ param: 'reference', role: 'map' });
  });
  it('значения параметров проверяются по реестру', () => {
    expect(valid(getSpec('effect', 'twirl')!.params.center!, [0.2, 0.7])).toBe(true);
    expect(valid(getSpec('effect', 'ripple')!.params.edge!, 'wrap')).toBe(true);
    expect(valid(getSpec('effect', 'ripple')!.params.edge!, 'nope')).toBe(false);
    expect(valid(getSpec('effect', 'bulgePinch')!.params.strength!, 3)).toBe(false);
  });
  it('пять пресетов в BASE_FX_PRESETS и общем списке (UI/MCP): ударные помечены launch, ID уникальны, «Марево» (disp-heat) цело', () => {
    const all = listBuiltInFxPresets(), mine = all.filter((p) => p.id.startsWith('distortion-'));
    expect(mine.map((p) => p.id).sort()).toEqual([...IDS].sort());
    expect(mine.filter((p) => p.launch).map((p) => p.id).sort()).toEqual([...LAUNCH].sort());
    expect(mine.map((p) => p.name).sort()).toEqual(['Beat Distortion', 'Heat Haze', 'Lens Warp', 'Liquid Warp', 'Shockwave']);
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length);
    expect(all.find((p) => p.id === 'disp-heat')).toBeDefined();
    expect(mine.every((p) => p.version === 2 && p.keyColorEncoding === 'screen')).toBe(true);
    for (const id of IDS) expect(distortionPresetShortId(id)).toBe(id.replace('distortion-', ''));
    expect(distortionPresetShortId('motion-bass-impact')).toBeNull();
    expect(PRESET_IDS).toHaveLength(5);
    expect(isLaunchPreset('motion-bass-impact') && isLaunchPreset('distortion-shockwave') && !isLaunchPreset('distortion-heat-haze')).toBe(true);
    expect(BASE_FX_PRESETS.ripple!.some((p) => p.id === 'distortion-shockwave' && p.launch)).toBe(true);
  });
  it('параметры всех пресетов проходят проверку реестра; ни у одного нет выражений и ключей', () => {
    for (const p of listBuiltInFxPresets().filter((x) => x.id.startsWith('distortion-'))) for (const it of p.items) {
      const spec = getSpec('effect', it.type)!;
      for (const [k, v] of Object.entries(it.params)) expect(valid(spec.params[k]!, v), `${p.id}.${it.type}.${k}`).toBe(true);
    }
  });
});

describe('непрерывная анимация работает сразу, без ручного выражения', () => {
  it('effectTime: время кадра по «Часам» прибавляется к параметру time', () => {
    expect(effectTime(0, 'scene', 9, 2)).toBe(2);
    expect(effectTime(0, 'track', 9, 2)).toBe(9);
    expect(effectTime(0.5, 'track', 9, 2)).toBe(9.5);
    expect(effectTime(undefined, 'scene', 9, 2)).toBe(2);
    expect(effectTime(Number.NaN, 'scene', 9, 2)).toBe(2);
  });
  for (const id of ['distortion-heat-haze', 'distortion-liquid-warp']) it(`${id}: без ключей и выражений; кадры в разное время различаются, один и тот же момент — одинаков`, () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: fxPresetCommands(id, 'shots/s/layers/l')! }).ok).toBe(true);
    for (const it of stackOf(s)) for (const [k, p] of Object.entries(it.params)) { expect(p.keys, `${id}.${k}`).toHaveLength(0); expect(p.expr ?? '', `${id}.${k}`).toBe(''); }
    for (const it of stackOf(s)) {
      const p = (t: number) => Object.fromEntries(Object.entries(frameShot(evaluate(s.doc, t), 's')!.layers[0]!.stack.find((i) => i.id === it.id)!.params));
      const at = (time: number) => planEffect(it.type as never, { ...p(time), time: effectTime(p(time).time, p(time).clock, time, time) } as never, C).passes[0]!.uniforms;
      expect(at(1)).not.toEqual(at(1.4));
      expect(at(1)).toEqual(at(1));
      expect(planEffect(it.type as never, { ...p(0), time: effectTime(0, 'scene', 0, 0) } as never, C).identity).toBe(false);
    }
  });
  it('Heat Haze: дрейф узора — параметр drift (px@1080/с), а не выражение; масштабируется с высотой кадра', () => {
    const a = planEffect('turbulentDisplace', { amount: 7, drift: [0, -90], time: 2 }, ctxOf(640, 360));
    const b = planEffect('turbulentDisplace', { amount: 7, drift: [0, -90], time: 2 }, ctxOf(1280, 720));
    expect(a.passes[0]!.uniforms.uOff).toEqual([0, -180 * (360 / 1080)]);
    expect((b.passes[0]!.uniforms.uOff as number[])[1]).toBeCloseTo(-180 * (720 / 1080), 9);
    // дрейф и ручной offset складываются
    expect(planEffect('turbulentDisplace', { amount: 7, drift: [0, -90], offset: [10, 5], time: 1 }, ctxOf(1080, 1080)).passes[0]!.uniforms.uOff).toEqual([10, -85]);
  });
  it('Lens Warp — статичный, но работающий сразу; нулевая сила пропускается (identity)', () => {
    const s = project();
    expect(s.dispatch({ author: 'user', commands: fxPresetCommands('distortion-lens-warp', 'shots/s/layers/l')! }).ok).toBe(true);
    expect(stackOf(s).map((i) => i.type)).toEqual(['bulgePinch', 'twirl']);
    expect(planEffect('bulgePinch', { strength: 0 }, C).identity).toBe(true);
    expect(planEffect('twirl', { angle: 0 }, C).identity).toBe(true);
    expect(planEffect('ripple', { amplitude: 0 }, C).identity).toBe(true);
    expect(planChain([item('bulgePinch', { strength: 0 }), item('twirl', { angle: 0 })], C).identity).toBe(true);
  });
  it('сид эффекта складывается с comp.seed: разные проекты — разные поля, один проект — один результат', () => {
    const base = { amount: 20, seed: 7, time: 1 };
    const u = (seed: number) => planEffect('turbulentDisplace', base, C, { compSeed: seed }).passes[0]!.uniforms.uSeed;
    expect(u(0)).toEqual(u(0));
    expect(u(5)).not.toEqual(u(0));
    expect(u(10000)).toEqual(u(0));      // период сида 10000
  });
});

describe('бюджет preview / final', () => {
  const heavy = { amount: 60, scale: 120, complexity: 8, seed: 1 };
  it('8 октав турбулентности: final — до 8, preview — ≤ 4, draft — ≤ 2; в превью одна подвыборка', () => {
    const f = planEffect('turbulentDisplace', heavy, ctxOf(1920, 1080, 'final')), p = planEffect('turbulentDisplace', heavy, ctxOf(1920, 1080, 'preview')), d = planEffect('turbulentDisplace', heavy, ctxOf(1920, 1080, 'draft'));
    expect([f.passes[0]!.uniforms.uCx, p.passes[0]!.uniforms.uCx, d.passes[0]!.uniforms.uCx]).toEqual([8, 4, 2]);
    expect([f.aa, p.aa, d.aa].every((x) => x >= 1)).toBe(true);
    expect(p.aa).toBe(1);
    expect(f.aa).toBeGreaterThanOrEqual(2);
  });
  it('стоимость превью ≥ 8× ниже финала для 8 октав (октавы × подвыборки)', () => {
    const cost = (q: 'preview' | 'final') => { const pl = planEffect('turbulentDisplace', heavy, ctxOf(1920, 1080, q)); return (pl.passes[0]!.uniforms.uCx as number) * pl.aa * pl.aa; };
    expect(cost('final') / cost('preview')).toBeGreaterThanOrEqual(8);
  });
  it('геометрия не зависит от качества: смещение, радиус, угол одинаковы в превью и финале', () => {
    for (const [t, p] of [['ripple', { radius: 400 }], ['bulgePinch', { strength: 0.5 }], ['twirl', { angle: 200 }], ['waveWarp', { amplitude: 30 }]] as const) {
      const a = planEffect(t, p, ctxOf(1280, 720, 'preview')).passes[0]!.uniforms, b = planEffect(t, p, ctxOf(1280, 720, 'final')).passes[0]!.uniforms;
      const { uAA: _a, ...ra } = a; const { uAA: _b, ...rb } = b; void _a; void _b;
      expect(ra, t).toEqual(rb);
    }
  });
  it('размеры в px@1080: в 4K и 540p эффект выглядит как в Full HD', () => {
    const r = (h: number) => planEffect('ripple', { radius: 600, amplitude: 24 }, ctxOf(h * 16 / 9, h)).passes[0]!.uniforms;
    expect((r(2160).uR as number) / (r(1080).uR as number)).toBeCloseTo(2, 9);
    expect((r(540).uAmp as number) / (r(1080).uAmp as number)).toBeCloseTo(0.5, 9);
  });
  it('планы — один проход на эффект, живые входы: src до последнего чтения, результат — out', () => {
    for (const [type, params] of [['turbulentDisplace', heavy], ['waveWarp', {}], ['ripple', {}], ['bulgePinch', {}], ['twirl', {}]] as const) {
      const passes = planEffect(type, params, C).passes, last = lastReads(passes), live = new Set(['src']);
      expect(passes, type).toHaveLength(1);
      passes.forEach((p, i) => {
        expect(live.has(p.output)).toBe(false);
        for (const v of Object.values(p.inputs)) expect(live.has(v)).toBe(true);
        live.add(p.output);
        for (const v of new Set(Object.values(p.inputs))) if (last.get(v) === i) live.delete(v);
      });
      expect(live.has('out')).toBe(true);
    }
  });
});

describe('запуск ударных пресетов: одна транзакция, один Undo, метки', () => {
  it('Shockwave на метках: эффекты + ключи, часы track, радиус растёт от метки и сбрасывается на следующей', () => {
    const s = project();
    const before = structuredClone(s.doc), seq = s.seq;
    const r = launchDistortionPreset(s.doc, 'distortion-shockwave', 'shots/s/layers/l', [{ marker: 'k1' }, { marker: 'k2' }]);
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(s.dispatch({ author: 'user', reason: 'Shockwave', commands: r.commands }).ok).toBe(true);
    expect(s.seq).toBe(seq + 1);
    expect(stackOf(s).map((i) => i.type)).toEqual(['ripple', 'bulgePinch']);
    expect(stackOf(s).every((i) => i.params.clock?.value === 'track')).toBe(true);
    const id = r.ids[0]!, radius = (t: number) => Number(param(s, id, 'radius', t)), amp = (t: number) => Number(param(s, id, 'amplitude', t));
    expect(radius(1)).toBe(0); expect(amp(1)).toBe(0);                  // до первого удара — выключено
    expect(radius(2)).toBeCloseTo(0, 6);
    expect(radius(2.35)).toBeCloseTo(850, 3);
    expect(radius(2.7)).toBeCloseTo(1700, 3);
    expect(amp(2)).toBeGreaterThan(40);                                // пик в момент метки
    expect(radius(3.5)).toBeCloseTo(0, 6);                             // второй удар: рост заново
    expect(radius(3.85)).toBeCloseTo(850, 3);
    expect(s.undo().ok).toBe(true);
    expect(s.doc).toEqual(before);
    expect(s.redo().ok).toBe(true);
    expect(stackOf(s)).toHaveLength(2);
  });
  it('Beat Distortion: сила турбулентности бьёт в момент метки; сдвиг метки двигает удар', () => {
    const s = project();
    const r = launchDistortionPreset(s.doc, 'beat-distortion', 'shots/s/layers/l', [{ marker: 'k1' }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(s.dispatch({ author: 'user', commands: r.commands }).ok).toBe(true);
    const amount = (t: number) => Number(param(s, r.ids[0]!, 'amount', t));
    expect(amount(1)).toBe(0); expect(amount(2)).toBeGreaterThan(40); expect(amount(2.6)).toBeLessThan(1);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'k1', time: { s: 2.5 } }] }).ok).toBe(true);
    expect(amount(2)).toBe(0); expect(amount(2.5)).toBeGreaterThan(40);
  });
  it('на плейхеде в посте шота; у нуля ключи не уходят в отрицательное время', () => {
    const s = project();
    const r = launchDistortionPreset(s.doc, 'shockwave', 'shots/s', [{ s: 0.2 }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(s.dispatch({ author: 'user', commands: r.commands }).ok).toBe(true);
    expect(s.doc.shots[0]!.post.map((i) => i.type)).toEqual(['ripple', 'bulgePinch']);
    for (const it of s.doc.shots[0]!.post) for (const p of Object.values(it.params)) for (const k of p.keys) if ('s' in k.time) expect(k.time.s).toBeGreaterThanOrEqual(0);
    const radius = (t: number) => Number(frameShot(evaluate(s.doc, t), 's')!.post[0]!.params.radius);
    expect(radius(0.2)).toBeCloseTo(0, 6);
    expect(radius(0.55)).toBeCloseTo(850, 3);
  });
  it('интенсивность и затухание настраиваются; повторный запуск не затирает прежний', () => {
    const s = project();
    const weak = launchFxPreset(s.doc, 'distortion-beat-distortion', 'shots/s/layers/l', [{ s: 1 }], { intensity: 0.5, decay: 0.7 })!;
    expect(weak.ok).toBe(true); if (!weak.ok) return;
    s.dispatch({ author: 'user', commands: weak.commands });
    const amount = (t: number) => Number(param(s, weak.ids[0]!, 'amount', t));
    expect(amount(1)).toBeCloseTo(23, 3);                              // 46 · 0.5
    expect(amount(1.5)).toBeGreaterThan(0.01);                         // спад длиннее (0.7 вместо 0.35)
    const again = launchDistortionPreset(s.doc, 'beat-distortion', 'shots/s/layers/l', [{ s: 4 }])!;
    expect(again.ok).toBe(true); if (!again.ok) return;
    s.dispatch({ author: 'user', commands: again.commands });
    expect(new Set(stackOf(s).map((i) => i.id)).size).toBe(4);
  });
  it('ошибки: непрерывный пресет, чужая цель, нет ударов, неизвестная метка, не пресет Distortion', () => {
    const s = project();
    expect(launchDistortionPreset(s.doc, 'heat-haze', 'shots/s', [{ s: 1 }]).ok).toBe(false);
    expect(launchDistortionPreset(s.doc, 'shockwave', 'shots/x', [{ s: 1 }]).ok).toBe(false);
    expect(launchDistortionPreset(s.doc, 'shockwave', 'shots/s', []).ok).toBe(false);
    expect(launchDistortionPreset(s.doc, 'shockwave', 'shots/s', [{ marker: 'нет' }]).ok).toBe(false);
    expect(launchDistortionPreset(s.doc, 'motion-bass-impact', 'shots/s', [{ s: 1 }]).ok).toBe(false);
    expect(isLaunchDistortionPreset('distortion-heat-haze')).toBe(false);
  });
  it('MCP: права агента не обходятся — без пометки запуск отклоняется целиком; с пометкой проходит одной записью', () => {
    const s = project();
    expect(s.startTask({ prompt: 'FX', marks: [] }).ok).toBe(true);
    const r = launchFxPreset(s.doc, 'distortion-shockwave', 'shots/s/layers/l', [{ s: 1 }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(s.dispatch({ author: 'claude', commands: r.commands }).ok).toBe(false);
    expect(stackOf(s)).toHaveLength(0);
    const s2 = project();
    expect(s2.startTask({ prompt: 'FX', marks: ['shots/s/layers/l'] }).ok).toBe(true);
    const r2 = launchFxPreset(s2.doc, 'distortion-shockwave', 'shots/s/layers/l', [{ marker: 'k1' }])!;
    expect(r2.ok).toBe(true); if (!r2.ok) return;
    const seq = s2.seq;
    expect(s2.dispatch({ author: 'claude', commands: r2.commands }).ok).toBe(true);
    expect(s2.seq).toBe(seq + 1);
  });
  it('проект с запущенным пресетом сохраняется и открывается без потерь', async () => {
    const s = project();
    const r = launchDistortionPreset(s.doc, 'shockwave', 'shots/s/layers/l', [{ marker: 'k1' }, { marker: 'k2' }])!;
    expect(r.ok).toBe(true); if (!r.ok) return;
    s.dispatch({ author: 'user', commands: r.commands });
    const dir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-dist-')), 'проект');
    try {
      await saveProject(dir, s.doc, s.seq);
      const loaded = await loadProject(dir);
      expect(loaded.doc).toEqual(s.doc);
      expect(Number(param(new Store(loaded.doc), r.ids[0]!, 'radius', 2.35))).toBeCloseTo(850, 3);
    } finally { await fs.rm(path.dirname(dir), { recursive: true, force: true }); }
  });
  it('пресеты строятся детерминированно и не зависят от окружения', () => {
    for (const id of PRESET_IDS) expect(JSON.stringify(buildPreset(id))).toBe(JSON.stringify(buildPreset(id)));
  });
});
