import { describe, expect, it } from 'vitest';
import { diagnoseEdit, type Diagnostics, type Finding, type SyncRequest } from '../src/core/analysis/diagnostics/index.js';
import { analyzeForEdit, GAME_EVENTS_SCHEMA } from '../src/core/analysis/material/index.js';
import { createProject } from '../src/core/defaults.js';
import { evaluate } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';

type Cmd = Record<string, unknown>;
function run(s: Store, commands: Cmd[]) {
  const r = s.dispatch({ author: 'user', commands: commands as never });
  if (!r.ok) throw new Error(r.error.message);
  return s;
}
const media: Cmd = { type: 'add_media', media: { id: 'm1', name: 'm1', file: 'media/m1.mp4', kind: 'video', w: 1280, h: 720, dur: 10, fps: 60, alpha: false, audio: true } };
const project = (...c: Cmd[]) => run(new Store(createProject({ duration: 8, fps: 60, bpm: 120 })), [media, ...c]);
const shot = (id: string, from: number, to: number, track?: string): Cmd => ({ type: 'add_shot', id, name: id, start: { s: from }, end: { s: to }, camera: false, ...(track ? { track } : {}) });
const clip = (id: string, from: number, to: number, params: Cmd = {}): Cmd[] => [shot(id, from, to), { type: 'add_layer', shot: id, layer: { id: `v${id}`, type: 'media', name: 'v', source: 'media:m1', params } }];
const marker = (id: string, s: number): Cmd => ({ type: 'add_marker', marker: { id, time: { s } } });
const codes = (d: Diagnostics) => d.findings.map((f) => f.code);
const only = (d: Diagnostics, code: string): Finding => { const f = d.findings.filter((x) => x.code === code); expect(f, codes(d).join()).toHaveLength(1); return f[0]!; };
/** Применить вариант к копии проекта и вернуть её. */
const apply = (s: Store, f: Finding, i = 0) => run(new Store(structuredClone(s.doc)), f.fixes[i]!.commands!);

const report = (s: Store, times: number[]) => analyzeForEdit(s.doc, { game: [{ mediaId: 'm1', metadata: { schema: GAME_EVENTS_SCHEMA, mediaId: 'm1', timebase: 'source-seconds', events: times.map((time) => ({ time, type: 'kill' })) } }] });
const sync = (s: Store, times: number[], o: Partial<SyncRequest> = {}) => diagnoseEdit(s.doc, { sync: { report: report(s, times), markerIds: ['k'], ...o } });

describe('синхронизация', () => {
  const late = () => project(...clip('a', 1, 5, { start: 1 }), marker('k', 2.4));

  it('точное расхождение в мс и кадрах, времена раздельно, источник отдельно от достоверности', () => {
    const s = late();
    const before = JSON.stringify(s.doc);
    const d = sync(s, [2.5]);
    const f = only(d, 'offbeat');
    expect(f.measure).toEqual({ value: 100, unit: 'ms', frames: 6 });
    expect([f.sourceTime, f.parentTime, f.range]).toEqual([2.5, 2.5, [2.4, 2.5]]);
    expect(f.ref).toMatchObject({ shotId: 'a', trackId: 'vt1', layerId: 'va', markerId: 'k' });
    expect(f.detection).toEqual({ source: 'game-metadata', confidence: 0.95, confirmedBy: 'metadata' });
    expect(f.pairing!.basis).toBe('nearest');
    expect(f.findingId).toBe('sync.offbeat:m1#0001:a/va:k');
    expect(JSON.stringify(s.doc)).toBe(before);
    expect(sync(s, [2.5])).toEqual(d);
  });

  it('прокрутка исходника убирает расхождение и не двигает края; сдвиг шота — тоже', () => {
    const s = late();
    const f = only(sync(s, [2.5]), 'offbeat');
    expect(f.fixes).toHaveLength(2);
    const slipped = apply(s, f, 0);
    expect(codes(sync(slipped, [2.5]))).not.toContain('offbeat');
    expect(slipped.doc.shots[0]!.start).toEqual({ s: 1 });
    const moved = apply(s, f, 1);
    expect(codes(sync(moved, [2.5]))).not.toContain('offbeat');
    expect(moved.doc.shots[0]!.start).toEqual({ s: 0.9 });
  });

  it('прокрутка не рассинхронивает звук клипа: окно на таймлайне то же, файл сдвинут вместе с картинкой', () => {
    const s = run(late(), [{ type: 'add_audio', clip: { id: 'au', name: 'a', file: 'media/m1.mp4', role: 'sfx', offset: 0, in: 1, dur: 4, link: 'a' } }]);
    const fixed = apply(s, only(sync(s, [2.5]), 'offbeat'));
    const a = fixed.doc.audio[0]!;
    expect([a.offset + a.in, a.dur]).toEqual([1, 4]);
    const pictureAt3 = evaluate(fixed.doc, 3).tracks[0]!.shots[0]!.layers[0]!.time!;
    expect(3 - a.offset).toBeCloseTo(pictureAt3, 4);
  });

  it('в пределах кадра — не находка', () => {
    const d = sync(late(), [2.41]);
    expect(d.findings.filter((f) => f.check === 'sync')).toEqual([]);
    expect(d.checks[0]!.status).toBe('done');
  });

  it('неподтверждённый кандидат не судится, пока его не подтвердили', () => {
    const s = late();
    const r = report(s, [2.5]);
    r.candidates[0] = { ...r.candidates[0]!, kind: 'probable-game-accent', source: 'audio-transient', confidence: 0.5 };
    const req = { report: r, markerIds: ['k'] };
    const no = diagnoseEdit(s.doc, { sync: req });
    expect(codes(no)).not.toContain('offbeat');
    expect(no.checks[0]).toMatchObject({ status: 'unavailable' });
    const yes = only(diagnoseEdit(s.doc, { sync: { ...req, confirmedIds: [r.candidates[0]!.id] } }), 'offbeat');
    expect(yes.detection).toEqual({ source: 'audio-transient', confidence: 0.5, confirmedBy: 'human' });
  });

  it('время берётся из нынешнего документа; стоп-кадр и далёкая метка — «недоступно», а не догадка', () => {
    const s = late();
    const stale = report(s, [2.5]);
    run(s, [{ type: 'move_shot', shot: 'a', start: { s: 1.2 }, end: { s: 5.2 } }]);
    expect(only(diagnoseEdit(s.doc, { sync: { report: stale, markerIds: ['k'] } }), 'offbeat').measure.value).toBe(300);
    run(s, [{ type: 'set_param', target: 'shots/a/layers/va/params/start', value: 2.5 }, { type: 'set_param', target: 'shots/a/layers/va/params/speed', value: 0 }]);
    const frozen = diagnoseEdit(s.doc, { sync: { report: stale, markerIds: ['k'] } });
    expect(codes(frozen)).not.toContain('offbeat');
    expect(frozen.checks[0]!.notes.join()).toContain('кадр');
    const far = sync(project(...clip('a', 1, 5), marker('k', 7)), [1]);
    expect(far.checks[0]).toMatchObject({ status: 'unavailable' });
    expect(diagnoseEdit(s.doc).checks[0]!.status).toBe('unavailable');
  });
});

