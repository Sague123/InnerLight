/** Этап 25C: временной Motion Blur как локальный эффект слоя — выборки затвора, время файла при ускорении/реверсе/стопе, интеграция в реестр. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { getSpec as get, checkValue } from '../src/core/registry.js';
import { planMotionBlur } from '../src/core/motion/plan.js';
import { temporalTaps } from '../src/core/motion/temporal.js';
import { defaultsOf, type ParamValues } from '../src/core/motion/params.js';
import { timePresetCommands } from '../src/app/renderer/time-presets.js';
import { CHAIN_FX, POST_CHAIN_ONLY } from '../src/app/renderer/render/fx-chain.js';

const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, commands: unknown[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));
const ctx: { fps: number; duration: number; quality: 'final' | 'preview' | 'draft'; globalShutter?: boolean } = { fps: 30, duration: 20, quality: 'final' };

function store() {
  const s = new Store(createProject({ duration: 20, bpm: 120 }));
  run(s, [
    { type: 'add_media', media: { id: 'v1', name: 'клип.mp4', file: '/clips/клип.mp4', kind: 'video', w: 64, h: 36, dur: 10, fps: 30, alpha: false, audio: false } },
    { type: 'add_shot', id: 'a', name: 'шот', start: { s: 2 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'ml', type: 'media', name: 'клип', source: 'media:v1' } },
  ]);
  return s;
}
const fileAt = (s: Store, t: number) => frameShot(evaluate(s.doc, t), 'a')!.layers[0]!.time!;
const taps = (over: Partial<ParamValues> = {}, t = 4, c: Partial<typeof ctx> = {}) => temporalTaps({ ...defaultsOf('motionBlur'), ...over }, { ...ctx, ...c }, t);

describe('Motion Blur: регистрация', () => {
  it('локальный эффект слоя: в реестре, в цепочке, но не в посте шота', () => {
    const d = get('effect', 'motionBlur');
    expect(d?.fx?.targets).toEqual(['layer']);
    expect(d?.fx?.alpha).toBe('premultiplied');
    expect(CHAIN_FX.has('motionBlur')).toBe(true);
    expect(POST_CHAIN_ONLY.has('motionBlur')).toBe(false);
    expect(checkValue(d!.params.shutterAngle!, 180)).toBeNull();
    expect(get('effect', 'blur')).toBeTruthy();      // старые blur / zoomBlur не тронуты
    expect(get('effect', 'zoomBlur')).toBeTruthy();
  });
});

describe('Motion Blur: выборки затвора', () => {
  it('совпадают с планом прототипа (моменты и веса), Σw = 1', () => {
    for (const profile of ['box', 'triangle', 'gaussian'] as const) {
      const p = { ...defaultsOf('motionBlur'), profile, samples: 12, shutterAngle: 270, shutterPhase: -45 };
      const plan = planMotionBlur(p, { width: 64, height: 36, quality: 'final', fps: 30 }, 4, { clamp: [0, 20] });
      const k = temporalTaps(p, ctx, 4);
      expect(k.identity).toBe(false);
      expect(k.times).toEqual(plan.samples.times);
      k.weights.forEach((w, i) => expect(w).toBeCloseTo(plan.weights[i]!, 12));
      expect(k.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    }
  });

  it('интенсивность < 1 добавляет чёткий кадр в момент t с весом 1 − intensity', () => {
    const k = taps({ intensity: 0.4, samples: 8 });
    expect(k.times).toHaveLength(9);
    expect(k.times[8]).toBe(4);
    expect(k.weights[8]).toBeCloseTo(0.6, 12);
    expect(k.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });

  it('тождественные случаи: угол 0, одна выборка, интенсивность 0 — и глобальный затвор экспорта (нет двойного размытия)', () => {
    expect(taps({ shutterAngle: 0 }).identity).toBe(true);
    expect(taps({ samples: 1 }).identity).toBe(true);
    expect(taps({ intensity: 0 }).identity).toBe(true);
    expect(taps({}, 4, { globalShutter: true }).identity).toBe(true);
    expect(taps({}).identity).toBe(false);
  });

  it('качество: превью — половина выборок (не меньше 3), черновик — четверть; финал — все', () => {
    expect(taps({ samples: 16 }, 4, { quality: 'final' }).times).toHaveLength(16);
    expect(taps({ samples: 16 }, 4, { quality: 'preview' }).times).toHaveLength(8);
    expect(taps({ samples: 16 }, 4, { quality: 'draft' }).times).toHaveLength(4);
    expect(taps({ samples: 4 }, 4, { quality: 'draft' }).times).toHaveLength(3);
  });

  it('края: выборки прижаты к [0, длительность], как подкадры экспорта', () => {
    const a = taps({ shutterAngle: 720, shutterPhase: -360, samples: 8 }, 0);
    expect(Math.min(...a.times)).toBe(0);
    const b = taps({ shutterAngle: 720, shutterPhase: 0, samples: 8 }, 20);
    expect(Math.max(...b.times)).toBe(20);
  });
});

describe('Motion Blur: время слоя в выборках (ускорение, реверс, стоп-кадр)', () => {
  const tk = (over: Partial<ParamValues> = {}, t = 4) => taps({ samples: 8, shutterAngle: 360, shutterPhase: -180, ...over }, t).times;

  it('без изменения времени файл идёт со скоростью трека', () => {
    const s = store(); const ts = tk();
    const f = ts.map((t) => fileAt(s, t));
    for (let i = 1; i < f.length; i++) expect(f[i]! - f[i - 1]!).toBeCloseTo(ts[i]! - ts[i - 1]!, 9);
  });

  it('стоп-кадр: все выборки показывают один и тот же момент файла — размывать нечего', () => {
    const s = store();
    run(s, timePresetCommands(s.doc, 'shots/a/layers/ml', 'freeze', 4)!);
    const f = tk({}, 6).map((t) => fileAt(s, t));
    expect(new Set(f.map((x) => x.toFixed(6))).size).toBe(1);
  });

  it('реверс: момент файла убывает по ходу окна, скорость файла равна скорости трека', () => {
    const s = store();
    run(s, timePresetCommands(s.doc, 'shots/a/layers/ml', 'reverse', 4)!);
    const ts = tk({}, 5), f = ts.map((t) => fileAt(s, t));
    for (let i = 1; i < f.length; i++) { expect(f[i]!).toBeLessThan(f[i - 1]!); expect(f[i - 1]! - f[i]!).toBeCloseTo(ts[i]! - ts[i - 1]!, 6); }
  });

  it('ускорение 400 %: шаг по файлу в 4 раза больше шага по треку (длина размытия растёт сама)', () => {
    const s = store();
    run(s, [{ type: 'set_param', target: 'shots/a/layers/ml/params/speed', value: 400 }]);
    const ts = tk({}, 4), f = ts.map((t) => fileAt(s, t));
    for (let i = 1; i < f.length; i++) expect((f[i]! - f[i - 1]!) / (ts[i]! - ts[i - 1]!)).toBeCloseTo(4, 6);
  });

  it('плавная смена скорости (ключи): шаг по файлу меняется внутри окна, а не берётся из момента t', () => {
    const s = store();
    run(s, [{ type: 'set_keys', target: 'shots/a/layers/ml/params/speed', keys: [{ time: { s: 2 }, v: 100 }, { time: { s: 8 }, v: 500 }] }]);
    const ts = tk({ shutterAngle: 720, shutterPhase: -360 }, 5), f = ts.map((t) => fileAt(s, t));
    const rate = (i: number) => (f[i]! - f[i - 1]!) / (ts[i]! - ts[i - 1]!);
    expect(rate(f.length - 1)).toBeGreaterThan(rate(1));
  });
});
