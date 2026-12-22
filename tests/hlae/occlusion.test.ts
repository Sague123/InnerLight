/**
 * P2.2–P2.3: окклюзия по записанной глубине и прямоугольник картинки записи в кадре другой формы.
 * Глубина — настоящие EXR синтетической записи rec_layers (камера едет и поворачивается, кадр глубины 47 пропущен);
 * правда о сцене — трассировка той же сцены (колонна x 600…700, стена x 1200). Реальный CS2 take не проверялся.
 */
import path from 'node:path';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { accDir } from './acc.js';
import { PILLAR, WALL_X, WALL_TOP, trace } from './synth/scene.js';
import { takeCamera } from './synth/make.js';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import { drawOrder } from '../../src/core/draw-order.js';
import { Store } from '../../src/core/store.js';
import { takeImportCommands } from '../../src/core/hlae/import.js';
import { pixelRaySource, sourceToThree, toSceneCamera, type SourceCamera } from '../../src/core/hlae/coords.js';
import { add, len, scale, type Vec3 } from '../../src/core/hlae/math.js';
import { OCCLUSION_STATUS_TEXT, objectDistance, occlusionFrameStatus, pcfVisibility, recordedMeters, visibilityAt } from '../../src/core/hlae/occlusion.js';
import { cameraForRect, frameFraction, frameToTake, plateRect, takePlacement, takeToFrame, visiblePart, type TakePlacement } from '../../src/core/hlae/frame-rect.js';
import { defaultExrEncoding, type DepthEncoding } from '../../src/core/hlae/depth.js';
import { secondInputStatusAt } from '../../src/core/second-input.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { loadCamTrack } from '../../src/core/take.js';
import { readFile } from 'node:fs/promises';
import { readDepthFrame } from '../../src/node/hlae/seqframe.js';

const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const W = 320, H = 180;
const confirmed: DepthEncoding = { ...defaultExrEncoding('Z', 'float'), modeSource: 'user', scaleSource: 'user' };

describe('видимость по глубине', () => {
  it('перед поверхностью — 1, за ней — 0, на ней — половина; без глубины — не закрываем', () => {
    expect(visibilityAt(10, 5, 0.05)).toBe(1);
    expect(visibilityAt(5, 10, 0.05)).toBe(0);
    expect(visibilityAt(7, 7, 0.05)).toBeCloseTo(0.5, 9);
    expect(visibilityAt(NaN, 1e9, 0.05)).toBe(1);
    // мягкость: в пределах ± soft — плавно и монотонно
    const ramp = [-0.06, -0.03, 0, 0.03, 0.06].map((d) => visibilityAt(7 + d, 7, 0.05));
    expect(ramp[0]).toBe(0); expect(ramp[4]).toBe(1);
    for (let i = 1; i < ramp.length; i++) expect(ramp[i]!).toBeGreaterThan(ramp[i - 1]!);
  });

  it('единицы: значение × масштаб × метров на юнит; 0, NaN, ∞ и граница диапазона — нет глубины', () => {
    expect(recordedMeters(100, confirmed, 0.0254)).toBeCloseTo(2.54, 12);
    expect(recordedMeters(100, { ...confirmed, scale: 2 }, 0.0254)).toBeCloseTo(5.08, 12);
    for (const v of [0, -1, NaN, Infinity]) expect(recordedMeters(v, confirmed, 0.0254)).toBeNaN();
    expect(recordedMeters(4096, { ...confirmed, clampMax: 4096 }, 0.0254)).toBeNaN();
    expect(recordedMeters(8, { ...confirmed, clampMin: 8 }, 0.0254)).toBeNaN();
  });

  it('расстояние до объекта: по лучу (radial) и вдоль оси (planar)', () => {
    expect(objectDistance([3, 4, -12], 'radial')).toBe(13);
    expect(objectDistance([3, 4, -12], 'planar')).toBe(12);
  });

  it('мягкий край по картинке: ступенька стена/колонна сглажена на один пиксель глубины', () => {
    // левая половина — колонна 3 м, правая — стена 9 м; объект на 6 м
    const at = (x: number) => (x < 8 ? 3 : 9);
    const row = Array.from({ length: 33 }, (_, i) => pcfVisibility(at, 16, 1, (4 + i / 4) / 16, 0.5, 6, 0.01));
    expect(row[0]).toBe(0); expect(row.at(-1)).toBe(1);
    for (let i = 1; i < row.length; i++) expect(row[i]!).toBeGreaterThanOrEqual(row[i - 1]!);
    // переход ровно между центрами пикселей 7 и 8 (u = 7.5…8.5 px)
    const mid = pcfVisibility(at, 16, 1, 8 / 16, 0.5, 6, 0.01);
    expect(mid).toBeCloseTo(0.5, 9);
    expect(pcfVisibility(at, 16, 1, 7.5 / 16, 0.5, 6, 0.01)).toBe(0);
    expect(pcfVisibility(at, 16, 1, 8.5 / 16, 0.5, 6, 0.01)).toBe(1);
  });
});

