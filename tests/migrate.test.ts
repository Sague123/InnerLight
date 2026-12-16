import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '../src/core/schema.js';
import { migrate, migrateWithReport, MigrationError } from '../src/core/migrate.js';
import { ProjectV1 } from '../src/core/schema-v1.js';
import { fixtureStore, rng } from './helpers.js';

type R = ReturnType<typeof rng>;
const prop = (value: unknown, keys: unknown[] = []) => ({ value, keys, expr: null });

/** Случайный корректный проект v1 — такие могли быть сохранены до этапа 3. */
function randomV1(r: R) {
  const duration = 12;
  const cuts = [0, ...Array.from({ length: r.int(0, 5) }, () => r.float(0.5, 11.5)).sort((a, b) => a - b), duration]
    .filter((x, i, a) => i === 0 || x - a[i - 1]! > 0.05);
  let uid = 0;
  const id = (p: string) => `${p}${++uid}`;
  const vec = (n: number) => Array.from({ length: n }, () => r.float(-3, 3));
  const value = () => r.pick<unknown>([r.float(-2, 2), vec(3), vec(2), 'текст', true, r.float(0, 1)]);
  const keys = () => Array.from({ length: r.int(0, 3) }, () => ({ id: id('k'), time: r.next() < 0.5 ? { s: r.float(0, 12) } : { beat: r.int(0, 20) }, v: value(), ease: r.pick(['linear', 'ease', 'overshoot']) }));
  const shots = cuts.slice(0, -1).map((start, i) => {
    const sid = `s${i + 1}`;
    return {
      id: sid, name: `шот ${i + 1}`, start, end: cuts[i + 1]!,
      transition: r.next() < 0.4 ? { type: r.pick(['whip', 'cut', 'zoom', 'glitch']), dur: r.float(0.1, 0.5) } : null,
      camera: {
        props: { position: prop(vec(3), r.next() < 0.5 ? keys().map((k) => ({ ...k, v: vec(3) })) : []), rotation: prop(vec(3)), fov: prop(r.float(20, 60)) },
        handheld: { amp: r.float(0, 1), freq: r.float(0, 2), drift: r.float(0, 1) },
        pushes: Array.from({ length: r.int(0, 2) }, () => ({ id: id('push'), beat: r.int(0, 20), strength: r.float(0, 1) })),
        focus: { target: r.next() < 0.5 ? null : 'txt', pull: r.float(0, 1) },
      },
      layers: Array.from({ length: r.int(0, 3) }, () => ({
        id: id('l'), type: r.pick(['text3d', 'particles', 'model', 'code']), name: 'слой', source: null,
        props: Object.fromEntries(r.pick([['position', 'scale'], ['opacity', 'rate'], ['glow', 'rotation'], []]).map((n: string) => [n, prop(value(), keys())])),
        animators: r.next() < 0.3 ? [{ id: id('an'), preset: 'slam-in', range: 'word', params: {} }] : [],
        params: {},
      })),
      post: r.pick([{}, { bloom: 0.6 }, { grain: 0.2, weird: 3 }, { vignette: 4 }]),
    };
  });
  const file = r.next() < 0.7 ? 'track.wav' : null;
  return {
    version: 1,
    comp: { w: 1920, h: 1080, fps: 60, duration, seed: 42 },
    audio: { file, offset: 0, bpm: 129, downbeat: 0.12, onsets: r.next() < 0.5 ? [0.12, 0.58] : [], words: [{ id: id('w'), t: 1, d: 0.4, text: 'слово', accent: false }] },
    shots,
    macros: [{ id: id('mac'), name: 'Энергия', value: 0.5, drives: [{ path: `shots/${shots[0]!.id}/camera/handheld/amp`, min: 0, max: 1 }, { path: 'shots/zzz/x', min: 0, max: 1 }] }],
    notes: [{ id: id('n'), t: 2, text: 'медленно', status: 'open', author: 'user' }],
    meta: { owner: { [`shots/${shots[0]!.id}/camera/props/fov`]: 'user', 'shots/zzz': 'claude' }, created: { [`shots/${shots[0]!.id}`]: 'user' } },
  };
}

