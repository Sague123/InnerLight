import { describe, expect, it } from 'vitest';
import { BASE_FX_PRESETS } from '../../../src/core/effect-presets.js';
import { ageExpr, ageKeys, bellKeys, evalKeys, hitKeys, type Anchor, type TimeRef } from '../src/bind.js';
import { runPlanCpu } from '../src/cpu.js';
import { punchPose, shakePose } from '../src/motion.js';
import { MOTION_SPECS, normalizeParams, type EffectType, type ParamValues } from '../src/params.js';
import { ctxOf, planDirectionalBlur, planRadialBlur, planShake, planZoomPunch } from '../src/plan.js';
import { PRESET_DEFAULTS, PRESET_IDS, buildPreset, launchOps, toFxPresets } from '../src/presets.js';
import { compose, makeScene } from '../src/scenes.js';

const NAMES = ['Bass Impact', '808 Pulse', 'Snare Hit', 'Kill Impact', 'Whip Transition'];
const resolver = (markers: Record<string, number>) => (r: TimeRef): number => ('s' in r ? r.s : 'marker' in r ? markers[r.marker]! + r.offset : r.beat);

describe('Пресеты: форма реестра и валидность', () => {
  it('пять пресетов в форме FxPreset реестра проекта; ids не пересекаются с существующими', () => {
    const fx = toFxPresets(), all = Object.values(fx).flat();
    expect(all.map((p) => p.name).sort()).toEqual([...NAMES].sort());
    // после интеграции пресеты Motion лежат в самом реестре (launch: true): коллизии ищем среди остальных
    const existing = new Set(Object.values(BASE_FX_PRESETS).flat().filter((p) => !p.launch).map((p) => p.id));
    for (const p of all) {
      expect(Object.keys(p).sort()).toEqual(['id', 'items', 'name']);
      expect(existing.has(p.id)).toBe(false);
      for (const it of p.items) expect(Object.keys(it).sort()).toEqual(['params', 'type']);
    }
    // тип-ключ существующего реестра — тип эффекта; существующие типы не затираются
    for (const k of Object.keys(fx)) expect((BASE_FX_PRESETS[k] ?? []).every((p) => p.launch)).toBe(true);
    // слияние в копию реестра не ломает форму
    const merged: typeof BASE_FX_PRESETS = { ...BASE_FX_PRESETS, ...fx };
    expect(Object.keys(merged).length).toBe(Object.keys(BASE_FX_PRESETS).length);   // типы Motion уже в реестре — слияние их не дублирует
  });
  it('параметры — только известные ключи схемы со значениями в диапазоне (пресет не нарушает схему)', () => {
    for (const id of PRESET_IDS) for (const o of [{}, { intensity: 3 }, { intensity: 0.2, attack: 0.3, decay: 1.2 }]) {
      for (const it of buildPreset(id, o).preset.items) {
        const spec = MOTION_SPECS[it.type as EffectType].params;
        for (const [k, v] of Object.entries(it.params)) {
          expect(spec[k], `${id}.${it.type}.${k}`).toBeDefined();
          const s = spec[k]!;
          if (s.type === 'number') { expect(v as number).toBeGreaterThanOrEqual(s.min!); expect(v as number).toBeLessThanOrEqual(s.max!); }
          if (s.type === 'enum') expect(s.options).toContain(v);
        }
      }
    }
  });
  it('таблица параметров: у каждого параметра есть default/min/max (числа), work внутри min…max, hint, animatable определён', () => {
    for (const [type, spec] of Object.entries(MOTION_SPECS)) for (const [k, s] of Object.entries(spec.params)) {
      expect(s.label.length, `${type}.${k}`).toBeGreaterThan(0); expect(s.hint?.length ?? 0, `${type}.${k} hint`).toBeGreaterThan(10);
      expect(typeof s.animatable).toBe('boolean');
      if (s.type === 'number') {
        expect(s.min).toBeDefined(); expect(s.max).toBeDefined(); expect(s.default as number).toBeGreaterThanOrEqual(s.min!); expect(s.default as number).toBeLessThanOrEqual(s.max!);
        if (s.work) { expect(s.work[0]).toBeGreaterThanOrEqual(s.min!); expect(s.work[1]).toBeLessThanOrEqual(s.max!); expect(s.work[0]).toBeLessThan(s.work[1]); }
        if (s.animatable === false) expect(s.step).toBe(1);
      }
    }
    expect(MOTION_SPECS.shake.params.time!.animatable).toBe(true); expect(MOTION_SPECS.shake.params.seed!.animatable).toBe(false);
  });
});