/** Плоскость x = X (Source), y ∈ [y0, y1], z ∈ [z0, z1]: расстояние по лучу или NaN. */
function planeHit(cam: SourceCamera, d: Vec3, X: number, y: [number, number], z: [number, number]) {
  if (d[0] <= 0) return NaN;
  const t = (X - cam.position[0]) / d[0], p = add(cam.position, scale(d, t));
  return p[1] >= y[0] && p[1] <= y[1] && p[2] >= z[0] && p[2] <= z[1] ? t * len(d) : NaN;
}

describe('по настоящей глубине записи (EXR rec_layers)', () => {
  let depthDir = '';
  beforeAll(async () => { depthDir = path.join(await accDir(), 'rec_layers', 'take0000', 'depth'); });

  /**
   * Плоскость между колонной и стеной (x = 900) и плоскость за стеной (x = 1400): в каждом пикселе — видимость из EXR
   * против правды трассировки. Камера кадров 10 и 70 разная (сдвиг, поворот, FOV 98° → 84°) — контур закрытия следует за ней.
   */
  for (const j of [10, 70]) it(`кадр ${j}: перед стеной видно, за колонной закрыто, за стеной закрыто целиком`, async () => {
    const f = await readDepthFrame(depthDir, `${String(j).padStart(5, '0')}.exr`, 'Z');
    expect([f.width, f.height]).toEqual([W, H]);
    const cam = takeCamera({ frames: 90 }, j), mpu = 0.0254;
    const at = (x: number, y: number) => recordedMeters(f.data[y * W + x]!, confirmed, mpu);
    const bad: unknown[] = [];
    const stats = { front: 0, frontVisible: 0, hidden: 0, hiddenOk: 0, behind: 0, behindHidden: 0, edge: 0 };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = pixelRaySource(cam, x + 0.5, y + 0.5, { w: W, h: H });
      const truth = trace(cam.position, d, j / 300).t * len(d) * mpu;
      const v = (X: number, zTop: number) => {
        const o = planeHit(cam, d, X, [-400, 400], [0, zTop]) * mpu;
        return Number.isFinite(o) ? { o, vis: pcfVisibility(at, W, H, (x + 0.5) / W, (y + 0.5) / H, o, 0.05) } : null;
      };
      const a = v(900, 350);
      // край колонны: соседний пиксель глубины по другую сторону — честно частично
      if (a && Math.abs(truth - a.o) > 0.2) {
        const nb = [at(Math.max(0, x - 1), y), at(Math.min(W - 1, x + 1), y), at(x, Math.max(0, y - 1)), at(x, Math.min(H - 1, y + 1))];
        const mixed = nb.some((n) => (n < a.o) !== (truth < a.o));
        if (mixed) { stats.edge++; continue; }
        if (truth > a.o) { stats.front++; if (a.vis > 1 - 1e-9) stats.frontVisible++; else bad.push({ x, y, vis: a.vis, o: a.o, truth, rec: at(x, y) }); } else { stats.hidden++; if (a.vis < 1e-9) stats.hiddenOk++; }
      }
      const b = v(1400, WALL_TOP - 20);
      if (b && truth < b.o - 0.2) { stats.behind++; if (b.vis < 1e-9) stats.behindHidden++; }
    }
    expect(stats.front).toBeGreaterThan(2000);
    expect(stats.hidden).toBeGreaterThan(300);
    expect(stats.frontVisible, JSON.stringify(bad.slice(0, 3))).toBe(stats.front);
    expect(stats.hiddenOk).toBe(stats.hidden);
    expect(stats.behind).toBeGreaterThan(1500);
    expect(stats.behindHidden).toBe(stats.behind);
    expect(stats.edge).toBeLessThan(stats.hidden);
  });

  it('колонна закрывает разное место на кадрах 10 и 70 (камера сменилась — закрытие идёт за ней)', async () => {
    const mask = async (j: number) => {
      const f = await readDepthFrame(depthDir, `${String(j).padStart(5, '0')}.exr`, 'Z');
      const out = new Uint8Array(W * H);
      for (let i = 0; i < W * H; i++) out[i] = recordedMeters(f.data[i]!, confirmed, 0.0254) < (PILLAR.max[0] + 100) * 0.0254 * 1.2 ? 1 : 0;
      return out;
    };
    const [a, b] = await Promise.all([mask(10), mask(70)]);
    let diff = 0;
    for (let i = 0; i < W * H; i++) diff += a[i] !== b[i] ? 1 : 0;
    expect(diff).toBeGreaterThan(500);
    expect(WALL_X).toBeGreaterThan(PILLAR.max[0]);
  });
});

