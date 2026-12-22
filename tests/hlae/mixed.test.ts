/**
 * Разные частоты в одном take (src/synth/make.ts → rec_mixed): камера и глубина 300 fps, видео normal 60 fps
 * (без потерь, метки на кадре), первый кадр видео на 0.1 с в контейнере, игровое время камеры 2210.75 с.
 * Кадр видео j снят в момент кадра 5j+2 (середина выдержки) — в файлах это не записано.
 *
 * Закреплённый 3D-объект должен совпадать с ПОКАЗАННЫМ кадром видео: камера и глубина берутся по интервалу кадра
 * видео и фазе, а не по τ между кадрами. Проверяем через настоящий evaluate InnerLight (замедление, ramp, реверс,
 * стоп-кадр) и по центрам меток на декодированных кадрах видео.
 */
import path from 'node:path';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { accDir } from './acc.js';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import { Store } from '../../src/core/store.js';
import { pixelRaySource, projectSource, sourceToThree, toSceneCamera, type SourceCamera } from '../../src/core/hlae/coords.js';
import { add, dist, scale, type Vec3 } from '../../src/core/hlae/math.js';
import type { ImportOptions, TakePlan } from '../../src/core/hlae/types.js';
import { depthAnchor, pickAnchor } from '../../src/node/hlae/anchors.js';
import { run as ffmpeg } from '../../src/node/hlae/ffmpeg.js';
import { openTake, type OpenTake } from '../../src/node/hlae/runtime.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { takeCamera } from './synth/make.js';
import { MARKERS, markerCentroid, trace } from './synth/scene.js';

const W = 320, H = 180, vp = { w: W, h: H };
const codes = (t: { issues: { code: string }[] }) => t.issues.map((i) => i.code);
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const runCmd = (s: Store, ...commands: unknown[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));
/** Камера синтетической записи на кадре k (300 fps, 150 кадров). */
const truthCam = (k: number) => takeCamera({ frames: 150 }, k);

let dir: string;
const plans = new Map<string, Promise<TakePlan>>();
const planOf = (opts: ImportOptions = {}) => {
  const key = JSON.stringify(opts);
  if (!plans.has(key)) plans.set(key, scanRecording(dir, opts).then((p) => p.takes[0]!));
  return plans.get(key)!;
};
let video: Uint8Array[] = [];

