import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { DISTORTION_TYPES, SECOND_INPUT_TYPES } from '../src/core/distortion/params.js';
import { drawOrder, LAYER_CHAIN_FX, TEXT_NATIVE_FX } from '../src/core/draw-order.js';
import { evalContext, evaluate, frameShot, sceneRef, scenesOf, visibleShots, type Frame, type LayerFrame, type ShotFrame } from '../src/core/evaluate.js';
import { ParticleSim } from '../src/core/particles.js';
import { Store } from '../src/core/store.js';
import { playClips } from '../src/core/varispeed.js';
import { loadProject, saveProject } from '../src/node/project-file.js';

type S = Store;
const make = (o: { duration?: number; bpm?: number } = {}): S => new Store(createProject({ duration: o.duration ?? 12, bpm: o.bpm ?? 120 }));
const run = (s: S, ...commands: unknown[]) => { const r = s.dispatch({ author: 'user', commands }); expect(r.ok, r.ok ? '' : r.error.message).toBe(true); };
const refuse = (s: S, ...commands: unknown[]) => {
  const before = structuredClone(s.doc), n = s.history.length;
  const r = s.dispatch({ author: 'user', commands });
  expect(r.ok).toBe(false);
  expect(s.doc).toEqual(before); // отказ не оставляет следов
  expect(s.history.length).toBe(n);
  return r.ok ? '' : r.error.message;
};
const key = (s: number, v: unknown, ease = 'linear') => ({ time: { s }, v, ease });

/** Листья сцены (без слоёв-композиций) в порядке отрисовки: что и с какими значениями попадёт в кадр. */
function leaves(shot: ShotFrame): { id: string; type: string; params: LayerFrame['params']; stack: unknown[]; time?: number }[] {
  return drawOrder(shot.layers).items.flatMap(({ l }) => (l.type === 'comp' ? (l.scene ? leaves(l.scene) : []) : [{ id: l.id, type: l.type, params: l.params, stack: l.stack.map((i) => [i.type, i.params]), ...(l.time !== undefined ? { time: l.time } : {}) }]));
}
/** На склейке с переходом рисуется один клип из двух — тот же и сравниваем. */
const all = (f: Frame) => visibleShots(f).flatMap(leaves);
const round = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (_, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)));
const TIMES = [2, 2.4, 3, 3.75, 4.2, 5, 6.1, 7.9];
const sample = (s: S, times = TIMES) => { const c = evalContext(s.doc); return round(times.map((t) => all(evaluate(s.doc, t, c)))); };

/** Шот 2–8 с: видео, плашка, два текста, пустышка; ключи на долях, шум, выражение, эффект, макрос. */
function scene(): S {
  const s = make();
  run(s,
    { type: 'add_media', media: { id: 'm1', name: 'v', file: 'v.mp4', kind: 'video', dur: 20, w: 1920, h: 1080, fps: 30, alpha: false, audio: true } },
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 2 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'cam', type: 'camera', name: 'Камера', params: { handheldAmp: 0.3 } } },
    { type: 'add_layer', shot: 's', layer: { id: 'vid', type: 'media', name: 'Видео', source: 'media:m1', params: { start: 3 } } },
    { type: 'add_layer', shot: 's', layer: { id: 'plate', type: 'solid', name: 'Плашка', params: { opacity: 0.6 } } },
    { type: 'add_layer', shot: 's', layer: { id: 'star', type: 'shape', name: 'Звезда' } },
    { type: 'add_layer', shot: 's', layer: { id: 'top', type: 'solid', name: 'Верх' } },
    { type: 'set_keys', target: 'shots/s/layers/plate/params/position', keys: [{ time: { beat: 5 }, v: [0, 0, 0], ease: 'ease' }, { time: { beat: 12 }, v: [300, -100, 0], ease: 'linear' }] },
    { type: 'add_behavior', target: 'shots/s/layers/star/params/rotation', behavior: { id: 'w1', type: 'wiggle' } },
    { type: 'set_expr', target: 'shots/s/layers/star/params/opacity', expr: '0.5 + 0.2*sin(t*3) + 0.1*noise(local*2) + 0.1*local/dur' },
    { type: 'add_stack', target: 'shots/s/layers/star', item: { id: 'g1', type: 'blur' } },
    { type: 'set_keys', target: 'shots/s/layers/star/stack/g1/params/amount', keys: [key(3, 0), key(6, 1)] },
    { type: 'add_stack', target: 'shots/s/layers/top', item: { id: 'g2', type: 'blur' } },
  );
  return s;
}