describe('импорт и статус окклюзии', () => {
  async function imported() {
    const dir = path.join(await accDir(), 'rec_layers', 'take0000');
    const s = new Store(createProject({ duration: 12, bpm: 120, fps: 60, w: W, h: H }));
    const plan = (await scanRecording(dir, { phase: 'center', display: 'world' })).takes[0]!;
    const imp = takeImportCommands(s.doc, plan, { at: 1 });
    ok(s.dispatch({ author: 'user', commands: imp.commands as never }));
    const camM = s.doc.media.find((m) => m.kind === 'camtrack')!;
    loadCamTrack(camM, await readFile(camM.file, 'utf8'));
    const comp = s.doc.compositions.find((c) => c.id === imp.comp)!;
    const depth = comp.layers.find((l) => l.params.role?.value === 'depth')!;
    ok(s.dispatch({ author: 'user', commands: [{ type: 'add_local_layer', comp: comp.id, layer: { id: 'obj', type: 'text3d', name: 'Текст', params: { text: 'A' } } }] as never }));
    return { s, comp, depth, shot: s.doc.shots.find((x) => x.comp === comp.id)! };
  }
  const at = (s: Store, shot: string, j: number) => frameShot(evaluate(s.doc, 1 + (j + 0.5) / 300), shot)!;

  it('пустая ссылка, не глубина, без подтверждения, пропуск кадра 47, подтверждено; одна запись Undo', async () => {
    const { s, comp, depth, shot } = await imported();
    const target = `compositions/${comp.id}/layers/obj`;
    ok(s.dispatch({ author: 'user', commands: [{ type: 'add_stack', target, item: { type: 'hlaeOcclusion', params: {} } }] as never }));
    const status = (j: number) => {
      const sf = at(s, shot.id, j), pl = takePlacement(s.doc, sf) as TakePlacement;
      return occlusionFrameStatus(s.doc, sf.layers, sf.layers.find((l) => l.id === 'obj')!, pl.take);
    };
    expect(status(20).status).toBe('empty');
    const item = s.doc.compositions[0]!.layers.find((l) => l.id === 'obj')!.stack[0]!;
    const world = comp.layers.find((l) => l.id === comp.sync!.display)!;
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${target}/stack/${item.id}/params/reference`, value: world.id }] as never }));
    expect(status(20).status).toBe('not-depth');
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${target}/stack/${item.id}/params/reference`, value: depth.id }] as never }));
    // второй вход по контракту 25D: ссылка на слой глубины, он — только источник
    expect(secondInputStatusAt(s.doc, `${target}/stack/${item.id}`)).toBe('ok');
    expect(status(20).status).toBe('unconfirmed');
    expect(OCCLUSION_STATUS_TEXT.unconfirmed).toMatch(/не подтверждены/);
    const media = s.doc.media.find((m) => m.id === depth.source!.slice(6))!;
    const hist = s.history.length;
    ok(s.dispatch({ author: 'user', commands: [{ type: 'set_media_source', media: media.id, depthMode: 'radial', depthScale: 1 }] as never }));
    expect(s.history.length).toBe(hist + 1);
    const st = status(20);
    expect(st.status).toBe('ok');
    expect(st.depth!.index).toBe(20);
    expect(st.depth!.metersPerUnit).toBeCloseTo(0.0254, 12);
    // кадра глубины 47 нет: показан соседний — не закрываем
    expect(status(47).status).toBe('held');
    expect(status(46).status).toBe('ok');
    expect(status(48).status).toBe('ok');
    // объект с окклюзией сводится по порядку (как пара): solo + blend
    const { items, ordered } = drawOrder(at(s, shot.id, 20).layers);
    expect(ordered).toBe(true);
    expect(items.find((i) => i.l.id === 'obj')).toMatchObject({ solo: true, blend: true });
    // глубина — данные (не рисуется в кадр)
    expect(items.some((i) => i.l.id === depth.id && !i.guide)).toBe(false);
    // Undo подтверждения — снова без окклюзии
    s.undo();
    expect(status(20).status).toBe('unconfirmed');
  });
});

