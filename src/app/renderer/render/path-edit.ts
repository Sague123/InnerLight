/**
 * Траектория выделенного объекта во вьюпорте и правка пути: ключи позиции и пространственные ручки.
 * Путь считается по параметру позиции (ключи, поведения, выражение) — видно реальное движение, а не только ключи.
 */
import * as THREE from 'three';
import { evalContext, evaluateParam } from '../../../core/evaluate.js';
import type { KeyT, ProjectDoc } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { paramRef } from '../params.js';

export interface PathPick { path: string; keyId: string; side?: 'in' | 'out' }
const vec = (v: unknown) => (Array.isArray(v) && v.length === 3 ? new THREE.Vector3(v[0], v[1], v[2]) : null);

/** Ручка пути у ключа: своя (sIn/sOut) или «виртуальная» — треть пути к соседу (так выглядит прямой отрезок). */
export function handlePoint(keys: { key: KeyT; t: number }[], i: number, side: 'in' | 'out'): THREE.Vector3 | null {
  const k = keys[i], nb = keys[side === 'out' ? i + 1 : i - 1];
  const v = vec(k?.key.v), w = vec(nb?.key.v);
  if (!v || !w) return null;
  const own = side === 'out' ? k!.key.sOut : k!.key.sIn;
  if (own && own.length === 3) return v.clone().add(new THREE.Vector3(own[0], own[1], own[2]));
  return v.clone().lerp(w, 1 / 3);
}

/** Ключи параметра по времени. */
export function sortedKeys(doc: ProjectDoc, path: string): { key: KeyT; t: number }[] {
  const tc = timeContext(doc);
  return (paramRef(doc, path)?.param?.keys ?? []).map((key) => ({ key, t: resolveTime(tc, key.time) })).sort((a, b) => a.t - b.t);
}

/**
 * Команда ручки: новая точка ручки p. Если ручки ключа связаны (не broken и без Alt) — вторая зеркалится
 * (направление противоположное, длина своя, а если её не было — такая же).
 */
export function handleCommand(doc: ProjectDoc, pick: PathPick, p: THREE.Vector3, breakLink: boolean): Record<string, unknown> | null {
  const keys = sortedKeys(doc, pick.path);
  const i = keys.findIndex((k) => k.key.id === pick.keyId);
  const k = keys[i]?.key, v = vec(k?.v);
  if (!k || !v || !pick.side) return null;
  const r = (x: number) => Math.round(x * 10000) / 10000;
  const off = p.clone().sub(v);
  const patch: Record<string, unknown> = { [pick.side === 'out' ? 'sOut' : 'sIn']: off.toArray().map(r) };
  const otherSide = pick.side === 'out' ? 'in' : 'out';
  const hasOther = !!keys[otherSide === 'out' ? i + 1 : i - 1];
  if (!breakLink && !k.broken && hasOther && off.lengthSq() > 1e-12) {
    const cur = otherSide === 'out' ? k.sOut : k.sIn;
    const len = cur && cur.length === 3 ? Math.hypot(cur[0]!, cur[1]!, cur[2]!) : off.length();
    patch[otherSide === 'out' ? 'sOut' : 'sIn'] = off.clone().normalize().multiplyScalar(-len).toArray().map(r);
  }
  if (breakLink) patch.broken = true;
  return { type: 'set_key', target: pick.path, key: { id: k.id, time: k.time, v: k.v, ...patch } };
}

export function keyMoveCommand(doc: ProjectDoc, pick: PathPick, p: THREE.Vector3): Record<string, unknown> | null {
  const k = sortedKeys(doc, pick.path).find((x) => x.key.id === pick.keyId)?.key;
  if (!k) return null;
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { type: 'set_key', target: pick.path, key: { id: k.id, time: k.time, v: p.toArray().map(r) } };
}

