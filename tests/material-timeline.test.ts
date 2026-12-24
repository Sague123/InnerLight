import { describe, expect, it } from 'vitest';
import { analyzeForEdit, GAME_EVENTS_SCHEMA, inverter, mediaInstances, proposeSync, type AnalysisReport } from '../src/core/analysis/material/index.js';
import { analyzeAudio } from '../src/core/analysis/analyze.js';
import { createProject } from '../src/core/defaults.js';
import { evaluate } from '../src/core/evaluate.js';
import { Store } from '../src/core/store.js';
import { synthTrack } from './synth.js';

type Cmd = Record<string, unknown>;
function run(s: Store, commands: Cmd[]) {
  const r = s.dispatch({ author: 'user', commands: commands as never });
  if (!r.ok) throw new Error(r.error.message);
  return s;
}
const video = (id: string): Cmd => ({ type: 'add_media', media: { id, name: id, file: `media/${id}.mp4`, kind: 'video', w: 1280, h: 720, dur: 10, fps: 60, alpha: false, audio: true } });
const clip = (shot: string, from: number, to: number, params: Cmd = {}): Cmd[] => [
  { type: 'add_shot', id: shot, name: shot, start: { s: from }, end: { s: to }, camera: false },
  { type: 'add_layer', shot, layer: { id: `v${shot}`, type: 'media', name: 'v', source: 'media:m1', params } },
];
const project = (...more: Cmd[]) => run(new Store(createProject({ duration: 30, fps: 60, bpm: 120 })), [video('m1'), ...more]);
const find = (s: Store, sec: number) => inverter(mediaInstances(s.doc, 'm1')[0]!, 60).find(sec);
/** Что говорит настоящий кадр: момент файла слоя в момент t. */
const fileTime = (s: Store, t: number) => evaluate(s.doc, t).tracks.flatMap((tr) => tr.shots).flatMap((sh) => sh.layers).find((l) => l.type === 'media')!.time!;
const report = (s: Store, times: number[]) => analyzeForEdit(s.doc, { game: [{ mediaId: 'm1', metadata: { schema: GAME_EVENTS_SCHEMA, mediaId: 'm1', timebase: 'source-seconds', events: times.map((time) => ({ time, type: 'kill' })) } }] });

