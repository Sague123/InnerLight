/** Этап 18: «Время» — скорость и ремап у шота и медиа; реакции на звук — по реальному времени. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { evaluate, frameShot } from '../src/core/evaluate.js';
import { Project } from '../src/core/schema.js';
import { Store } from '../src/core/store.js';
import { clearWarpCache, integrate, remapToSpeed, speedToRemap } from '../src/core/timewarp.js';

const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, ...commands: unknown[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));

/** Шот «a» [2, 10] со слоем, у которого scale = время сцены − 2 (ключи 0 → 8 на краях шота): scale показывает время сцены. */
function store() {
  const s = new Store(createProject({ duration: 20, bpm: 120 }));
  run(s,
    { type: 'add_shot', id: 'a', name: 'шот', start: { s: 2 }, end: { s: 10 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'tx', type: 'text3d', name: 'текст' } },
    { type: 'set_keys', target: 'shots/a/layers/tx/params/scale', keys: [{ time: { s: 2 }, v: 0, ease: 'linear' }, { time: { s: 10 }, v: 8, ease: 'linear' }] });
  return s;
}
const scene = (s: Store, t: number, shot = 'a') => {
  const f = frameShot(evaluate(s.doc, t), shot)!;
  return { local: f.local, time: f.time, scale: f.layers.find((l) => l.type === 'text3d')!.params.scale as number, layers: f.layers };
};

describe('интеграл скорости', () => {
  it('Симпсон по таблице: парабола и ступенька на ключе — точно', () => {
    clearWarpCache();
    expect(integrate('лин', (x) => 1 - x / 8, 4)).toBeCloseTo(3, 9);
    // ступенька (ключ «стоп») посреди шага таблицы: с разбивкой по ключу — точно
    const step = (x: number) => (x < 1.003 ? 1 : 0.5);
    expect(integrate('ступенька', step, 3, [1.003])).toBeCloseTo(1.003 + 0.5 * 1.997, 8);
    // До начала интеграл следует той же кривой, включая ключи за видимым краем.
    expect(integrate('лин', (x) => 1 - x / 8, -1)).toBeCloseTo(-1.0625);
    expect(integrate('скрытая ступенька', (x) => (x < -0.503 ? 2 : 1), -1, [-0.503])).toBeCloseTo(-1.497, 8);
  });

  it('скорость → ремап: линейная скорость даёт точную параболу, обратно — те же значения', () => {
    const speed = (x: number) => 1 - x / 8;
    const R = (x: number) => 5 + x - (x * x) / 16;
    const keys = speedToRemap([0, 4], R, speed);
    expect(keys).toHaveLength(2);
    expect(keys[0]!.ease).toBe('bezier');
    // кубический Безье с x-ручками 1/3 и 2/3 и y по Эрмиту — сама парабола
    const [y1, y2] = [keys[0]!.out![1], keys[1]!.in![1]];
    for (const q of [0.1, 0.5, 0.9]) {
      const m = 1 - q, y = 3 * m * m * q * y1 + 3 * m * q * q * y2 + q * q * q;
      expect(5 + (keys[1]!.v - keys[0]!.v) * y).toBeCloseTo(R(4 * q), 6);
    }
    // прямой ремап → постоянная скорость ключом «стоп»
    const sp = remapToSpeed([{ s: 0, v: 0, ease: 'linear' }, { s: 2, v: 1, ease: 'linear' }], (x) => x / 2);
    expect(sp[0]).toMatchObject({ s: 0, v: 0.5, ease: 'hold' });
  });
});

