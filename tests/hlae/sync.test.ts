/**
 * Общее время прекомпа. Шот InnerLight с настоящим «Временем» (скорость, ремап, реверс, стоп-кадр) отдаёт τ = ShotFrame.local;
 * из τ камера, проходы и глубина берут кадр одинаково. Проверяем на синтетической записи 500 fps: на каждом кадре
 * проекта номер кадра камеры = номер кадра меток = номер кадра глубины, а проекция статичной точки камерой из .cam
 * (через three.js, как в рендерере) попадает в центр метки на снятом кадре.
 */
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { accDir } from './acc.js';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import { Store } from '../../src/core/store.js';
import { frameAt, frameForInterval, sampleTake, takeFrame, type StreamClock, type TakeRuntime } from '../../src/core/hlae/clock.js';
import { sourceToThree, toSceneCamera } from '../../src/core/hlae/coords.js';
import type { ImportPlan } from '../../src/core/hlae/types.js';
import { openTake, type OpenTake } from '../../src/node/hlae/runtime.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { MARKERS, markerCentroid } from './synth/scene.js';
import { readTga } from './synth/writers.js';
import path from 'node:path';

const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const run = (s: Store, ...commands: unknown[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));

describe('часы потока (без файлов)', () => {
  it('кадр = floor(τ·fps), без смешивания; пропуск — предыдущий кадр с пометкой; края — крайний кадр', () => {
    const s = { fps: 500, frameCount: 100, start: 0, missing: [10, 11, 12], firstNumber: 0 };
    expect(frameAt(s, 0)!.index).toBe(0);
    expect(frameAt(s, 0.0199999)!.index).toBe(9);
    expect(frameAt(s, 0.02)!.index).toBe(10 - 1); // 10 пропущен → 9, held
    expect(frameAt(s, 0.02)).toMatchObject({ held: true, heldFrom: 10 });
    expect(frameAt(s, 0.026)!).toMatchObject({ index: 13, held: false });
    expect(frameAt(s, -1)).toMatchObject({ index: 0, edge: 'before' });
    expect(frameAt(s, 5)).toMatchObject({ index: 99, edge: 'after' });
    expect(frameAt(s, 5, 'none')).toBeNull();
    expect(frameAt({ ...s, missing: [0, 1] }, 0)).toMatchObject({ index: 2, held: true });
    expect(frameAt({ ...s, start: 3 / 500 }, 0.01)!.index).toBe(2);
    // 1/60 · 500 = 8.333…: кадр 8, ошибка плавающей точки не сдвигает границу кадра
    expect(takeFrame(3 / 500, 500)).toBe(3);
    expect(takeFrame(0.1 * 3, 300)).toBe(90);
  });
});

