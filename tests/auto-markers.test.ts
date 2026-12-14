import { describe, expect, it } from 'vitest';
import { autoMarkers, existingAuto } from '../src/core/auto-markers.js';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { resolveTime, timeContext } from '../src/core/time.js';

function store() {
  const s = new Store(createProject());
  const ok = s.dispatch({ author: 'user', commands: [
    { type: 'set_comp', duration: 10 },
    { type: 'set_grid', bpm: 120, downbeat: 0.5 },
    { type: 'add_audio', track: { id: 'mus', name: 'm', file: 'm.wav', role: 'music', offset: 0.25 } },
    { type: 'set_analysis', track: 'mus', analysis: { bpm: 120, downbeat: 0.25, beatsPerBar: 4, onsets: { kick: [0.25, 1.25, 2.25, 3.25, 9.9], snare: [0.75], hat: [], bass: [0.5, 1.5] }, sections: [] } },
  ] });
  expect(ok.ok).toBe(true);
  return s;
}

describe('метки из анализа', () => {
  it('по бочке: со сдвигом дорожки, в пределах клипа, каждый N-й, в отрезке', () => {
    const s = store();
    expect(autoMarkers(s.doc, 'mus', 'kick').map((m) => m.time)).toEqual([{ s: 0.5 }, { s: 1.5 }, { s: 2.5 }, { s: 3.5 }]);
    expect(autoMarkers(s.doc, 'mus', 'kick', { every: 2 }).map((m) => m.name)).toEqual(['Бочка 1', 'Бочка 3']);
    expect(autoMarkers(s.doc, 'mus', 'kick', { from: 1, to: 3 }).map((m) => m.time)).toEqual([{ s: 1.5 }, { s: 2.5 }]);
    expect(autoMarkers(s.doc, 'mus', 'bass')).toHaveLength(2);
  });

  it('по тактам: в долях сетки, едут при смене темпа', () => {
    const s = store();
    const bars = autoMarkers(s.doc, 'mus', 'bar');
    expect(bars.map((m) => m.time)).toEqual([{ beat: 0 }, { beat: 4 }, { beat: 8 }, { beat: 12 }, { beat: 16 }]);
    expect(bars[1]!.name).toBe('Такт 2');
    expect(s.dispatch({ author: 'user', commands: bars.map((m) => ({ type: 'add_marker', marker: { ...m, kind: 'auto' } })) }).ok).toBe(true);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_grid', bpm: 60 }] }).ok).toBe(true);
    expect(resolveTime(timeContext(s.doc), s.doc.markers[1]!.time)).toBeCloseTo(4.5, 6);
  });

  it('повторная расстановка заменяет прежние метки своего вида, ручные не трогает, привязанное не ломается', () => {
    const s = store();
    const place = (every: number) => s.dispatch({ author: 'user', commands: [
      ...existingAuto(s.doc, 'kick').map((m) => ({ type: 'remove_marker', marker: m.id, detach: true })),
      ...autoMarkers(s.doc, 'mus', 'kick', { every }).map((m) => ({ type: 'add_marker', marker: { ...m, kind: 'auto' } })),
    ] });
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_marker', marker: { time: { s: 5 }, name: 'Бочка своя' } }] }).ok).toBe(true);
    expect(place(1).ok).toBe(true);
    const k2 = s.doc.markers.find((m) => m.name === 'Бочка 2')!;
    expect(s.dispatch({ author: 'user', commands: [{ type: 'add_shot', id: 'a', name: 'A', start: { marker: k2.id, offset: 0 }, end: { s: 4 } }] }).ok).toBe(true);
    expect(place(2).ok).toBe(true);
    expect(s.doc.markers.filter((m) => m.kind === 'auto').map((m) => m.name)).toEqual(['Бочка 1', 'Бочка 3']);
    expect(s.doc.markers.some((m) => m.name === 'Бочка своя')).toBe(true);
    expect(s.doc.shots[0]!.start).toEqual({ s: 1.5 }); // метка ушла — шот остался на месте в секундах
  });
});
