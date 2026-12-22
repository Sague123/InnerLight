import * as THREE from 'three';
import type { LayerFrame } from '../../../core/evaluate.js';
import { buildShape, shapeStyle, type PaintStyle } from '../../../core/shape.js';
import { ACES_INVERSE_GLSL } from './aces.js';

/**
 * Отрисовка «Плашки» и «Фигуры». Геометрия — из src/core/shape.ts; здесь только сетка three.js и шейдер.
 * Шейдер знает расстояние до контура (varying d), поэтому заливка, обводка и сглаживание края считаются на пиксель —
 * резко при любом масштабе и без лишнего MSAA. Цвет выходит точно тот, что задан: материал отдаёт обратный ACES, как у медиа.
 */
const VERT = /* glsl */ `
attribute vec2 dir;
attribute float side;
uniform float uFrom;   // внутренний край обводки (0 — нет)
uniform float uTo;     // внешний край обводки
uniform float uInset;  // насколько можно сдвинуть контур внутрь
uniform float uPx;     // мир на пиксель экрана при w = 1
uniform float uUnit;   // мир на единицу фигуры
varying float vD;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float w = (projectionMatrix * mv).w;
  float pad = 1.5 * uPx * max(w, 1e-4) / max(uUnit, 1e-9);
  float d = side < 0.5 ? max(-uInset, min(uFrom, 0.0) - pad) : max(uTo, 0.0) + pad;
  vD = d;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy + dir * d, 0.0, 1.0);
}`;
const FRAG = /* glsl */ `
uniform float uFrom;
uniform float uTo;
uniform vec4 uFill;    // линейный цвет, непрозрачность
uniform vec4 uStroke;
uniform float uOpacity;
varying float vD;
${ACES_INVERSE_GLSL}
void main() {
  float px = max(fwidth(vD), 1e-6);
  float fill = clamp(0.5 - vD / px, 0.0, 1.0);
  float stroke = uTo > uFrom ? clamp(0.5 + (vD - uFrom) / px, 0.0, 1.0) * clamp(0.5 - (vD - uTo) / px, 0.0, 1.0) : 0.0;
  // обводка тоньше пикселя — бледнее, а не рваная
  stroke *= uTo > uFrom ? min(1.0, (uTo - uFrom) / px) : 0.0;
  float s = stroke * uStroke.a;
  // под полупрозрачной обводкой видна заливка; на общем крае покрытия не складываются
  float f = uFill.a * (max(0.0, fill - stroke) + min(fill, stroke) * (1.0 - uStroke.a));
  float a = s + f, A = a * uOpacity;
  if (A < 0.002) discard;
  // Белый после ACES — это около 15 единиц до неё: если умножить на прозрачность уже обращённый цвет, половина белого
  // останется почти белой, а края — зубчатыми. Поэтому прозрачность входит в цвет экрана (степень 2,2 — sRGB), а потом обращается.
  gl_FragColor = vec4(ilAcesInverse((uStroke.rgb * s + uFill.rgb * f) / a * pow(A, 2.2)), A);
}`;

type ShapeMeshObject = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

const paint = (v: THREE.Vector4, p: PaintStyle | null) => {
  if (!p || !/^#[0-9a-fA-F]{6}$/.test(p.color)) { v.set(0, 0, 0, 0); return; }
  const c = new THREE.Color(p.color);
  v.set(c.r, c.g, c.b, p.opacity);
};

/**
 * Обновить сетку фигуры в группе слоя. zoom — пикселей экрана на единицу фигуры (для гладкости кривых); null — фигура пуста.
 * Сетка пересобирается, только когда меняется контур; цвет, прозрачность и обводка — uniform'ы.
 */
export function syncShape(group: THREE.Group, l: LayerFrame, opacity: number, zoom: number): ShapeMeshObject | null {
  const style = shapeStyle(l.type, l.params);
  // допуск по степеням двойки: плавный наезд не пересобирает сетку каждый кадр
  const tol = 0.1 / 2 ** Math.max(-3, Math.min(8, Math.ceil(Math.log2(Math.max(1e-3, zoom)))));
  const st = style.stroke;
  const key = JSON.stringify([style.kind, style.w, style.h, style.radius, style.sides, style.inner, tol, st?.join, st?.width, st?.align, st?.cap]);
  let mesh = group.userData.mesh as ShapeMeshObject | undefined;
  if (!mesh) {
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, side: THREE.DoubleSide, depthWrite: false, premultipliedAlpha: true,
      uniforms: { uFrom: { value: 0 }, uTo: { value: 0 }, uInset: { value: 0 }, uPx: { value: 0.001 }, uUnit: { value: 1 }, uFill: { value: new THREE.Vector4() }, uStroke: { value: new THREE.Vector4() }, uOpacity: { value: 1 } },
    });
    mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat) as ShapeMeshObject;
    mesh.frustumCulled = false; // обводка выходит за рамку контура уже в шейдере
    mesh.userData.layer = l.id;
    group.add(mesh);
    group.userData.mesh = mesh;
  }
  const u = mesh.material.uniforms;
  if (mesh.userData.shape !== key) {
    mesh.userData.shape = key;
    const d = buildShape(style, tol);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.mesh.position, 3));
    g.setAttribute('dir', new THREE.BufferAttribute(d.mesh.dir, 2));
    g.setAttribute('side', new THREE.BufferAttribute(d.mesh.side, 1));
    g.setIndex(new THREE.BufferAttribute(d.mesh.index, 1));
    mesh.geometry.dispose();
    mesh.geometry = g;
    u.uFrom!.value = d.from; u.uTo!.value = d.to; u.uInset!.value = d.mesh.inset;
  }
  if (!mesh.geometry.index?.count) return null;
  // у линии цвет пера заливает готовый контур линии (см. buildShape)
  const line = style.kind === 'line';
  paint(u.uFill!.value as THREE.Vector4, line ? st : style.fill);
  paint(u.uStroke!.value as THREE.Vector4, line ? null : st);
  u.uOpacity!.value = opacity;
  return opacity > 0 ? mesh : null;
}

/** Сколько мира в одном пикселе экрана при w = 1 — чтобы край сглаживался ровно на пиксель. */
export function worldPerPixel(cam: THREE.Camera, height: number): number {
  if (cam instanceof THREE.OrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / height;
  return (2 * Math.tan((((cam as THREE.PerspectiveCamera).fov ?? 35) * Math.PI) / 360)) / height;
}
