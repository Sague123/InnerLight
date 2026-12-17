/** Чистая логика окна: сетка таймлайна, снап, место под новый шот, поза камеры. */
import { describe, expect, it } from 'vitest';
import { cameraPose } from '../src/core/camera.js';
import { createProject } from '../src/core/defaults.js';
import type { LayerFrame } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { PARTICLE_PRESETS, presetCommands } from '../src/app/renderer/particle-presets.js';
import { autoScale, PreviewCache } from '../src/app/renderer/render/preview-cache.js';
import { actualSize, clampFramePan, FRAME_ZOOM_MAX, FRAME_ZOOM_MIN, fitView, framePercent, wheelFactor, wheelIntent, zoomFrameAt } from '../src/app/renderer/frame-nav.js';
import { arrangeShot, barBeatLabel, formatTime, gridTicks, rulerLabel, rulerMarks, newShotRange, retime, shotAt, snapTime, zoomAt, ZOOM_MAX } from '../src/app/renderer/timeline-math.js';

const grid = { bpm: 120, downbeat: 0.25, beatsPerBar: 4, source: 'manual' as const };

describe('таймлайн', () => {
  it('доли и такты: первый такт с первой доли, такты до неё — нулевой и отрицательные', () => {
    const t = gridTicks(grid, 0, 2.3);
    expect(t.map((x) => x.t)).toEqual([0.25, 0.75, 1.25, 1.75, 2.25]);
    expect(t.filter((x) => x.major).map((x) => x.bar)).toEqual([1, 2]);
    expect(gridTicks(grid, 0, 0.2)).toEqual([]);
    expect(gridTicks({ ...grid, downbeat: 1 }, 0, 0.6)).toMatchObject([{ t: 0, bar: 0, beat: 3 }, { t: 0.5, bar: 0, beat: 4 }]);
  });
  it('снап к доле и восьмой, без ухода в минус', () => {
    expect(snapTime(grid, 0.6)).toBeCloseTo(0.75);
    expect(snapTime(grid, 0.6, 2)).toBeCloseTo(0.5);
    expect(snapTime({ ...grid, downbeat: 0.4 }, 0)).toBe(0);
  });
  it('подписи времени', () => {
    expect(formatTime(75.256)).toBe('01:15.26');
    expect(barBeatLabel(grid, 2.75)).toBe('такт 2 · доля 2');
    expect(barBeatLabel(grid, 3.0)).toBe('такт 2 · доля 2.5');
  });
  it('новый шот встаёт до следующего шота и не налезает на существующий', () => {
    const s = new Store(createProject());
    const r = s.dispatch({ author: 'user', commands: [{ type: 'set_grid', bpm: 120, downbeat: 0 }, { type: 'add_shot', name: 'A', start: { s: 3 }, end: { s: 5 } }] });
    expect(r.ok).toBe(true);
    expect(newShotRange(s.doc, 0.1, 4)).toEqual({ start: 0, end: 3 }); // 4 такта = 8 с, но до шота A — 3 с
    expect(newShotRange(s.doc, 4, 1)).toBeNull(); // внутри A
    expect(newShotRange(s.doc, 5.2, 1)).toEqual({ start: 5, end: 7 });
    expect(shotAt(s.doc, 4)?.shot.name).toBe('A');
    expect(shotAt(s.doc, 5)).toBeUndefined();
  });
  it('шот целиком: свободно в пустоте, упирается в соседа, за его середину — меняются местами', () => {
    const s = new Store(createProject());
    expect(s.dispatch({ author: 'user', commands: [
      { type: 'set_comp', duration: 20 }, { type: 'set_grid', bpm: 120, downbeat: 0 },
      { type: 'add_shot', id: 'A', name: 'A', start: { s: 0 }, end: { s: 2 } },
      { type: 'add_shot', id: 'B', name: 'B', start: { beat: 4 }, end: { beat: 12 } }, // 2…6 с, в долях
      { type: 'add_shot', id: 'C', name: 'C', start: { s: 8 }, end: { s: 9 } },
    ] }).ok).toBe(true);
    expect(arrangeShot(s.doc, 'C', 10)).toEqual([{ id: 'C', start: 10, end: 11 }]); // пустота справа
    expect(arrangeShot(s.doc, 'C', 5.5)).toEqual([{ id: 'C', start: 6, end: 7 }]); // упёрся в B
    expect(arrangeShot(s.doc, 'C', 19.5)).toEqual([{ id: 'C', start: 19, end: 20 }]); // не за конец клипа
    // A за середину B (4 с): меняются, B встаёт на место A, A — в конец бывшего B
    expect(arrangeShot(s.doc, 'A', 3.5)).toEqual([{ id: 'B', start: 0, end: 4 }, { id: 'A', start: 4, end: 6 }]);
    // C через двоих влево — в самое начало; каждый сосед сдвигается на его длину, промежуток остаётся
    expect(arrangeShot(s.doc, 'C', 0)).toEqual([{ id: 'C', start: 0, end: 1 }, { id: 'A', start: 1, end: 3 }, { id: 'B', start: 5, end: 9 }]);
    // перестановка — одна транзакция: промежуточное пересечение не мешает, привязка в долях остаётся долями
    const res = arrangeShot(s.doc, 'A', 3.5);
    const cmds = res.map((r) => { const sh = s.doc.shots.find((x) => x.id === r.id)!; return { type: 'move_shot' as const, shot: r.id, start: retime(s.doc, sh.start, r.start), end: retime(s.doc, sh.end, r.end) }; });
    expect(s.dispatch({ author: 'user', commands: cmds }).ok).toBe(true);
    expect(s.doc.shots.find((x) => x.id === 'B')!.start).toEqual({ beat: 0 });
    expect(shotAt(s.doc, 5)?.shot.id).toBe('A');
  });
  it('масштаб щипком: точка под курсором на месте, в пределах', () => {
    const r = zoomAt(100, 500, 200, -50); // приблизить
    expect(r.zoom).toBeGreaterThan(100);
    expect((r.scrollLeft + 200) / r.zoom).toBeCloseTo((500 + 200) / 100, 6);
    expect(zoomAt(ZOOM_MAX, 0, 0, -500).zoom).toBe(ZOOM_MAX);
  });
});

