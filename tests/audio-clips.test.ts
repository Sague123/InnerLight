/** Этап 15: аудиодорожки с клипами — схема v3, миграция v2 → v3, команды, правки мышью (математика), экспорт. */
import { SCHEMA_VERSION } from '../src/core/schema.js';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fadeClip, moveClip, trimClip } from '../src/app/renderer/timeline-math.js';
import { encodeWav } from '../src/core/analysis/wav.js';
import { clipGain, clipOnsets, clipSpan } from '../src/core/audio.js';
import { migrate, MigrationError } from '../src/core/migrate.js';
import type { ProjectDoc } from '../src/core/schema.js';
import type { AudioTrackV2T } from '../src/core/schema-v2.js';
import type { Store } from '../src/core/store.js';
import { audioInputs, ffmpegArgs, FrameSink, resolveFfmpeg } from '../src/node/export.js';
import { appendJournal, loadProject, openProject, PROJECT_FILE, saveProject } from '../src/node/project-file.js';
import { fixtureStore } from './helpers.js';

const ok = (r: { ok: boolean; error?: { message: string } }) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, ...commands: unknown[]) => s.dispatch({ author: 'user', commands: commands as never });
const clip = (d: ProjectDoc, id: string) => d.audio.find((a) => a.id === id)!;
const ANALYSIS = { bpm: 120, downbeat: 0.1, beatsPerBar: 4, onsets: { kick: [0.1, 1.1], snare: [], hat: [] }, sections: [] };

/** Документ v2 из текущего: аудио — список файлов со сдвигом, без дорожек. */
function toV2(doc: ProjectDoc, audio: AudioTrackV2T[]): unknown {
  const { audioTracks: _t, audio: _a, version: _v, ...rest } = structuredClone(doc);
  return { ...rest, version: 2, audio };
}
function v2Fixture() {
  const s = fixtureStore();
  ok(run(s, { type: 'add_marker', marker: { id: 'at1', time: { s: 1 }, name: 'занятый id' } }));
  const doc = structuredClone(s.doc);
  doc.grid = { bpm: 120, downbeat: 0.6, beatsPerBar: 4, source: 'music' };
  return toV2(doc, [
    { id: 'music', name: 'music.wav', file: 'media/music.wav', role: 'music', offset: 0.5, gain: 1, muted: false, analysis: ANALYSIS },
    { id: 'sfx', name: 'whoosh.wav', file: 'media/whoosh.wav', role: 'sfx', offset: 3, gain: 0.5, muted: true, analysis: null },
  ]);
}

const dirs: string[] = [];
const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight аудио ')); dirs.push(d); return d; };
afterAll(async () => { for (const d of dirs) await fs.rm(d, { recursive: true, force: true }); });

describe('миграция v2 → v3', () => {
  it('каждый файл v2 становится клипом с тем же id на своей дорожке A1, A2…; сетка, удары и громкость те же', () => {
    const d = migrate(v2Fixture());
    expect(d.version).toBe(SCHEMA_VERSION);
    expect(d.audioTracks.map((t) => t.name)).toEqual(['A1', 'A2']);
    const ids = d.audioTracks.map((t) => t.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids).not.toContain('at1'); // id метки не занят дорожкой
    expect(d.audio.map((a) => [a.id, a.track, a.in, a.dur, a.fadeIn, a.fadeOut])).toEqual([['music', ids[0], 0, null, 0, 0], ['sfx', ids[1], 0, null, 0, 0]]);
    expect(d.grid.source).toBe('music');
    expect(clipOnsets(clip(d, 'music'), 'kick')).toEqual([0.6, 1.6]);
    expect(clipGain(d, clip(d, 'music'))).toBe(1);
    expect(clipGain(d, clip(d, 'sfx'))).toBe(0);
  });

  it('битый v2 отклоняется понятной ошибкой', () => {
    const bad = v2Fixture() as { audio: unknown[] };
    bad.audio = [{ id: 'x', name: 'x', file: null, role: 'гитара', offset: 0, gain: 1, muted: false, analysis: null }];
    expect(() => migrate(bad)).toThrow(MigrationError);
  });

  it('журнал v2 доигрывается до миграции; при открытии проект сразу переписывается в v3 с резервной копией', async () => {
    const dir = await tmp();
    await saveProject(dir, v2Fixture() as ProjectDoc, 5);
    await appendJournal(dir, [{ seq: 6, kind: 'tx', txId: 'tx6', author: 'user', patches: [{ op: 'set', path: ['audio', 'music', 'gain'], value: 0.25 }] }]);
    const o = await openProject(dir);
    expect(o.upgradedFrom).toBe(2);
    expect(o.seq).toBe(6);
    expect(clip(o.doc, 'music').gain).toBe(0.25);
    const bak = JSON.parse(await fs.readFile(path.join(dir, 'project.v2.json.bak'), 'utf8'));
    expect(bak.doc.version).toBe(2);
    const now = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8'));
    expect([now.doc.version, now.seq]).toEqual([SCHEMA_VERSION, 6]);
    // новые записи журнала уже в текущей схеме — ложатся поверх переписанного project.json
    await appendJournal(dir, [{ seq: 7, kind: 'tx', txId: 'tx7', author: 'user', patches: [{ op: 'set', path: ['audio', 'music', 'fadeIn'], value: 0.5 }] }]);
    const again = await loadProject(dir);
    expect(again.replayed).toBe(1);
    expect(clip(again.doc, 'music').fadeIn).toBe(0.5);
    const o2 = await openProject(dir);
    expect(o2.upgradedFrom).toBeNull();
  });
});

