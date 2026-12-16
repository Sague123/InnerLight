/**
 * Склейка по метке: A кончается на метке, B начинается с неё (привязка к метке, а не к секундам).
 * Сдвиг метки ведёт за собой всё, что принадлежит этим клипам: звук видео и ключи анимации.
 *
 * Был баг (найден сценарием tests/e2e/cs-edit.e2e.ts): set_marker двигал только сами ссылки на метку — шоты ехали,
 * а связанный звук (offset/dur в секундах) и ключи внутри шота оставались на старых местах: звук B звучал на 1,5 с,
 * когда картинка уже была на 1,7 с. Теперь set_marker переиспользует логику move_shot (оба края на метке) и set_shot (край — подрезка).
 */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { resolveTime, timeContext } from '../src/core/time.js';

function cutProject() {
  const s = new Store(createProject({ duration: 8, fps: 30, bpm: 120 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_shot', id: 'b', name: 'B', start: { s: 2 }, end: { s: 4 }, camera: false },
    { type: 'add_audio', clip: { id: 'aa', name: 'A', file: 'a.mp4', role: 'sfx', offset: 0, dur: 2, link: 'a' } },
    { type: 'add_audio', clip: { id: 'ab', name: 'B', file: 'b.mp4', role: 'sfx', offset: 2, dur: 2, link: 'b' } },
    { type: 'add_layer', shot: 'b', layer: { id: 'text', type: 'text3d', name: 'Текст' } },
    // анимация внутри B: ключи на 0,5 и 1,5 с от начала клипа (абсолютное время 2,5 и 3,5)
    { type: 'set_keys', target: 'shots/b/layers/text/params/scale', keys: [{ time: { s: 2.5 }, v: 1, ease: 'linear' }, { time: { s: 3.5 }, v: 2, ease: 'linear' }] },
    { type: 'add_marker', marker: { id: 'cut', time: { s: 1.5 }, name: 'Склейка' } },
    { type: 'set_shot', shot: 'a', end: { marker: 'cut', offset: 0 } },
    { type: 'move_shot', shot: 'b', start: { marker: 'cut', offset: 0 }, end: { marker: 'cut', offset: 2 } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  return s;
}
const start = (s: Store, id: string) => resolveTime(timeContext(s.doc), s.doc.shots.find((x) => x.id === id)!.start);
const end = (s: Store, id: string) => resolveTime(timeContext(s.doc), s.doc.shots.find((x) => x.id === id)!.end);

describe('склейка по метке: сдвиг метки', () => {
  it('исходное состояние: B начинается на метке и звучит с неё, его ключи сдвинуты вместе с клипом', () => {
    const s = cutProject();
    expect([start(s, 'a'), end(s, 'a'), start(s, 'b'), end(s, 'b')]).toEqual([0, 1.5, 1.5, 3.5]);
    expect(s.doc.audio.find((c) => c.id === 'ab')!.offset).toBeCloseTo(1.5, 4);
    expect(s.doc.shots[1]!.layers[0]!.params.scale!.keys.map((k) => (k.time as { s: number }).s)).toEqual([2, 3]);
  });

  it('метка +0,2 с: звук B начинается там же, где картинка B', () => {
    const s = cutProject();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never }).ok).toBe(true);
    expect(start(s, 'b')).toBeCloseTo(1.7, 4);
    expect(s.doc.audio.find((c) => c.id === 'ab')!.offset).toBeCloseTo(start(s, 'b'), 3);
  });

  it('метка +0,2 с: звук A кончается на новой границе вместе с картинкой A', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never });
    const c = s.doc.audio.find((x) => x.id === 'aa')!;
    expect(c.offset + (c.dur ?? 0)).toBeCloseTo(end(s, 'a'), 3);
  });

  it('метка +0,2 с: ключи внутри B едут вместе с клипом, как при перетаскивании клипа', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never });
    const keys = s.doc.shots[1]!.layers[0]!.params.scale!.keys.map((k) => resolveTime(timeContext(s.doc), k.time));
    expect(keys).toEqual([2.2, 3.2].map((x) => expect.closeTo(x, 4)));
  });

  it('метка −0,3 с (назад): всё то же в обратную сторону; A подрезан, B сдвинут', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.2 } }] as never });
    const ab = s.doc.audio.find((x) => x.id === 'ab')!, aa = s.doc.audio.find((x) => x.id === 'aa')!;
    expect(ab.offset).toBeCloseTo(1.2, 4);
    expect(aa.offset + (aa.dur ?? 0)).toBeCloseTo(1.2, 4);
    expect(s.doc.shots[1]!.layers[0]!.params.scale!.keys.map((k) => resolveTime(timeContext(s.doc), k.time))).toEqual([1.7, 2.7].map((x) => expect.closeTo(x, 4)));
  });

  it('отдельная музыка и клипы без привязки к метке не двигаются', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [
      { type: 'add_audio', clip: { id: 'music', name: 'Музыка', file: 'm.wav', role: 'music', offset: 0.25, dur: 4 } },
      { type: 'add_shot', id: 'c', name: 'C', start: { s: 5 }, end: { s: 6 }, camera: false },
      { type: 'add_audio', clip: { id: 'ac', name: 'C', file: 'c.mp4', role: 'sfx', offset: 5, dur: 1, link: 'c' } },
    ] as never });
    const before = structuredClone({ music: s.doc.audio.find((x) => x.id === 'music'), ac: s.doc.audio.find((x) => x.id === 'ac'), c: s.doc.shots.find((x) => x.id === 'c') });
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never });
    expect({ music: s.doc.audio.find((x) => x.id === 'music'), ac: s.doc.audio.find((x) => x.id === 'ac'), c: s.doc.shots.find((x) => x.id === 'c') }).toEqual(before);
  });

  it('только край на метке (начало B на метке, конец — в секундах): подрезка, звук начинается на новой границе', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [{ type: 'set_shot', shot: 'b', end: { s: 3.5 } }] as never });
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never });
    const ab = s.doc.audio.find((x) => x.id === 'ab')!;
    expect(start(s, 'b')).toBeCloseTo(1.7, 4);
    expect(end(s, 'b')).toBeCloseTo(3.5, 4);
    expect(ab.offset + ab.in).toBeCloseTo(1.7, 3); // звук начинается на новой границе
    expect(ab.offset + ab.in + (ab.dur ?? 0)).toBeCloseTo(3.5, 3); // и кончается там же, где шот
  });

  it('Undo возвращает документ целиком одним шагом, Redo — обратно', () => {
    const s = cutProject();
    const before = structuredClone(s.doc);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never }).ok).toBe(true);
    const after = structuredClone(s.doc);
    expect(after).not.toEqual(before);
    s.undo();
    expect(s.doc).toEqual(before);
    s.redo();
    expect(s.doc).toEqual(after);
  });

  it('переименование метки без сдвига ничего не трогает', () => {
    const s = cutProject();
    const before = structuredClone(s.doc.audio);
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', name: 'Другое имя' }] as never });
    expect(s.doc.audio).toEqual(before);
  });
});