describe('разрывы и переходы', () => {
  it('зазор в 2 кадра — предупреждение с рабочей правкой; длинная пауза — только сведение', () => {
    const s = project(shot('a', 0, 2), shot('b', 2 + 2 / 60, 4), shot('c', 6, 8));
    const d = diagnoseEdit(s.doc);
    const gaps = d.findings.filter((f) => f.code === 'black-gap');
    expect(gaps.map((f) => [f.severity, f.measure.value])).toEqual([['warning', 2], ['info', 120]]);
    expect(diagnoseEdit(apply(s, gaps[0]!).doc).findings.filter((f) => f.code === 'black-gap')).toHaveLength(1);
  });

  it('впритык, перекрытие верхней дорожкой и наложение дорожек — не ошибки', () => {
    const s = project({ type: 'add_video_track', track: { id: 'v2', name: 'V2' } }, shot('a', 0, 3), shot('b', 3.5, 8), shot('o', 2, 5, 'v2'));
    expect(codes(diagnoseEdit(s.doc))).toEqual([]);
  });

  it('переход: впритык — чисто, с зазором — не сработает, слишком длинный — залезает', () => {
    const tr = (shotId: string, dur: number): Cmd => ({ type: 'set_transition', shot: shotId, transition: { type: 'fade', dur } });
    expect(codes(diagnoseEdit(project(shot('a', 0, 4), shot('b', 4, 8), tr('a', 0.5)).doc))).toEqual([]);
    const gap = project(shot('a', 0, 4), shot('b', 4.1, 8), tr('a', 0.5));
    const f = only(diagnoseEdit(gap.doc), 'transition-inactive');
    expect([f.parentTime, f.measure.value]).toEqual([4, 6]);
    expect(codes(diagnoseEdit(apply(gap, f).doc))).toEqual([]);
    const long = project(shot('a', 0, 7.5), shot('b', 7.5, 8), tr('a', 2));
    const over = only(diagnoseEdit(long.doc), 'transition-too-long');
    expect(over.measure.value).toBe(30);
    expect(codes(diagnoseEdit(apply(long, over).doc))).toEqual([]);
  });

  it('композиция: зазор и неработающий переход между клипами, времена композиции и таймлайна', () => {
    const layer = (id: string, start: number, end: number): Cmd => ({ type: 'add_local_layer', comp: 'c', layer: { id, type: 'media', name: id, source: 'media:m1', start, end } });
    const s = project(
      { type: 'add_composition', id: 'c', name: 'c', kind: '2d', duration: 4, camera: false },
      layer('x', 0, 2), layer('y', 2.05, 4),
      { type: 'add_shot', id: 'i', name: 'i', start: { s: 1 }, end: { s: 5 }, camera: false, comp: 'c' },
    );
    const doc = structuredClone(s.doc);
    doc.compositions[0]!.layers[0]!.transition = { to: 'y', type: 'fade', dur: 0.2, params: {} };
    const d = diagnoseEdit(doc, { scope: { compId: 'c' } });
    const gap = only(d, 'comp-gap');
    expect([gap.severity, gap.measure.value, gap.localRange, gap.parentTime, gap.instances]).toEqual(['warning', 3, [2, 2.05], 3, [{ instance: 'i', parentTime: 3 }]]);
    const t = only(d, 'transition-inactive');
    expect(t.ref).toMatchObject({ compId: 'c', layerId: 'x', relatedIds: ['y'] });
    const fixed = apply(new Store(doc), t);
    expect(codes(diagnoseEdit(fixed.doc, { scope: { compId: 'c' } }))).toEqual([]);
    expect(codes(diagnoseEdit(apply(new Store(doc), gap).doc, { scope: { compId: 'c' } }))).not.toContain('comp-gap');
  });

  it('отрезок отсекает находки вне его', () => {
    const s = project(shot('a', 0, 2), shot('b', 2.03, 4), shot('c', 4.03, 8));
    expect(diagnoseEdit(s.doc).findings).toHaveLength(2);
    expect(diagnoseEdit(s.doc, { scope: { range: { from: 3, to: 5 } } }).findings.map((f) => f.parentTime)).toEqual([4]);
  });
});

