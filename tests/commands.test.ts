import { describe, expect, it } from 'vitest';
import { keySec, barBeat, beatToSec } from '../src/core/time.js';
import { fixtureStore } from './helpers.js';

const POS = 'shots/s3/layers/txt3/props/position';

describe('команды', () => {
  it('фикстура: 6 шотов по порядку и два слоя', () => {
    const s = fixtureStore();
    expect(s.doc.shots.map((x) => x.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    expect(s.doc.shots[2]!.layers[0]!.id).toBe('txt3');
  });

  it('транзакция = один шаг undo, redo возвращает её', () => {
    const s = fixtureStore();
    const before = structuredClone(s.doc);
    const r = s.dispatch({
      author: 'user',
      commands: [
        { type: 'set_prop', target: POS, value: [0, 0.4, -2.1] },
        { type: 'set_key', target: POS, key: { time: { s: 4 }, v: [0, 0, 0] } },
        { type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.25 } },
      ],
    });
    expect(r.ok).toBe(true);
    const after = structuredClone(s.doc);
    s.undo();
    expect(s.doc).toEqual(before);
    s.redo();
    expect(s.doc).toEqual(after);
  });

  it('ключи держатся отсортированными, в том числе ключи на долях', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'user', commands: [
      { type: 'set_key', target: POS, key: { id: 'k3', time: { s: 5 }, v: [0, 0, 3] } },
      { type: 'set_key', target: POS, key: { id: 'k1', time: { s: 3.8 }, v: [0, 0, 1] } },
      { type: 'set_key', target: POS, key: { id: 'k2', time: { beat: 9 }, v: [0, 0, 2] } },
    ] });
    const keys = s.doc.shots[2]!.layers[0]!.props.position!.keys;
    expect(keys.map((k) => k.id)).toEqual(['k1', 'k2', 'k3']);
    expect(keySec(s.doc.audio, keys[1]!.time)).toBeCloseTo(9 * 60 / 129);
    const m = s.dispatch({ author: 'user', commands: [{ type: 'move_key', target: POS, key: 'k1', time: { s: 5.5 } }] });
    expect(m.ok).toBe(true);
    expect(s.doc.shots[2]!.layers[0]!.props.position!.keys.map((k) => k.id)).toEqual(['k2', 'k3', 'k1']);
  });

  it('split_shot режет шот, копирует слои с новыми id, переход уходит во вторую часть', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'user', commands: [{ type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.2 } }] });
    const r = s.dispatch({ author: 'user', commands: [{ type: 'split_shot', shot: 's3', at: 4.5, newId: 's3b' }] });
    expect(r.ok).toBe(true);
    const ids = s.doc.shots.map((x) => x.id);
    expect(ids.indexOf('s3b')).toBe(ids.indexOf('s3') + 1);
    const a = s.doc.shots.find((x) => x.id === 's3')!, b = s.doc.shots.find((x) => x.id === 's3b')!;
    expect([a.end, b.start, b.end]).toEqual([4.5, 4.5, 5.81]);
    expect(a.transition).toBeNull();
    expect(b.transition).toEqual({ type: 'whip', dur: 0.2 });
    expect(b.layers[0]!.id).not.toBe('txt3');
  });

  it('документ проверяется после транзакции: пересечение шотов отклоняется целиком', () => {
    const s = fixtureStore();
    const before = structuredClone(s.doc);
    const r = s.dispatch({ author: 'user', commands: [
      { type: 'set_prop', target: POS, value: [1, 1, 1] },
      { type: 'set_shot_time', shot: 's2', end: 4 },
    ] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid');
    expect(s.doc).toEqual(before);
  });

  it('ошибки команд: неизвестный шот, кривые аргументы, пустая транзакция', () => {
    const s = fixtureStore();
    const r1 = s.dispatch({ author: 'user', commands: [{ type: 'remove_shot', shot: 'nope' }] });
    expect(!r1.ok && r1.error.code).toBe('not_found');
    const r2 = s.dispatch({ author: 'user', commands: [{ type: 'set_prop', target: 'audio/bpm', value: 1 }] });
    expect(!r2.ok && r2.error.code).toBe('invalid');
    const r3 = s.dispatch({ author: 'user', commands: [] });
    expect(!r3.ok && r3.error.code).toBe('empty');
  });

  it('новые id выдаются счётчиком и не повторяются', () => {
    const s = fixtureStore();
    s.dispatch({ author: 'user', commands: [
      { type: 'add_layer', shot: 's1', layer: { type: 'text3d', name: 'a' } },
      { type: 'add_layer', shot: 's1', layer: { type: 'text3d', name: 'b' } },
    ] });
    expect(s.doc.shots[0]!.layers.map((l) => l.id)).toEqual(['l1', 'l2']);
  });

  it('слова, аудио, макросы, заметки, пост, толчки', () => {
    const s = fixtureStore();
    const r = s.dispatch({ author: 'user', commands: [
      { type: 'set_audio', bpm: 129, downbeat: 0.12, file: 'track.wav' },
      { type: 'set_words', words: [{ id: 'w2', t: 1, d: 0.4, text: 'слово' }, { id: 'w1', t: 0.2, d: 0.5, text: '*АКЦЕНТ*', accent: true }] },
      { type: 'move_word', word: 'w2', t: 1.2 },
      { type: 'set_macro', macro: { id: 'energy', name: 'Энергия', value: 0.7, drives: [{ path: 'shots/s1/camera/handheld/amp', min: 0, max: 0.5 }] } },
      { type: 'add_note', note: { t: 5, text: 'медленно' } },
      { type: 'set_post', shot: 's1', key: 'bloom', value: 0.6 },
      { type: 'add_push', shot: 's4', push: { beat: barBeat(4, 2), strength: 0.6 } },
      { type: 'set_camera_rig', shot: 's4', handheld: { amp: 0.2 }, focus: { target: 'fx1' } },
    ] });
    expect(r.ok).toBe(true);
    expect(s.doc.audio.words.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(s.doc.audio.words[1]!.t).toBe(1.2);
    expect(s.doc.notes[0]!.status).toBe('open');
    expect(beatToSec(s.doc.audio, s.doc.shots[3]!.camera.pushes[0]!.beat)).toBeCloseTo(0.12 + 13 * 60 / 129);
  });
});