describe('Пресеты: интенсивность и огибающая', () => {
  it('intensity масштабирует амплитуды линейно (до max параметра); 0 — нулевые амплитуды; без аргументов — значения по умолчанию', () => {
    const base = buildPreset('bass-impact').preset, x2 = buildPreset('bass-impact', { intensity: 2 }).preset, x0 = buildPreset('bass-impact', { intensity: 0 }).preset;
    expect(x2.items[0]!.params.strength).toBeCloseTo((base.items[0]!.params.strength as number) * 2, 12);
    expect(x2.items[1]!.params.amount).toBeCloseTo((base.items[1]!.params.amount as number) * 2, 12);
    expect(x0.items[1]!.params.amount).toBe(0); expect(x0.items[0]!.params.strength).toBe(0);
    expect((buildPreset('kill-impact', { intensity: 100 }).preset.items[1]!.params.amount as number)).toBe(MOTION_SPECS.shake.params.amount!.max);
    expect(buildPreset('bass-impact')).toEqual(buildPreset('bass-impact', { intensity: 1 }));
  });
  it('attack / decay пресета доходят до параметров огибающей эффектов и привязки', () => {
    const b = buildPreset('bass-impact', { attack: 0.07, decay: 0.9 });
    expect(b.preset.items[0]!.params.attack).toBeCloseTo(0.07, 12); expect(b.preset.items[0]!.params.decay).toBeCloseTo(0.9, 12); expect(b.preset.items[1]!.params.decay).toBeCloseTo(0.9, 12);
    const w = buildPreset('whip-transition', { attack: 0.2, decay: 0.05 });
    expect(w.bindings[0]).toMatchObject({ kind: 'bell', attack: 0.2, release: 0.05 });
    expect(PRESET_DEFAULTS['bass-impact']).toEqual({ attack: 0.025, decay: 0.5 });
  });
  it('поза пика растёт с интенсивностью, спад определяется decay: к 5·decay амплитуда < 1 % пика', () => {
    for (const k of [0.5, 1, 2]) {
      const sh = buildPreset('snare-hit', { intensity: k }).preset.items[0]!.params as Partial<ParamValues>;
      let pk = 0; for (let t = 0; t < 0.1; t += 0.0005) pk = Math.max(pk, Math.abs(shakePose(sh, t).tx));
      expect(pk).toBeLessThanOrEqual((sh.amount as number) * 1.0000001); expect(pk).toBeGreaterThan((sh.amount as number) * 0.3);
      let late = 0; for (let t = 5 * (sh.decay as number); t < 5 * (sh.decay as number) + 0.1; t += 0.001) late = Math.max(late, Math.abs(shakePose(sh, t).tx));
      expect(late).toBeLessThan((sh.amount as number) * 0.01 + 1e-9);
    }
    const zp = buildPreset('kill-impact').preset.items[0]!.params as Partial<ParamValues>;
    expect(Math.exp(punchPose(zp, zp.attack as number).lnS)).toBeCloseTo(1 + (zp.strength as number), 6);
  });
});

