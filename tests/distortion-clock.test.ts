/**
 * Ударные пресеты Distortion FX (Shockwave, Beat Distortion) и время: удар попадает в метку/плейхед РОДИТЕЛЬСКОГО таймлайна
 * при скорости 400 %, speed ramp, реверсе, стоп-кадре и смещении времени шота; время исходника клипа отдельно.
 */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { launchDistortionPreset } from '../src/core/distortion/launch.js';
import { effectTime } from '../src/core/distortion/plan.js';
import { Store } from '../src/core/store.js';

type Cmd = Record<string, unknown>;
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, commands: Cmd[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));

function project(shotParams: Cmd[] = []) {
  const s = new Store(createProject({ duration: 20, bpm: 120 }));
  run(s, [
    { type: 'add_media', media: { id: 'v1', name: 'клип.mp4', file: '/clips/клип.mp4', kind: 'video', w: 64, h: 36, dur: 10, fps: 30, alpha: false, audio: false } },
    { type: 'add_shot', id: 'a', name: 'шот', start: { s: 2 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'ml', type: 'media', name: 'клип', source: 'media:v1' } },
    { type: 'add_marker', marker: { id: 'k1', time: { s: 4 }, name: 'kick' } },
    ...shotParams,
  ]);
  return s;
}
const launch = (s: Store, preset: string, hits: ({ marker: string } | { s: number })[], target = 'shots/a/layers/ml') => {
  const r = launchDistortionPreset(s.doc, preset, target, hits, {});
  if (!r.ok) throw new Error(r.error);
  run(s, r.commands as unknown as Cmd[]);
  return r;
};
const layerAt = (s: Store, t: number) => frameShot(evaluate(s.doc, t), 'a')!.layers[0]!;
const radius = (s: Store, t: number, id = 'shockwave-1') => Number(layerAt(s, t).stack.find((i) => i.id === id)!.params.radius);
const amount = (s: Store, t: number, id = 'beat-distortion-1') => Number(layerAt(s, t).stack.find((i) => i.id === id)!.params.amount);

const WARPS: [string, Cmd[]][] = [
  ['без изменения времени', []],
  ['скорость шота 400 %', [{ type: 'set_param', target: 'shots/a/params/speed', value: 400 }]],
  ['speed ramp шота (100 → 500 %)', [{ type: 'set_keys', target: 'shots/a/params/speed', keys: [{ time: { s: 2 }, v: 100 }, { time: { s: 8 }, v: 500 }] }]],
  ['реверс шота (−100 %)', [{ type: 'set_param', target: 'shots/a/params/speed', value: -100 }]],
  ['стоп-кадр шота (0 %)', [{ type: 'set_param', target: 'shots/a/params/speed', value: 0 }]],
  ['смещение времени шота', [{ type: 'set_param', target: 'shots/a/params/timeOffset', value: 1.5 }]],
];

describe('Shockwave и Beat Distortion стартуют в метке родительского таймлайна при любой скорости шота', () => {
  for (const [name, warp] of WARPS) {
    it(name, () => {
      const s = project(warp);
      launch(s, 'shockwave', [{ marker: 'k1' }]);
      expect(s.doc.shots[0]!.layers[0]!.stack.every((i) => i.params.clock?.value === 'track')).toBe(true);
      // радиус фронта растёт линейно по времени ТРЕКА от метки (4 с): 1700 px за 0.7 с
      for (const t of [4.1, 4.2, 4.5]) expect(radius(s, t), `${name} @${t}`).toBeCloseTo(((t - 4) / 0.7) * 1700, 2);
      expect(radius(s, 3.9)).toBe(0);
      expect(radius(s, 4.7)).toBeCloseTo(1700, 2);
      const b = project(warp);
      launch(b, 'beat-distortion', [{ marker: 'k1' }]);
      expect(amount(b, 3.9)).toBe(0);
      expect(amount(b, 4)).toBeGreaterThan(40);                         // пик ровно на метке
      expect(amount(b, 4.5)).toBeLessThan(0.5);                         // затух за 0.35 с
    });
  }

  it('контроль: с часами «scene» (без track) на ускоренном шоте удар уезжает', () => {
    const s = project(WARPS[1]![1]);
    launch(s, 'shockwave', [{ marker: 'k1' }]);
    for (const it of s.doc.shots[0]!.layers[0]!.stack) run(s, [{ type: 'set_param', target: `shots/a/layers/ml/stack/${it.id}/params/clock`, value: 'scene' }]);
    expect(Math.abs(radius(s, 4.2) - (0.2 / 0.7) * 1700)).toBeGreaterThan(300);
  });

  it('время исходника отдельно: у клипа свой ход (400 %/стоп), фронт по метке от него не зависит', () => {
    const s = project();
    launch(s, 'shockwave', [{ marker: 'k1' }]);
    const before = radius(s, 4.3);
    run(s, [{ type: 'set_param', target: 'shots/a/layers/ml/params/speed', value: 400 }]);
    expect(radius(s, 4.3)).toBeCloseTo(before, 9);
    run(s, [{ type: 'set_param', target: 'shots/a/layers/ml/params/speed', value: 0 }]);
    expect(layerAt(s, 5).time).toBeCloseTo(layerAt(s, 4).time!, 9);      // файл стоит
    expect(radius(s, 4.3)).toBeCloseTo(before, 9);                         // а волна идёт
  });

  it('несколько ударов в ramp: рост заново от каждой метки, без наложения хвостов', () => {
    const s = project(WARPS[2]![1]);
    run(s, [{ type: 'add_marker', marker: { id: 'k2', time: { s: 4.4 }, name: 'kick 2' } }]);
    launch(s, 'shockwave', [{ marker: 'k1' }, { marker: 'k2' }]);
    expect(radius(s, 4.3)).toBeCloseTo((0.3 / 0.7) * 1700, 2);
    expect(radius(s, 4.4)).toBeCloseTo(0, 2);                              // сброс в метку k2
    expect(radius(s, 4.5)).toBeCloseTo((0.1 / 0.7) * 1700, 2);
  });

  it('удар на плейхеде ({s} родительского таймлайна) и на шоте целиком (post)', () => {
    const s = project(WARPS[3]![1]);
    launch(s, 'shockwave', [{ s: 6 }], 'shots/a');
    const post = frameShot(evaluate(s.doc, 6.35), 'a')!.post.find((i) => i.id === 'shockwave-1')!;
    expect(Number(post.params.radius)).toBeCloseTo(850, 2);
  });

  it('непрерывные эффекты живут по тем же часам: track — родительский таймлайн, scene — время сцены шота', () => {
    // при скорости шота 400 %, scene-время идёт в 4 раза быстрее трека
    const s = project(WARPS[1]![1]);
    const sceneAt = (t: number) => frameShot(evaluate(s.doc, t), 'a')!.time;
    expect(sceneAt(6) - sceneAt(5)).toBeCloseTo(4, 6);
    expect(effectTime(0, 'scene', 5, sceneAt(5))).toBeCloseTo(sceneAt(5), 9);
    expect(effectTime(0, 'track', 5, sceneAt(5))).toBe(5);
    // реверс: scene-время убывает, track — растёт; стоп-кадр: scene стоит
    const rev = project(WARPS[3]![1]);
    expect(frameShot(evaluate(rev.doc, 6), 'a')!.time).toBeLessThan(frameShot(evaluate(rev.doc, 5), 'a')!.time);
    const frozen = project(WARPS[4]![1]);
    expect(frameShot(evaluate(frozen.doc, 6), 'a')!.time).toBeCloseTo(frameShot(evaluate(frozen.doc, 5), 'a')!.time, 9);
  });
});