describe('картинка записи в кадре другой формы', () => {
  const take = { w: 1920, h: 1080 };
  const place = (frame: { w: number; h: number }, params: Record<string, unknown> = { fit: 'fit' }): TakePlacement => {
    const rect = plateRect(frame, take, params) as typeof take & { x: number; y: number };
    return { frame, take, rect, visible: visiblePart(rect, params) };
  };

  it('16:9 внутри 9:16 — поля сверху и снизу; внутри 4:3 — тоже; щелчок по полям — отказ с причиной', () => {
    const v = place({ w: 1080, h: 1920 });
    expect(v.rect).toEqual({ x: 0, y: (1920 - 607.5) / 2, w: 1080, h: 607.5 });
    expect(frameToTake(v, 0.5, 0.5)).toEqual({ px: 960, py: 540 });
    expect(frameToTake(v, 0.5, 0.1)).toMatch(/мимо картинки/);
    const q = place({ w: 1440, h: 1080 });
    expect(q.rect).toEqual({ x: 0, y: 135, w: 1440, h: 810 });
    const p = frameToTake(q, 0.25, (135 + 810 * 0.75) / 1080) as { px: number; py: number };
    expect(p.px).toBeCloseTo(480, 9); expect(p.py).toBeCloseTo(810, 9);
    for (const [px, py] of [[0, 0], [100, 900], [1919, 1079], [1234.5, 77.25]] as const) {
      const f = takeToFrame(v, px, py), back = frameToTake(v, f.fx, f.fy) as { px: number; py: number };
      expect(back.px).toBeCloseTo(px, 9); expect(back.py).toBeCloseTo(py, 9);
    }
  });

  it('заполнение (fill) — края обрезаны кадром; масштаб, сдвиг и обрезка слоя учитываются; поворот — отказ', () => {
    const fill = place({ w: 1080, h: 1920 }, { fit: 'fill' });
    expect(fill.rect.h).toBe(1920);
    expect(fill.rect.w).toBeCloseTo(3413.333, 3);
    expect((frameToTake(fill, 0.5, 0.5) as { px: number }).px).toBeCloseTo(960, 9);
    const moved = place({ w: 1080, h: 1920 }, { fit: 'fit', scale: 1.5, position: [100, -200, 0] });
    expect(moved.rect.w).toBe(1620);
    expect(moved.rect.x + moved.rect.w / 2).toBe(540 + 100);
    expect(moved.rect.y + moved.rect.h / 2).toBe(960 + 200);
    const centre = frameToTake(moved, 640 / 1080, 1160 / 1920) as { px: number; py: number };
    expect(centre.px).toBeCloseTo(960, 9); expect(centre.py).toBeCloseTo(540, 9);
    const crop = place({ w: 1920, h: 1080 }, { fit: 'fit', cropLeft: 0.25 });
    expect(frameToTake(crop, 0.2, 0.5)).toMatch(/обрезка/);
    expect((frameToTake(crop, 0.3, 0.5) as { px: number }).px).toBeCloseTo(576, 9);
    expect(plateRect({ w: 1080, h: 1920 }, take, { fit: 'fit', rotation: [0, 0, 5] })).toMatch(/повёрнут/);
    expect(plateRect({ w: 1080, h: 1920 }, take, { space: 'scene' })).toMatch(/пространстве сцены/);
  });

  it('вьюпорт: зум, панорама и поля вокруг кадра — доли по настоящему прямоугольнику канваса', () => {
    // канвас кадра 9:16 на экране: увеличен вдвое и сдвинут — часть за краем панели
    const box = { left: -200, top: 40, width: 1080, height: 1920 };
    expect(frameFraction(-200 + 540, 40 + 960, box)).toEqual({ fx: 0.5, fy: 0.5 });
    expect(frameFraction(-250, 100, box)).toBeNull();
    expect(frameFraction(100, 30, box)).toBeNull();
  });

  /** Камера кадра — как в рендерере (three.js, сдвиг оптического центра): точка мира попадает в тот же пиксель записи. */
  for (const [name, frame, params] of [
    ['9:16, вписано', { w: 1080, h: 1920 }, { fit: 'fit' }],
    ['4:3, вписано', { w: 1440, h: 1080 }, { fit: 'fit' }],
    ['9:16, заполнение и сдвиг', { w: 1080, h: 1920 }, { fit: 'fill', scale: 0.8, position: [-150, 90, 0] }],
    ['16:9, тот же кадр', { w: 1920, h: 1080 }, { fit: 'fit' }],
  ] as const) it(`камера записи в кадре ${name}: проекция совпадает с картинкой записи`, () => {
    const pl = place(frame, params);
    const src = takeCamera({ frames: 90 }, 33);
    const sc = toSceneCamera(src, take.w / take.h);
    const k = cameraForRect(sc.fov, pl);
    const cam = new THREE.PerspectiveCamera(k.vfov, frame.w / frame.h, 0.01, 1000);
    if (k.dx || k.dy) cam.setViewOffset(frame.w, frame.h, -k.dx, -k.dy, frame.w, frame.h);
    cam.position.set(...sc.position); cam.quaternion.set(...sc.quaternion);
    cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    let worst = 0;
    for (const [px, py] of [[100, 100], [960, 540], [1800, 1000], [10, 1070], [1500, 300]] as const) {
      // точка мира на луче пикселя записи (px, py), 9 м от камеры
      const d = pixelRaySource(src, px, py, take);
      const p = sourceToThree(add(src.position, scale(d, (9 / 0.0254) / len(d))));
      const ndc = new THREE.Vector3(...p).project(cam);
      const f = { fx: (ndc.x + 1) / 2, fy: (1 - ndc.y) / 2 };
      const want = takeToFrame(pl, px, py);
      worst = Math.max(worst, Math.abs(f.fx - want.fx) * frame.w, Math.abs(f.fy - want.fy) * frame.h);
    }
    expect(worst).toBeLessThan(1e-3);
  });
});

describe('запас перед поверхностью', () => {
  it('объект на поверхности (надпись на стене, точка по глубине) не прячется; глубже запаса — прячется', () => {
    expect(visibilityAt(7, 7, 0.05, 0.1)).toBe(1);
    expect(visibilityAt(7, 7.1, 0.05, 0.1)).toBeCloseTo(0.5, 9);
    expect(visibilityAt(7, 7.2, 0.05, 0.1)).toBe(0);
    expect(visibilityAt(7, 7, 0.05, 0)).toBeCloseTo(0.5, 9);
  });
});