describe('кривые', () => {
  const keyed = (param: string, keys: Cmd[], layer: Cmd = {}) => project(...clip('a', 0, 8, layer), { type: 'set_keys', target: `shots/a/layers/va/params/${param}`, keys });
  const key = (s: number, v: number, ease = 'linear', more: Cmd = {}) => ({ time: { s }, v, ease, ...more });
  const curve = (s: Store) => diagnoseEdit(s.doc).findings.filter((f) => f.check === 'curve');

  it('обычные разгоны, «стоп»-ступеньки, пресеты замаха и перелёта — не находки', () => {
    expect(curve(keyed('speed', [key(1, 100, 'hold'), key(2, 300), key(3, 25, 'ease'), key(4, 100)]))).toEqual([]);
    expect(curve(keyed('opacity', [key(1, 0, 'anticipate'), key(2, 1, 'overshoot'), key(3, 0)]))).toEqual([]);
  });

  it('ручки уводят скорость ниже нуля — измерено, правка убирает', () => {
    const s = keyed('speed', [key(1, 100, 'bezier', { out: [0.3, -4] }), key(3, 200)]);
    const [f] = curve(s);
    expect(f).toMatchObject({ code: 'speed-overshoot-reverse', severity: 'warning', parentTime: 1, range: [1, 3] });
    expect(f!.measure.value).toBeLessThan(0);
    expect(f!.sourceTime).toBeCloseTo(1, 2);
    expect(curve(apply(s, f!))).toEqual([]);
  });

  it('ремап: откат между ключами — предупреждение; прыжок на «стоп» — сведение', () => {
    const back = curve(keyed('remap', [key(0, 0, 'bezier', { out: [0.3, -0.8] }), key(4, 4)], { timeMode: 'remap' }));
    expect(back.map((f) => f.code)).toEqual(['remap-overshoot-reverse']);
    const jump = curve(keyed('remap', [key(0, 0, 'hold'), key(2, 5), key(4, 7)], { timeMode: 'remap' }));
    expect(jump).toHaveLength(1);
    expect(jump[0]).toMatchObject({ code: 'source-jump', severity: 'info', parentTime: 2, measure: { value: 5, unit: 's', frames: 300 } });
  });

  it('ключи ближе кадра: всплеск — предупреждение, пара — сведение; при замедлении, где их видно, — ничего', () => {
    const spike = keyed('opacity', [key(2, 0.2), key(2.005, 1), key(2.01, 0.2)]);
    const [f] = curve(spike);
    expect(f).toMatchObject({ code: 'key-spike', severity: 'warning' });
    expect(curve(apply(spike, f!))).toEqual([]);
    expect(curve(keyed('opacity', [key(2, 0.2), key(2.005, 1)]))[0]).toMatchObject({ code: 'sub-frame-keys', severity: 'info' });
    const slow = run(keyed('opacity', [key(0.5, 0.2), key(0.505, 1)]), [{ type: 'set_param', target: 'shots/a/params/speed', value: 25 }]);
    expect(curve(slow)).toEqual([]);
  });

  it('выражение — проверка неполная, а не «всё хорошо»', () => {
    const s = run(keyed('opacity', [key(1, 0), key(2, 1)]), [{ type: 'set_expr', target: 'shots/a/layers/va/params/opacity', expr: 'value * 0.5' }]);
    const d = diagnoseEdit(s.doc);
    expect(d.checks[2]!.status).not.toBe('done');
    expect(d.checks[2]!.notes[0]).toContain('выражение');
  });
});
