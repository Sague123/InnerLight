/** Этап 16: видеодорожки V1, V2… — схема v4, миграция v3 → v4, команды, замок, доступ Claude, кадр по дорожкам. */
import { describe, expect, it } from 'vitest';
import { arrangeShot, newShotRange, shotAt } from '../src/app/renderer/timeline-math.js';
import { evaluate, frameShot, trackOfShot, visibleShot, visibleShots } from '../src/core/evaluate.js';
import { migrate, migrateWithReport } from '../src/core/migrate.js';
import { Project, SCHEMA_VERSION, type ProjectDoc } from '../src/core/schema.js';
import type { Store } from '../src/core/store.js';
import { fixtureStore } from './helpers.js';

const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, ...commands: unknown[]) => s.dispatch({ author: 'user', commands: commands as never });
const shot = (d: ProjectDoc, id: string) => d.shots.find((x) => x.id === id)!;
const V1 = 'vt1';

/** Документ v3 из текущего: без дорожек видео, настроек и параметров шота. */
function toV3(doc: ProjectDoc): unknown {
  const { videoTracks: _t, settings: _s, media: _m, version: _v, shots, audio, ...rest } = structuredClone(doc);
  return { ...rest, version: 3, audio: audio.map(({ link: _l, ...c }) => c), shots: shots.map(({ track: _tr, params: _p, ...sh }) => sh) };
}

describe('миграция v3 → v4', () => {
  it('все шоты встают на одну дорожку V1 с непрозрачностью 1 и обычным наложением; кадр тот же', () => {
    const s = fixtureStore();
    const v3 = toV3(s.doc) as { markers: unknown[] };
    v3.markers.push({ id: 'vt1', time: { s: 1 }, name: 'занятый id', color: '#ffffff', kind: 'user' });
    const { doc, warnings } = migrateWithReport(v3);
    expect(warnings).toEqual([]);
    expect(doc.version).toBe(SCHEMA_VERSION);
    expect(Project.safeParse(doc).success).toBe(true);
    expect(doc.videoTracks).toHaveLength(1);
    const tr = doc.videoTracks[0]!;
    expect(tr.name).toBe('V1');
    expect(tr.id).not.toBe('vt1'); // id занят меткой — берётся свободный
    expect(doc.shots.every((x) => x.track === tr.id)).toBe(true);
    expect(doc.shots[0]!.params.opacity!.value).toBe(1);
    expect(doc.shots[0]!.params.blend!.value).toBe('normal');
    // старые проекты уже копировали медиа в папку проекта — так и остаётся
    expect(doc.settings).toEqual({ media: 'copy', exportFormat: 'mp4' });
    for (const t of [0.5, 4, 6, 11]) {
      const a = evaluate(s.doc, t), b = evaluate(doc, t);
      expect(visibleShots(b).map((x) => [x.id, x.local])).toEqual(visibleShots(a).map((x) => [x.id, x.local]));
      expect(visibleShots(b)[0]!.layers).toEqual(visibleShots(a)[0]!.layers);
    }
  });

  it('цепочка v1/v2 → v4 тоже даёт дорожку; новый проект — ссылки на файлы и MP4', () => {
    const s = fixtureStore();
    expect(s.doc.settings).toEqual({ media: 'link', exportFormat: 'mp4' });
    expect(s.doc.videoTracks.map((t) => t.name)).toEqual(['V1']);
    expect(migrate(structuredClone(s.doc))).toEqual(s.doc);
  });
});

describe('схема v4', () => {
  it('шоты на одной дорожке не перекрываются, на разных — можно; дорожка шота должна существовать', () => {
    const s = fixtureStore();
    const d = structuredClone(s.doc);
    d.shots[1]!.start = { s: 1 };
    expect(Project.safeParse(d).success).toBe(false);
    d.videoTracks.push({ id: 'v2', name: 'V2', hidden: false, locked: false });
    d.shots[1]!.track = 'v2';
    expect(Project.safeParse(d).success).toBe(true);
    d.shots[1]!.track = 'nope';
    expect(Project.safeParse(d).success).toBe(false);
  });

  it('параметры шота проверяются по реестру', () => {
    const d = structuredClone(fixtureStore().doc);
    d.shots[0]!.params.blend!.value = 'dissolve';
    expect(Project.safeParse(d).success).toBe(false);
    const e = structuredClone(fixtureStore().doc);
    e.shots[0]!.params.opacity!.value = 2;
    expect(Project.safeParse(e).success).toBe(false);
  });
});