describe('«Время» шота', () => {
  it('скорость 50 %: вся сцена идёт вдвое медленнее, стоп-кадр и реверс', () => {
    const s = store();
    run(s, { type: 'set_param', target: 'shots/a/params/speed', value: 50 });
    expect(scene(s, 6).scale).toBeCloseTo(2);
    expect(scene(s, 6).local).toBeCloseTo(2);
    run(s, { type: 'set_param', target: 'shots/a/params/speed', value: 0 });
    expect(scene(s, 9).scale).toBeCloseTo(0);
    run(s, { type: 'set_param', target: 'shots/a/params/speed', value: -100 });
    expect(scene(s, 3).local).toBeCloseTo(-1);
  });

  it('кривая скорости 100 → 50 %: время сцены — интеграл', () => {
    const s = store();
    run(s, { type: 'set_keys', target: 'shots/a/params/speed', keys: [{ time: { s: 2 }, v: 100, ease: 'linear' }, { time: { s: 6 }, v: 50, ease: 'linear' }] });
    expect(scene(s, 4).scale).toBeCloseTo(2 - 4 / 16, 5);
    expect(scene(s, 6).scale).toBeCloseTo(3, 5);
    expect(scene(s, 8).scale).toBeCloseTo(4, 5); // после последнего ключа — 50 %
  });

  it('переключение скорость ↔ ремап пересчитывает кривую: кадр тот же; одним undo назад', () => {
    const s = store();
    run(s, { type: 'set_keys', target: 'shots/a/params/speed', keys: [{ time: { s: 2 }, v: 100, ease: 'linear' }, { time: { s: 5 }, v: 25, ease: 'linear' }, { time: { s: 8 }, v: 150, ease: 'ease' }] });
    const ts = Array.from({ length: 32 }, (_, i) => 2 + i * 0.25);
    const before = ts.map((t) => scene(s, t).scale);
    run(s, { type: 'set_time_mode', target: 'shots/a', mode: 'remap' });
    expect(s.doc.shots[0]!.params.timeMode!.value).toBe('remap');
    const remap = ts.map((t) => scene(s, t).scale);
    remap.forEach((v, i) => expect(Math.abs(v - before[i]!)).toBeLessThan(2e-4));
    run(s, { type: 'set_time_mode', target: 'shots/a', mode: 'speed' });
    const back = ts.map((t) => scene(s, t).scale);
    // ремап с плавными отрезками → скорость приближённо (несколько ключей на отрезок)
    back.forEach((v, i) => expect(Math.abs(v - before[i]!)).toBeLessThan(5e-3));
    s.undo();
    expect(s.doc.shots[0]!.params.timeMode!.value).toBe('remap');
    expect(Project.safeParse(s.doc).success).toBe(true);
  });

  it('триггер, доли в выражении и слова песни — по реальному времени, ключи и wiggle — по времени сцены', () => {
    const s = store();
    run(s,
      { type: 'set_param', target: 'shots/a/params/speed', value: 50 },
      { type: 'add_behavior', target: 'shots/a/layers/tx/params/opacity', behavior: { type: 'trigger', params: { source: 'times', times: [6], amount: 1, attack: 0, release: 0.05 } } },
      { type: 'set_param', target: 'shots/a/layers/tx/params/opacity', value: 0 },
      { type: 'set_expr', target: 'shots/a/layers/tx/params/rotation', expr: '[beat, local, t]' });
    const at = (t: number) => scene(s, t).layers[0]!.params;
    // удар в реальный момент 6 с: в момент 6 — полная сила, хотя сцена в этот момент на 4 с
    expect(at(6.001).opacity as number).toBeGreaterThan(0.9);
    expect(at(5.99).opacity as number).toBeLessThan(0.01);
    // 120 BPM: доля 12 в реальный момент 6 с; local и t — время сцены
    const [beat, local, t] = at(6).rotation as number[];
    expect(beat).toBeCloseTo(12);
    expect(local).toBeCloseTo(2);
    expect(t).toBeCloseTo(4);
  });

  it('разрез и подрезка замедленного шота: сцена не прыгает', () => {
    const s = store();
    run(s, { type: 'set_keys', target: 'shots/a/params/speed', keys: [{ time: { s: 2 }, v: 100, ease: 'linear' }, { time: { s: 6 }, v: 50, ease: 'linear' }] });
    const want = (t: number) => scene(s, t).scale;
    const w5 = want(5), w7 = want(7), w9 = want(9);
    run(s, { type: 'split_shot', shot: 'a', at: 6, newId: 'b' });
    expect(scene(s, 5).scale).toBeCloseTo(w5, 5);
    expect(scene(s, 7, 'b').scale).toBeCloseTo(w7, 4);
    run(s, { type: 'set_shot', shot: 'b', start: { s: 8 } });
    expect(scene(s, 9, 'b').scale).toBeCloseTo(w9, 4);
    // ремап: момент шота отсчитывается от начала — подрезка правит сдвиг
    run(s, { type: 'set_time_mode', target: 'shots/b', mode: 'remap' });
    const r9 = scene(s, 9, 'b').scale;
    run(s, { type: 'set_shot', shot: 'b', start: { s: 8.5 } });
    expect(scene(s, 9, 'b').scale).toBeCloseTo(r9, 4);
  });

  it('подрезка и возврат границ сохраняют кривую Безье, скрытые ключи и время сцены при реверсе', () => {
    const s = store();
    run(s, { type: 'set_keys', target: 'shots/a/params/speed', keys: [
      { id: 'k1', time: { s: 2 }, v: 150, ease: 'bezier', out: [0.2, 0.1] },
      { id: 'k2', time: { s: 5 }, v: -100, ease: 'linear', in: [0.8, 0.9] },
      { id: 'k3', time: { s: 8 }, v: 200, ease: 'linear' },
    ] });
    const original = structuredClone(s.doc.shots[0]!.params.speed!.keys);
    const moments = [4.25, 5.25, 6.25, 7.25];
    const before = moments.map((t) => scene(s, t).time);
    run(s, { type: 'set_shot', shot: 'a', start: { s: 4 }, end: { s: 8.5 } });
    expect(s.doc.shots[0]!.params.speed!.keys).toEqual(original);
    moments.forEach((t, i) => expect(scene(s, t).time).toBeCloseTo(before[i]!, 3));
    run(s, { type: 'set_shot', shot: 'a', start: { s: 2 }, end: { s: 10 } });
    expect(s.doc.shots[0]!.params.speed!.keys).toEqual(original);
    moments.forEach((t, i) => expect(scene(s, t).time).toBeCloseTo(before[i]!, 3));
    expect(s.undo().ok).toBe(true);
    expect(s.doc.shots[0]!.start).toEqual({ s: 4 });
    expect(s.undo().ok).toBe(true);
    expect(s.doc.shots[0]!.start).toEqual({ s: 2 });
    expect(s.doc.shots[0]!.params.speed!.keys).toEqual(original);
  });

  it('растяжение скоростью (Alt + край): первый и последний кадр те же, ключи скорости переезжают; одним undo назад', () => {
    const s = store();
    run(s, { type: 'set_keys', target: 'shots/a/params/speed', keys: [{ time: { s: 2 }, v: 100, ease: 'linear' }, { time: { s: 6 }, v: 50, ease: 'linear' }] });
    const first = scene(s, 2).scale, mid = scene(s, 6).scale, last = scene(s, 9.999).scale;
    run(s, { type: 'stretch_shot', shot: 'a', end: 18 }); // вдвое длиннее
    expect(scene(s, 2).scale).toBeCloseTo(first, 5);
    expect(scene(s, 10).scale).toBeCloseTo(mid, 3); // середина старого шота — теперь на 10 с
    expect(scene(s, 17.998).scale).toBeCloseTo(last, 2);
    expect(s.doc.shots[0]!.params.speed!.keys.map((k) => k.v)).toEqual([50, 25]);
    run(s, { type: 'stretch_shot', shot: 'a', start: 4 }); // левый край: конец остаётся, начало сцены — тоже
    expect(scene(s, 4).scale).toBeCloseTo(first, 4);
    expect(scene(s, 17.998).scale).toBeCloseTo(last, 2);
    s.undo(); s.undo();
    expect(scene(s, 6).scale).toBeCloseTo(mid, 5);
  });
});

