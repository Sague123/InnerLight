/** Точки привязки: Depth Pick по одному кадру и Triangulation по 2+ кадрам; погрешность, вырожденность, уверенность. */
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { accDir } from './acc.js';
import { depthPick, triangulate, type TriView } from '../../src/core/hlae/anchor.js';
import { pixelRaySource, projectSource, sourceToThree, type SourceCamera } from '../../src/core/hlae/coords.js';
import { defaultExrEncoding, type DepthEncoding, type DepthFrame } from '../../src/core/hlae/depth.js';
import { add, dist, len, scale, type Vec3 } from '../../src/core/hlae/math.js';
import { loadDepthFrame } from '../../src/node/hlae/frames.js';
import { openTake } from '../../src/node/hlae/runtime.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { cameraAt, MARKERS, player, render, SKY_DEPTH, trace } from './synth/scene.js';
import { rng } from './rng.js';

const W = 320, H = 180, vp = { w: W, h: H };
const frameAt = (u: number, mode: 'radial' | 'planar' = 'radial') => {
  const cam = cameraAt(u);
  const r = render(cam, W, H, u);
  return { cam, depth: { width: W, height: H, data: mode === 'radial' ? r.radial : r.planar } as DepthFrame };
};
const enc = (o: Partial<DepthEncoding> = {}): DepthEncoding => ({ ...defaultExrEncoding('Z', 'float'), clampMax: SKY_DEPTH, ...o });
/** Пиксель, в который попадает точка, — центр пикселя (глубина в EXR — для центра). */
const pixelOf = (cam: SourceCamera, p: Vec3) => { const q = projectSource(cam, p, vp)!; return { px: Math.floor(q.x) + 0.5, py: Math.floor(q.y) + 0.5 }; };
const truthAt = (cam: SourceCamera, px: number, py: number, u: number): Vec3 => { const d = pixelRaySource(cam, px, py, vp); return add(cam.position, scale(d, trace(cam.position, d, u).t)); };