beforeAll(async () => {
  dir = path.join(await accDir(), 'rec_mixed', 'take0000');
  const r = await ffmpeg(['-v', 'error', '-i', path.join(dir, 'normal', 'video.mov'), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1']);
  expect(r.code).toBe(0);
  const n = W * H * 4;
  video = Array.from({ length: r.stdout.length / n }, (_, j) => new Uint8Array(r.stdout.buffer, r.stdout.byteOffset + j * n, n));
}, 300000);

describe('план: у каждого потока своя шкала', () => {
  it('ведущий — видео 60 fps; камера и глубина 300 fps по 5 кадров на кадр; фаза не записана — предупреждение', async () => {
    const t = await planOf();
    expect(video).toHaveLength(30);
    expect(t.precomp.sync).toMatchObject({ display: 'pass-normal', displayFps: 60, phase: 'start', phaseSource: 'default' });
    expect(t.precomp.sync.finer.map((f) => [f.id, +f.perDisplayFrame.toFixed(6)])).toEqual([['camera', 5], ['pass-depth', 5]]);
    expect(codes(t)).toContain('sync.phase.unknown');
    expect(t.clock).toMatchObject({ fps: 60, fpsSource: 'container', frameCount: 30 });
    expect(t.clock.duration).toBeCloseTo(0.5, 6); // FPS камеры — по меткам с 6 знаками
    expect(t.precomp.fullFrameSpeed).toBeNull(); // 60 fps проекта = 60 fps видео
    // собственные метки: время старта видео в контейнере и игровое время камеры — не ноль, но не сдвигают take молча
    const v = t.sources.find((s) => s.rel === 'normal/video.mov')!;
    expect(v.startTime).toBeCloseTo(0.1, 6);
    expect(codes(t)).toContain('video.start');
    expect(t.passes.find((p) => p.id === 'pass-normal')).toMatchObject({ start: 0, startSource: 'aligned' });
    expect(t.camera).toMatchObject({ fps: expect.closeTo(300, 4), frameCount: 150, start: 0 });
    expect(t.camera!.gameTime0).toBeCloseTo(2210.75, 6);
    // FPS последовательностей — у потока с тем же числом кадров, а не всегда у камеры
    const depth = t.sources.find((s) => s.pass === 'depth')!, players = t.sources.find((s) => s.pass === 'playersMatte')!;
    expect(depth).toMatchObject({ fps: expect.closeTo(300, 4), fpsSource: 'inherited-camera', frameCount: 150, missing: [47] });
    expect(players).toMatchObject({ fps: 60, fpsSource: 'inherited-video', frameCount: 30 });
    // длительности равны (0.5 с), хотя кадров 30 и 150 — расхождения нет
    expect(codes(t)).not.toContain('pass.duration.mismatch');
    // время слоёв: ведущий — сам по себе, остальные — по показанному кадру ведущего
    const time = (id: string) => t.precomp.layers.find((l) => l.id === id)!.time;
    expect(time('pass-normal')).toMatchObject({ follow: 'self', fps: 60, start: 0 });
    expect(time('camera')).toMatchObject({ follow: 'display' });
    expect(time('pass-depth')).toMatchObject({ follow: 'display', fps: expect.closeTo(300, 4) });
  });

  it('ручной FPS и сдвиг по потокам; длительности, а не число кадров', async () => {
    const off = await planOf({ streams: { depth: { offsetFrames: 1 } } });
    expect(off.passes.find((p) => p.id === 'pass-depth')).toMatchObject({ start: expect.closeTo(1 / 300, 9), startSource: 'user' });
    expect(off.precomp.layers.find((l) => l.id === 'pass-depth')!.time!.start).toBeCloseTo(1 / 300, 9);
    const ot = await openTake({ ...off, precomp: { ...off.precomp, sync: { ...off.precomp.sync, phase: 'center' } } });
    expect(ot.sampleFrame(3).passes['pass-depth']!.index).toBe(16); // 5·3+2 по времени take, поток начат на кадр позже
    // видео начато позже на 0.1 с (как в контейнере): кадр 0 видео ↔ кадры камеры 30…34; конец видео за концом камеры
    const late = await planOf({ streams: { normal: { offset: 0.1 } }, phase: 'center' });
    expect(codes(late)).not.toContain('video.start');
    expect((await openTake(late)).sampleFrame(0).camera!.frame).toBe(32);
    expect(late.issues.find((i) => i.code === 'pass.duration.mismatch')?.where).toBe('take0000/cam_main.cam');
    // неверный ручной FPS видно по длительности: 150 кадров / 60 = 2.5 с против 0.5 с
    const wrong = await planOf({ streams: { depth: { fps: 60 } } });
    const mm = wrong.issues.find((i) => i.code === 'pass.duration.mismatch' && i.where === 'depth/%05d.exr')!;
    expect(mm.message).toContain('2.500 с');
    expect(wrong.sources.find((s) => s.pass === 'depth')).toMatchObject({ fps: 60, fpsSource: 'user' });
    // своя частота видео тоже исправляется вручную — с предупреждением, что по меткам другая
    const vfix = await planOf({ streams: { normal: { fps: 59.94 } } });
    expect(codes(vfix)).toContain('pass.fps.user');
  });
});

/* ───────────── синхрон в шоте InnerLight ───────────── */

function shot(scenario: (s: Store) => void) {
  const s = new Store(createProject({ duration: 12, bpm: 120 }));
  runCmd(s, { type: 'add_shot', id: 'h', name: 'HLAE mixed', start: { s: 1 }, end: { s: 9 }, camera: false });
  scenario(s);
  return (t: number) => frameShot(evaluate(s.doc, t), 'h')!.local;
}

const scenarios: [string, (s: Store) => void][] = [
  ['замедление 5 %', (s) => runCmd(s, { type: 'set_param', target: 'shots/h/params/speed', value: 5 })],
  ['ramp 2 % → 20 % → 1 %', (s) => runCmd(s, { type: 'set_keys', target: 'shots/h/params/speed', keys: [{ time: { s: 1 }, v: 2, ease: 'linear' }, { time: { s: 3 }, v: 20, ease: 'ease' }, { time: { s: 6 }, v: 1, ease: 'linear' }] })],
  ['реверс (ремап от конца к началу)', (s) => {
    runCmd(s, { type: 'set_time_mode', target: 'shots/h', mode: 'remap' });
    runCmd(s, { type: 'set_keys', target: 'shots/h/params/remap', keys: [{ time: { s: 1 }, v: 0.499, ease: 'linear' }, { time: { s: 9 }, v: 0, ease: 'linear' }] });
  }],
  ['стоп-кадр посередине', (s) => runCmd(s, { type: 'set_keys', target: 'shots/h/params/speed', keys: [{ time: { s: 1 }, v: 6, ease: 'hold' }, { time: { s: 3 }, v: 0, ease: 'hold' }, { time: { s: 5 }, v: 6, ease: 'hold' }] })],
];

/** Проекция точки камерой через three.js — так же, как рендерер InnerLight строит камеру слоя. */
function projectThree(cam: SourceCamera, t: TakePlan, p: Vec3) {
  const sc = toSceneCamera(cam, t.camera!.aspect, t.camera!.world);
  const c3 = new THREE.PerspectiveCamera(sc.layer.fov, sc.aspect, 0.01, 1e5);
  c3.position.set(...sc.layer.position); c3.up.set(0, 1, 0); c3.lookAt(...sc.layer.target); c3.rotateZ((sc.layer.roll * Math.PI) / 180);
  c3.updateProjectionMatrix(); c3.updateMatrixWorld();
  const v = new THREE.Vector3(...sourceToThree(p, t.camera!.world)).project(c3);
  return v.z > 1 ? null : { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
}

/** Промах проекции меток камерой против центров меток на показанном кадре видео. */
function markerErrors(t: TakePlan, cam: SourceCamera, j: number) {
  const out: { err: number; offCenter: number }[] = [];
  for (const [ch, m] of MARKERS.entries()) {
    const p = projectThree(cam, t, m);
    if (!p || p.x < 5 || p.y < 5 || p.x > W - 5 || p.y > H - 5) continue;
    const c = markerCentroid(video[j]!, W, H, ch);
    if (!c) continue;
    out.push({ err: Math.hypot(c.x - p.x, c.y - p.y), offCenter: Math.abs(p.x - W / 2) / (W / 2) });
  }
  return out;
}

describe('общее время: 60 fps видео, 300 fps камера и глубина (фаза задана: середина)', () => {
  let t: TakePlan, ot: OpenTake;
  beforeAll(async () => {
    t = await planOf({ phase: 'center' });
    ot = await openTake(t);
  }, 300000);

  for (const [name, setup] of scenarios) {
    it(name, () => {
      const local = shot(setup);
      let checked = 0, worst = 0, offCenter = 0, naiveDiffers = 0, naiveWorst = 0;
      const camOfFrame = new Map<number, number>();
      for (let i = 0; i < 8 * 60; i++) {
        const tau = local(1 + i / 60);
        const s = ot.sample(tau);
        const j = s.display!.index;
        const cam = s.camera!;
        // камера и глубина — под показанный кадр видео (5j+2), игроки 60 fps — тот же кадр
        expect(cam.frame, `τ=${tau}`).toBe(5 * j + 2);
        expect(cam.held).toBe(false);
        expect(cam.time).toBeCloseTo(2210.75 + cam.frame / 300, 6);
        const d = s.passes['pass-depth']!;
        if (cam.frame === 47) expect(d).toMatchObject({ index: 46, held: true, heldFrom: 47 });
        else expect(d.index).toBe(cam.frame);
        expect(s.passes['pass-playersMatte']!.index).toBe(j);
        // на один показанный кадр — одна поза, при любом τ внутри него
        if (camOfFrame.has(j)) expect(camOfFrame.get(j)).toBe(cam.frame);
        camOfFrame.set(j, cam.frame);
        // «по τ» камера ушла бы на кадр floor(τ·300) — объект поплыл бы по неподвижной картинке
        const naive = Math.min(149, Math.max(0, Math.floor(tau * 300 + 1e-6)));
        if (naive !== cam.frame) naiveDiffers++;
        if (i % 6) continue;
        for (const e of markerErrors(t, cam.camera, j)) { worst = Math.max(worst, e.err); offCenter = Math.max(offCenter, e.offCenter); checked++; }
        for (const e of markerErrors(t, truthCam(naive), j)) naiveWorst = Math.max(naiveWorst, e.err);
      }
      expect(checked).toBeGreaterThan(30);
      expect(worst).toBeLessThan(0.1);
      expect(offCenter).toBeGreaterThan(0.35); // точки и далеко от центра кадра (там ошибка FOV/поворота заметнее)
      expect(naiveDiffers).toBeGreaterThan(0);
      expect(naiveWorst).toBeGreaterThan(0.3);
    });
  }

  it('фаза по умолчанию (начало) при записи «середина» — промах заметен: фаза важна, поэтому предупреждение', async () => {
    const t0 = await planOf();
    const o = await openTake(t0);
    let worst = 0;
    for (let j = 0; j < 30; j += 3) {
      const s = o.sampleFrame(j);
      expect(s.camera!.frame).toBe(5 * j);
      for (const e of markerErrors(t0, s.camera!.camera, j)) worst = Math.max(worst, e.err);
    }
    expect(worst).toBeGreaterThan(0.3);
  });
});

/* ───────────── точки привязки на показанном кадре ───────────── */

describe('точка привязки: камера и глубина показанного кадра', () => {
  let t: TakePlan, ot: OpenTake;
  beforeAll(async () => {
    t = await planOf({ phase: 'center' });
    ot = await openTake(t);
  }, 300000);
  /** Пиксель (центр) метки 0 на показанном кадре j и точка стены под ним. */
  const at = (j: number) => {
    const cam = truthCam(5 * j + 2);
    const q = projectSource(cam, MARKERS[0]!, vp)!;
    const px = Math.floor(q.x) + 0.5, py = Math.floor(q.y) + 0.5;
    const d = pixelRaySource(cam, px, py, vp);
    return { px, py, truth: add(cam.position, scale(d, trace(cam.position, d, (5 * j + 2) / 149).t)) };
  };

  it('Depth Pick вне центра кадра: точка на месте; без подтверждения кодировки — предварительная', async () => {
    const p = at(0);
    expect(Math.abs(p.px - W / 2) / (W / 2)).toBeGreaterThan(0.35);
    const r = await depthAnchor(ot, { frame: 0, px: p.px, py: p.py });
    expect(r.resolved).toMatchObject({ displayFrame: 0, cameraFrame: 2, depthFrame: 2, depthHeld: false, cameraHeld: false });
    expect(dist(r.anchor.source, p.truth)).toBeLessThan(0.05);
    expect(r.anchor.encodingCheck!.status).toBe('unconfirmed');
    expect(r.anchor.label).toBe('low');
    // проверочные кадры (тоже показанные кадры видео) подтверждают кодировку
    const v = await depthAnchor(ot, { frame: 0, px: p.px, py: p.py, verify: [12, 24] });
    expect(v.anchor.encodingCheck!.status).toBe('frames');
    expect(v.anchor.label).toBe('high');
  });

  it('опорная триангуляция того же места подтверждает кодировку', async () => {
    const p = at(0);
    const picks = [0, 14, 28].map((j) => { const q = projectSource(truthCam(5 * j + 2), p.truth, vp)!; return { frame: j, px: q.x, py: q.y }; });
    const tri = pickAnchor(ot, picks);
    expect(tri.resolved.map((r) => r.cameraFrame)).toEqual([2, 72, 142]);
    expect(dist(tri.anchor.source, p.truth)).toBeLessThan(1);
    const r = await depthAnchor(ot, { frame: 0, px: p.px, py: p.py, reference: tri.anchor });
    expect(r.anchor.encodingCheck!.status).toBe('reference');
    expect(r.anchor.label).toBe('high');
  });

  it('кадр 9: его кадра глубины (47) нет — отказ, а не точка по кадру 46 с камерой кадра 47', async () => {
    const p = at(9);
    const r = await depthAnchor(ot, { frame: 9, px: p.px, py: p.py, confirmed: true });
    expect(r.resolved).toMatchObject({ cameraFrame: 47, depthFrame: 47, depthHeld: true });
    expect(r.anchor.label).toBe('rejected');
    expect(r.anchor.issues[0]!.code).toBe('depth.frame.missing');
    // соседние показанные кадры — в порядке
    expect((await depthAnchor(ot, { frame: 10, ...at(10), confirmed: true })).anchor.label).toBe('high');
    // проверочный кадр без глубины пропускается, а не сравнивается с соседним
    const v = await depthAnchor(ot, { frame: 0, ...at(0), verify: [9, 12] });
    expect(v.anchor.consistency.map((c) => c.frame)).toEqual([12]);
  });
});