describe('миграция v1 → v2 (критерий этапа 3)', () => {
  it('500 случайных проектов v1 мигрируют без ошибок, результат проходит текущую схему', () => {
    const r = rng(311);
    let warned = 0;
    for (let i = 0; i < 500; i++) {
      const v1 = randomV1(r);
      const check = ProjectV1.safeParse(v1);
      if (!check.success) throw new Error(`генератор дал неверный v1: ${check.error.issues[0]?.message}`);
      const { doc, warnings } = migrateWithReport(v1);
      expect(doc.version).toBe(SCHEMA_VERSION);
      expect(doc.shots.length).toBe(v1.shots.length);
      if (warnings.length) warned++;
    }
    expect(warned).toBeGreaterThan(50); // генератор действительно проверяет потери, а не только счастливый путь
  });

  it('конкретный проект v1: камера, толчки, свойства, аниматоры, пост, макросы и авторство', () => {
    const v1 = {
      version: 1,
      comp: { w: 1920, h: 1080, fps: 60, duration: 12, seed: 42 },
      audio: { file: 'C:\\music\\track.wav', offset: 0, bpm: 129, downbeat: 0.12, onsets: [0.12], words: [{ id: 'w1', t: 1, d: 0.4, text: '*АКЦЕНТ*', accent: true }] },
      shots: [{
        id: 's1', name: 'Таксофон', start: 0, end: 4, transition: { type: 'glitch', dur: 0.2 },
        camera: { props: { position: prop([0, 0, 5]), fov: prop(40) }, handheld: { amp: 0.2, freq: 0.8, drift: 0.1 }, pushes: [{ id: 'push1', beat: 4, strength: 0.6 }], focus: { target: 'txt1', pull: 0.3 } },
        layers: [{ id: 'txt1', type: 'text3d', name: 'Строка', source: 'lyric:w1', props: { position: prop([0, 0.4, -2]), wobble: prop(1) }, animators: [{ id: 'an1', preset: 'slam-in', range: 'word', params: {} }], params: {} }],
        post: { bloom: 0.6, chroma: 0.3 },
      }],
      macros: [{ id: 'energy', name: 'Энергия', value: 0.5, drives: [{ path: 'shots/s1/camera/handheld/amp', min: 0, max: 1 }] }],
      notes: [],
      meta: { owner: { 'shots/s1/layers/txt1/props/position': 'user' }, created: { 'shots/s1/layers/txt1': 'user' } },
    };
    const { doc, warnings } = migrateWithReport(v1);
    const shot = doc.shots[0]!;
    expect(shot.start).toEqual({ s: 0 });
    const cam = shot.layers[0]!;
    expect(cam).toMatchObject({ id: 'cam_s1', type: 'camera' });
    expect(cam.params.fov!.value).toBe(40);
    expect(cam.params.handheldAmp!.value).toBe(0.2);
    expect(cam.params.focusTarget!.value).toBe('txt1');
    expect(cam.params.push!.behaviors[0]).toMatchObject({ id: 'push1', type: 'trigger', params: { source: 'times', amount: 0.6 } });
    const txt = shot.layers[1]!;
    expect(txt.params.position!.value).toEqual([0, 0.4, -2]);
    expect(txt.stack[0]).toMatchObject({ id: 'an1', type: 'reveal' });
    expect(shot.post.map((p) => p.type)).toEqual(['bloom']);
    expect(shot.transition?.type).toBe('fade');
    expect(doc.audio[0]).toMatchObject({ name: 'track.wav', role: 'music' });
    expect(doc.grid.source).toBe('a1');
    expect(doc.words[0]!.t).toEqual({ s: 1 });
    expect(doc.macros[0]!.drives[0]!.path).toBe('shots/s1/layers/cam_s1/params/handheldAmp');
    expect(doc.meta.owner).toEqual({ 'shots/s1/layers/txt1/params/position': 'user' });
    expect(doc.meta.created).toEqual({ 'shots/s1/layers/txt1': 'user' });
    expect(warnings.join('\n')).toMatch(/wobble/);
    expect(warnings.join('\n')).toMatch(/chroma/);
    expect(warnings.join('\n')).toMatch(/glitch/);
  });

  it('проект v2 проходит как есть; будущая версия и мусор — понятная ошибка', () => {
    const doc = fixtureStore().doc;
    expect(migrate(structuredClone(doc))).toEqual(doc);
    expect(() => migrate({ version: 99 })).toThrow(MigrationError);
    expect(() => migrate('строка')).toThrow(MigrationError);
    expect(() => migrate({ version: 1, shots: 'нет' })).toThrow(MigrationError);
  });
});