describe('Depth Pick', () => {
  it('стена по EXR (по лучу и по оси): точка совпадает с геометрией, Null в сцене, нормаль к камере', () => {
    for (const mode of ['radial', 'planar'] as const) {
      const u = 0.4, { cam, depth } = frameAt(u, mode);
      const { px, py } = pixelOf(cam, MARKERS[0]!);
      const a = depthPick({ frame: 40, camera: cam, px, py, depth, encoding: enc({ mode, modeSource: 'user', scaleSource: 'user' }), viewport: vp });
      expect(a.encodingCheck).toMatchObject({ status: 'user' });
      const truth = truthAt(cam, px, py, u);
      expect(dist(a.source, truth)).toBeLessThan(0.01);
      expect(a.label).toBe('high');
      expect(a.position).toEqual(sourceToThree(a.source));
      expect(a.layer).toMatchObject({ type: 'null', params: { position: a.position, rotation: [0, 0, 0], scale: 1 } });
      // стена x = 1200 смотрит в −X Source → в сцене это +Z (к камере)
      expect(a.normal![2]).toBeGreaterThan(0.999);
    }
  });

  it('неверный режим глубины даёт сдвиг — и об этом предупреждение, если режим не задан человеком', () => {
    const u = 0.1, { cam, depth } = frameAt(u, 'radial');
    const p = { px: 20.5, py: 60.5 }; // у края кадра — разница radial/planar заметна
    const wrong = depthPick({ frame: 10, camera: cam, ...p, depth, encoding: enc({ mode: 'planar' }), viewport: vp });
    expect(dist(wrong.source, truthAt(cam, p.px, p.py, u))).toBeGreaterThan(5);
    expect(wrong.issues.map((i) => i.code)).toContain('depth.unconfirmed');
    expect(wrong.label).toBe('low');
    // на проверочных кадрах неверный режим не сходится, а верный — да: подсказка вместо «движущегося объекта»
    const verify = [0.3, 0.6].map((v) => ({ frame: Math.round(v * 99), camera: cameraAt(v), depth: frameAt(v, 'radial').depth }));
    const checked = depthPick({ frame: 10, camera: cam, ...p, depth, encoding: enc({ mode: 'planar' }), viewport: vp, verify });
    expect(checked.issues.map((i) => i.code)).toContain('depth.encoding.suspect');
    expect(checked.issues.find((i) => i.code === 'depth.encoding.suspect')!.message).toContain('по лучу');
    expect(checked.encodingCheck!.status).toBe('unconfirmed');
    expect(checked.label).toBe('low');
  });

  it('кодировка не подтверждена — точка предварительная; подтверждают человек, проверочные кадры или опорная точка', () => {
    const u = 0.2, { cam, depth } = frameAt(u);
    const p = pixelOf(cam, MARKERS[0]!); // стена, не в центре кадра
    const bare = depthPick({ frame: 20, camera: cam, ...p, depth, encoding: enc(), viewport: vp });
    expect(bare.encodingCheck!.status).toBe('unconfirmed');
    expect(bare.confidence).toBeLessThanOrEqual(0.35);
    expect(bare.label).toBe('low');
    expect(depthPick({ frame: 20, camera: cam, ...p, depth, encoding: enc(), viewport: vp, confirmed: true }).label).toBe('high');
    // проверочные кадры с движением камеры отличают верную кодировку от неверных (режим, масштаб ±10 %)
    const verify = [0.05, 0.4].map((v) => ({ frame: Math.round(v * 99), camera: cameraAt(v), depth: frameAt(v).depth }));
    const byFrames = depthPick({ frame: 20, camera: cam, ...p, depth, encoding: enc(), viewport: vp, verify });
    expect(byFrames.encodingCheck!.status).toBe('frames');
    expect(byFrames.label).toBe('high');
    // опорная точка: триангуляция того же места по трём кадрам
    const truth = truthAt(cam, p.px, p.py, u);
    // то же место стены отмечено на трёх кадрах (клик с точностью 0.3 px)
    const r = rng(7);
    const views = [0, 0.5, 1].map((v) => { const c = cameraAt(v); const q = projectSource(c, truth, vp)!; return { frame: Math.round(v * 99), camera: c, px: q.x + r.gauss(0.3), py: q.y + r.gauss(0.3) }; });
    const tri = triangulate({ viewport: vp, views, pixelSigma: 0.3 });
    const ref = { point: tri.source, uncertainty: tri.uncertainty / 0.0254 };
    const byRef = depthPick({ frame: 20, camera: cam, ...p, depth, encoding: enc(), viewport: vp, reference: ref });
    expect(byRef.encodingCheck!.status, JSON.stringify([ref, byRef.issues, dist(ref.point, truth)])).toBe('reference');
    expect(byRef.label).toBe('high');
    // опорная точка в стороне — предупреждение, не подтверждение
    const far = depthPick({ frame: 20, camera: cam, ...p, depth, encoding: enc(), viewport: vp, reference: { point: add(truth, [0, 0, 60]), uncertainty: 2 } });
    expect(far.issues.map((i) => i.code)).toContain('depth.reference.mismatch');
    expect(far.label).toBe('low');
  });

  it('пропущенный кадр глубины или строка камеры — отказ, а не точка по соседнему кадру', () => {
    const { cam, depth } = frameAt(0.3);
    const p = pixelOf(cam, MARKERS[0]!);
    const noDepth = depthPick({ frame: 30, camera: cam, ...p, depth, encoding: enc(), viewport: vp, depthRef: { index: 29, held: true, heldFrom: 30 } });
    expect(noDepth.label).toBe('rejected');
    expect(noDepth.issues[0]!.code).toBe('depth.frame.missing');
    expect(noDepth.source.every(Number.isNaN)).toBe(true);
    const noCam = depthPick({ frame: 30, camera: cam, ...p, depth, encoding: enc(), viewport: vp, cameraHeld: true });
    expect(noCam.issues[0]!.code).toBe('depth.camera.missing');
    expect(depthPick({ frame: 30, camera: cam, ...p, depth, encoding: enc(), viewport: vp, depthRef: { index: 30, held: false, heldFrom: null } }).label).not.toBe('rejected');
  });

  it('небо (значение на границе depthValMax) — отказ; край колонны — предупреждение и низкая уверенность', () => {
    const u = 0.5, { cam, depth } = frameAt(u);
    const sky = depthPick({ frame: 0, camera: cam, px: 160.5, py: 1.5, depth, encoding: enc(), viewport: vp });
    expect(sky.label).toBe('rejected');
    expect(sky.issues[0]!.code).toBe('depth.clamped');
    // край колонны: ищем пиксель, где соседи — стена
    let edge: { px: number; py: number } | null = null;
    for (let x = 1; x < W - 1 && !edge; x++) {
      const y = 90, i = y * W + x;
      if (Math.abs(depth.data[i]! - depth.data[i + 1]!) > 200) edge = { px: x + 0.5, py: y + 0.5 };
    }
    const e = depthPick({ frame: 0, camera: cam, ...edge!, depth, encoding: enc(), viewport: vp });
    expect(e.issues.map((i) => i.code)).toContain('depth.edge');
    expect(e.confidence).toBeLessThan(0.4);
  });

  it('движущийся игрок не проходит проверку по соседним кадрам; стена проходит', () => {
    const u0 = 0.45, k0 = frameAt(u0);
    const verify = [0.35, 0.55].map((u) => ({ frame: Math.round(u * 99), camera: cameraAt(u), depth: frameAt(u).depth }));
    const pb = player(u0), center: Vec3 = [(pb.min[0] + pb.max[0]) / 2 - 20, (pb.min[1] + pb.max[1]) / 2, 40];
    const pp = pixelOf(k0.cam, center);
    const moving = depthPick({ frame: 45, camera: k0.cam, ...pp, depth: k0.depth, encoding: enc(), viewport: vp, verify });
    expect(moving.issues.map((i) => i.code)).toContain('depth.unstable');
    expect(moving.label).not.toBe('high');
    const still = depthPick({ frame: 45, camera: k0.cam, ...pixelOf(k0.cam, MARKERS[0]!), depth: k0.depth, encoding: enc(), viewport: vp, verify });
    expect(still.consistency.length).toBe(2);
    expect(still.consistency.every((c) => c.relDepthError < 0.01)).toBe(true);
    expect(still.encodingCheck!.status).toBe('frames');
    expect(still.label).toBe('high');
  });

  it('с диска: EXR 500 fps из синтетической записи, кадр по τ, Null с погрешностью', async () => {
    const plan = await scanRecording(path.join(await accDir(), 'rec_500fps', 'take0000'));
    const t = plan.takes[0]!;
    const ot = await openTake(t);
    const d = t.depth[0]!;
    const k = 63, cam = ot.camera!.at(k)!.camera;
    const p = pixelOf(cam, MARKERS[2]!); // точка на полу
    const a = depthPick({ frame: k, camera: cam, ...p, depth: await loadDepthFrame(ot.source(d.pass), k, d.encoding), encoding: d.encoding, viewport: { w: t.precomp.w, h: t.precomp.h }, world: t.camera!.world });
    expect(dist(a.source, truthAt(cam, p.px, p.py, k / 99))).toBeLessThan(0.05);
    expect(a.uncertainty).toBeLessThan(0.001); // float32: доли миллиметра
  });
});

