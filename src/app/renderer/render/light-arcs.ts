import * as THREE from 'three';
import { arcBounds, GLOW_REACH, MAX_ARCS, STRAIGHT, type LightArcs } from '../../../core/light-arcs.js';

/**
 * Отрисовка «Световых дуг»: один прямоугольник по границам дуг, всё остальное — расстоянием до дуги в шейдере.
 * Свет складывается с тем, что под ним. Цвет — линейный HDR: яркое ядро выбеливается тональной кривой, как настоящий неон,
 * а ореол сохраняет оттенок. Свечение своё — эффекты слоя и пост для него не нужны.
 */
const VERT = /* glsl */ `
varying vec2 vP; // пиксели композиции от центра слоя
void main() {
  vP = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position.xy, 0.0, 1.0);
}`;
const FRAG = /* glsl */ `
uniform float uLen, uBend, uHalf, uGlow, uGlowStr, uEnergy, uBase, uTail, uSoft, uSpacing, uOpacity;
uniform int uCount;
uniform bool uClosed, uByCopy;
uniform vec3 uColA, uColB;
uniform float uHead[${MAX_ARCS}];
varying vec2 vP;
void main() {
  float px = max(fwidth(vP.x) + fwidth(vP.y), 1e-4) * 0.7; // пикселей композиции на пиксель экрана
  float th = abs(uBend), s = uBend < 0.0 ? -1.0 : 1.0;
  float R = uLen / max(th, ${STRAIGHT}), sag = R * (1.0 - cos(th * 0.5));
  vec3 sum = vec3(0.0);
  float weight = 0.0;
  for (int i = 0; i < ${MAX_ARCS}; i++) {
    if (i >= uCount) break;
    vec2 q = vec2(vP.x, vP.y - (float(i) - float(uCount - 1) * 0.5) * uSpacing);
    float u, d;
    if (th < ${STRAIGHT}) {
      u = clamp(q.x / uLen + 0.5, 0.0, 1.0);
      d = length(q - vec2((u - 0.5) * uLen, 0.0));
    } else {
      vec2 c = vec2(q.x, s * q.y + R - sag * 0.5);
      float phi = clamp(atan(c.x, c.y), -th * 0.5, th * 0.5);
      d = length(c - R * vec2(sin(phi), cos(phi)));
      u = phi / th + 0.5;
    }
    float past = d - uHalf; // наружу от края полосы
    if (past > uGlow * ${GLOW_REACH}.0 + px) continue;
    float behind = uClosed ? fract(uHead[i] - u) : uHead[i] - u; // насколько точка позади головы импульса
    float env = 0.0;
    if (uTail > 0.0) {
      if (behind >= 0.0 && behind <= uTail) env = pow(1.0 - behind / uTail, 1.6);
      // мягкий передний край головы
      if (uClosed) env = max(env, smoothstep(1.0 - uSoft, 1.0, behind));
      else if (behind < 0.0) env = max(env, smoothstep(-uSoft, 0.0, behind));
    }
    float level = mix(uBase, 1.0, env);
    float taper = uClosed ? 1.0 : smoothstep(0.0, 0.12, u) * smoothstep(0.0, 0.12, 1.0 - u);
    float core = clamp(0.5 - past / px, 0.0, 1.0) * min(1.0, 2.0 * uHalf / px);
    float halo = uGlow > 0.0 ? exp(-max(past, 0.0) / uGlow) * (1.0 - smoothstep(uGlow * 3.0, uGlow * ${GLOW_REACH}.0, past)) * uGlowStr : 0.0;
    float e = (core + halo * (1.0 - core)) * level * taper;
    float t = uByCopy ? float(i) / max(float(uCount - 1), 1.0) : u;
    sum += mix(uColA, uColB, t) * e;
    weight += e;
  }
  if (weight < 0.002 || uOpacity <= 0.0) discard;
  float a = min(weight, 1.0);
  gl_FragColor = vec4(sum * uEnergy / a, a * uOpacity);
}`;

type ArcsMesh = THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

/** Обновить прямоугольник и uniform'ы в группе слоя; null — рисовать нечего. */
export function syncLightArcs(group: THREE.Group, a: LightArcs, opacity: number): ArcsMesh | null {
  let mesh = group.userData.mesh as ArcsMesh | undefined;
  if (!mesh) {
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {
        uLen: { value: 1 }, uBend: { value: 0 }, uHalf: { value: 0 }, uGlow: { value: 0 }, uGlowStr: { value: 0 }, uEnergy: { value: 0 }, uBase: { value: 0 }, uTail: { value: 0 }, uSoft: { value: 0.03 },
        uSpacing: { value: 0 }, uOpacity: { value: 1 }, uCount: { value: 1 }, uClosed: { value: false }, uByCopy: { value: false },
        uColA: { value: new THREE.Color() }, uColB: { value: new THREE.Color() }, uHead: { value: new Array<number>(MAX_ARCS).fill(0) },
      },
    });
    // мышью во вьюпорте не выбирается (userData.layer не задан): прямоугольник дуг большой и перехватывал бы клики по фону
    mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat) as ArcsMesh;
    mesh.frustumCulled = false;
    group.add(mesh);
    group.userData.mesh = mesh;
  }
  const b = arcBounds(a);
  const pos = mesh.geometry.attributes.position as THREE.BufferAttribute;
  // порядок вершин PlaneGeometry(1, 1): верх-лево, верх-право, низ-лево, низ-право
  pos.setXY(0, b.x0, b.y1); pos.setXY(1, b.x1, b.y1); pos.setXY(2, b.x0, b.y0); pos.setXY(3, b.x1, b.y0);
  pos.needsUpdate = true;
  mesh.geometry.boundingBox = null;
  mesh.geometry.boundingSphere = null;
  const u = mesh.material.uniforms;
  u.uLen!.value = a.length; u.uBend!.value = a.bend; u.uHalf!.value = a.width / 2; u.uGlow!.value = a.glow; u.uGlowStr!.value = a.glowStrength;
  u.uEnergy!.value = a.intensity; u.uBase!.value = a.base; u.uTail!.value = a.tail; u.uSoft!.value = a.soft; u.uSpacing!.value = a.spacing; u.uCount!.value = a.count;
  u.uClosed!.value = a.closed; u.uByCopy!.value = a.gradient === 'copies'; u.uOpacity!.value = opacity;
  (u.uColA!.value as THREE.Color).set(a.color);
  (u.uColB!.value as THREE.Color).set(a.color2);
  a.heads.forEach((h, i) => { (u.uHead!.value as number[])[i] = h; });
  return opacity > 0 && a.intensity > 0 ? mesh : null;
}