describe('пререндер и качество превью', () => {
  interface Fake { width: number; height: number; closed: boolean; close(): void }
  const bmp = (w = 100, h = 50): Fake => ({ width: w, height: h, closed: false, close() { this.closed = true; } });
  it('кэш кадров: отрезки, бюджет памяти, сброс по ключу', () => {
    const c = new PreviewCache<Fake>(100 * 50 * 4 * 3);
    c.sync('a');
    for (const i of [0, 1, 2]) expect(c.put(i, bmp())).toBe(true);
    const extra = bmp();
    expect(c.put(10, extra)).toBe(false); // не влезло — закрыт, не хранится
    expect(extra.closed).toBe(true);
    expect(c.ranges()).toEqual([[0, 2]]);
    expect(c.sync('a')).toBe(false);
    const b1 = c.get(1)!;
    expect(c.sync('b')).toBe(true);
    expect(b1.closed).toBe(true);
    expect(c.size).toBe(0);
  });
  it('авто-качество: снижает, когда не успевает, поднимает не сразу, на паузе — полное', () => {
    expect(autoScale(1, 20, 30, true, 0)).toBe(0.5);
    expect(autoScale(0.25, 10, 30, true, 0)).toBe(0.25);
    expect(autoScale(0.5, 30, 30, true, 2)).toBe(0.5);
    expect(autoScale(0.5, 30, 30, true, 9)).toBe(1);
    expect(autoScale(0.25, 5, 30, false, 0)).toBe(1);
  });
});

describe('пресеты частиц', () => {
  it('каждый пресет ставится на слой частиц одной записью и заменяет модули, эффекты слоя остаются', () => {
    const s = new Store(createProject());
    expect(s.dispatch({ author: 'user', commands: [
      { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 4 } },
      { type: 'add_layer', shot: 'a', layer: { id: 'fx', type: 'emitter', name: 'Ч' } },
      { type: 'add_stack', target: 'shots/a/layers/fx', item: { type: 'spawnRate' } },
      { type: 'add_stack', target: 'shots/a/layers/fx', item: { type: 'glow' } },
    ] }).ok).toBe(true);
    for (const p of PARTICLE_PRESETS) {
      const layer = () => s.doc.shots[0]!.layers.find((l) => l.id === 'fx')!;
      const mods = layer().stack.filter((i) => i.type !== 'glow').map((i) => i.id);
      const r = s.dispatch({ author: 'user', commands: presetCommands('shots/a/layers/fx', mods, p) as never });
      expect(r.ok, `${p.id}: ${!r.ok ? r.error.message : ''}`).toBe(true);
      expect(layer().stack.map((i) => i.type)).toEqual([...p.stack.map(([t]) => t), 'glow']);
    }
  });
});

