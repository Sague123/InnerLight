/** Этап 14: отрезок вход/выход (схема, команда, привязки, кадры экспорта, звук, цикл плеера) и скрытые недоделанные типы. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { clipFrames, exportFrames, loopTarget, playStart, rangeOf } from '../src/core/range.js';
import { getSpec, listSpecs } from '../src/core/registry.js';
import { Project } from '../src/core/schema.js';
import { Store } from '../src/core/store.js';
import { rangeEdge } from '../src/app/renderer/timeline-math.js';
import { audioInputs, ffmpegArgs } from '../src/node/export.js';
import { fixtureStore } from './helpers.js';

const ok = (r: ReturnType<Store['dispatch']>) => { if (!r.ok) throw new Error(r.error.message); return r; };
const setRange = (s: Store, range: unknown, author: 'user' | 'claude' = 'user') => s.dispatch({ author, commands: [{ type: 'set_range', range }] });

describe('отрезок вход/выход: команда и документ', () => {
  it('ставится, отменяется и повторяется; старый проект без отрезка валиден', () => {
    const s = fixtureStore();
    expect(s.doc.comp.range).toBeUndefined();
    expect(rangeOf(s.doc)).toBeNull();
    ok(setRange(s, { in: { s: 2 }, out: { s: 5 } }));
    expect(rangeOf(s.doc)).toEqual({ a: 2, b: 5 });
    expect(Project.safeParse(s.doc).success).toBe(true);
    s.undo();
    expect(s.doc.comp.range).toBeUndefined();
    s.redo();
    expect(s.doc.comp.range).toEqual({ in: { s: 2 }, out: { s: 5 } });
    ok(setRange(s, null));
    expect(s.doc.comp.range).toBeUndefined();
    s.undo();
    expect(rangeOf(s.doc)).toEqual({ a: 2, b: 5 });
  });

  it('выход раньше входа и пустые правки отклоняются', () => {
    const s = fixtureStore();
    const bad = setRange(s, { in: { s: 5 }, out: { s: 5 } });
    expect(bad.ok).toBe(false);
    expect(s.doc.comp.range).toBeUndefined();
    expect(setRange(s, null).ok).toBe(false); // и так не задан
    ok(setRange(s, { in: { s: 1 }, out: { s: 2 } }));
    const same = setRange(s, { in: { s: 1 }, out: { s: 2 } });
    expect(same.ok || same.error.code).toBe('empty');
  });

  it('привязка к доле едет со сменой BPM, к метке — с меткой; удаление метки переводит в секунды', () => {
    const s = new Store(createProject({ duration: 20, bpm: 120 }));
    ok(s.dispatch({ author: 'user', commands: [{ type: 'add_marker', marker: { id: 'drop', time: { s: 8 }, name: 'дроп', color: '#FF9F43' } }] }));
    ok(setRange(s, { in: { beat: 4 }, out: { marker: 'drop', offset: 2 } }));
    expect(rangeOf(s.doc)).toEqual({ a: 2, b: 10 });
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_grid', bpm: 60 }] }));
    expect(rangeOf(s.doc)!.a).toBeCloseTo(4);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_marker', marker: 'drop', time: { s: 12 } }] }));
    expect(rangeOf(s.doc)!.b).toBeCloseTo(14);
    const refused = s.dispatch({ author: 'user', commands: [{ type: 'remove_marker', marker: 'drop' }] });
    expect(refused.ok).toBe(false);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'remove_marker', marker: 'drop', detach: true }] }));
    expect(s.doc.comp.range!.out).toEqual({ s: 14 });
  });

  it('обрезается по длине клипа, а не ломает проект, когда клип укоротили', () => {
    const s = new Store(createProject({ duration: 20, bpm: 120 }));
    ok(setRange(s, { in: { s: 8 }, out: { s: 18 } }));
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_comp', duration: 12 }] }));
    expect(rangeOf(s.doc)).toEqual({ a: 8, b: 12 });
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_comp', duration: 6 }] }));
    expect(rangeOf(s.doc)).toBeNull(); // целиком за концом — как будто не задан
    expect(exportFrames(s.doc, true)).toEqual({ first: 0, count: clipFrames(s.doc) });
  });

  it('Claude меняет отрезок только с пометкой comp/range', () => {
    const s = fixtureStore();
    expect(s.startTask({ prompt: 'x', marks: ['shots/s3'] }).ok).toBe(true);
    const no = setRange(s, { in: { s: 1 }, out: { s: 3 } }, 'claude');
    expect(no.ok || no.error.code).toBe('not_granted');
    s.endTask();
    expect(s.startTask({ prompt: 'x', marks: ['comp/range'] }).ok).toBe(true);
    ok(setRange(s, { in: { s: 1 }, out: { s: 3 } }, 'claude'));
    expect(s.doc.meta.owner['comp/range']).toBe('claude');
  });
});

describe('отрезок: кадры экспорта, звук и плеер', () => {
  const doc = (range?: [number, number], fps = 30, duration = 10) => {
    const d = createProject({ duration, bpm: 120 });
    d.comp.fps = fps;
    if (range) d.comp.range = { in: { s: range[0] }, out: { s: range[1] } };
    return d;
  };

  it('кадры: весь клип или отрезок, границы по ближайшему кадру', () => {
    expect(exportFrames(doc([2, 4]), false)).toEqual({ first: 0, count: 300 });
    expect(exportFrames(doc([2, 4]), true)).toEqual({ first: 60, count: 60 });
    expect(exportFrames(doc(undefined), true)).toEqual({ first: 0, count: 300 });
    expect(exportFrames(doc([1.01, 1.02], 30), true)).toEqual({ first: 30, count: 1 }); // минимум кадр
    expect(exportFrames(doc([9.5, 12], 24), true)).toEqual({ first: 228, count: 12 }); // за концом клипа — обрезано
  });

  it('звук сдвигается к началу отрезка: щелчок на 3 с в клипе — на 1 с в файле отрезка с 2 с', () => {
    const d = doc([2, 4]);
    d.audioTracks.push({ id: 'at1', name: 'A1', gain: 1, muted: false });
    d.audio.push({ id: 'a1', track: 'at1', name: 'трек', file: 'media/track.wav', role: 'music', offset: 0.5, in: 0, dur: null, gain: 1, muted: false, fadeIn: 0, fadeOut: 0, analysis: null, link: null });
    const [a] = audioInputs(d, 'proj', 2);
    expect(a!.offset).toBeCloseTo(-1.5);
    const args = ffmpegArgs({ format: 'mp4', out: 'x.mp4', width: 64, height: 36, fps: 30, frames: 60, audio: [a!] }).join(' ');
    expect(args).toContain('atrim=start=1.500000'); // файл обрезан на 1.5 с: момент 2 с клипа = 1.5 с файла
    expect(args).toContain('atrim=0:2.000000'); // ровно длина отрезка
    expect(audioInputs(d, 'proj')[0]!.offset).toBe(0.5); // без отрезка — как раньше
  });

  it('плеер: старт снаружи отрезка — со входа, на выходе — по кругу', () => {
    const d = doc([2, 4]);
    expect(playStart(d, 0)).toBe(2);
    expect(playStart(d, 3)).toBe(3);
    expect(playStart(d, 4)).toBe(2);
    expect(playStart(d, 7)).toBe(2);
    expect(loopTarget(d, 3.9)).toBeNull();
    expect(loopTarget(d, 4.01)).toBe(2);
    const free = doc(undefined);
    expect(playStart(free, 10)).toBe(0);
    expect(playStart(free, 5)).toBe(5);
    expect(loopTarget(free, 9)).toBeNull();
  });

  it('I / O: со снапом — привязка к доле, без — секунды; перескок через другую границу её сбрасывает', () => {
    const d = createProject({ duration: 20, bpm: 120 }); // доля = 0.5 с
    const i1 = rangeEdge(d, 'in', 2.1, true);
    expect(i1).toEqual({ in: { beat: 4 }, out: { s: 20 } });
    const o1 = rangeEdge(d, 'out', 6.37, false);
    expect(o1).toEqual({ in: { s: 0 }, out: { s: 6.37 } });
    d.comp.range = { in: { s: 5 }, out: { s: 8 } };
    expect(rangeEdge(d, 'in', 9, false)).toEqual({ in: { s: 9 }, out: { s: 20 } });
    expect(rangeEdge(d, 'out', 3, false)).toEqual({ in: { s: 0 }, out: { s: 3 } });
    expect(rangeEdge(d, 'in', 20, false)).toHaveProperty('error');
    expect(rangeEdge(d, 'out', 0, false)).toHaveProperty('error');
  });
});

describe('скрытые недоделанные типы слоёв', () => {
  it('3D-модель и код-слой не предлагаются, но остаются в реестре для старых проектов', () => {
    const offered = listSpecs('layer').map((x) => x.type);
    expect(offered).not.toContain('model');
    expect(offered).not.toContain('code');
    expect(offered).toContain('text3d');
    expect(listSpecs('layer', true).map((x) => x.type)).toEqual(expect.arrayContaining(['model', 'code']));
    expect(getSpec('layer', 'model')?.hidden).toBe(true);
  });

  it('add_layer недоделанного типа отклоняется, а проект со старым слоем-моделью открывается', () => {
    const s = fixtureStore();
    s.startTask({ prompt: 'x', marks: ['shots/s3'] });
    const r = s.dispatch({ author: 'claude', commands: [{ type: 'add_layer', shot: 's3', layer: { type: 'model', name: 'кубок' } }] });
    expect(r.ok || r.error.code).toBe('invalid');
    s.endTask();
    const r2 = s.dispatch({ author: 'user', commands: [{ type: 'add_layer', shot: 's3', layer: { type: 'code', name: 'код' } }] });
    expect(r2.ok).toBe(false);
    const doc = structuredClone(s.doc);
    doc.shots[2]!.layers.push({ id: 'old1', type: 'model', name: 'старая модель', enabled: true, parent: null, source: null, params: {}, stack: [] });
    expect(Project.safeParse(doc).success).toBe(true);
  });
});