describe('сдвиг метки Claude: права на связанное проверяются, команда применяется целиком или не применяется', () => {
  const move = { type: 'set_marker', marker: 'cut', time: { s: 1.7 } } as never;
  const claude = (s: Store) => s.dispatch({ author: 'claude', commands: [move] });
  const denied = (r: ReturnType<typeof claude>) => !r.ok && r.error.code === 'not_granted';

  it('помечена только метка: сдвиг отклонён целиком — ни метка, ни шоты, ни звук не тронуты', () => {
    const s = cutProject();
    s.startTask({ prompt: 'подвинь склейку', marks: ['markers/cut'] });
    const before = structuredClone(s.doc), depth = s.history.length;
    expect(denied(claude(s))).toBe(true);
    expect(s.doc).toEqual(before);
    expect(s.history.length).toBe(depth);
  });

  it('метка и шоты, но не связанный звук: отклонено целиком, без частичного сдвига', () => {
    const s = cutProject();
    s.startTask({ prompt: 'x', marks: ['markers/cut', 'shots/a', 'shots/b'] });
    const before = structuredClone(s.doc);
    const r = claude(s);
    expect(denied(r)).toBe(true);
    expect(!r.ok && r.error.message).toMatch(/audio\//); // ошибка называет звук, к которому нет доступа
    expect(s.doc).toEqual(before);
  });

  it('метка и звук, но не шоты (ключи внутри B): отклонено целиком', () => {
    const s = cutProject();
    s.startTask({ prompt: 'x', marks: ['markers/cut', 'audio/aa', 'audio/ab'] });
    const before = structuredClone(s.doc);
    expect(denied(claude(s))).toBe(true);
    expect(s.doc).toEqual(before);
  });

  it('доступ к метке, одному шоту и его звуку, а второй клип закрыт: отклонено целиком', () => {
    const s = cutProject();
    s.startTask({ prompt: 'x', marks: ['markers/cut', 'shots/b', 'audio/ab'] });
    const before = structuredClone(s.doc);
    expect(denied(claude(s))).toBe(true); // конец A на метке, а A и его звук не помечены
    expect(s.doc).toEqual(before);
  });

  it('полный доступ: метка, шоты и звук едут одной операцией; Undo возвращает всё одним шагом', () => {
    const s = cutProject();
    s.startTask({ prompt: 'x', marks: ['markers/cut', 'shots/a', 'shots/b', 'audio/aa', 'audio/ab'] });
    const before = structuredClone(s.doc), depth = s.history.length;
    expect(claude(s).ok).toBe(true);
    expect(s.history.length).toBe(depth + 1); // одна запись истории
    expect(start(s, 'b')).toBeCloseTo(1.7, 4);
    expect(s.doc.audio.find((x) => x.id === 'ab')!.offset).toBeCloseTo(1.7, 4);
    const aa = s.doc.audio.find((x) => x.id === 'aa')!;
    expect(aa.offset + (aa.dur ?? 0)).toBeCloseTo(1.7, 4);
    expect(s.doc.shots[1]!.layers[0]!.params.scale!.keys.map((k) => resolveTime(timeContext(s.doc), k.time))).toEqual([2.2, 3.2].map((x) => expect.closeTo(x, 4)));
    s.undo();
    expect(s.doc).toEqual(before);
  });

  it('музыка без привязки не нужна для сдвига: доступ к ней не требуется и она не двигается', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [{ type: 'add_audio', clip: { id: 'music', name: 'Музыка', file: 'm.wav', role: 'music', offset: 0.25, dur: 4 } }] as never });
    s.startTask({ prompt: 'x', marks: ['markers/cut', 'shots/a', 'shots/b', 'audio/aa', 'audio/ab'] });
    const music = structuredClone(s.doc.audio.find((x) => x.id === 'music'));
    expect(claude(s).ok).toBe(true);
    expect(s.doc.audio.find((x) => x.id === 'music')).toEqual(music);
  });

  it('переименование метки только с доступом к метке проходит: сдвига нет — связанное не затрагивается', () => {
    const s = cutProject();
    s.startTask({ prompt: 'x', marks: ['markers/cut'] });
    const audio = structuredClone(s.doc.audio);
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_marker', marker: 'cut', name: 'Другое имя' }] as never }).ok).toBe(true);
    expect(s.doc.audio).toEqual(audio);
  });
});