describe('камера', () => {
  const cam = (params: Record<string, unknown>): LayerFrame => ({ id: 'cam1', type: 'camera', name: 'Камера', enabled: true, parent: null, source: null, params, stack: [] }) as unknown as LayerFrame;
  it('толчок вперёд двигает камеру и цель вдоль взгляда', () => {
    const p = cameraPose(cam({ position: [0, 0, 5], target: [0, 0, 0], push: 2 }), 0, 1);
    expect(p.position).toEqual([0, 0, 3]);
    expect(p.target).toEqual([0, 0, -2]);
  });
  it('без цели смотрит по повороту', () => {
    const p = cameraPose(cam({ position: [0, 0, 0], useTarget: false, rotation: [0, 90, 0] }), 0, 1);
    expect(p.target[0]).toBeCloseTo(-1);
    expect(p.target[2]).toBeCloseTo(0);
  });
  it('ручная камера детерминирована и зависит от сида', () => {
    const l = cam({ position: [0, 0, 5], handheldAmp: 1, handheldDrift: 1 });
    expect(cameraPose(l, 1.234, 7)).toEqual(cameraPose(l, 1.234, 7));
    expect(cameraPose(l, 1.234, 7).position).not.toEqual(cameraPose(l, 1.234, 8).position);
    expect(cameraPose(l, 1.234, 7).position).not.toEqual([0, 0, 5]);
  });
});

describe('линейка таймлайна в секундах', () => {
  it('подписи: целые секунды «м:сс», дробные шаги с десятыми и сотыми', () => {
    expect(rulerLabel(7, 1)).toBe('0:07');
    expect(rulerLabel(75, 15)).toBe('1:15');
    expect(rulerLabel(7.5, 0.5)).toBe('0:07.5');
    expect(rulerLabel(7.25, 0.05)).toBe('0:07.25');
  });
  it('шаг по масштабу: подписи не теснее 64 px, метки идут от начала окна', () => {
    const marks = rulerMarks(90, 0, 4);
    expect(marks.map((m) => m.label)).toEqual(['0:00', '0:01', '0:02', '0:03', '0:04']); // 90 px на секунду
    expect(rulerMarks(20, 0, 20).map((m) => m.t)).toEqual([0, 5, 10, 15, 20]); // 20 px/с → шаг 5 с
    const dense = rulerMarks(900, 1, 1.5);
    expect(dense.map((m) => m.t)).toEqual([1, 1.1, 1.2, 1.3, 1.4, 1.5]);
    expect(rulerMarks(90, -3, -1)).toEqual([]);
  });
});

describe('навигация по кадру во вьюпорте', () => {
  const box = { w: 800, h: 500 }, fit = { w: 640, h: 360 };
  it('масштаб держит точку под курсором', () => {
    const v0 = { z: 1.5, x: 30, y: -20 };
    const cx = 120, cy = -60, v1 = zoomFrameAt(v0, 2, cx, cy);
    // координата кадра под курсором до и после совпадает: (c − сдвиг) / масштаб
    expect((cx - v0.x) / v0.z).toBeCloseTo((cx - v1.x) / v1.z, 9);
    expect((cy - v0.y) / v0.z).toBeCloseTo((cy - v1.y) / v1.z, 9);
    expect(v1.z).toBeCloseTo(3, 9);
  });
  it('границы масштаба и сдвиг не выводят кадр за панель', () => {
    expect(zoomFrameAt({ z: 15, x: 0, y: 0 }, 10, 0, 0).z).toBe(FRAME_ZOOM_MAX);
    expect(zoomFrameAt({ z: 0.2, x: 0, y: 0 }, 0.01, 0, 0).z).toBe(FRAME_ZOOM_MIN);
    const far = clampFramePan({ z: 1, x: 5000, y: -5000 }, box, fit);
    expect(far.x).toBe(800 / 2 + 320 - 48); expect(far.y).toBe(-(500 / 2 + 180 - 48));
  });
  it('процент и «100 %»: пиксель кадра = пиксель экрана', () => {
    expect(framePercent(fitView(), 640, 1920)).toBe(33);
    const a = actualSize({ z: 1, x: 40, y: 10 }, 640, 1920);
    expect(framePercent(a, 640, 1920)).toBe(100);
    expect(a.x).toBeCloseTo(40 * 3, 6); // центр панели неподвижен: сдвиг масштабируется вместе с кадром
  });
  it('жесты: щипок и колесо мыши — масштаб, два пальца — сдвиг', () => {
    expect(wheelIntent({ deltaX: 0, deltaY: -4, deltaMode: 0, ctrlKey: true })).toBe('zoom');
    expect(wheelIntent({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false })).toBe('zoom');
    expect(wheelIntent({ deltaX: 0, deltaY: 3, deltaMode: 1, ctrlKey: false })).toBe('zoom');
    expect(wheelIntent({ deltaX: 6, deltaY: 11.5, deltaMode: 0, ctrlKey: false })).toBe('pan');
    expect(wheelFactor({ deltaX: 0, deltaY: -100, deltaMode: 0, ctrlKey: false })).toBeGreaterThan(1);
    expect(wheelFactor({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false })).toBeLessThan(1);
  });
});