describe('ведущий проход и фаза (без файлов)', () => {
  const cam: StreamClock = { fps: 300, frameCount: 150, start: 0, missing: [] };
  const video: StreamClock = { fps: 60, frameCount: 30, start: 0, missing: [] };
  it('мелкий поток берёт кадр по интервалу показанного кадра и фазе, а не по τ', () => {
    expect(frameForInterval(cam, 9 / 60, 10 / 60, 'start')!.index).toBe(45);
    expect(frameForInterval(cam, 9 / 60, 10 / 60, 'center')!.index).toBe(47);
    expect(frameForInterval(cam, 9 / 60, 10 / 60, 'end')!.index).toBe(49);
    // крупный поток (видео при интервале кадра камеры) — кадр, показанный в начале интервала
    expect(frameForInterval(video, 47 / 300, 48 / 300, 'center')!.index).toBe(9);
    // 4 кадра на кадр: середина — нижний из двух средних, без смешивания
    expect(frameForInterval({ ...cam, fps: 240 }, 9 / 60, 10 / 60, 'center')!.index).toBe(37);
    // нецелое отношение (59.94): в интервал попадает 5 или 6 кадров — берётся по фазе внутри
    const ntsc = { ...video, fps: 60000 / 1001 };
    const ks = Array.from({ length: 20 }, (_, j) => frameForInterval(cam, j / ntsc.fps, (j + 1) / ntsc.fps, 'start')!.index);
    for (let j = 1; j < ks.length; j++) expect(ks[j]! - ks[j - 1]!).toBeGreaterThanOrEqual(5);
  });

  it('τ внутри одного кадра видео — одна поза камеры; пропуск видео — интервал показанного (предыдущего) кадра', () => {
    const rt: TakeRuntime = { display: 'v', phase: 'center', camera: null, cameraClock: null, streams: { v: { ...video, missing: [10] }, d: cam } };
    const seen = new Set<number>();
    for (let i = 0; i < 50; i++) seen.add(sampleTake(rt, 9 / 60 + (i / 50) / 60 * 0.999).passes['d']!.index);
    expect([...seen]).toEqual([47]);
    const held = sampleTake(rt, 10.5 / 60);
    expect(held.display).toMatchObject({ index: 9, held: true, heldFrom: 10 });
    expect(held.passes['d']!.index).toBe(47); // глубина — под показанный кадр 9, а не под 10
    // сдвиг потока: начинается на 0.1 с позже — первый кадр видео ↔ кадры камеры 30…34
    const late: TakeRuntime = { ...rt, streams: { v: { ...video, start: 0.1 }, d: cam } };
    expect(sampleTake(late, 0.1 + 0.5 / 60).passes['d']!.index).toBe(32);
    // без ведущего — всё по τ
    expect(sampleTake({ ...rt, display: null }, 9.5 / 60).passes['d']!.index).toBe(Math.floor(9.5 / 60 * 300));
  });
});