describe('команды аудиодорожек и клипов', () => {
  it('клипы на дорожке не перекрываются; разрез делит удары; undo возвращает; удаление дорожки — только явно', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_audio', clip: { id: 'm', name: 'm.wav', file: 'm.wav', role: 'music', dur: 4 } }));
    expect(s.doc.audioTracks.map((t) => t.name)).toEqual(['A1']);
    const A1 = s.doc.audioTracks[0]!.id;
    expect(clip(s.doc, 'm').track).toBe(A1);
    expect(run(s, { type: 'add_audio', clip: { id: 'x', track: A1, name: 'x', file: 'x.wav', role: 'sfx', offset: 2, dur: 1 } }).ok).toBe(false);
    ok(run(s, { type: 'add_audio', clip: { id: 'x', track: A1, name: 'x', file: 'x.wav', role: 'sfx', offset: 4, dur: 1 } })); // встык — можно
    ok(run(s, { type: 'add_audio_track' }));
    const A2 = s.doc.audioTracks[1]!.id;
    expect(s.doc.audioTracks[1]!.name).toBe('A2');
    ok(run(s, { type: 'add_audio', clip: { id: 'y', track: A2, name: 'y', file: 'y.wav', role: 'voice', offset: 1 } }));
    // клип «до конца файла» занимает дорожку до бесконечности
    expect(run(s, { type: 'add_audio', clip: { id: 'z', track: A2, name: 'z', file: 'z.wav', role: 'sfx', offset: 8, dur: 1 } }).ok).toBe(false);
    expect(run(s, { type: 'set_audio', clip: 'x', track: A2 }).ok).toBe(false);
    expect(run(s, { type: 'set_audio', clip: 'm', fadeIn: 3, fadeOut: 2 }).ok).toBe(false); // края длиннее клипа

    ok(run(s, { type: 'set_analysis', clip: 'm', analysis: { ...ANALYSIS, onsets: { kick: [0.5, 2, 3.5], snare: [], hat: [] } } }, { type: 'set_audio', clip: 'm', fadeOut: 1 }));
    const before = structuredClone(s.doc);
    expect(run(s, { type: 'split_audio', clip: 'm', at: 5 }).ok).toBe(false);
    ok(run(s, { type: 'split_audio', clip: 'm', at: 1.5, newId: 'm2' }));
    const m = clip(s.doc, 'm'), m2 = clip(s.doc, 'm2');
    expect([m.dur, m.fadeOut, m2.in, m2.dur, m2.offset, m2.fadeOut, m2.track]).toEqual([1.5, 0, 1.5, 2.5, 0, 1, A1]);
    expect(clipSpan(m).b).toBe(clipSpan(m2).a);
    expect(clipOnsets(m, 'kick')).toEqual([0.5]);
    expect(clipOnsets(m2, 'kick')).toEqual([2, 3.5]);
    s.undo();
    expect(s.doc).toEqual(before);

    ok(run(s, { type: 'apply_analysis_grid', clip: 'm' }));
    expect(s.doc.grid.source).toBe('m');
    expect(run(s, { type: 'remove_audio_track', track: A1 }).ok).toBe(false);
    ok(run(s, { type: 'remove_audio_track', track: A1, withClips: true }));
    expect(s.doc.audio.map((a) => a.id)).toEqual(['y']);
    expect(s.doc.grid.source).toBe('manual');
    s.undo();
    expect(s.doc.audio.map((a) => a.id)).toEqual(['m', 'x', 'y']);

    ok(run(s, { type: 'set_audio_track', track: A2, gain: 0.5 }, { type: 'set_audio', clip: 'y', gain: 2 }));
    expect(clipGain(s.doc, clip(s.doc, 'y'))).toBe(1);
    ok(run(s, { type: 'set_audio_track', track: A2, muted: true }));
    expect(clipGain(s.doc, clip(s.doc, 'y'))).toBe(0);
    ok(run(s, { type: 'move_audio_track', track: A2, index: 0 }));
    expect(s.doc.audioTracks.map((t) => t.name)).toEqual(['A2', 'A1']);
  });

  it('Claude: клип на неотмеченной дорожке не трогает, свой созданный — может', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_audio', clip: { id: 'm', name: 'm.wav', file: 'm.wav', role: 'music', dur: 4 } }));
    ok(s.startTask({ prompt: 'звук', marks: [] }));
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_audio', clip: 'm', gain: 0.5 }] }).ok).toBe(false);
    s.endTask();
    ok(s.startTask({ prompt: 'звук', marks: ['audio/m'] }));
    ok(s.dispatch({ author: 'claude', commands: [{ type: 'set_audio', clip: 'm', gain: 0.5, fadeIn: 0.25 }] }));
    s.endTask();
  });
});