describe('команды видеодорожек', () => {
  it('новая дорожка сверху; шот кладётся на неё поверх нижнего; undo возвращает', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } }));
    expect(s.doc.videoTracks.map((t) => t.name)).toEqual(['V1', 'V2']);
    ok(run(s, { type: 'add_shot', id: 'top', name: 'Титр', start: { s: 1 }, end: { s: 5 }, track: 'v2' }));
    expect(shot(s.doc, 'top').track).toBe('v2');
    // на той же дорожке перекрытие запрещено
    expect(run(s, { type: 'add_shot', id: 'x', name: 'x', start: { s: 2 }, end: { s: 3 }, track: V1 }).ok).toBe(false);
    s.undo();
    expect(s.doc.shots.some((x) => x.id === 'top')).toBe(false);
    s.undo();
    expect(s.doc.videoTracks).toHaveLength(1);
  });

  it('шот переносится на другую дорожку вместе со временем; ключи его параметров сдвигаются', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } },
      { type: 'set_key', target: 'shots/s2/params/opacity', key: { time: { s: 2 }, v: 0 } }));
    ok(run(s, { type: 'move_shot', shot: 's2', start: { s: 3 }, end: { s: 4.86 }, track: 'v2', withKeys: true }));
    const sh = shot(s.doc, 's2');
    expect(sh.track).toBe('v2');
    expect(sh.params.opacity!.keys[0]!.time).toEqual({ s: 3.14 });
    // set_shot тоже меняет дорожку, но не на занятое место
    ok(run(s, { type: 'add_shot', id: 'z', name: 'z', start: { s: 6 }, end: { s: 7 }, track: 'v2' }));
    expect(run(s, { type: 'set_shot', shot: 'z', track: V1 }).ok).toBe(false);
  });

  it('разрез оставляет обе половины на дорожке шота с теми же параметрами', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } }, { type: 'move_shot', shot: 's1', start: { s: 0 }, end: { s: 1.86 }, track: 'v2' },
      { type: 'set_param', target: 'shots/s1/params/blend', value: 'screen' }));
    ok(run(s, { type: 'split_shot', shot: 's1', at: 1, newId: 's1b' }));
    expect(shot(s.doc, 's1b').track).toBe('v2');
    expect(shot(s.doc, 's1b').params.blend!.value).toBe('screen');
  });

  it('замок: шоты дорожки не меняются, на неё не кладутся, саму дорожку не удалить', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } }, { type: 'set_video_track', track: V1, locked: true }));
    for (const cmd of [
      { type: 'set_shot', shot: 's1', name: 'другое' },
      { type: 'remove_shot', shot: 's1' },
      { type: 'set_param', target: 'shots/s1/params/opacity', value: 0.5 },
      { type: 'add_layer', shot: 's1', layer: { type: 'text3d', name: 't' } },
      { type: 'add_shot', id: 'n', name: 'n', start: { s: 12 }, end: { s: 13 }, track: V1 },
      { type: 'remove_video_track', track: V1, withShots: true },
    ]) expect(run(s, cmd).ok, cmd.type).toBe(false);
    // шот со свободной дорожки на замкнутую — тоже нельзя
    ok(run(s, { type: 'add_shot', id: 'n', name: 'n', start: { s: 0 }, end: { s: 1 }, track: 'v2' }));
    expect(run(s, { type: 'set_shot', shot: 'n', track: V1 }).ok).toBe(false);
    ok(run(s, { type: 'set_video_track', track: V1, locked: false }));
    ok(run(s, { type: 'set_shot', shot: 's1', name: 'другое' }));
  });

  it('удаление дорожки с шотами — только явно; undo возвращает и шоты', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } },
      { type: 'add_shot', id: 'a', name: 'a', start: { s: 0 }, end: { s: 1 }, track: 'v2' },
      { type: 'add_shot', id: 'b', name: 'b', start: { s: 2 }, end: { s: 3 }, track: 'v2' }));
    const r = run(s, { type: 'remove_video_track', track: 'v2' });
    expect(r.ok).toBe(false);
    ok(run(s, { type: 'remove_video_track', track: 'v2', withShots: true }));
    expect(s.doc.shots.map((x) => x.id)).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    s.undo();
    expect(s.doc.shots.filter((x) => x.track === 'v2').map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('порядок дорожек меняется; скрытая дорожка не попадает в кадр', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } }, { type: 'add_shot', id: 'top', name: 'top', start: { s: 0 }, end: { s: 5 }, track: 'v2' }));
    expect(evaluate(s.doc, 4).tracks.map((t) => t.id)).toEqual([V1, 'v2']);
    ok(run(s, { type: 'move_video_track', track: 'v2', index: 0 }));
    expect(evaluate(s.doc, 4).tracks.map((t) => t.id)).toEqual(['v2', V1]);
    ok(run(s, { type: 'set_video_track', track: 'v2', hidden: true }));
    expect(evaluate(s.doc, 4).tracks.map((t) => t.id)).toEqual([V1]);
  });

  it('настройки проекта меняются командой и отменяются', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'set_settings', media: 'copy', exportFormat: 'prores' }));
    expect(s.doc.settings).toEqual({ media: 'copy', exportFormat: 'prores' });
    s.undo();
    expect(s.doc.settings).toEqual({ media: 'link', exportFormat: 'mp4' });
  });
});