describe('время исходника → таймлайн (сверка с evaluate)', () => {
  const cases: [string, Cmd[], number, number, 'forward' | 'reverse'][] = [
    ['обрезка и сдвиг начала', clip('a', 1, 5, { start: 2 }), 3, 2, 'forward'],
    ['скорость 50 %', clip('a', 1, 9, { start: 2, speed: 50 }), 3, 3, 'forward'],
    ['скорость 200 %', clip('a', 1, 5, { speed: 200 }), 3, 2.5, 'forward'],
    ['реверс', clip('a', 1, 5, { start: 6, speed: -100 }), 4.5, 2.5, 'reverse'],
  ];
  it.each(cases)('%s', (_n, cmds, source, expected, direction) => {
    const s = project(...cmds);
    const r = find(s, source);
    expect('placement' in r && r.placement.direction).toBe(direction);
    const t = 'placement' in r ? r.placement.parentTimelineTime : NaN;
    expect(t).toBeCloseTo(expected, 3);
    expect(fileTime(s, t)).toBeCloseTo(source, 3);
  });

  it('скорость всего шота и сдвиг сцены учитываются', () => {
    const s = project(...clip('a', 2, 8, { start: 1 }), { type: 'set_param', target: 'shots/a/params/speed', value: 50 });
    const r = find(s, 2.5);
    const t = 'placement' in r ? r.placement.parentTimelineTime : NaN;
    expect(t).toBeCloseTo(5, 3);
    expect(fileTime(s, t)).toBeCloseTo(2.5, 3);
  });

  it('стоп-кадр, цикл и обрезанное — отказ, а не догадка', () => {
    const still = project(...clip('a', 0, 4, { start: 3, speed: 0 }));
    expect(find(still, 3)).toMatchObject({ reason: 'freeze' });
    expect(find(still, 5)).toMatchObject({ reason: 'not_on_timeline' });
    const loop = project(...clip('a', 0, 25, { end: 'loop' }));
    expect(find(loop, 3)).toMatchObject({ reason: 'multiple' });
    expect(find(project(...clip('a', 1, 3, { start: 4 })), 2)).toMatchObject({ reason: 'not_on_timeline' });
  });

  it('ремап туда и обратно — «несколько раз»; ремап-остановка — стоп-кадр', () => {
    const remap = (keys: [number, number][]) => project(...clip('a', 0, 6, { timeMode: 'remap' }), { type: 'set_keys', target: 'shots/a/layers/va/params/remap', keys: keys.map(([s, v]) => ({ time: { s }, v, ease: 'linear' })) });
    expect(find(remap([[0, 0], [3, 3], [6, 0]]), 2)).toMatchObject({ reason: 'multiple' });
    const hold = remap([[0, 0], [2, 2], [4, 2], [6, 4]]);
    expect(find(hold, 2)).toMatchObject({ reason: 'freeze' });
    const r = find(hold, 3);
    expect('placement' in r && r.placement.parentTimelineTime).toBeCloseTo(5, 3);
  });

  it('вложенная композиция: свой сдвиг, отрезок слоя и скорость шота (сверка с evaluate)', () => {
    const s = project(
      { type: 'add_composition', id: 'c', name: 'c', kind: '2d', duration: 8, camera: false },
      { type: 'add_local_layer', comp: 'c', layer: { id: 'in', type: 'media', name: 'v', source: 'media:m1', params: { start: 2 }, start: 1, end: 7, origin: 1 } },
      { type: 'add_shot', id: 'a', name: 'a', start: { s: 3 }, end: { s: 9 }, camera: false, comp: 'c' },
    );
    if (!s.doc.shots[0]!.comp) throw new Error('шот без композиции');
    const deep = () => evaluate(s.doc, at).tracks.flatMap((tr) => tr.shots).flatMap((sh) => sh.layers).find((l) => l.type === 'media')!.time!;
    let at = NaN;
    const r = find(s, 4);
    at = 'placement' in r ? r.placement.parentTimelineTime : NaN;
    // файл = 2 + (время композиции − 1), время композиции = t − 3
    expect(at).toBeCloseTo(6, 3);
    expect(deep()).toBeCloseTo(4, 3);
    expect(find(s, 1.5)).toMatchObject({ reason: 'not_on_timeline' });
    run(s, [{ type: 'set_param', target: 'shots/a/params/speed', value: 200 }]);
    const fast = find(s, 4);
    at = 'placement' in fast ? fast.placement.parentTimelineTime : NaN;
    expect(at).toBeCloseTo(4.5, 3);
    expect(deep()).toBeCloseTo(4, 3);
  });

  it('два шота с одним файлом — два места; отчёт хранит оба времени раздельно, документ не тронут', () => {
    const s = project(...clip('a', 0, 4), ...clip('b', 5, 9, { start: 1 }));
    const before = JSON.stringify(s.doc);
    const r = report(s, [2]);
    expect(r.candidates[0]!.sourceTime).toBe(2);
    expect(r.candidates[0]!.placements.map((p) => [p.shot, p.parentTimelineTime])).toEqual([['a', 2], ['b', 6]]);
    expect(JSON.stringify(s.doc)).toBe(before);
    expect(report(s, [2])).toEqual(r);
  });
});

describe('музыка из сохранённого анализа', () => {
  const track = synthTrack({ bpm: 120, duration: 10, downbeat: 0.5, music: true });
  const make = (analysed = true) => project(
    { type: 'add_audio', clip: { id: 'mus', name: 'm', file: 'm.wav', role: 'music', offset: 2, in: 0.4, dur: 6 } },
    ...(analysed ? [{ type: 'set_analysis', clip: 'mus', analysis: analyzeAudio(track.samples, track.sampleRate).analysis }] : []),
  );
  it('удары в окне клипа, время родителя = время файла + offset', () => {
    const r = analyzeForEdit(make().doc, { music: {} });
    expect(r.status).toBe('ok');
    const kicks = r.candidates.filter((c) => c.kind === 'music-kick');
    expect(kicks.length).toBeGreaterThan(3);
    for (const c of r.candidates) {
      const p = c.placements[0]!.parentTimelineTime;
      expect(p).toBeCloseTo(c.sourceTime + 2, 3);
      expect(p).toBeGreaterThanOrEqual(2.4 - 1e-6);
      expect(p).toBeLessThan(8.4);
    }
    for (const k of kicks) expect(Math.min(...track.truth.kick.map((t) => Math.abs(t - k.sourceTime)))).toBeLessThan(0.03);
  });
  it('без анализа и с двумя треками без clipId — отказ', () => {
    expect(analyzeForEdit(make(false).doc, { music: {} }).refusals[0]!.code).toBe('no_music_analysis');
    const two = run(make(), [{ type: 'add_audio', clip: { id: 'mus2', name: 'n', file: 'n.wav', role: 'music' } }]);
    expect(analyzeForEdit(two.doc, { music: {} }).refusals[0]!.code).toBe('ambiguous_music');
  });
});