describe('правки клипа мышью (timeline-math)', () => {
  /** Клип 5 с «до конца файла» на A1, сетка из его анализа; второй клип на A2 с 0 до 2 с. */
  function setup() {
    const s = fixtureStore();
    ok(run(s,
      { type: 'add_audio', clip: { id: 'm', name: 'm.wav', file: 'm.wav', role: 'music' } },
      { type: 'add_audio', clip: { id: 'v', name: 'v.wav', file: 'v.wav', role: 'voice', dur: 2 } },
    ));
    ok(run(s, { type: 'set_analysis', clip: 'm', analysis: ANALYSIS }, { type: 'apply_analysis_grid', clip: 'm' }));
    return s;
  }
  const apply = (s: Store, r: ReturnType<typeof moveClip>) => {
    if ('error' in r) throw new Error(r.error);
    ok(run(s, ...r.commands));
    return r;
  };

  it('сдвиг за конец удлиняет клип-композицию, задаёт длину клипу и тянет сетку из его анализа', () => {
    const s = setup();
    const A1 = clip(s.doc, 'm').track;
    expect(moveClip(s.doc, 'm', 9, A1, undefined)).toEqual({ error: 'Файл клипа ещё не загружен' });
    const r = apply(s, moveClip(s.doc, 'm', 9, A1, 5));
    expect(r.extended).toBe(true);
    expect(s.doc.comp.duration).toBe(14);
    expect([clip(s.doc, 'm').offset, clip(s.doc, 'm').dur]).toEqual([9, 5]);
    expect(s.doc.grid.downbeat).toBeCloseTo(9.1, 6);
    expect(clipOnsets(clip(s.doc, 'm'), 'kick')).toEqual([9.1, 10.1]);
    // сетка не уходит в минус: сдвиг на долю назад
    apply(s, moveClip(s.doc, 'm', -0.5, A1, 5));
    expect(s.doc.grid.downbeat).toBeCloseTo(0.1, 6); // -0.4 по модулю доли 0.5 с
    s.undo();
    s.undo();
    expect([s.doc.comp.duration, clip(s.doc, 'm').offset, s.doc.grid.downbeat]).toEqual([12, 0, 0.1]);
  });

  it('на занятое место другой дорожки не встаёт; на свободное — встаёт', () => {
    const s = setup();
    const A2 = clip(s.doc, 'v').track;
    expect(moveClip(s.doc, 'm', 1, A2, 5)).toEqual({ error: 'На дорожке здесь уже есть клип' });
    apply(s, moveClip(s.doc, 'm', 2, A2, 5));
    expect(clip(s.doc, 'm').track).toBe(A2);
  });

  it('обрезка не выходит за начало и конец файла; плавные края ужимаются вместе с клипом', () => {
    const s = setup();
    apply(s, trimClip(s.doc, 'm', 'in', -1, 5));
    expect([clip(s.doc, 'm').in, clip(s.doc, 'm').dur]).toEqual([0, 5]);
    apply(s, trimClip(s.doc, 'm', 'out', 100, 5));
    expect(clip(s.doc, 'm').dur).toBe(5);
    apply(s, fadeClip(s.doc, 'm', 'in', 10, 5));
    expect(clip(s.doc, 'm').fadeIn).toBe(5);
    apply(s, fadeClip(s.doc, 'm', 'in', 2, 5));
    apply(s, fadeClip(s.doc, 'm', 'out', 2, 5));
    apply(s, trimClip(s.doc, 'm', 'in', 3, 5));
    const m = clip(s.doc, 'm');
    expect([m.in, m.dur, m.fadeIn, m.fadeOut]).toEqual([3, 2, 1, 1]);
    expect(clipOnsets(m, 'kick')).toEqual([]); // удары до 3 с файла остались за кадром
  });
});