describe('общее время в шоте InnerLight: reverse / freeze / speed ramp', () => {
  let plan: ImportPlan, ot: OpenTake;
  const markers = new Map<number, Uint8Array>();
  beforeAll(async () => {
    plan = await scanRecording(path.join(await accDir(), 'rec_500fps', 'take0000'), { assign: { markers: 'matte' } });
    ot = await openTake(plan.takes[0]!);
  }, 300000);
  const centroid = async (fileNumber: number, ch: number) => {
    const t = plan.takes[0]!;
    const src = ot.source('pass-markers');
    if (!markers.has(fileNumber)) markers.set(fileNumber, readTga(await readFile(path.join(path.dirname(src.path), `${String(fileNumber).padStart(5, '0')}.tga`))).rgba);
    return markerCentroid(markers.get(fileNumber)!, t.precomp.w, t.precomp.h, ch);
  };

  /** Шот «h» [1, 9] с, как экземпляр прекомпа; scenario задаёт его «Время». */
  function shot(scenario: (s: Store) => void) {
    const s = new Store(createProject({ duration: 12, bpm: 120 }));
    run(s, { type: 'add_shot', id: 'h', name: 'HLAE take0000', start: { s: 1 }, end: { s: 9 }, camera: false });
    scenario(s);
    return (t: number) => frameShot(evaluate(s.doc, t), 'h')!.local;
  }

  const scenarios: [string, (s: Store) => void, (taus: number[]) => void][] = [
    ['замедление 5 % (каждый кадр проекта — следующий кадр записи)', (s) => run(s, { type: 'set_param', target: 'shots/h/params/speed', value: 5 }),
      (taus) => { for (let i = 1; i < taus.length; i++) expect(taus[i]!).toBeGreaterThan(taus[i - 1]!); }],
    ['разгон 2 % → 20 % → 1 % (speed ramp)', (s) => run(s, { type: 'set_keys', target: 'shots/h/params/speed', keys: [{ time: { s: 1 }, v: 2, ease: 'linear' }, { time: { s: 3 }, v: 20, ease: 'ease' }, { time: { s: 6 }, v: 1, ease: 'linear' }] }),
      (taus) => { for (let i = 1; i < taus.length; i++) expect(taus[i]!).toBeGreaterThanOrEqual(taus[i - 1]!); }],
    ['реверс (ремап: от конца записи к началу)', (s) => {
      run(s, { type: 'set_time_mode', target: 'shots/h', mode: 'remap' });
      run(s, { type: 'set_keys', target: 'shots/h/params/remap', keys: [{ time: { s: 1 }, v: 0.199, ease: 'linear' }, { time: { s: 9 }, v: 0, ease: 'linear' }] });
    }, (taus) => { for (let i = 1; i < taus.length; i++) expect(taus[i]!).toBeLessThanOrEqual(taus[i - 1]!); }],
    ['стоп-кадр посередине (скорость 0 между ключами «стоп»)', (s) => run(s, { type: 'set_keys', target: 'shots/h/params/speed', keys: [{ time: { s: 1 }, v: 3, ease: 'hold' }, { time: { s: 3 }, v: 0, ease: 'hold' }, { time: { s: 5 }, v: 3, ease: 'hold' }] }),
      (taus) => { const frozen = taus.filter((_, i) => { const t = 1 + i / 60; return t > 3.05 && t < 4.95; }); expect(new Set(frozen.map((x) => x.toFixed(9))).size).toBe(1); }],
  ];

  for (const [name, setup, shape] of scenarios) {
    it(name, async () => {
      const t = plan.takes[0]!;
      const local = shot(setup);
      const frames = Array.from({ length: 8 * 60 }, (_, i) => 1 + i / 60); // кадры проекта 60 fps внутри шота
      const taus = frames.map(local);
      shape(taus);
      let checked = 0, worst = 0;
      for (const [i, tau] of taus.entries()) {
        const s = sampleTake(ot.runtime, tau);
        const cam = s.camera!;
        // один и тот же кадр записи у камеры, меток (TGA), глубины (EXR) и видео
        for (const p of ['pass-markers', 'pass-depth', 'pass-normal']) expect(s.passes[p]!.index, `${p} τ=${tau}`).toBe(cam.frame);
        // без интерполяции: поза — ровно строка .cam этого кадра
        expect(cam.row).toBe(cam.frame);
        if (i % 24 !== 0) continue;
        // проекция статичной точки камерой (three.js, как в рендерере) = центр метки на снятом кадре
        const sc = toSceneCamera(cam.camera, t.camera!.aspect, t.camera!.world);
        const c3 = new THREE.PerspectiveCamera(sc.layer.fov, sc.aspect, 0.01, 1e5);
        c3.position.set(...sc.layer.position); c3.up.set(0, 1, 0); c3.lookAt(...sc.layer.target); c3.rotateZ((sc.layer.roll * Math.PI) / 180);
        c3.updateProjectionMatrix(); c3.updateMatrixWorld();
        for (const [ch, m] of MARKERS.entries()) {
          const v = new THREE.Vector3(...sourceToThree(m, t.camera!.world)).project(c3);
          const px = { x: ((v.x + 1) / 2) * t.precomp.w, y: ((1 - v.y) / 2) * t.precomp.h };
          if (px.x < 4 || px.y < 4 || px.x > t.precomp.w - 4 || px.y > t.precomp.h - 4 || v.z > 1) continue;
          const c = await centroid(s.passes['pass-markers']!.fileNumber!, ch);
          expect(c, `метка ${ch} на кадре ${cam.frame}`).not.toBeNull();
          worst = Math.max(worst, Math.hypot(c!.x - px.x, c!.y - px.y));
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(20);
      expect(worst).toBeLessThan(0.1); // доли пикселя: камера и кадр — из одного момента
    });
  }

  it('рассинхрон заметен: камера на кадр позже даёт промах в пиксели (тест чувствителен)', async () => {
    const t = plan.takes[0]!;
    const k = 50;
    const cam = ot.camera!.at(k + 1)!; // нарочно чужой кадр
    const sc = toSceneCamera(cam.camera, t.camera!.aspect, t.camera!.world);
    const { projectScene } = await import('../../src/core/hlae/coords.js');
    const p = projectScene(sc, sourceToThree(MARKERS[0]!, t.camera!.world), { w: t.precomp.w, h: t.precomp.h })!;
    const c = (await centroid(k, 0))!;
    expect(Math.hypot(c.x - p.x, c.y - p.y)).toBeGreaterThan(0.5);
  });
});