describe('«Время» медиа', () => {
  const MEDIA = { id: 'v1', name: 'клип.mp4', file: '/clips/клип.mp4', kind: 'video', w: 64, h: 36, dur: 4, fps: 30, alpha: false, audio: false };
  const media = (params: Record<string, unknown>) => {
    const s = new Store(createProject({ duration: 12, bpm: 120 }));
    run(s,
      { type: 'add_media', media: MEDIA },
      { type: 'add_shot', id: 'm', name: 'клип', start: { s: 2 }, end: { s: 6 }, camera: false },
      { type: 'add_layer', shot: 'm', layer: { id: 'ml', type: 'media', name: 'клип', source: 'media:v1', params } });
    return s;
  };
  const fileAt = (s: Store, t: number) => frameShot(evaluate(s.doc, t), 'm')!.layers[0]!.time!;

  it('скорость, реверс, стоп-кадр; ремап задаёт момент файла напрямую', () => {
    expect(fileAt(media({ speed: 50, start: 1 }), 4)).toBeCloseTo(2);
    expect(fileAt(media({ speed: -100, start: 3 }), 3.5)).toBeCloseTo(1.5);
    expect(fileAt(media({ speed: 0, start: 2.5 }), 5)).toBeCloseTo(2.5);
    const s = media({});
    run(s, { type: 'set_param', target: 'shots/m/layers/ml/params/timeMode', value: 'remap' },
      { type: 'set_keys', target: 'shots/m/layers/ml/params/remap', keys: [{ time: { s: 2 }, v: 4, ease: 'linear' }, { time: { s: 6 }, v: 0, ease: 'linear' }] });
    expect(fileAt(s, 3)).toBeCloseTo(3);
  });

  it('в замедленном шоте видео тоже замедляется; подрезка с кривой скорости держит кадры на местах', () => {
    const s = media({});
    run(s, { type: 'set_param', target: 'shots/m/params/speed', value: 50 });
    expect(fileAt(s, 4)).toBeCloseTo(1);
    const t = media({});
    run(t, { type: 'set_keys', target: 'shots/m/layers/ml/params/speed', keys: [{ time: { s: 2 }, v: 200, ease: 'linear' }, { time: { s: 6 }, v: 50, ease: 'linear' }] });
    const f5 = fileAt(t, 5);
    run(t, { type: 'set_shot', shot: 'm', start: { s: 3 } });
    expect(fileAt(t, 5)).toBeCloseTo(f5, 4);
    run(t, { type: 'set_time_mode', target: 'shots/m/layers/ml', mode: 'remap' });
    expect(fileAt(t, 5)).toBeCloseTo(f5, 3);
    run(t, { type: 'set_time_mode', target: 'shots/m/layers/ml', mode: 'speed' });
    expect(fileAt(t, 5)).toBeCloseTo(f5, 2);
  });
});

