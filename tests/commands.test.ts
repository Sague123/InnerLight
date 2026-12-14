import { describe, expect, it } from 'vitest';
import { barBeat, beatToSec, resolveTime, timeContext } from '../src/core/time.js';
import { CAM3, FX1, FX_RATE, fixtureStore, L, POS, SCALE, TXT3 } from './helpers.js';

const ok = (r: { ok: boolean; error?: { message: string } }) => { if (!r.ok) throw new Error(r.error?.message); return r; };

describe('команды v2', () => {
  it('фикстура: 6 шотов по порядку, у каждого своя камера, текст и эмиттер', () => {
    const s = fixtureStore();
    expect(s.doc.shots.map((x) => x.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    expect(s.doc.shots.map((x) => x.layers[0]!.type)).toEqual(Array(6).fill('camera'));
    expect(L(s.doc, 'cam3').id).toBe('cam3');
    expect(L(s.doc, 'fx1').stack.map((i) => i.type)).toEqual(['spawnRate', 'init']);
    // параметры по умолчанию — из реестра
    expect(L(s.doc, 'txt3').params.color!.value).toBe('#F4F5F7');
  });

  it('транзакция = один шаг undo, redo возвращает её', () => {
    const s = fixtureStore();
    const before = structuredClone(s.doc);
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'set_param', target: POS, value: [0, 0.4, -2.1] },
      { type: 'set_key', target: POS, key: { time: { s: 4 }, v: [0, 0, 0] } },
      { type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.25 } },
    ] }));
    const after = structuredClone(s.doc);
    s.undo();
    expect(s.doc).toEqual(before);
    s.redo();
    expect(s.doc).toEqual(after);
  });

  it('значения проверяются по реестру: тип, диапазон, неизвестный параметр', () => {
    const s = fixtureStore();
    const bad = [
      { type: 'set_param', target: POS, value: 5 },
      { type: 'set_param', target: `${TXT3}/params/opacity`, value: 2 },
      { type: 'set_param', target: `${TXT3}/params/color`, value: 'красный' },
      { type: 'set_param', target: `${TXT3}/params/nope`, value: 1 },
      { type: 'set_key', target: `${TXT3}/params/text`, key: { time: { s: 4 }, v: 'А' } },
      { type: 'add_stack', target: TXT3, item: { type: 'gravity' } },
      { type: 'add_stack', target: 'shots/s3', item: { type: 'reveal' } },
      { type: 'add_layer', shot: 's1', layer: { type: 'hologram', name: 'x' } },
      { type: 'add_behavior', target: `${TXT3}/params/color`, behavior: { type: 'wiggle' } },
    ];
    for (const c of bad) expect(s.dispatch({ author: 'user', commands: [c] }).ok, c.type).toBe(false);
  });

  it('стек: эффекты в слое, модули в эмиттере, пост шота; порядок и включение', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_stack', target: TXT3, item: { id: 'glow1', type: 'glow' } },
      { type: 'add_stack', target: TXT3, item: { id: 'rev1', type: 'reveal', params: { range: 'letter' } } },
      { type: 'add_stack', target: 'shots/s3', item: { id: 'bloom1', type: 'bloom', params: { intensity: 0.9 } } },
      { type: 'move_stack', target: TXT3, item: 'rev1', index: 0 },
      { type: 'set_stack', target: TXT3, item: 'glow1', enabled: false },
      { type: 'set_param', target: 'shots/s3/post/bloom1/params/threshold', value: 0.5 },
    ] }));
    expect(L(s.doc, 'txt3').stack.map((i) => `${i.id}:${i.enabled}`)).toEqual(['rev1:true', 'glow1:false']);
    expect(s.doc.shots[2]!.post[0]!.params.intensity!.value).toBe(0.9);
  });

  it('ключи сортируются по времени, в том числе ключи на долях и на метках', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_marker', marker: { id: 'drop', time: { s: 4.4 }, name: 'дроп' } },
      { type: 'set_key', target: POS, key: { id: 'k3', time: { s: 5 }, v: [0, 0, 3] } },
      { type: 'set_key', target: POS, key: { id: 'k1', time: { s: 3.8 }, v: [0, 0, 1] } },
      { type: 'set_key', target: POS, key: { id: 'k2', time: { marker: 'drop', offset: 0.1 }, v: [0, 0, 2] } },
    ] }));
    expect(L(s.doc, 'txt3').params.position!.keys.map((k) => k.id)).toEqual(['k1', 'k2', 'k3']);
  });

  it('сдвиг метки двигает привязанные ключи, шоты и слова', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_marker', marker: { id: 'drop', time: { s: 4.4 } } },
      { type: 'set_key', target: POS, key: { id: 'k', time: { marker: 'drop', offset: 0.1 }, v: [0, 0, 2] } },
      { type: 'set_shot', shot: 's3', end: { marker: 'drop', offset: 1 } },
      { type: 'set_shot', shot: 's4', start: { marker: 'drop', offset: 1 } },
      { type: 'set_words', words: [{ id: 'w1', t: { marker: 'drop', offset: 0 }, d: 0.4, text: 'слово' }] },
    ] }));
    const ctx = () => timeContext(s.doc);
    expect(resolveTime(ctx(), L(s.doc, 'txt3').params.position!.keys[0]!.time)).toBeCloseTo(4.5);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'drop', time: { s: 4.6 } }] }));
    expect(resolveTime(ctx(), L(s.doc, 'txt3').params.position!.keys[0]!.time)).toBeCloseTo(4.7);
    expect(resolveTime(ctx(), s.doc.shots[2]!.end)).toBeCloseTo(5.6);
    expect(resolveTime(ctx(), s.doc.words[0]!.t)).toBeCloseTo(4.6);
  });

  it('ключи на долях переезжают при смене BPM', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_key', target: POS, key: { id: 'k', time: { beat: 9 }, v: [0, 0, 1] } }] }));
    const sec = () => resolveTime(timeContext(s.doc), L(s.doc, 'txt3').params.position!.keys[0]!.time);
    expect(sec()).toBeCloseTo(9 * 60 / 129);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_grid', bpm: 120 }] }));
    expect(sec()).toBeCloseTo(4.5);
  });

  it('удаление метки с привязками: без detach — ошибка, с detach — привязки переходят в секунды', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_marker', marker: { id: 'drop', time: { s: 4.4 } } },
      { type: 'set_key', target: POS, key: { id: 'k', time: { marker: 'drop', offset: 0.1 }, v: [0, 0, 2] } },
    ] }));
    const r = s.dispatch({ author: 'user', commands: [{ type: 'remove_marker', marker: 'drop' }] });
    expect(!r.ok && r.error.code).toBe('conflict');
    ok(s.dispatch({ author: 'user', commands: [{ type: 'remove_marker', marker: 'drop', detach: true }] }));
    expect(L(s.doc, 'txt3').params.position!.keys[0]!.time).toEqual({ s: 4.5 });
  });

  it('split_shot режет шот, копирует слои и стек с новыми id, переход уходит во вторую часть', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.2 } },
      { type: 'add_stack', target: TXT3, item: { id: 'glow1', type: 'glow' } },
      { type: 'split_shot', shot: 's3', at: 4.5, newId: 's3b' },
    ] }));
    const a = s.doc.shots.find((x) => x.id === 's3')!, b = s.doc.shots.find((x) => x.id === 's3b')!;
    expect([a.end, b.start, b.end]).toEqual([{ s: 4.5 }, { s: 4.5 }, { s: 5.81 }]);
    expect(a.transition).toBeNull();
    expect(b.transition?.type).toBe('whip');
    expect(b.layers.map((l) => l.type)).toEqual(['camera', 'text3d']);
    expect(b.layers[1]!.id).not.toBe('txt3');
    expect(b.layers[1]!.stack[0]!.id).not.toBe('glow1');
  });

  it('пересечение шотов отклоняет транзакцию целиком', () => {
    const s = fixtureStore();
    const before = structuredClone(s.doc);
    const r = s.dispatch({ author: 'user', commands: [
      { type: 'set_param', target: POS, value: [1, 1, 1] },
      { type: 'set_shot', shot: 's2', end: { s: 4 } },
    ] });
    expect(!r.ok && r.error.code).toBe('invalid');
    expect(s.doc).toEqual(before);
  });

  it('родители слоёв: без циклов; удаление родителя отвязывает детей', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'add_layer', shot: 's3', layer: { id: 'glowtxt', type: 'text3d', name: 'тень', parent: 'txt3' } }] }));
    const cyc = s.dispatch({ author: 'user', commands: [{ type: 'set_layer', shot: 's3', layer: 'txt3', parent: 'glowtxt' }] });
    expect(cyc.ok).toBe(false);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'remove_layer', shot: 's3', layer: 'txt3' }] }));
    expect(L(s.doc, 'glowtxt').parent).toBeNull();
  });

  it('аудио: несколько дорожек, анализ только по команде, сетка из анализа', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_audio', track: { id: 'music', name: 'music.wav', file: 'music.wav', role: 'music' } },
      { type: 'add_audio', track: { id: 'sfx', name: 'whoosh.wav', file: 'whoosh.wav', role: 'sfx', offset: 5.6 } },
    ] }));
    expect(s.doc.audio.every((a) => a.analysis === null)).toBe(true);
    const noAnalysis = s.dispatch({ author: 'user', commands: [{ type: 'apply_analysis_grid', track: 'sfx' }] });
    expect(noAnalysis.ok).toBe(false);
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'set_analysis', track: 'music', analysis: { bpm: 129, downbeat: 0.12, beatsPerBar: 4, onsets: { kick: [0.12, 1.05], snare: [0.58], hat: [] }, sections: [{ t: 5.58, label: 'Припев' }] } },
      { type: 'apply_analysis_grid', track: 'music' },
    ] }));
    expect(s.doc.grid).toEqual({ bpm: 129, downbeat: 0.12, beatsPerBar: 4, source: 'music' });
    ok(s.dispatch({ author: 'user', commands: [{ type: 'remove_audio', track: 'music' }] }));
    expect(s.doc.grid.source).toBe('manual');
  });

  it('move_shot: шот едет целиком вместе с ключами и заданными моментами; withKeys:false — только шот', () => {
    const s = fixtureStore();
    const sh = s.doc.shots.find((x) => x.layers.some((l) => l.id === 'txt3'))!;
    const next = s.doc.shots[s.doc.shots.indexOf(sh) + 1]!;
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'remove_shot', shot: next.id }, // место справа
      { type: 'set_key', target: SCALE, key: { id: 'k1', time: { s: resolveTime(timeContext(s.doc), sh.start) + 0.5 }, v: 2 } },
      { type: 'add_behavior', target: SCALE, behavior: { id: 'tm', type: 'trigger', params: { source: 'times', times: [resolveTime(timeContext(s.doc), sh.start) + 0.25] } } },
    ] }));
    const tc = timeContext(s.doc), st = resolveTime(tc, sh.start), en = resolveTime(tc, sh.end);
    const kBefore = resolveTime(tc, L(s.doc, 'txt3').params.scale!.keys[0]!.time);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'move_shot', shot: sh.id, start: { s: st + 1 }, end: { s: en + 1 } }] }));
    const p = L(s.doc, 'txt3').params.scale!;
    expect(resolveTime(timeContext(s.doc), p.keys[0]!.time)).toBeCloseTo(kBefore + 1, 4);
    expect(p.behaviors.find((b) => b.id === 'tm')!.params.times).toEqual([Math.round((st + 1.25) * 10000) / 10000]);
    s.undo();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'move_shot', shot: sh.id, start: { s: st + 1 }, end: { s: en + 1 }, withKeys: false }] }));
    expect(resolveTime(timeContext(s.doc), L(s.doc, 'txt3').params.scale!.keys[0]!.time)).toBeCloseTo(kBefore, 4);
  });

  it('удары правятся вручную по полосам, undo возвращает анализ', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_audio', track: { id: 'music', name: 'music.wav', file: 'music.wav', role: 'music' } },
    ] }));
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_onsets', track: 'music', band: 'kick', times: [1] }] }).ok).toBe(false);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_analysis', track: 'music', analysis: { bpm: 120, downbeat: 0, beatsPerBar: 4, onsets: { kick: [0.5, 1], snare: [], hat: [] }, sections: [] } }] }));
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_onsets', track: 'music', band: 'bass', times: [2.25, 0.75] }] }));
    const a = s.doc.audio[0]!.analysis!;
    expect(a.onsets.bass).toEqual([0.75, 2.25]);
    expect(a.edited).toEqual(['bass']);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_onsets', track: 'music', band: 'kick', times: [0.5] }] }));
    expect(s.doc.audio[0]!.analysis!.edited).toEqual(['bass', 'kick']);
    s.undo(); s.undo();
    expect(s.doc.audio[0]!.analysis!.onsets.bass).toBeUndefined();
    expect(s.doc.audio[0]!.analysis!.edited).toBeUndefined();
  });

  it('поведения на параметре: добавить, настроить, выключить, удалить', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_behavior', target: SCALE, behavior: { id: 'kick', type: 'trigger', params: { source: 'kick', amount: 0.15, mode: 'multiply' } } },
      { type: 'set_behavior', target: SCALE, behavior: 'kick', params: { release: 0.3 } },
      { type: 'add_behavior', target: `${CAM3}/params/push`, behavior: { type: 'trigger', params: { source: 'times', times: [beatToSec(s.doc.grid, barBeat(4, 2))], amount: 0.6 } } },
    ] }));
    expect(L(s.doc, 'txt3').params.scale!.behaviors[0]!.params).toMatchObject({ source: 'kick', amount: 0.15, release: 0.3 });
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_behavior', target: SCALE, behavior: 'kick', enabled: false }] }));
    ok(s.dispatch({ author: 'user', commands: [{ type: 'remove_behavior', target: SCALE, behavior: 'kick' }] }));
    expect(L(s.doc, 'txt3').params.scale!.behaviors).toEqual([]);
    const bad = s.dispatch({ author: 'user', commands: [{ type: 'add_behavior', target: SCALE, behavior: { type: 'trigger', params: { source: 'гром' } } }] });
    expect(bad.ok).toBe(false);
  });

  it('модуль частиц правится как обычный параметр', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: FX_RATE, value: 300 }] }));
    expect(L(s.doc, 'fx1').stack[0]!.params.rate!.value).toBe(300);
    expect(FX1).toBe('shots/s4/layers/fx1');
  });

  it('set_comp: длина клипа не может обрезать шоты', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_comp', duration: 30, fps: 30 }] }));
    expect(s.doc.comp).toMatchObject({ duration: 30, fps: 30 });
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_comp', duration: 5 }] }).ok).toBe(false);
  });

  it('новые id выдаются счётчиком и не повторяются', () => {
    const s = fixtureStore();
    ok(s.dispatch({ author: 'user', commands: [
      { type: 'add_layer', shot: 's1', layer: { type: 'light', name: 'a' } },
      { type: 'add_layer', shot: 's1', layer: { type: 'light', name: 'b' } },
    ] }));
    expect(s.doc.shots[0]!.layers.map((l) => l.id)).toEqual(['cam1', 'l1', 'l2']);
  });
});
