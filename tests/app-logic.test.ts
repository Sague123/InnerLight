/** Чистая логика окна: сетка таймлайна, снап, место под новый шот, поза камеры. */
import { describe, expect, it } from 'vitest';
import { cameraPose } from '../src/core/camera.js';
import { createProject } from '../src/core/defaults.js';
import type { LayerFrame } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { barBeatLabel, formatTime, gridTicks, newShotRange, shotAt, snapTime } from '../src/app/renderer/timeline-math.js';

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
