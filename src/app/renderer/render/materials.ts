import * as THREE from 'three';
import type { InstanceFrame } from '../../../core/evaluate.js';
import type { AssetStore } from './assets.js';

/**
 * Материал объекта → материал three.js. PBR — MeshPhysicalMaterial (металл, стекло с преломлением и дисперсией,
 * лак, перламутр), «без света» — MeshBasicMaterial, тун — MeshToonMaterial со ступенями.
 * Шум-рельеф — общая бесшовная текстура шума в bumpMap, сдвигается со временем (детерминированно от t).
 */

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);

let noiseTex: THREE.DataTexture | null = null;
/** Бесшовный value-noise 256², из фиксированного зерна. */
function noise(): THREE.DataTexture {
  if (noiseTex) return noiseTex;
  const N = 256, G = 16;
  const grid = new Float32Array(G * G);
  let seed = 1234567;
  for (let i = 0; i < grid.length; i++) { seed = (seed * 1103515245 + 12345) >>> 0; grid[i] = (seed >>> 8) / 16777216; }
  const at = (x: number, y: number) => grid[((y % G + G) % G) * G + ((x % G + G) % G)]!;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let v = 0, amp = 0.5, f = 1;
    for (let o = 0; o < 3; o++) {
      const gx = (x / N) * G * f, gy = (y / N) * G * f;
      const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const a = at(ix, iy), b = at(ix + 1, iy), c = at(ix, iy + 1), d = at(ix + 1, iy + 1);
      v += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
      amp *= 0.5; f *= 2;
    }
    const i = (y * N + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = Math.round(Math.min(1, v / 0.875) * 255); data[i + 3] = 255;
  }
  noiseTex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  noiseTex.wrapS = noiseTex.wrapT = THREE.RepeatWrapping;
  noiseTex.magFilter = THREE.LinearFilter;
  noiseTex.minFilter = THREE.LinearMipmapLinearFilter;
  noiseTex.generateMipmaps = true;
  noiseTex.needsUpdate = true;
  return noiseTex;
}

const gradients = new Map<number, THREE.DataTexture>();
function toonGradient(steps: number): THREE.DataTexture {
  let g = gradients.get(steps);
  if (g) return g;
  const data = new Uint8Array(steps * 4);
  for (let i = 0; i < steps; i++) { const v = Math.round(((i + 0.5) / steps) * 255); data.set([v, v, v, 255], i * 4); }
  g = new THREE.DataTexture(data, steps, 1, THREE.RGBAFormat);
  g.minFilter = g.magFilter = THREE.NearestFilter;
  g.needsUpdate = true;
  gradients.set(steps, g);
  return g;
}

export type AnyMaterial = THREE.MeshPhysicalMaterial | THREE.MeshBasicMaterial | THREE.MeshToonMaterial;

/** Материал по умолчанию, когда у объекта материала нет: матовый, цвета слоя. */
export function defaultMaterial(color: string): InstanceFrame {
  return { id: '_default', type: 'material', params: { model: 'pbr', color, metalness: 0, roughness: 0.45 } };
}

/** Создать или обновить материал; при смене модели — новый (старый надо освободить). */
export function syncMaterial(prev: AnyMaterial | null, m: InstanceFrame, t: number, assets: AssetStore | null, opacityMul = 1): AnyMaterial {
  const p = m.params;
  const model = str(p.model, 'pbr');
  const want = model === 'unlit' ? THREE.MeshBasicMaterial : model === 'toon' ? THREE.MeshToonMaterial : THREE.MeshPhysicalMaterial;
  let mat = prev instanceof want ? prev : null;
  if (!mat) { prev?.dispose(); mat = new want(); }
  mat.color.set(str(p.color, '#F4F5F7'));
  const opacity = Math.max(0, Math.min(1, num(p.opacity, 1) * opacityMul));
  mat.opacity = opacity;
  const transparent = opacity < 0.999;
  if (mat.transparent !== transparent) { mat.transparent = transparent; mat.needsUpdate = true; }
  mat.depthWrite = opacity > 0.5;
  // текстура
  const mapRel = str(p.map, '');
  const map = mapRel && assets ? assets.get(mapRel) : null;
  if (mat.map !== map) { mat.map = map; mat.needsUpdate = true; }
  if (map) map.repeat.setScalar(num(p.mapScale, 1));
  if (mat instanceof THREE.MeshBasicMaterial) return mat;
  // свечение
  mat.emissive.set(str(p.emissive, '#000000'));
  mat.emissiveIntensity = num(p.emissiveIntensity, 0);
  // рельеф-шум
  const bump = num(p.bump, 0);
  const bm = bump > 0 ? noise() : null;
  if (mat.bumpMap !== bm) { mat.bumpMap = bm; mat.needsUpdate = true; }
  if (bm) {
    mat.bumpScale = bump * 4;
    const sc = num(p.bumpScale, 4);
    // общая текстура шума: масштаб и сдвиг через матрицу UV материала (не трогаем саму текстуру)
    bm.repeat.set(sc, sc);
    const off = t * num(p.bumpSpeed, 0) * 0.1;
    bm.offset.set(off, off * 0.7);
  }
  if (mat instanceof THREE.MeshToonMaterial) {
    const g = toonGradient(Math.max(2, Math.min(8, Math.round(num(p.toonSteps, 3)))));
    if (mat.gradientMap !== g) { mat.gradientMap = g; mat.needsUpdate = true; }
    return mat;
  }
  mat.metalness = num(p.metalness, 0);
  mat.roughness = num(p.roughness, 0.4);
  mat.transmission = num(p.transmission, 0);
  mat.ior = num(p.ior, 1.5);
  mat.thickness = num(p.thickness, 0.2);
  mat.dispersion = num(p.dispersion, 0);
  mat.clearcoat = num(p.clearcoat, 0);
  mat.clearcoatRoughness = num(p.clearcoatRoughness, 0.1);
  mat.iridescence = num(p.iridescence, 0);
  mat.iridescenceIOR = num(p.iridescenceIOR, 1.3);
  return mat;
}
