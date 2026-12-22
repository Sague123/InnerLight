/**
 * Source/CS2 → InnerLight/three.js: оси, единицы, ориентация, FOV. Проекция сверяется с настоящей камерой three.js,
 * поставленной так же, как её ставит рендерер InnerLight (lookAt с up = +Y, затем rotateZ(roll)).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORLD, engine4x3ToHfov, hfovToVfov, projectScene, projectSource, sourceBasis, sourceToThree, threeToSource, toSceneCamera, vfovToHfov,
  type SceneCamera, type SourceCamera,
} from '../../src/core/hlae/coords.js';
import { cross, dot, type Vec3 } from '../../src/core/hlae/math.js';
import { rng } from './rng.js';

/** Камера three.js по параметрам слоя «Камера» — как FrameRenderer#pose. */
function rendererCamera(c: SceneCamera): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(c.layer.fov, c.aspect, 0.01, 1e6);
  cam.position.set(...c.layer.position);
  cam.up.set(0, 1, 0);
  cam.lookAt(...c.layer.target);
  cam.rotateZ((c.layer.roll * Math.PI) / 180);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return cam;
}
const projectThree = (cam: THREE.PerspectiveCamera, p: Vec3, w: number, h: number) => {
  const v = new THREE.Vector3(...p).project(cam);
  return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h };
};

describe('оси и единицы', () => {
  it('Z Source — вверх сцены, X Source — в −Z сцены, Y Source (влево) — в −X; дюйм → метр; правая система сохраняется', () => {
    sourceToThree([0, 0, 100]).forEach((v, i) => expect(v).toBeCloseTo([0, 2.54, 0][i]!, 12));
    expect(sourceToThree([100, 0, 0])[2]).toBeCloseTo(-2.54);
    expect(sourceToThree([0, 100, 0])[0]).toBeCloseTo(-2.54);
    const ex = sourceToThree([1, 0, 0], { metersPerUnit: 1, origin: [0, 0, 0] }), ey = sourceToThree([0, 1, 0], { metersPerUnit: 1, origin: [0, 0, 0] });
    const ez = sourceToThree([0, 0, 1], { metersPerUnit: 1, origin: [0, 0, 0] });
    expect(dot(cross(ex, ey), ez)).toBeCloseTo(1); // det = +1: без зеркала
    const w = { metersPerUnit: 0.0254, origin: [1500, -800, 64] as Vec3 };
    const p: Vec3 = [1234.5, -987.25, 77.125];
    const back = threeToSource(sourceToThree(p, w), w);
    p.forEach((v, i) => expect(back[i]).toBeCloseTo(v, 9));
    expect(sourceToThree(w.origin, w).map(Math.abs)).toEqual([0, 0, 0]);
  });

  it('углы Source: yaw 0 — взгляд вдоль +X, pitch > 0 — вниз, yaw 90 — вдоль +Y; в сцене yaw 0 — в −Z', () => {
    expect(sourceBasis(0, 0, 0).forward).toEqual([1, 0, -0]);
    expect(sourceBasis(30, 0, 0).forward[2]).toBeLessThan(0);
    const y90 = sourceBasis(0, 90, 0).forward;
    expect(y90[1]).toBeCloseTo(1);
    const c = toSceneCamera({ position: [0, 0, 0], pitch: 0, yaw: 0, roll: 0, hfov: 90 }, 16 / 9);
    expect(c.quaternion.map((v) => Math.abs(v))).toEqual([0, 0, 0, 1]);
    // крен > 0 — правый край кадра вниз (верх камеры уходит вправо)
    const r = toSceneCamera({ position: [0, 0, 0], pitch: 0, yaw: 0, roll: 20, hfov: 90 }, 16 / 9);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion(...r.quaternion));
    expect(right.y).toBeLessThan(0);
  });
});

describe('FOV', () => {
  it('горизонтальный ↔ вертикальный по соотношению сторон; FOV движка 4:3 → кадр 16:9', () => {
    expect(hfovToVfov(106.26020470831196, 16 / 9)).toBeCloseTo(73.7397952917, 6);
    expect(vfovToHfov(hfovToVfov(80, 21 / 9), 21 / 9)).toBeCloseTo(80, 9);
    expect(engine4x3ToHfov(90, 16 / 9)).toBeCloseTo(106.2602047, 6);
    expect(engine4x3ToHfov(90, 4 / 3)).toBeCloseTo(90, 9);
    // фокусное расстояние в пикселях одно и то же: (w/2)/tan(h/2) = (h/2)/tan(v/2) — как zoom камеры в AE
    const w = 1920, h = 1080, hf = 97.3;
    expect((w / 2) / Math.tan((hf * Math.PI) / 360)).toBeCloseTo((h / 2) / Math.tan((hfovToVfov(hf, w / h) * Math.PI) / 360), 6);
  });
});

describe('проекция: Source ↔ three.js (рендерер InnerLight)', () => {
  it('случайные позы и точки: пиксель совпадает до 1e-6, кватернион совпадает с камерой рендерера', () => {
    const r = rng(7);
    let worst = 0;
    for (let i = 0; i < 300; i++) {
      const aspect = r.pick([16 / 9, 4 / 3, 21 / 9, 1]);
      const vp = { w: 1000, h: Math.round(1000 / aspect) };
      const cam: SourceCamera = {
        position: [r.float(-3000, 3000), r.float(-3000, 3000), r.float(-200, 800)],
        pitch: r.float(-85, 85), yaw: r.float(-180, 180), roll: r.float(-60, 60), hfov: r.float(30, 130),
      };
      const sc = toSceneCamera(cam, vp.w / vp.h);
      const three = rendererCamera(sc);
      // кватернион сцены = кватернион камеры рендерера (с точностью до знака)
      const q = three.quaternion, d = Math.abs(q.x * sc.quaternion[0] + q.y * sc.quaternion[1] + q.z * sc.quaternion[2] + q.w * sc.quaternion[3]);
      expect(d).toBeCloseTo(1, 9);
      for (let j = 0; j < 5; j++) {
        const b = sourceBasis(cam.pitch, cam.yaw, cam.roll);
        const dist = r.float(10, 5000), u = r.float(-0.6, 0.6), v = r.float(-0.4, 0.4);
        const p: Vec3 = [0, 1, 2].map((k) => cam.position[k]! + dist * (b.forward[k]! + u * b.right[k]! + v * b.up[k]!)) as Vec3;
        const a = projectSource(cam, p, vp)!;
        const t = projectThree(three, sourceToThree(p, DEFAULT_WORLD), vp.w, vp.h);
        const s = projectScene(sc, sourceToThree(p), vp)!;
        worst = Math.max(worst, Math.hypot(a.x - t.x, a.y - t.y), Math.hypot(a.x - s.x, a.y - s.y));
        expect(s.depth * 1).toBeCloseTo(a.depth * DEFAULT_WORLD.metersPerUnit, 6);
      }
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it('за камерой — null; почти вертикальный взгляд помечен', () => {
    const cam: SourceCamera = { position: [0, 0, 0], pitch: 0, yaw: 0, roll: 0, hfov: 90 };
    expect(projectSource(cam, [-10, 0, 0], { w: 100, h: 100 })).toBeNull();
    expect(projectScene(toSceneCamera(cam, 1), sourceToThree([-10, 0, 0]), { w: 100, h: 100 })).toBeNull();
    expect(toSceneCamera({ ...cam, pitch: 89.999 }, 1).nearVertical).toBe(true);
    expect(toSceneCamera({ ...cam, pitch: 60 }, 1).nearVertical).toBe(false);
  });
});
