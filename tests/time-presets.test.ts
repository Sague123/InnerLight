/** Этап 18: пресеты «Времени» — стоп-кадр, реверс, бумеранг, слоумо на дроп. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { timePresetCommands } from '../src/app/renderer/time-presets.js';
import { speedLabel } from '../src/app/renderer/timeline-math.js';

const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, commands: unknown[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));

function store() {
  const s = new Store(createProject({ duration: 20, bpm: 120 }));
  run(s, [
    { type: 'add_media', media: { id: 'v1', name: 'клип.mp4', file: '/clips/клип.mp4', kind: 'video', w: 64, h: 36, dur: 10, fps: 30, alpha: false, audio: false } },
    { type: 'add_shot', id: 'a', name: 'шот', start: { s: 2 }, end: { s: 6 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'ml', type: 'media', name: 'клип', source: 'media:v1' } },
  ]);
  return s;
}
const fileAt = (s: Store, t: number) => frameShot(evaluate(s.doc, t), 'a')!.layers[0]!.time!;

describe('пресеты времени', () => {
  it('стоп-кадр с плейхеда, реверс от последнего кадра, бумеранг', () => {
    const s = store();
    run(s, timePresetCommands(s.doc, 'shots/a/layers/ml', 'freeze', 3)!);
    expect(fileAt(s, 2.5)).toBeCloseTo(0.5);
    expect(fileAt(s, 5)).toBeCloseTo(1, 3);
    const t = store();
    run(t, timePresetCommands(t.doc, 'shots/a/layers/ml', 'reverse', 3)!);
    expect(fileAt(t, 2)).toBeCloseTo(4, 3);
    expect(fileAt(t, 5)).toBeCloseTo(1, 3);
    const u = store();
    run(u, timePresetCommands(u.doc, 'shots/a/layers/ml', 'boomerang', 3)!);
    expect(fileAt(u, 4)).toBeCloseTo(2, 3);
    expect(fileAt(u, 5.99)).toBeCloseTo(0.01, 2);
    expect(timePresetCommands(u.doc, 'shots/a/layers/ml', 'freeze', 9)).toBeNull();
  });

  it('слоумо на дроп: ключи на долях вокруг плейхеда, 25 % на доле; подпись на клипе', () => {
    const s = store();
    expect(speedLabel(s.doc.shots[0]!)).toBe('');
    run(s, timePresetCommands(s.doc, 'shots/a', 'drop', 4.1)!);
    const keys = s.doc.shots[0]!.params.speed!.keys;
    expect(keys.map((k) => k.time)).toEqual([{ beat: 4 }, { beat: 7 }, { beat: 8 }, { beat: 12 }]);
    expect(keys.map((k) => k.v)).toEqual([100, 200, 25, 100]);
    expect(speedLabel(s.doc.shots[0]!)).toBe(' ~%');
    run(s, [{ type: 'set_keys', target: 'shots/a/params/speed', keys: [] }, { type: 'set_param', target: 'shots/a/params/speed', value: 50 }]);
    expect(speedLabel(s.doc.shots[0]!)).toBe(' 50%');
  });
});