/** Объекты оверлея: линия пути, точки кадров, ключи, ручки. */
export class PathOverlay {
  readonly group = new THREE.Group();
  #line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x7fb2ff, transparent: true, opacity: 0.9, depthTest: false }));
  #dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0x7fb2ff, size: 3, sizeAttenuation: false, depthTest: false }));
  #handles = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xc9cdd3, depthTest: false }));
  #marks = new THREE.Group();
  #key = '';
  constructor() {
    this.#line.renderOrder = this.#dots.renderOrder = this.#handles.renderOrder = 10;
    this.group.add(this.#line, this.#dots, this.#handles, this.#marks);
  }

  /**
   * Обновить: путь позиции (path) за отрезок [a, b], по кадру; в правке — ключи и ручки выбранного ключа.
   * Размер меток — постоянный на экране (масштаб по расстоянию до камеры).
   */
  update(doc: ProjectDoc | null, path: string | null, span: [number, number] | null, edit: boolean, selectedKey: string | null, cam: THREE.Camera, viewH: number, cacheKey: string) {
    const visible = !!doc && !!path && !!span && !!paramRef(doc, path)?.param;
    this.group.visible = visible;
    if (!visible) return;
    const key = `${cacheKey}|${path}|${edit}|${selectedKey}`;
    if (key !== this.#key) {
      this.#key = key;
      const ctx = evalContext(doc!), param = paramRef(doc!, path!)!.param!;
      const fps = doc!.comp.fps, [a, b] = span!;
      const n = Math.min(240, Math.max(2, Math.round((b - a) * fps)));
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= n; i++) { const p = vec(evaluateParam(ctx, param, a + ((b - a) * i) / n, path!)); if (p) pts.push(p); }
      this.#line.geometry.dispose();
      this.#line.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      this.#dots.geometry.dispose();
      this.#dots.geometry = new THREE.BufferGeometry().setFromPoints(pts);
      // ключи и ручки
      for (const m of this.#marks.children) { (m as THREE.Mesh).geometry.dispose(); ((m as THREE.Mesh).material as THREE.Material).dispose(); }
      this.#marks.clear();
      const seg: THREE.Vector3[] = [];
      if (edit) {
        const keys = sortedKeys(doc!, path!);
        keys.forEach(({ key }, i) => {
          const v = vec(key.v);
          if (!v) return;
          const sel = key.id === selectedKey;
          this.#marks.add(mark(v, sel ? 0x4c8dff : 0xffffff, 'box', { path: path!, keyId: key.id }));
          if (!sel) return;
          for (const side of ['in', 'out'] as const) {
            const h = handlePoint(keys, i, side);
            if (!h) continue;
            seg.push(v, h);
            this.#marks.add(mark(h, 0xc9cdd3, 'sphere', { path: path!, keyId: key.id, side }));
          }
        });
      }
      this.#handles.geometry.dispose();
      this.#handles.geometry = new THREE.BufferGeometry().setFromPoints(seg);
    }
    // постоянный экранный размер меток
    for (const m of this.#marks.children) {
      const d = cam instanceof THREE.OrthographicCamera ? (cam.top - cam.bottom) / cam.zoom : 2 * m.position.distanceTo(cam.position) * Math.tan(THREE.MathUtils.degToRad((cam as THREE.PerspectiveCamera).fov ?? 40) / 2);
      m.scale.setScalar((d / Math.max(1, viewH)) * 9);
    }
  }

  pick(ray: THREE.Raycaster): PathPick | null {
    if (!this.group.visible) return null;
    const hit = ray.intersectObjects(this.#marks.children, false)[0];
    return (hit?.object.userData.pick as PathPick | undefined) ?? null;
  }

  dispose() {
    this.#line.geometry.dispose(); this.#dots.geometry.dispose(); this.#handles.geometry.dispose();
    for (const m of this.#marks.children) (m as THREE.Mesh).geometry.dispose();
  }
}

function mark(p: THREE.Vector3, color: number, shape: 'box' | 'sphere', pick: PathPick): THREE.Mesh {
  const geo = shape === 'box' ? new THREE.BoxGeometry(1, 1, 1) : new THREE.SphereGeometry(0.5, 10, 8);
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, depthTest: false }));
  m.position.copy(p);
  if (shape === 'box') m.rotation.set(Math.PI / 4, Math.PI / 4, 0);
  m.renderOrder = 11;
  m.userData.pick = pick;
  return m;
}