describe('кадр по дорожкам', () => {
  it('у каждой видимой дорожки свой шот; прозрачность и наложение шота — анимируемые параметры', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } },
      { type: 'add_shot', id: 'top', name: 'top', start: { s: 3 }, end: { s: 7 }, track: 'v2' },
      { type: 'set_param', target: 'shots/top/params/blend', value: 'add' },
      { type: 'set_key', target: 'shots/top/params/opacity', key: { time: { s: 3 }, v: 0 } },
      { type: 'set_key', target: 'shots/top/params/opacity', key: { time: { s: 5 }, v: 1 } }));
    const f = evaluate(s.doc, 4);
    expect(f.tracks.map((t) => visibleShot(t)?.id)).toEqual(['s3', 'top']);
    expect(frameShot(f, 'top')!.blend).toBe('add');
    expect(frameShot(f, 'top')!.opacity).toBeCloseTo(0.5, 1);
    expect(trackOfShot(f, 'top')!.id).toBe('v2');
    expect(visibleShots(f).map((x) => x.id)).toEqual(['s3', 'top']);
    // переходы считаются внутри дорожки
    ok(run(s, { type: 'set_transition', shot: 's3', transition: { type: 'whip', dur: 0.4 } }));
    const g = evaluate(s.doc, 5.71);
    expect(g.tracks[0]!.transition).toMatchObject({ from: 's3', to: 's4' });
    expect(g.tracks[1]!.transition).toBeNull();
  });
});

describe('Claude и видеодорожки', () => {
  it('отмеченная дорожка даёт доступ к её шотам и к новым шотам на ней — и только', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } }, { type: 'add_shot', id: 'top', name: 'top', start: { s: 0 }, end: { s: 2 }, track: 'v2' }));
    ok(s.startTask({ prompt: 'титры', marks: ['videoTracks/v2'] }));
    ok(s.dispatch({ author: 'claude', commands: [{ type: 'set_param', target: 'shots/top/params/opacity', value: 0.7 }] }));
    ok(s.dispatch({ author: 'claude', commands: [{ type: 'add_shot', id: 'cl', name: 'Claude', start: { s: 3 }, end: { s: 4 }, track: 'v2' }] }));
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_shot', shot: 's1', name: 'x' }] }).ok).toBe(false);
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'add_shot', id: 'c2', name: 'x', start: { s: 13 }, end: { s: 14 }, track: V1 }] }).ok).toBe(false);
    // унести свой шот на неотмеченную дорожку нельзя
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_shot', shot: 'top', track: V1, start: { s: 12 }, end: { s: 13 } }] }).ok).toBe(false);
    s.endTask();
  });

  it('замок останавливает и Claude, даже на отмеченной дорожке', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'set_video_track', track: V1, locked: true }));
    ok(s.startTask({ prompt: 'всё', marks: ['videoTracks/vt1', 'shots/s1'] }));
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_shot', shot: 's1', name: 'x' }] }).ok).toBe(false);
    s.endTask();
  });
});

describe('таймлайн: шоты по дорожкам (timeline-math)', () => {
  it('shotAt без дорожки — верхний видимый шот; с дорожкой — её шот', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } }, { type: 'add_shot', id: 'top', name: 'top', start: { s: 3 }, end: { s: 7 }, track: 'v2' }));
    expect(shotAt(s.doc, 4)?.shot.id).toBe('top');
    expect(shotAt(s.doc, 4, V1)?.shot.id).toBe('s3');
    ok(run(s, { type: 'set_video_track', track: 'v2', hidden: true }));
    expect(shotAt(s.doc, 4)?.shot.id).toBe('s3');
  });

  it('новый шот ищет свободное место на своей дорожке; перенос на другую дорожку раздвигает только её шоты', () => {
    const s = fixtureStore();
    ok(run(s, { type: 'add_video_track', track: { id: 'v2' } }));
    expect(newShotRange(s.doc, 4, 1, true, V1)).toBeNull();
    expect(newShotRange(s.doc, 4, 1, true, 'v2')).toBeTruthy();
    ok(run(s, { type: 'add_shot', id: 'a', name: 'a', start: { s: 0 }, end: { s: 2 }, track: 'v2' }));
    // на V2 в 2.5 с свободно (там только a, 0–2 с); шоты V1 в 1.86–3.72 не мешают и не двигаются
    expect(arrangeShot(s.doc, 's1', 2.5, 'v2')).toEqual([{ id: 's1', start: 2.5, end: 4.36 }]);
    // а влево — упирается в a
    expect(arrangeShot(s.doc, 's1', 1.5, 'v2')).toEqual([{ id: 's1', start: 2, end: 3.86 }]);
  });
});
