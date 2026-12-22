/**
 * Музыкальные пресеты Motion FX и время: удар попадает в момент на РОДИТЕЛЬСКОМ таймлайне (метка, плейхед) при любой скорости шота —
 * 400 %, speed ramp, реверс, стоп-кадр. Время исходника клипа (media.time) и время музыкального удара разделены. Смещение метки двигает удар.
 */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { launchMotionPreset } from '../src/core/motion/launch.js';
import { Store } from '../src/core/store.js';

type Cmd = Record<string, unknown>;
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, commands: Cmd[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));

/** Реальный клип (видео, 10 с, 30 к/с) на шоте 2…8 с родительского таймлайна; метка k1 на 4 с. */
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
const launch = (s: Store, hits: ({ marker: string } | { s: number })[], target = 'shots/a/layers/ml') => {
  const r = launchMotionPreset(s.doc, 'bass-impact', target, hits, { intensity: 1 });
  if (!r.ok) throw new Error(r.error);
  run(s, r.commands as unknown as Cmd[]);
  return r;
};
const layerAt = (s: Store, t: number) => frameShot(evaluate(s.doc, t), 'a')!.layers[0]!;
/** «Возраст удара» эффекта (секунды после удара) и сила Zoom Punch на момент t трека. */
const ageAt = (s: Store, t: number, id = 'bass-impact-1') => Number(layerAt(s, t).stack.find((i) => i.id === id)!.params.time);

const WARPS: [string, Cmd[]][] = [
  ['без изменения времени', []],
  ['скорость шота 400 %', [{ type: 'set_param', target: 'shots/a/params/speed', value: 400 }]],
  ['speed ramp шота (100 → 500 %)', [{ type: 'set_keys', target: 'shots/a/params/speed', keys: [{ time: { s: 2 }, v: 100 }, { time: { s: 8 }, v: 500 }] }]],
  ['реверс шота (−100 %)', [{ type: 'set_param', target: 'shots/a/params/speed', value: -100 }]],
  ['стоп-кадр шота (0 %)', [{ type: 'set_param', target: 'shots/a/params/speed', value: 0 }]],
  ['смещение времени шота', [{ type: 'set_param', target: 'shots/a/params/timeOffset', value: 1.5 }]],
];

describe('удар на метке попадает в момент родительского таймлайна при любой скорости шота', () => {
  for (const [name, warp] of WARPS) {
    it(name, () => {
      const s = project(warp);
      launch(s, [{ marker: 'k1' }]);
      const stack = s.doc.shots[0]!.layers[0]!.stack;
      expect(stack.every((i) => i.params.clock?.value === 'track')).toBe(true);
      // возраст удара растёт ровно со временем трека от метки (4 с), а не со временем сцены
      for (const t of [4, 4.25, 5, 6.5]) expect(ageAt(s, t), `${name} @${t}`).toBeCloseTo(t - 4, 6);
      expect(ageAt(s, 3.99)).toBeLessThanOrEqual(0.0101);
    });
  }

  it('контроль: с часами «scene» (поведение до этого коммита) на ускоренном шоте удар уезжает', () => {
    const s = project(WARPS[1]![1]);
    launch(s, [{ marker: 'k1' }]);
    for (const it of s.doc.shots[0]!.layers[0]!.stack) run(s, [{ type: 'set_param', target: `shots/a/layers/ml/stack/${it.id}/params/clock`, value: 'scene' }]);
    expect(Math.abs(ageAt(s, 5) - 1)).toBeGreaterThan(0.5);
  });

  it('время исходника отдельно: у клипа свой ход (400 %/реверс/стоп), удар по метке от него не зависит', () => {
    const s = project();
    launch(s, [{ marker: 'k1' }]);
    const before = ageAt(s, 5.5);
    run(s, [{ type: 'set_param', target: 'shots/a/layers/ml/params/speed', value: 400 }]);
    expect(ageAt(s, 5.5)).toBeCloseTo(before, 9);
    expect(layerAt(s, 5.5).time).toBeGreaterThan(layerAt(s, 4).time! + 5);       // файл при этом идёт в 4 раза быстрее
    run(s, [{ type: 'set_param', target: 'shots/a/layers/ml/params/speed', value: 0 }]);
    expect(layerAt(s, 5.5).time).toBeCloseTo(layerAt(s, 4).time!, 9);             // стоп-кадр файла
    expect(ageAt(s, 5.5)).toBeCloseTo(before, 9);                                // а удар идёт
  });

  it('смещение метки перемещает удар (ключи привязаны к метке, а не к секундам)', () => {
    const s = project(WARPS[2]![1]);
    launch(s, [{ marker: 'k1' }]);
    expect(ageAt(s, 5)).toBeCloseTo(1, 6);
    run(s, [{ type: 'set_marker', marker: 'k1', time: { s: 5 } }]);
    expect(ageAt(s, 5)).toBeLessThanOrEqual(0.0101);                              // удар теперь на 5 с
    expect(ageAt(s, 5.5)).toBeCloseTo(0.5, 6);
    expect(ageAt(s, 4.5)).toBeLessThanOrEqual(0.0101);
  });

  it('удар на плейхеде ({s} родительского таймлайна) и на шоте целиком (post)', () => {
    const s = project(WARPS[3]![1]);
    launch(s, [{ s: 6 }], 'shots/a');
    const post = frameShot(evaluate(s.doc, 7), 'a')!.post.find((i) => i.id === 'bass-impact-1')!;
    expect(Number(post.params.time)).toBeCloseTo(1, 6);
  });

  it('несколько ударов: возраст сбрасывается на каждом, в том числе внутри ramp', () => {
    const s = project(WARPS[2]![1]);
    run(s, [{ type: 'add_marker', marker: { id: 'k2', time: { s: 6 }, name: 'kick 2' } }]);
    launch(s, [{ marker: 'k1' }, { marker: 'k2' }]);
    expect(ageAt(s, 5.9)).toBeCloseTo(1.9, 6);
    expect(ageAt(s, 6.5)).toBeCloseTo(0.5, 6);
  });

  it('существующая анимация и TimeRef не тронуты: эффект без «track» идёт по времени сцены, ключи в {s}/{marker} разрешаются как раньше', () => {
    const s = project(WARPS[1]![1]);
    run(s, [
      { type: 'add_stack', target: 'shots/a/layers/ml', item: { id: 'zp', type: 'zoomPunch', params: {} } },
      { type: 'set_keys', target: 'shots/a/layers/ml/stack/zp/params/strength', keys: [{ time: { s: 2 }, v: 0 }, { time: { marker: 'k1', offset: 0 }, v: 1 }] },
    ]);
    const strength = (t: number) => Number(layerAt(s, t).stack.find((i) => i.id === 'zp')!.params.strength);
    // шот 400 %: время сцены = 2 + 4·(t − 2); ключ на 4 с сцены достигается на 2.5 с трека
    expect(strength(2.5)).toBeCloseTo(1, 6);
    expect(strength(2.25)).toBeCloseTo(0.5, 6);
  });
});