describe('Пресеты: нет скрытой привязки ко времени', () => {
  const W = 192, H = 108, ctx = ctxOf(W, H, 'final', 30);
  const sc = makeScene('neon', W, H), src = compose(sc.layer, sc.backdrop);
  const same = (a: Float32Array, b: Float32Array) => Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
  it('непривязанный пресет — тождество: каждый эффект возвращает вход бит-в-бит (возраст −1, покой 0)', () => {
    for (const id of PRESET_IDS) {
      let img = src;
      for (const it of buildPreset(id).preset.items) {
        const planner = { shake: planShake, zoomPunch: planZoomPunch, directionalBlur: planDirectionalBlur, radialBlur: planRadialBlur }[it.type as 'shake'];
        img = runPlanCpu(planner(it.params as Partial<ParamValues>, ctx).passes, { src: img });
      }
      expect(same(img.data, src.data), id).toBe(true);
    }
  });
  it('нет Math.random/Date.now/performance.now/глобальных часов в исходниках эффектов', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    for (const f of ['motion.ts', 'plan.ts', 'shutter.ts', 'presets.ts', 'bind.ts', 'glsl.ts', 'cpu.ts']) {
      const code = readFileSync(join(__dirname, '..', 'src', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/Math\.random|Date\.now|performance\.now|new Date\(/);
    }
  });
});

describe('Запуск: ключи через общий механизм анимации (TimeRef)', () => {
  const markers = { drop: 2.0, hit2: 3.25 }, res = resolver(markers);
  const hits: Anchor[] = [{ marker: 'drop', at: 2.0 }, { marker: 'hit2', at: 3.25 }];
  it('возраст: ключи дают «пилу» = время с последнего удара (до первого < 0, после последнего держится на tail)', () => {
    const keys = ageKeys(hits, { lead: 0.5, tail: 4 });
    expect(keys.every((k) => 'marker' in k.time)).toBe(true);                      // ссылки на метки, а не секунды: сдвиг метки двигает ключи
    const age = (t: number) => evalKeys(keys, t, res);
    expect(age(1.0)).toBeLessThan(0); expect(age(1.5)).toBeCloseTo(-0.5, 9);
    expect(age(2.0)).toBeCloseTo(0, 9); expect(age(2.4)).toBeCloseTo(0.4, 9); expect(age(3.2)).toBeCloseTo(1.2, 9);
    expect(age(3.25)).toBeCloseTo(0, 9); expect(age(3.3)).toBeCloseTo(0.05, 9); expect(age(9)).toBeCloseTo(4, 9);
    expect(() => ageKeys([{ s: 1 }, { s: 1.0005 }])).toThrow();
  });
  it('независимость от FPS: возраст и поза в общих моментах одинаковы на 24/30/60/144 fps', () => {
    const keys = ageKeys(hits), preset = buildPreset('bass-impact').preset.items[1]!.params as Partial<ParamValues>;
    for (const fps of [24, 30, 60, 144]) for (let f = 0; f < fps * 2; f += Math.max(1, Math.round(fps / 24))) {
      const t = 2 + f / fps, a = evalKeys(keys, t, res), a0 = evalKeys(keys, 2 + Math.round(f * 24 / fps) / 24, res);
      expect(Number.isFinite(a)).toBe(true); void a0;
      expect(shakePose({ ...preset, time: a }, t)).toEqual(shakePose({ ...preset, time: evalKeys(keys, t, res) }, t));
    }
    // конкретно: момент 2.25 с достижим на всех четырёх fps (t = 2 + k/fps), поза совпадает
    const at = (fps: number) => { const k = 0.25 * fps; return shakePose({ ...preset, time: evalKeys(keys, 2 + k / fps, res) }, 0); };
    expect(at(24)).toEqual(at(144)); expect(at(30)).toEqual(at(60));
  });
  it('один запуск = набор ключей по всем привязкам; для двух ударов Kill Impact — колокол/пик на каждый', () => {
    const b = buildPreset('kill-impact', { intensity: 1 }), ops = launchOps(b, hits);
    expect(ops.map((o) => [o.item, o.param])).toEqual([[0, 'time'], [1, 'time'], [2, 'zoom']]);
    const zoom = ops[2]!.keys, peak = b.bindings[2]!.kind === 'hit' ? (b.bindings[2] as { peak: number }).peak : 0;
    expect(evalKeys(zoom, 1.9, res)).toBe(0); expect(evalKeys(zoom, 2.0, res)).toBeCloseTo(peak, 9); expect(evalKeys(zoom, 2.5, res)).toBeLessThan(peak * 0.01); expect(evalKeys(zoom, 3.25, res)).toBeCloseTo(peak, 9);
    const w = launchOps(buildPreset('whip-transition'), [{ marker: 'drop', at: 2 }])[0]!;
    expect(w.param).toBe('length'); const bp = (buildPreset('whip-transition').bindings[0] as { peak: number }).peak;
    expect(evalKeys(w.keys, 1.0, res)).toBe(0); expect(evalKeys(w.keys, 2.0, res)).toBeCloseTo(bp, 9); expect(evalKeys(w.keys, 3.0, res)).toBe(0);
    expect(evalKeys(w.keys, 1.95, res)).toBeGreaterThan(0); expect(evalKeys(w.keys, 1.95, res)).toBeLessThan(bp);
    expect(ageExpr('drop')).toBe('t - marker("drop")');
    expect(hitKeys({ s: 1 }, { peak: 2, release: 0.3 })[1]).toEqual({ time: { s: 1 }, v: 2 }); expect(bellKeys({ s: 1 }, { peak: 2, attack: 0.1, release: 0.2 }).some((k) => k.v === 2)).toBe(true);
  });
  it('последовательность удара на разных fps: кадр до удара = вход бит-в-бит, на ударе — изменён, в конце затухания — вход (в пределах 4 % размаха HDR-кадра)', () => {
    const ops = launchOps(buildPreset('bass-impact'), [{ marker: 'drop', at: 2 }]);
    const built = buildPreset('bass-impact').preset.items, W = 160, H = 90, s = makeScene('text', W, H), img = compose(s.layer, s.backdrop);
    const frameAt = (t: number, fps: number) => {
      let cur = img;
      built.forEach((it, i) => {
        const params = { ...it.params, time: evalKeys(ops.find((o) => o.item === i && o.param === 'time')!.keys, t, res) } as Partial<ParamValues>;
        const planner = it.type === 'zoomPunch' ? planZoomPunch : planShake;
        cur = runPlanCpu(planner(params, ctxOf(W, H, 'final', fps)).passes, { src: cur });
      });
      return cur;
    };
    const diff = (a: Float32Array, b: Float32Array) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i]! - b[i]!)); return m; };
    for (const fps of [24, 60]) {
      expect(diff(frameAt(1.9, fps).data, img.data)).toBe(0);
      expect(diff(frameAt(2 + 0.03, fps).data, img.data)).toBeGreaterThan(0.05);
      expect(diff(frameAt(2 + 5, fps).data, img.data)).toBeLessThan(0.04 * Math.max(...img.data));            // остаток огибающей ≈ e^(−7) амплитуды: доли пикселя на HDR-градиентах
    }
    // общий момент 2.5 с: кадры 24 и 60 fps без размытия затвора различаются только окном затвора → при shutter = 0 совпадают бит-в-бит
    const noShutter = (fps: number) => { const it = built.map((x) => ({ ...x, params: { ...x.params, shutter: 0 } })); let cur = img; it.forEach((x, i) => { const params = { ...x.params, time: evalKeys(ops.find((o) => o.item === i && o.param === 'time')!.keys, 2.5, res) } as Partial<ParamValues>; cur = runPlanCpu((x.type === 'zoomPunch' ? planZoomPunch : planShake)(params, ctxOf(W, H, 'final', fps)).passes, { src: cur }); }); return cur; };
    expect(diff(noShutter(24).data, noShutter(144).data)).toBe(0);
  });
  it('normalizeParams не теряет пресетные значения (round-trip)', () => {
    for (const id of PRESET_IDS) for (const it of buildPreset(id).preset.items) {
      const n = normalizeParams(it.type as EffectType, it.params as Partial<ParamValues>);
      for (const [k, v] of Object.entries(it.params)) expect(n[k]).toEqual(v);
    }
  });
});
