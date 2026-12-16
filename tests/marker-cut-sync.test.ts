/**
 * Склейка по метке: A кончается на метке, B начинается с неё (привязка к метке, а не к секундам).
 * Сдвиг метки должен вести за собой всё, что принадлежит этим клипам: звук видео и ключи анимации.
 *
 * ИЗВЕСТНЫЙ БАГ (найден сценарием tests/e2e/cs-edit.e2e.ts): `set_marker` двигает только сами ссылки на метку —
 * шоты сдвигаются, а связанный звук (offset/dur в секундах) и ключи внутри шота остаются на старых местах.
 * Тесты ниже описывают правильное поведение и помечены it.fails: пока баг есть, они «проходят» как ожидаемо
 * падающие; когда баг исправят, Vitest сам покажет, что it.fails надо заменить на it.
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

  it.fails('метка +0,2 с: шоты сдвинулись — звук B начинается там же, где картинка B (сейчас звук остаётся на 1,5 с)', () => {
    const s = cutProject();
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never }).ok).toBe(true);
    expect(start(s, 'b')).toBeCloseTo(1.7, 4); // картинка сдвинулась (это работает)
    expect(s.doc.audio.find((c) => c.id === 'ab')!.offset).toBeCloseTo(start(s, 'b'), 3);
  });

  it.fails('метка +0,2 с: звук A кончается там же, где картинка A (сейчас обрывается на 1,5 с)', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never });
    const c = s.doc.audio.find((x) => x.id === 'aa')!;
    expect(c.offset + (c.dur ?? 0)).toBeCloseTo(end(s, 'a'), 3);
  });

  it.fails('метка +0,2 с: ключи внутри B едут вместе с клипом, как при перетаскивании клипа (сейчас остаются на месте)', () => {
    const s = cutProject();
    s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'cut', time: { s: 1.7 } }] as never });
    const keys = s.doc.shots[1]!.layers[0]!.params.scale!.keys.map((k) => resolveTime(timeContext(s.doc), k.time));
    expect(keys).toEqual([2.2, 3.2].map((x) => expect.closeTo(x, 4)));
  });
});