describe('«Время» шота и частицы', () => {
  const emitter = (speed: number | null) => {
    const s = new Store(createProject({ duration: 8, bpm: 120 }));
    run(s,
      { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 6 } },
      { type: 'add_layer', shot: 'a', layer: { id: 'em', type: 'emitter', name: 'Искры' } },
      { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'rate', type: 'spawnRate', params: { rate: 120 } } },
      { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'init', type: 'init', params: { life: 10, speed: 1, lifeVar: 0 } } },
      { type: 'add_stack', target: 'shots/a/layers/em', item: { id: 'burst', type: 'spawnBurst', params: { on: 'times', times: [3.01], count: 500 } } });
    if (speed !== null) run(s, { type: 'set_param', target: 'shots/a/params/speed', value: speed });
    return s;
  };
  it('слоумо 50 % замедляет частицы, а залп на ударе остаётся в реальный момент', async () => {
    const { ParticleSim } = await import('../src/core/particles.js');
    const slow = emitter(50), norm = emitter(null);
    const sim = new ParticleSim();
    // до залпа: за 2 реальные секунды в слоумо родилось столько же, сколько за 1 с без него
    const a = sim.frame(slow.doc, 'a', 'em', 2)!, b = new ParticleSim().frame(norm.doc, 'a', 'em', 1)!;
    expect(Math.abs(a.count - b.count)).toBeLessThanOrEqual(1);
    // самая старая частица пролетела вдвое меньше, чем за те же 2 с без замедления
    const far = (f: { count: number; positions: Float32Array }) => Math.max(...Array.from({ length: f.count }, (_, i) => Math.hypot(f.positions[i * 3]!, f.positions[i * 3 + 1]!, f.positions[i * 3 + 2]!)));
    const c = new ParticleSim().frame(norm.doc, 'a', 'em', 2)!;
    expect(far(a)).toBeCloseTo(far(c) / 2, 1);
    // залп в реальный момент 3.01 с, хотя сцена там на 1.5 с
    const before = sim.frame(slow.doc, 'a', 'em', 3)!.count, after = sim.frame(slow.doc, 'a', 'em', 3.05)!.count;
    expect(after - before).toBeGreaterThanOrEqual(500);
    // стоп-кадр: частицы стоят
    run(slow, { type: 'set_param', target: 'shots/a/params/speed', value: 0 });
    const f1 = sim.frame(slow.doc, 'a', 'em', 1)!, f2 = sim.frame(slow.doc, 'a', 'em', 2)!;
    expect(f2.count).toBe(f1.count);
  });
});