describe('слои шота → композиция', () => {
  it('кадр не меняется: порядок, ключи на долях, шум, выражения, эффекты, время видео', () => {
    const s = scene(), before = sample(s);
    run(s, { type: 'precompose', id: 'c', item: 'pre', name: 'Титр', shot: 's', layers: ['star', 'plate'] });
    const c = s.doc.compositions[0]!;
    expect(s.doc.shots[0]!.layers.map((l) => l.id)).toEqual(['cam', 'vid', 'pre', 'top']);
    expect(c.layers.map((l) => l.id)).toEqual(['plate', 'star']); // порядок списка, а не выделения
    expect(c).toMatchObject({ name: 'Титр', kind: '2d', w: 1920, h: 1080, duration: 6 });
    expect(c.layers[0]!.params.position!.keys.map((k) => k.time)).toEqual([{ s: 0.5 }, { s: 4 }]);
    expect(sample(s)).toEqual(before);
  });

  it('видео внутри продолжает тот же момент файла; ключ раньше начала шота сохраняется', () => {
    const s = scene();
    run(s, { type: 'set_keys', target: 'shots/s/layers/vid/params/scale', keys: [key(1, 1), key(5, 3)] });
    const before = sample(s);
    run(s, { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['vid', 'plate'] });
    expect(s.doc.compositions[0]!.duration).toBe(7); // ноль — в самом раннем ключе
    expect(s.doc.shots[0]!.layers.find((l) => l.id === 'pre')!.params.start!.value).toBe(1);
    expect(sample(s)).toEqual(before);
  });

  it('одна запись истории: Undo возвращает слои на место, Redo собирает снова', () => {
    const s = scene(), was = structuredClone(s.doc), n = s.history.length;
    run(s, { type: 'precompose', id: 'c', shot: 's', layers: ['star', 'plate'] });
    const made = structuredClone(s.doc);
    expect(s.history.length).toBe(n + 1);
    expect(s.undo().ok).toBe(true);
    expect(s.doc).toEqual(was);
    expect(s.redo().ok).toBe(true);
    expect(s.doc).toEqual(made);
  });

  it('макросы и подписи «кто менял» переезжают вместе со слоем', () => {
    const s = scene();
    run(s, { type: 'set_macro', macro: { id: 'mc', name: 'Сила', value: 0.5, drives: [{ path: 'shots/s/layers/plate/params/scale', min: 1, max: 3 }] } });
    const before = sample(s);
    run(s, { type: 'precompose', id: 'c', shot: 's', layers: ['plate'] });
    expect(s.doc.macros[0]!.drives[0]!.path).toBe('compositions/c/layers/plate/params/scale');
    expect(Object.keys(s.doc.meta.owner).filter((k) => k.startsWith('shots/s/layers/plate'))).toEqual([]);
    expect(Object.keys(s.doc.meta.created)).toContain('compositions/c/layers/plate');
    expect(sample(s)).toEqual(before);
  });

  it('сохраняется и открывается', async () => {
    const s = scene();
    run(s, { type: 'precompose', id: 'c', shot: 's', layers: ['star', 'plate'] });
    const dir = await mkdtemp(path.join(os.tmpdir(), 'il-pre-'));
    try {
      await saveProject(dir, s.doc, 0);
      const { doc } = await loadProject(dir);
      expect(doc).toEqual(s.doc);
      expect(round(all(evaluate(doc, 4)))).toEqual(round(all(evaluate(s.doc, 4))));
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('вкладывается дальше: композиция в композиции, кадр тот же', () => {
    const s = scene(), before = sample(s);
    run(s, { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['star', 'plate'] });
    run(s, { type: 'precompose', id: 'd', item: 'deep', comp: 'c', layers: ['star'] });
    run(s, { type: 'precompose', id: 'e', item: 'pre2', shot: 's', layers: ['pre', 'top'] });
    expect([...scenesOf(frameShot(evaluate(s.doc, 4), 's')!)].map((x) => x.id)).toEqual(['s', 's/pre2', 's/pre2/pre', 's/pre2/pre/deep']);
    expect(sample(s)).toEqual(before);
    for (let i = 0; i < 3; i++) expect(s.undo().ok).toBe(true);
    expect(sample(s)).toEqual(before);
  });
});

describe('ограничения: отказ целиком', () => {
  it('между выделенными лежит чужой слой', () => {
    expect(refuse(scene(), { type: 'precompose', shot: 's', layers: ['vid', 'top'] })).toMatch(/Плашка/);
  });
  it('порядок проверяется настоящий, а не по списку: слой с эффектами рисуется поверх остальных', () => {
    const s = scene();
    run(s, { type: 'remove_stack', target: 'shots/s/layers/top', item: 'g2' });
    // «Звезда» с размытием уже нарисована поверх «Верха», хотя в списке она ниже
    expect(refuse(s, { type: 'precompose', shot: 's', layers: ['star', 'plate'] })).toMatch(/«Верх» рисуется между «Плашка» и «Звезда»/);
    const before = sample(s);
    run(s, { type: 'precompose', shot: 's', layers: ['plate', 'top'] });
    expect(sample(s)).toEqual(before);
  });
  it('родитель и ребёнок — только вместе', () => {
    const s = scene();
    run(s, { type: 'add_layer', shot: 's', layer: { id: 'n', type: 'null', name: 'Опора' } }, { type: 'set_layer', shot: 's', layer: 'plate', parent: 'n' });
    expect(refuse(s, { type: 'precompose', shot: 's', layers: ['plate'] })).toMatch(/«Опора»/);
    expect(refuse(s, { type: 'precompose', shot: 's', layers: ['n', 'star'] })).toMatch(/«Плашка» привязан/);
    const before = sample(s);
    run(s, { type: 'precompose', shot: 's', layers: ['plate', 'n'] });
    expect(sample(s)).toEqual(before);
  });
  it('корректирующий слой, пустой выбор, чужой слой, замок, смешанные цели', () => {
    const s = scene();
    run(s, { type: 'add_layer', shot: 's', layer: { id: 'adj', type: 'adjustment', name: 'Коррекция' } });
    expect(refuse(s, { type: 'precompose', shot: 's', layers: ['top', 'adj'] })).toMatch(/Коррекция/);
    expect(refuse(s, { type: 'precompose', shot: 's', layers: ['cam'] })).toMatch(/выдели/);
    refuse(s, { type: 'precompose', shot: 's', layers: ['нет'] });
    refuse(s, { type: 'precompose', shot: 's', layers: ['top'], shots: ['s'] });
    refuse(s, { type: 'precompose', layers: ['top'] });
    run(s, { type: 'set_video_track', track: s.doc.videoTracks[0]!.id, locked: true });
    expect(refuse(s, { type: 'precompose', shot: 's', layers: ['top'] })).toMatch(/замкнута/);
  });
  it('цикл композиций невозможен ни одной командой', () => {
    const s = scene();
    run(s, { type: 'precompose', id: 'a', item: 'la', shot: 's', layers: ['star', 'plate'] }, { type: 'precompose', id: 'b', item: 'lb', comp: 'a', layers: ['star'] });
    expect(refuse(s, { type: 'add_local_layer', comp: 'b', layer: { type: 'comp', name: 'петля', source: 'comp:a' } })).toMatch(/цикл композиций/);
    expect(refuse(s, { type: 'add_local_layer', comp: 'b', layer: { type: 'comp', name: 'сама в себе', source: 'comp:b' } })).toMatch(/цикл композиций/);
    refuse(s, { type: 'add_local_layer', comp: 'b', layer: { type: 'comp', name: 'нет такой', source: 'comp:zzz' } });
    expect(refuse(s, { type: 'remove_composition', comp: 'b' })).toMatch(/используют/);
  });
});

describe('3D: камера, свет, частицы', () => {
  const space = (): S => {
    const s = make();
    run(s,
      { type: 'add_shot', id: 's', name: '3D', start: { s: 1 }, end: { s: 7 }, camera: false },
      { type: 'add_layer', shot: 's', layer: { id: 'cam', type: 'camera', name: 'Камера', params: { handheldAmp: 0.4 } } },
      { type: 'add_layer', shot: 's', layer: { id: 'far', type: 'text3d', name: 'Дальний', params: { position: [0, 0, -4] } } },
      { type: 'add_layer', shot: 's', layer: { id: 'mid', type: 'text3d', name: 'Средний', params: { position: [0, 0, -1] } } },
      { type: 'add_layer', shot: 's', layer: { id: 'near', type: 'text3d', name: 'Ближний', params: { position: [0, 0, 1] } } },
    );
    return s;
  };
  it('камера переезжает, если 3D-объектов снаружи нет; копируется — если есть', () => {
    const s = space();
    run(s, { type: 'precompose', id: 'c', shot: 's', layers: ['far', 'mid', 'near'] });
    expect(s.doc.shots[0]!.layers.map((l) => l.type)).toEqual(['comp']);
    expect(s.doc.compositions[0]!).toMatchObject({ kind: '3d' });
    expect(s.doc.compositions[0]!.layers.map((l) => l.id)).toEqual(['cam', 'far', 'mid', 'near']);
    const q = space();
    run(q, { type: 'precompose', id: 'c', shot: 's', layers: ['mid', 'near'] });
    expect(q.doc.shots[0]!.layers.map((l) => l.type)).toContain('camera');
    const copy = q.doc.compositions[0]!.layers.find((l) => l.type === 'camera')!;
    expect(copy.id).not.toBe('cam');
    expect(copy.salt).toBe('shots/s/layers/cam'); // тряска той же фазы
  });
  it('глубина резкости уходит внутрь только вместе со всей картинкой', () => {
    const s = make();
    run(s,
      { type: 'add_shot', id: 'd', name: 'Глубина', start: { s: 0 }, end: { s: 2 } },
      { type: 'add_layer', shot: 'd', layer: { id: 'plate', type: 'solid', name: 'Плашка' } },
      { type: 'add_layer', shot: 'd', layer: { id: 'title', type: 'text3d', name: 'Титр' } });
    const cam = s.doc.shots[0]!.layers.find((l) => l.type === 'camera')!.id;
    run(s, { type: 'set_param', target: `shots/d/layers/${cam}/params/aperture`, value: 0.5 });
    expect(refuse(s, { type: 'precompose', shot: 'd', layers: ['title'] })).toContain('глубина резкости');
    expect(refuse(s, { type: 'precompose', shot: 'd', layers: ['plate'] })).toContain('«Титр»');
    run(s, { type: 'precompose', id: 'c', shot: 'd', layers: ['plate', 'title'] });
    expect(s.doc.compositions[0]!.layers.map((l) => l.id).sort()).toEqual([cam, 'plate', 'title'].sort());
    s.undo();
    run(s, { type: 'set_param', target: `shots/d/layers/${cam}/params/aperture`, value: 0 }, { type: 'add_stack', target: 'shots/d', item: { type: 'blur', params: { byDepth: true } } });
    expect(refuse(s, { type: 'precompose', shot: 'd', layers: ['title'] })).toContain('По глубине');
  });
  it('чужой объект по глубине между выделенными — отказ', () => {
    expect(refuse(space(), { type: 'precompose', shot: 's', layers: ['far', 'near'] })).toMatch(/порядок/);
  });
  it('частицы внутри композиции те же, что и снаружи', () => {
    const s = make();
    run(s, { type: 'add_shot', id: 's', name: 'P', start: { s: 1 }, end: { s: 7 } }, { type: 'add_layer', shot: 's', layer: { id: 'e', type: 'emitter', name: 'Искры' } },
      { type: 'add_stack', target: 'shots/s/layers/e', item: { id: 'rate', type: 'spawnRate', params: { rate: 300 } } }, { type: 'add_stack', target: 'shots/s/layers/e', item: { id: 'init', type: 'init', params: { life: 1.2, speed: 1.5 } } },
      { type: 'add_stack', target: 'shots/s/layers/e', item: { id: 'curl', type: 'curl', params: { strength: 1.5 } } });
    const pos = (scene: string, t: number) => { const f = new ParticleSim().frame(s.doc, scene, 'e', t); return { n: f!.count, p: Array.from(f!.positions.slice(0, 60)) }; };
    const before = [2, 4].map((t) => pos('s', t));
    expect(before[1]!.n).toBeGreaterThan(0);
    run(s, { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['e'] });
    for (const [i, t] of [2, 4].entries()) { const f = pos('s/pre', t); expect(f.n).toBe(before[i]!.n); f.p.forEach((x, k) => expect(x).toBeCloseTo(before[i]!.p[k]!, 5)); }
  });
});

describe('время экземпляра двигает всё содержимое', () => {
  const built = (params: object[]): S => {
    const s = scene();
    run(s, { type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['vid', 'plate', 'star'] }, { type: 'precompose', id: 'd', item: 'deep', comp: 'c', layers: ['star'] });
    run(s, ...params);
    return s;
  };
  const P = 'shots/s/layers/pre/params';
  /** Момент сцены каждого вложенного уровня и момент видео. */
  const clock = (s: S, t: number) => { const f = frameShot(evaluate(s.doc, t), 's')!; const pre = f.layers.find((l) => l.id === 'pre')!; return pre.scene ? round([pre.scene.local, pre.scene.layers.find((l) => l.id === 'deep')!.scene!.local, pre.scene.layers.find((l) => l.id === 'vid')!.time! - 3]) : null; };

  it('скорость 50 %', () => {
    const s = built([{ type: 'set_param', target: `${P}/speed`, value: 50 }]);
    expect(clock(s, 4)).toEqual([1, 1, 1]);
    expect(clock(s, 7)).toEqual([2.5, 2.5, 2.5]);
  });
  it('реверс', () => {
    const s = built([{ type: 'set_param', target: `${P}/speed`, value: -100 }, { type: 'set_param', target: `${P}/start`, value: 6 }]);
    expect(clock(s, 2)).toEqual([6, 6, 6]);
    expect(clock(s, 7)).toEqual([1, 1, 1]);
  });
  it('speed ramp: интеграл скорости, одинаковый на всех уровнях', () => {
    const s = built([{ type: 'set_keys', target: `${P}/speed`, keys: [key(2, 100), key(4, 0)] }]);
    expect(clock(s, 3)).toEqual([0.75, 0.75, 0.75]);
    expect(clock(s, 6)).toEqual([1, 1, 1]);
  });
  it('freeze: дальше точки время стоит', () => {
    const s = built([{ type: 'set_keys', target: `${P}/speed`, keys: [key(2, 100, 'hold'), key(3.5, 0, 'hold')] }]);
    expect(clock(s, 5)).toEqual([1.5, 1.5, 1.5]);
    expect(clock(s, 7.5)).toEqual([1.5, 1.5, 1.5]);
  });
  it('ремап и смена режима не меняют кадр', () => {
    const s = built([{ type: 'set_keys', target: `${P}/speed`, keys: [key(2, 100), key(5, 300), key(7, -50)] }]);
    const at = [2.5, 3.3, 4.6, 6.2, 7.5], before = at.map((t) => clock(s, t) as number[]);
    for (const mode of ['remap', 'speed']) {
      run(s, { type: 'set_time_mode', target: 'shots/s/layers/pre', mode });
      at.forEach((t, i) => (clock(s, t) as number[]).forEach((x, k) => expect(x).toBeCloseTo(before[i]![k]!, 2)));
    }
  });
  it('края: стоп-кадр, по кругу, исчезает', () => {
    const s = built([{ type: 'set_param', target: `${P}/speed`, value: 200 }]);
    expect(clock(s, 6)).toEqual([8, 8, 8]);
    run(s, { type: 'set_param', target: `${P}/end`, value: 'hold' });
    expect(clock(s, 6)).toEqual([6, 6, 6]);
    run(s, { type: 'set_param', target: `${P}/end`, value: 'loop' });
    expect(clock(s, 6)).toEqual([2, 2, 2]);
    run(s, { type: 'set_param', target: `${P}/end`, value: 'stop' });
    expect(clock(s, 6)).toBeNull();
  });
  it('sceneRef: начало, конец и часы вложенной сцены совпадают с кадром', () => {
    const s = built([{ type: 'set_param', target: `${P}/speed`, value: 50 }]);
    const ref = sceneRef(evalContext(s.doc), 's/pre/deep')!;
    expect([ref.start, ref.end, ref.shift]).toEqual([2, 8, null]);
    expect(ref.visible(4)).toBeCloseTo(1, 6);
    expect(ref.visible(9)).toBeNull();
  });
});

describe('клипы монтажа → композиция', () => {
  /** V1: A 0–4, B 4–8 (переход); V2: C 2–6 поверх. Звук видео связан с A, эффект — свободный. */
  const montage = (): S => {
    const s = make();
    run(s,
      { type: 'add_media', media: { id: 'm1', name: 'v', file: 'v.mp4', kind: 'video', dur: 20, w: 1920, h: 1080, fps: 30, alpha: false, audio: true } },
      { type: 'add_video_track', track: { id: 'v2', name: 'V2' } },
      { type: 'add_audio_track', track: { id: 'at', name: 'A1' } });
    for (const [id, a, b, track] of [['A', 0, 4, undefined], ['B', 4, 8, undefined], ['C', 2, 6, 'v2'], ['D', 8, 10, undefined]] as const)
      run(s, { type: 'add_shot', id, name: id, start: { s: a }, end: { s: b }, ...(track ? { track } : {}), camera: false }, { type: 'add_layer', shot: id, layer: { id: `p${id}`, type: 'solid', name: `p${id}` } });
    run(s,
      { type: 'add_layer', shot: 'A', layer: { id: 'vid', type: 'media', name: 'Видео', source: 'media:m1', params: { start: 1 } }, index: 0 },
      { type: 'set_transition', shot: 'A', transition: { type: 'fade', dur: 1 } },
      { type: 'set_param', target: 'shots/C/params/opacity', value: 0.5 },
      { type: 'set_param', target: 'shots/B/params/speed', value: 50 },
      { type: 'set_keys', target: 'shots/B/layers/pB/params/scale', keys: [key(4, 1), key(6, 2)] },
      { type: 'add_audio', clip: { id: 'au', name: 'звук', role: 'sfx', track: 'at', file: 'v.mp4', offset: -1, in: 1, dur: 4, link: 'A' } },
      { type: 'add_audio', clip: { id: 'sfx', name: 'удар', role: 'sfx', track: 'at', file: 'hit.wav', offset: 5, in: 0, dur: 1 } }, { type: 'set_audio', clip: 'sfx', fadeOut: 0.2 });
    return s;
  };
  const T = [0.5, 2.5, 3.2, 3.8, 4.3, 5, 7, 9];

  it('клипы, их время, порядок дорожек, переход и звук сохраняются; Undo возвращает всё', () => {
    const s = montage(), before = sample(s, T), was = structuredClone(s.doc);
    const heard = (d: Store['doc']) => round(playClips(d).map((c) => [c.file, c.offset + c.in, c.in, c.dur, c.gain, c.fadeOut, c.warp === null]));
    const sound = heard(s.doc);
    run(s, { type: 'precompose', id: 'c', item: 'X', name: 'Сцена', shots: ['A', 'B', 'C'], audio: ['sfx'] });
    expect(s.doc.shots.map((x) => [x.id, x.comp])).toEqual([['X', 'c'], ['D', null]]);
    const c = s.doc.compositions.find((x) => x.id === 'c')!;
    expect(c.layers.map((l) => [l.name, l.localRange, l.params.mix!.value])).toEqual([['A', { start: 0, end: 4 }, 'track'], ['B', { start: 4, end: 8 }, 'track'], ['C', { start: 2, end: 6 }, 'track']]);
    expect(s.doc.audio).toEqual([]);
    expect(sample(s, T)).toEqual(before);
    expect(heard(s.doc)).toEqual(sound);
    const inner = (t: number) => [...scenesOf(frameShot(evaluate(s.doc, t), 'X')!)].filter((x) => x.transition).map((x) => round([x.transition!.type, x.transition!.progress, x.id === x.transition!.from]));
    expect(inner(3.8)).toEqual([['fade', 0.3, true]]);
    expect(inner(4.25)).toEqual([['fade', 0.75, false]]);
    expect(inner(5)).toEqual([]);
    expect(s.undo().ok).toBe(true);
    expect(s.doc).toEqual(was);
  });
  it('скорость нового клипа замедляет и картинку, и звук внутри', () => {
    const s = montage();
    run(s, { type: 'precompose', id: 'c', item: 'X', shots: ['A', 'B', 'C'], audio: ['sfx'] }, { type: 'set_param', target: 'shots/X/params/speed', value: 50 });
    const f = frameShot(evaluate(s.doc, 2), 'X')!;
    expect(f.layers.find((l) => l.name === 'A')!.scene!.layers.find((l) => l.id === 'vid')!.time).toBeCloseTo(2, 6);
    const v = playClips(s.doc).find((c) => c.file === 'v.mp4')!;
    expect(v.warp!.at(2)).toBeCloseTo(2, 6);
  });
  it('один клип становится композицией на своём месте; связанный звук остаётся на дорожке', () => {
    const s = montage(), before = sample(s, T);
    run(s, { type: 'precompose', id: 'c', shots: ['B'] });
    expect(s.doc.shots.find((x) => x.id === 'B')!.comp).toBe('c');
    expect(sample(s, T)).toEqual(before);
  });
  it('отказы: переход наружу, клип между дорожками, наложение поверх невыделенного, звук длиннее, анализ', () => {
    expect(refuse(montage(), { type: 'precompose', shots: ['A', 'C'] })).toMatch(/переход/);
    const s = montage();
    run(s, { type: 'set_transition', shot: 'A', transition: null }, { type: 'add_video_track', track: { id: 'v3', name: 'V3' } });
    run(s, { type: 'add_shot', id: 'E', name: 'E', start: { s: 2 }, end: { s: 6 }, track: 'v3' });
    expect(refuse(s, { type: 'precompose', shots: ['A', 'B', 'E'] })).toMatch(/«C»/);
    run(s, { type: 'set_param', target: 'shots/E/params/blend', value: 'screen' });
    expect(refuse(s, { type: 'precompose', shots: ['C', 'E'] })).toMatch(/смешивается/);
    expect(refuse(montage(), { type: 'precompose', shots: ['A', 'B'], audio: ['sfx', 'nope'] })).toMatch(/не найден/);
    const q = montage();
    run(q, { type: 'set_audio', clip: 'sfx', dur: 9 });
    expect(refuse(q, { type: 'precompose', shots: ['A', 'B', 'C'], audio: ['sfx'] })).toMatch(/выходит за/);
    run(q, { type: 'set_audio', clip: 'sfx', dur: null, fadeOut: 0 });
    expect(refuse(q, { type: 'precompose', shots: ['A', 'B', 'C'], audio: ['sfx'] })).toMatch(/неизвестна/);
  });
});

describe('экземпляры и права', () => {
  it('разрез и подрезка клипа-композиции не сдвигают содержимое', () => {
    const s = scene();
    run(s, { type: 'precompose', id: 'c', shots: ['s'] });
    const before = sample(s);
    const c = evalContext(s.doc), plate = (st: S, t: number) => round(evaluate(st.doc, t).tracks.flatMap((x) => x.shots).flatMap((x) => x.layers).find((l) => l.id === 'plate')!.params);
    void c;
    const was = [4.5, 6].map((t) => plate(s, t));
    run(s, { type: 'split_shot', shot: 's', at: 4 });
    expect(s.doc.shots.map((x) => x.comp)).toEqual(['c', 'c']);
    expect([4.5, 6].map((t) => plate(s, t))).toEqual(was);
    expect(s.undo().ok).toBe(true);
    run(s, { type: 'set_shot', shot: 's', start: { s: 3 } });
    expect(sample(s, TIMES.slice(2))).toEqual((before as unknown[]).slice(2));
  });
  it('два экземпляра одной композиции живут каждый в своём времени', () => {
    const s = make();
    run(s, { type: 'add_composition', id: 'c', name: 'Общая', kind: '2d', duration: 5 }, { type: 'add_local_layer', comp: 'c', layer: { id: 'x', type: 'solid', name: 'x' } },
      { type: 'set_keys', target: 'compositions/c/layers/x/params/scale', keys: [key(0, 0), key(5, 5)] },
      { type: 'add_shot', id: 'a', name: 'a', start: { s: 0 }, end: { s: 5 }, comp: 'c' }, { type: 'add_shot', id: 'b', name: 'b', start: { s: 5 }, end: { s: 10 }, comp: 'c' },
      { type: 'set_param', target: 'shots/b/params/speed', value: 200 });
    const scale = (t: number) => evaluate(s.doc, t).tracks[0]!.shots[0]!.layers[0]!.params.scale;
    expect(scale(1)).toBeCloseTo(1, 6);
    expect(scale(6)).toBeCloseTo(2, 6);
  });
  it('Claude не соберёт композицию без доступа к списку композиций', () => {
    const s = scene();
    s.startTask({ prompt: 'собери', marks: ['shots/s'] });
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'precompose', shot: 's', layers: ['plate'] }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('not_granted');
    s.endTask?.();
    const q = scene();
    q.startTask({ prompt: 'собери', marks: ['shots/s', 'compositions'] });
    const ok = q.dispatch({ author: 'claude', commands: [{ type: 'precompose', id: 'c', shot: 's', layers: ['plate'] }, { type: 'set_param', target: 'compositions/c/layers/plate/params/opacity', value: 1 }] });
    expect(ok.ok, ok.ok ? '' : ok.error.message).toBe(true);
  });
});

it('правило порядка знает те же эффекты, что и рендер', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = async (file: string, name: string) => {
    const m = new RegExp(`${name}[^=]*= new Set\\(\\[([^\\]]*)\\]`).exec(await readFile(path.join('src', 'app', 'renderer', 'render', file), 'utf8'));
    const spread: Record<string, readonly string[]> = { DISTORTION_TYPES, SECOND_INPUT_TYPES };
    return [...[...m![1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!), ...[...m![1]!.matchAll(/\.\.\.(\w+)/g)].flatMap((x) => spread[x[1]!]!)].sort();
  };
  expect(await read('fx-chain.ts', 'CHAIN_FX')).toEqual([...LAYER_CHAIN_FX].sort());
  expect(await read('post.ts', 'TEXT_FX_NATIVE')).toEqual([...TEXT_NATIVE_FX].sort());
});

describe('контракт для импорта сцены с записанной камерой (HLAE и подобное)', () => {
  const FPS = 60;
  /** Одна запись: видео, глубина того же размера, камера по кадрам и опора с прикреплённым титром. */
  const importScene = (): S => {
    const s = make({ duration: 20 });
    const cam = [0, 1, 2, 3, 4].map((i) => key(i, [i * 2, 1, 5 - i]));
    run(s,
      { type: 'add_media', media: { id: 'take', name: 'take', file: 'take.mp4', kind: 'video', dur: 4, w: 1920, h: 1080, fps: FPS, alpha: false, audio: false } },
      { type: 'add_media', media: { id: 'depth', name: 'depth', file: 'depth.mp4', kind: 'video', dur: 4, w: 1920, h: 1080, fps: FPS, alpha: false, audio: false } },
      { type: 'add_composition', id: 'scene', name: 'Сцена из игры', kind: '3d', w: 1920, h: 1080, fps: FPS, duration: 4, camera: false },
      { type: 'add_local_layer', comp: 'scene', layer: { id: 'view', type: 'camera', name: 'Камера', params: { handheldAmp: 0 } } },
      { type: 'set_keys', target: 'compositions/scene/layers/view/params/position', keys: cam },
      { type: 'add_local_layer', comp: 'scene', layer: { id: 'video', type: 'media', name: 'Видео', source: 'media:take' } },
      { type: 'add_local_layer', comp: 'scene', layer: { id: 'z', type: 'media', name: 'Глубина', source: 'media:depth', params: { role: 'depth' } } },
      { type: 'add_local_layer', comp: 'scene', layer: { id: 'pin', type: 'null', name: 'Точка' } },
      { type: 'set_keys', target: 'compositions/scene/layers/pin/params/position', keys: [key(0, [0, 0, 0]), key(4, [4, 0, 0])] },
      { type: 'add_local_layer', comp: 'scene', layer: { id: 'label', type: 'text3d', name: 'Подпись', parent: 'pin' } },
      { type: 'add_shot', id: 'clip', name: 'Дубль', start: { s: 2 }, end: { s: 6 }, comp: 'scene' });
    return s;
  };
  const at = (s: S, t: number) => {
    const f = evaluate(s.doc, t).tracks[0]!.shots[0]!, l = (id: string) => f.layers.find((x) => x.id === id)!;
    return { cam: (l('view').params.position as number[])[0]! / 2, video: l('video').time!, depth: l('z').time!, pin: (l('pin').params.position as number[])[0]! };
  };
  const together = (s: S, t: number, tau: number) => { const f = at(s, t); for (const v of Object.values(f)) expect(v).toBeCloseTo(tau, 5); };

  it('весь импорт — одна запись истории; глубина в кадр не рисуется', () => {
    const s = importScene();
    expect(s.history).toHaveLength(1);
    expect(drawOrder(evaluate(s.doc, 3).tracks[0]!.shots[0]!.layers).items.map((x) => x.l.id).sort()).toEqual(['label', 'video']);
    s.undo();
    expect(s.doc.compositions).toEqual([]); expect(s.doc.media).toEqual([]);
  });
  it('видео, глубина, камера и опора остаются в одном кадре при любом времени клипа', () => {
    const s = importScene();
    together(s, 3.5, 1.5);
    run(s, { type: 'set_param', target: 'shots/clip/params/speed', value: 50 });
    together(s, 4, 1);
    run(s, { type: 'set_param', target: 'shots/clip/params/speed', value: -100 }, { type: 'set_param', target: 'shots/clip/params/timeOffset', value: 4 });
    together(s, 3, 3);
    run(s, { type: 'set_param', target: 'shots/clip/params/timeOffset', value: 0 }, { type: 'set_keys', target: 'shots/clip/params/speed', keys: [key(2, 100), key(4, 0)] });
    together(s, 3, 0.75); // разгон 100 → 0 % за 2 с: ∫ = 1 − 1/4
    for (const t of [4, 5, 5.9]) together(s, t, 1); // дальше — стоп-кадр
  });
  it('связь с опорой переживает сборку; оторвать подпись от опоры нельзя', () => {
    const s = importScene();
    expect(refuse(s, { type: 'precompose', comp: 'scene', layers: ['label'] })).toContain('«Точка»');
    run(s, { type: 'precompose', id: 'inner', comp: 'scene', layers: ['pin', 'label'] });
    const inner = s.doc.compositions.find((c) => c.id === 'inner')!;
    expect(inner.layers.find((l) => l.id === 'label')!.parent).toBe('pin');
    expect(inner.layers.some((l) => l.type === 'camera')).toBe(true); // 3D внутри видит та же камера
  });
});