describe('предложение подгонки к меткам', () => {
  const marker = (id: string, s: number): Cmd => ({ type: 'add_marker', marker: { id, time: { s } } });
  const propose = (s: Store, r: AnalysisReport, o: Parameters<typeof proposeSync>[2]) => proposeSync(s.doc, r, o);

  it('первый момент — сдвигом шота, следующий — скоростью отрезка; документ не меняется', () => {
    const s = project(...clip('a', 1, 8), marker('k1', 2.2), marker('k2', 4.4));
    const before = JSON.stringify(s.doc);
    const p = propose(s, report(s, [1, 3]), { markerIds: ['k1', 'k2'] });
    expect(p.matches.map((m) => [m.target.id, m.action, m.delta])).toEqual([['k1', 'shift', 0.2], ['k2', 'retime', 0.4]]);
    expect(p.shots).toEqual([{ shot: 'a', shiftSec: 0.2, segments: [{ from: 2, to: 4, speedFactor: 0.9091 }], endDeltaSec: 0.4 }]);
    expect(p.matches[0]!.alternative).toMatchObject({ speedFactor: 0.8333 });
    expect(JSON.stringify(s.doc)).toBe(before);
    expect(propose(s, report(s, [1, 3]), { markerIds: ['k1', 'k2'] })).toEqual(p);
  });

  it('сдвиг из предложения, применённый обычной командой, ставит момент на метку', () => {
    const s = project(...clip('a', 1, 5), marker('k1', 2.3));
    const p = propose(s, report(s, [1]), { markerIds: ['k1'] });
    const d = p.shots[0]!.shiftSec;
    run(s, [{ type: 'move_shot', shot: 'a', start: { s: 1 + d }, end: { s: 5 + d } }]);
    expect(report(s, [1]).candidates[0]!.placements[0]!.parentTimelineTime).toBeCloseTo(2.3, 3);
  });

  it('пределы: далёкая метка, большой сдвиг, чрезмерная скорость', () => {
    const s = project(...clip('a', 1, 8), marker('far', 6), marker('k1', 2), marker('k2', 2.9));
    expect(propose(s, report(s, [1]), { markerIds: ['far'] }).rejected[0]!.reason).toContain('нет свободной метки');
    const big = project(...clip('a', 1, 8), marker('m', 2.7));
    expect(propose(big, report(big, [1]), { markerIds: ['m'] }).rejected[0]!.reason).toContain('сдвиг');
    const fast = propose(s, report(s, [1, 2.5]), { markerIds: ['k1', 'k2'] });
    expect(fast.matches).toHaveLength(1);
    expect(fast.rejected[0]!.reason).toContain('скорость');
  });

  it('приоритет решает спор за одну метку', () => {
    const s = project(...clip('a', 1, 8), marker('k', 2.5));
    const r = report(s, [1.2, 1.7]);
    const second = r.candidates[1]!.id;
    expect(propose(s, r, { markerIds: ['k'], priority: { [second]: 10 } }).matches[0]!.candidateId).toBe(second);
  });

  it('не наезжает на соседний шот и не рвёт привязку к метке', () => {
    const s = project(...clip('a', 1, 5), { type: 'add_shot', id: 'b', name: 'b', start: { s: 5 }, end: { s: 7 }, camera: false }, marker('k', 2.3));
    expect(propose(s, report(s, [1]), { markerIds: ['k'] }).rejected[0]!.reason).toContain('«b»');
    const anchored = project(...clip('a', 1, 5), marker('start', 1), marker('k', 2.3), { type: 'set_shot', shot: 'a', start: { marker: 'start', offset: 0 } });
    expect(propose(anchored, report(anchored, [1]), { markerIds: ['k'] }).rejected[0]!.reason).toContain('привязан');
  });

  it('цели — музыкальные события; без целей — отказ', () => {
    const track = synthTrack({ bpm: 120, duration: 10, downbeat: 0.5 });
    const s = project(...clip('a', 1, 8), { type: 'add_audio', clip: { id: 'mus', name: 'm', file: 'm.wav', role: 'music' } }, { type: 'set_analysis', clip: 'mus', analysis: analyzeAudio(track.samples, track.sampleRate).analysis });
    const r = analyzeForEdit(s.doc, { game: [{ mediaId: 'm1', metadata: { schema: GAME_EVENTS_SCHEMA, mediaId: 'm1', timebase: 'source-seconds', events: [{ time: 1.6, type: 'kill' }] } }], music: {} });
    const kick = r.candidates.filter((c) => c.kind === 'music-kick').find((c) => Math.abs(c.sourceTime - 2.5) < 0.1)!;
    const p = proposeSync(s.doc, r, { musicIds: [kick.id] });
    expect(p.matches[0]!.target).toEqual({ type: 'music', id: kick.id });
    expect(p.matches[0]!.targetTime).toBeCloseTo(2.5, 1);
    expect(proposeSync(s.doc, r, {}).status).toBe('refused');
  });
});