describe('звук видео «как пластинка»', () => {
  it('50 %: вдвое длиннее и на октаву ниже; реверс — задом наперёд; 100 % — обычный клип', async () => {
    const { clipWarp, renderVarispeed } = await import('../src/core/varispeed.js');
    const MEDIA = { id: 'v1', name: 'клип.mp4', file: '/clips/клип.mp4', kind: 'video', w: 64, h: 36, dur: 4, fps: 30, alpha: false, audio: true };
    const s = new Store(createProject({ duration: 12, bpm: 120 }));
    run(s,
      { type: 'add_media', media: MEDIA },
      { type: 'add_shot', id: 'm', name: 'клип', start: { s: 2 }, end: { s: 6 }, camera: false },
      { type: 'add_layer', shot: 'm', layer: { id: 'ml', type: 'media', name: 'клип', source: 'media:v1' } },
      { type: 'add_audio', clip: { id: 'va', name: 'клип', file: '/clips/клип.mp4', role: 'sfx', offset: 2, dur: 4, link: 'm' } });
    const clip = () => s.doc.audio.find((a) => a.id === 'va')!;
    expect(clipWarp(s.doc, clip())).toBeNull();
    const sr = 8000, tone = new Float32Array(sr * 4).map((_, i) => Math.sin((2 * Math.PI * 1000 * i) / sr));
    const ramp = new Float32Array(sr * 4).map((_, i) => i / (sr * 4));
    const crossings = (x: Float32Array, a: number, b: number) => { let n = 0; for (let i = a + 1; i < b; i++) if ((x[i - 1]! < 0) !== (x[i]! < 0)) n++; return n; };

    run(s, { type: 'set_param', target: 'shots/m/layers/ml/params/speed', value: 50 });
    const w = clipWarp(s.doc, clip())!;
    expect(w.end - w.start).toBeCloseTo(4);
    const [out] = renderVarispeed([tone], sr, w, sr);
    expect(out!.length).toBe(4 * sr); // 2 с файла заняли 4 с
    // 1 кГц → 500 Гц: 1000 пересечений нуля в секунду
    expect(crossings(out!, sr, 2 * sr)).toBeGreaterThan(990);
    expect(crossings(out!, sr, 2 * sr)).toBeLessThan(1010);

    run(s, { type: 'set_param', target: 'shots/m/layers/ml/params/speed', value: -100 }, { type: 'set_param', target: 'shots/m/layers/ml/params/start', value: 3.5 });
    const [back] = renderVarispeed([ramp], sr, clipWarp(s.doc, clip())!, sr);
    expect(back![0]!).toBeCloseTo(3.5 / 4, 3);
    expect(back![sr]!).toBeCloseTo(2.5 / 4, 3); // через секунду — на секунду раньше в файле
    expect(back![Math.round(3.6 * sr)]).toBe(0); // ушло за начало файла — тишина

    // слоумо всего шота тоже замедляет звук видео
    run(s, { type: 'set_param', target: 'shots/m/layers/ml/params/speed', value: 100 }, { type: 'set_param', target: 'shots/m/layers/ml/params/start', value: 0 },
      { type: 'set_param', target: 'shots/m/params/speed', value: 50 });
    const [slow] = renderVarispeed([ramp], sr, clipWarp(s.doc, clip())!, sr);
    expect(slow![2 * sr]!).toBeCloseTo(1 / 4, 3);
  });
});
