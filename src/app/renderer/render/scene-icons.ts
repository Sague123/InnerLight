import * as THREE from 'three';
import type { LayerFrame } from '../../../core/evaluate.js';
import { influenceRadius } from '../../../core/light.js';
import { iconKey, iconSvg, TYPE_COLOR } from '../ui/type-icons.js';

/**
 * Значки объектов во вьюпорте (как спрайты в Unreal): всегда лицом к экрану, одного размера на экране,
 * по ним выбирают объект. И схемы света: радиус точечного, конус прожектора, стрелки направленного, рамка area.
 * Всё это — только вид в «Сцене», в кадр и экспорт не попадает.
 */

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const v3 = (x: unknown, d: [number, number, number] = [0, 0, 0]) => (Array.isArray(x) && x.length === 3 ? (x as [number, number, number]) : d);
export const SELECT_COLOR = '#4C8DFF';

const textures = new Map<string, THREE.Texture>();

/** Текстура значка: SVG → canvas (картинка грузится асинхронно — текстура обновится, когда будет готова). */
export function iconTexture(name: string, color: string): THREE.Texture {
  const key = `${name}|${color}`;
  let t = textures.get(key);
  if (t) return t;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const img = new Image();
  img.onload = () => { canvas.getContext('2d')!.drawImage(img, 0, 0, 128, 128); tex.needsUpdate = true; };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvg(name, color, 128))}`;
  textures.set(key, tex);
  t = tex;
  return t;
}

/** Где у слоя значок (null — у слоя нет места в пространстве). */
export function iconPosition(l: LayerFrame): [number, number, number] | null {
  if (l.type === 'light' || l.type === 'emitter' || l.type === 'text3d' || (l.type === 'text2d' && l.params.space === 'scene') || l.type === 'model') return v3(l.params.position, l.type === 'light' ? [2, 3, 4] : [0, 0, 0]);
  return null;
}

/** Спрайт-значок слоя. Текст и модели видны сами — им значок поменьше. */
export function iconSprite(l: LayerFrame, selected: boolean, pos: [number, number, number]): THREE.Sprite {
  const color = selected ? SELECT_COLOR : l.type === 'light' ? '#FFD166' : (TYPE_COLOR[l.type] ?? '#8A8F98');
  const mat = new THREE.SpriteMaterial({ map: iconTexture(iconKey(l.type, l.params.kind), color), depthTest: false, depthWrite: false, sizeAttenuation: false, transparent: true });
  const s = new THREE.Sprite(mat);
  const k = l.type === 'text3d' || l.type === 'text2d' || l.type === 'model' ? 0.028 : 0.042;
  s.scale.set(k, k, 1);
  s.position.set(...pos);
  s.renderOrder = 10;
  s.userData.layer = l.id;
  return s;
}

/** Окружность из отрезков в плоскости с базисом (u, v). */
function circle(out: number[], c: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, r: number, seg = 48, dash = false) {
  for (let i = 0; i < seg; i++) {
    if (dash && i % 2) continue;
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const p0 = c.clone().addScaledVector(u, Math.cos(a0) * r).addScaledVector(v, Math.sin(a0) * r);
    const p1 = c.clone().addScaledVector(u, Math.cos(a1) * r).addScaledVector(v, Math.sin(a1) * r);
    out.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
  }
}
const seg = (out: number[], a: THREE.Vector3, b: THREE.Vector3) => out.push(a.x, a.y, a.z, b.x, b.y, b.z);
function basis(dir: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
  const up = Math.abs(dir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(dir, up).normalize();
  return [u, new THREE.Vector3().crossVectors(u, dir).normalize()];
}
function arrow(out: number[], from: THREE.Vector3, dir: THREE.Vector3, len: number) {
  const to = from.clone().addScaledVector(dir, len);
  seg(out, from, to);
  const [u, v] = basis(dir);
  for (const s of [u, u.clone().negate(), v, v.clone().negate()]) seg(out, to, to.clone().addScaledVector(dir, -len * 0.18).addScaledVector(s, len * 0.09));
}

/**
 * Схема света: точечный — сфера радиуса действия (дальность или 5 % яркости), прожектор — конус до цели
 * (внешний край и мягкий внутренний), направленный — пучок параллельных стрелок, area — рамка и нормаль.
 */
export function lightGizmo(l: LayerFrame, selected: boolean): THREE.LineSegments | null {
  const kind = String(l.params.kind ?? 'point');
  if (kind === 'ambient') return null;
  const pos = new THREE.Vector3(...v3(l.params.position, [2, 3, 4]));
  const target = new THREE.Vector3(...v3(l.params.target));
  const dir = target.clone().sub(pos);
  const dist = Math.max(0.01, dir.length());
  dir.normalize();
  const [u, v] = basis(dir);
  const pts: number[] = [];
  const range = num(l.params.range, 0);
  if (kind === 'point') {
    const r = influenceRadius(num(l.params.intensity, 1), range, num(l.params.decay, 2));
    const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
    circle(pts, pos, X, Y, r, 64, range <= 0); circle(pts, pos, X, Z, r, 64, range <= 0); circle(pts, pos, Y, Z, r, 64, range <= 0);
  } else if (kind === 'spot') {
    const len = range > 0 ? range : dist;
    const half = ((num(l.params.angle, 30) / 2) * Math.PI) / 180;
    const end = pos.clone().addScaledVector(dir, len);
    const r = Math.tan(half) * len;
    circle(pts, end, u, v, r);
    const soft = Math.tan(half * (1 - Math.min(1, num(l.params.softness, 0.3)))) * len;
    if (soft > 0.01 && soft < r - 0.01) circle(pts, end, u, v, soft, 48, true);
    for (const s of [u, u.clone().negate(), v, v.clone().negate()]) seg(pts, pos, end.clone().addScaledVector(s, r));
    seg(pts, pos, end);
  } else if (kind === 'directional') {
    const spread = 0.35;
    for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) arrow(pts, pos.clone().addScaledVector(u, a * spread).addScaledVector(v, b * spread), dir, 0.9);
  } else if (kind === 'area') {
    const sz = (Array.isArray(l.params.size) ? l.params.size : [1, 1]) as number[];
    const w = (sz[0] ?? 1) / 2, h = (sz[1] ?? 1) / 2;
    const c = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([a, b]) => pos.clone().addScaledVector(u, a!).addScaledVector(v, b!));
    for (let i = 0; i < 4; i++) seg(pts, c[i]!, c[(i + 1) % 4]!);
    seg(pts, c[0]!, c[2]!); seg(pts, c[1]!, c[3]!);
    arrow(pts, pos, dir, Math.min(1.2, dist));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const color = selected ? SELECT_COLOR : String(l.params.color ?? '#FFD166');
  const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: selected ? 0.95 : 0.4, depthTest: false }));
  m.renderOrder = 9;
  m.userData.helper = true;
  return m;
}
