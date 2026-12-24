import { expect, it } from 'vitest';
import { markersByTime, markersInRange, nextMarkerName, removeMarkerCommands } from '../src/app/renderer/marker-ops.js';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { resolveTime, timeContext } from '../src/core/time.js';

const project = () => {
  const s = new Store(createProject({ duration: 10, fps: 30 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_marker', marker: { id: 'b', name: 'Метка 2', time: { s: 5 } } },
    { type: 'add_marker', marker: { id: 'x', name: 'Бочка 41', time: { s: 2 }, kind: 'auto' } },
    { type: 'add_marker', marker: { id: 'a', name: 'Припев', time: { s: 1 } } },
    { type: 'add_shot', id: 's', name: 'Шот', start: { marker: 'x', offset: 0 }, end: { s: 6 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 't', type: 'solid', name: 'Фон' } },
    { type: 'set_key', target: 'shots/s/layers/t/params/opacity', key: { id: 'k', time: { marker: 'x', offset: 0.5 }, v: 1 } },
  ] as never });
  expect(r.ok).toBe(true);
  return s;
};

it('порядок и диапазон — по времени на линейке, а не по порядку создания', () => {
  const s = project();
  expect(markersByTime(s.doc).map((v) => v.marker.id)).toEqual(['a', 'x', 'b']);
  expect(markersInRange(s.doc, 2.5, 0.5)).toEqual(['a', 'x']);
  expect(markersInRange(s.doc, 2, 2)).toEqual(['x']);
  expect(markersInRange(s.doc, 6, 9)).toEqual([]);
});

it('имя новой метки — следующий номер среди ручных; авто-метки счёт не сбивают', () => {
  const s = project();
  expect(nextMarkerName(s.doc)).toBe('Метка 3');
  expect(nextMarkerName(createProject({}))).toBe('Метка 1');
});

it('удаление нескольких меток: одна запись Undo, привязанное остаётся на своих секундах', () => {
  const s = project();
  const at = () => { const tc = timeContext(s.doc), shot = s.doc.shots[0]!; return [resolveTime(tc, shot.start), resolveTime(tc, shot.end), resolveTime(tc, shot.layers[0]!.params.opacity!.keys[0]!.time)]; };
  const before = at(), seq = s.seq;
  const r = s.dispatch({ author: 'user', commands: removeMarkerCommands(['a', 'x']) as never });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  expect(s.doc.markers.map((m) => m.id)).toEqual(['b']);
  expect(at()).toEqual(before);
  expect(s.seq).toBe(seq + 1);
  s.undo();
  expect(s.doc.markers.map((m) => m.id).sort()).toEqual(['a', 'b', 'x']);
  expect(s.doc.shots[0]!.start).toEqual({ marker: 'x', offset: 0 });
});