describe('экспорт клипов', () => {
  const ffmpeg = resolveFfmpeg();
  let dir: string, click: string;
  beforeAll(async () => {
    dir = await tmp();
    const sr = 48000, x = new Float32Array(sr);
    for (let i = 0; i < 48; i++) x[Math.round(0.25 * sr) + i] = i % 2 ? -0.9 : 0.9; // щелчок на 0.25 с файла
    click = path.join(dir, 'click.wav');
    await fs.writeFile(click, encodeWav([x], sr));
  });
  function onset(file: string): number {
    const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 64 * 1024 * 1024 });
    const pcm = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength / 2);
    return pcm.findIndex((v) => Math.abs(v) > 8000) / 48000;
  }
  async function render(out: string, a: { offset: number; in: number; dur: number | null }) {
    const sink = await FrameSink.open({ format: 'png', out, width: 16, height: 16, fps: 24, frames: 36, audio: [{ path: click, gain: 1, fadeIn: 0, fadeOut: 0, ...a }] });
    for (let i = 0; i < 36; i++) await sink.write(new Uint8Array(16 * 16 * 4));
    await sink.finish();
    return onset(path.join(out, 'audio.wav'));
  }

  it('FFmpeg: окно файла, плавные края, место на таймлайне в сэмплах', () => {
    const a = ffmpegArgs({ format: 'mp4', out: 'x.mp4', width: 16, height: 16, fps: 24, frames: 24, audio: [{ path: 'a.wav', offset: 0.5, gain: 1, in: 0.2, dur: 0.3, fadeIn: 0.05, fadeOut: 0.1 }] }).join(' ');
    expect(a).toContain('atrim=start=0.200000:end=0.500000,asetpts=PTS-STARTPTS');
    expect(a).toContain('afade=t=in:st=0:d=0.050000');
    expect(a).toContain('afade=t=out:st=0.200000:d=0.100000');
    expect(a).toContain('adelay=delays=33600S:all=1'); // окно начинается на 0.7 с
  });

  it('в экспорт идут только звучащие клипы, громкость — клип × дорожка', () => {
    const s = fixtureStore();
    ok(run(s,
      { type: 'add_audio', clip: { id: 'a', name: 'a', file: 'media/a.wav', role: 'music', gain: 2 } },
      { type: 'add_audio', clip: { id: 'b', name: 'b', file: 'media/b.wav', role: 'sfx' } },
    ));
    ok(run(s, { type: 'set_audio_track', track: clip(s.doc, 'a').track, gain: 0.25 }, { type: 'set_audio_track', track: clip(s.doc, 'b').track, muted: true }));
    expect(audioInputs(s.doc, 'proj').map((x) => [path.basename(x.path), x.gain])).toEqual([['a.wav', 0.5]]);
  });

  it('щелчок встаёт туда, где он в окне клипа (WAV, до сэмпла); обрезанный — не звучит', async () => {
    // окно файла [0.2, 0.5] с 0.7 с таймлайна: щелчок 0.25 с файла → 0.75 с
    expect(Math.abs(await render(path.join(dir, 'in'), { offset: 0.5, in: 0.2, dur: 0.3 }) - 0.75)).toBeLessThan(1 / 48000 + 1e-9);
    expect(await render(path.join(dir, 'cut'), { offset: 0.5, in: 0.3, dur: 0.5 })).toBeLessThan(0); // начало срезано за щелчком
    expect(await render(path.join(dir, 'end'), { offset: 0, in: 0, dur: 0.2 })).toBeLessThan(0); // конец срезан до щелчка
  }, 60000);
});