describe('Triangulation', () => {
  const views = (frames: number[], p: Vec3, noise = 0, seed = 1): TriView[] => {
    const r = rng(seed);
    return frames.map((f) => { const cam = cameraAt(f / 99); const q = projectSource(cam, p, vp)!; return { frame: f, camera: cam, px: q.x + r.gauss(noise), py: q.y + r.gauss(noise) }; });
  };

  it('точная отметка на 2 кадрах — точка мира; с шумом 0.3 px на 4 кадрах — в пределах оценки погрешности', () => {
    const exact = triangulate({ views: views([0, 99], MARKERS[0]!), viewport: vp });
    expect(dist(exact.source, MARKERS[0]!)).toBeLessThan(1e-3);
    expect(exact.reprojection.rmsPx).toBeLessThan(1e-4);
    const noisy = triangulate({ views: views([0, 30, 60, 99], MARKERS[1]!, 0.3, 5), viewport: vp });
    const err = dist(noisy.source, MARKERS[1]!) * 0.0254;
    expect(err).toBeLessThan(3 * noisy.uncertainty + 0.01);
    expect(noisy.label).toBe('high');
    expect(noisy.layer.params.position).toEqual(sourceToThree(noisy.source));
  });

  it('только поворот камеры — отказ (нет базиса); соседние кадры 500 fps — слабый параллакс', () => {
    const cam = cameraAt(0.3);
    const rot = [0, 5, 10].map((yaw, i) => { const c = { ...cam, yaw: cam.yaw + yaw }; const q = projectSource(c, MARKERS[0]!, vp)!; return { frame: i, camera: c, px: q.x, py: q.y }; });
    const r = triangulate({ views: rot, viewport: vp });
    expect(r.label).toBe('rejected');
    expect(r.issues[0]!.code).toBe('tri.no-translation');
    const near = triangulate({ views: views([40, 41], MARKERS[0]!, 0.3), viewport: vp });
    expect(near.issues.some((i) => i.code === 'tri.degenerate' || i.code === 'tri.weak-parallax')).toBe(true);
    expect(near.confidence).toBeLessThan(0.4);
  });

  it('камера едет прямо на точку — лучи совпадают, вырожденный базис', () => {
    const target = MARKERS[0]!;
    const dir: Vec3 = [0.9, 0.3, -0.1];
    const vs = [0, 1, 2].map((i) => {
      const pos = add(target, scale(dir, -(900 - i * 200))); // все камеры на одной прямой с точкой
      const c: SourceCamera = { position: pos, pitch: 0, yaw: 0, roll: 0, hfov: 90 };
      const q = projectSource(c, target, vp)!;
      return { frame: i * 10, camera: c, px: q.x, py: q.y };
    });
    const r = triangulate({ views: vs, viewport: vp });
    expect(r.label).toBe('rejected');
    expect(r.issues.map((i) => i.code)).toContain('tri.degenerate');
  });

  it('точка двигалась или промах клика — большая ошибка репроекции и низкая уверенность', () => {
    const vs = views([0, 33, 66, 99], MARKERS[2]!);
    vs[2]!.px += 12;
    const r = triangulate({ views: vs, viewport: vp });
    expect(r.issues.map((i) => i.code)).toContain('tri.residual');
    expect(r.confidence).toBeLessThan(0.7);
    expect(triangulate({ views: vs.slice(0, 1), viewport: vp }).issues[0]!.code).toBe('tri.views');
    // отметки разных точек на двух кадрах (лучи расходятся назад) — точка за камерой или большая ошибка
    const bad = triangulate({ views: [views([0], MARKERS[0]!)[0]!, views([99], [MARKERS[0]![0], -2000, 0])[0]!], viewport: vp });
    expect(bad.label === 'rejected' || bad.reprojection.rmsPx > 2 || bad.confidence < 0.4).toBe(true);
    expect(len(bad.source) >= 0 || Number.isNaN(bad.source[0])).toBe(true);
  });
});

describe('Depth Pick и Triangulation сходятся', () => {
  let a: ReturnType<typeof depthPick>, b: ReturnType<typeof triangulate>;
  beforeAll(() => {
    const u = 0.5, { cam, depth } = frameAt(u);
    const p = pixelOf(cam, MARKERS[1]!);
    const truth = truthAt(cam, p.px, p.py, u);
    a = depthPick({ frame: 50, camera: cam, ...p, depth, encoding: enc(), viewport: vp });
    b = triangulate({ viewport: vp, views: [0, 50, 99].map((f) => { const c = cameraAt(f / 99); const q = projectSource(c, truth, vp)!; return { frame: f, camera: c, px: q.x, py: q.y }; }) });
  });
  it('одна и та же точка в сцене (метры)', () => {
    expect(dist(a.position, b.position)).toBeLessThan(0.002);
  });
});
