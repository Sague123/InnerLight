/**
 * Сетка координат для свободных видов: бесконечная плоскость, линии каждую единицу и каждые 10,
 * ось X — красная, Z — синяя (на виде спереди — Y зелёная), к горизонту тает. В кадр и экспорт не попадает.
 */
import * as THREE from 'three';

export type GridPlane = 'xz' | 'xy' | 'yz';

const VERT = /* glsl */ `
  uniform int plane;
  varying vec3 wpos;
  void main() {
    vec3 p = position * 1000.0;
    vec3 w = plane == 0 ? vec3(p.x, 0.0, p.y) : plane == 1 ? vec3(p.x, p.y, 0.0) : vec3(0.0, p.y, p.x);
    wpos = w;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform int plane;
  uniform vec3 eye;
  uniform float fade;
  varying vec3 wpos;
  float lines(vec2 c, float step) {
    vec2 g = abs(fract(c / step - 0.5) - 0.5) / fwidth(c / step);
    return 1.0 - min(min(g.x, g.y), 1.0);
  }
  void main() {
    vec2 c = plane == 0 ? wpos.xz : plane == 1 ? wpos.xy : wpos.zy;
    float minor = lines(c, 1.0) * 0.18, major = lines(c, 10.0) * 0.45;
    float a = max(minor, major);
    vec3 col = vec3(0.55, 0.58, 0.64);
    // оси: первая координата плоскости = 0 → вторая ось, и наоборот
    vec2 ax = abs(c) / fwidth(c);
    float onA = 1.0 - min(ax.y, 1.0), onB = 1.0 - min(ax.x, 1.0);
    vec3 colA = plane == 2 ? vec3(0.30, 0.55, 1.0) : vec3(1.0, 0.36, 0.36);
    vec3 colB = plane == 0 ? vec3(0.30, 0.55, 1.0) : vec3(0.42, 0.84, 0.42);
    if (onA > 0.01) { col = colA; a = max(a, onA); }
    if (onB > 0.01) { col = colB; a = max(a, onB); }
    float d = length(wpos - eye);
    a *= clamp(1.0 - d / fade, 0.0, 1.0);
    if (a < 0.01) discard;
    gl_FragColor = vec4(col, a * 0.75);
  }
`;

export class Grid {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  constructor() {
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { plane: { value: 0 }, eye: { value: new THREE.Vector3() }, fade: { value: 60 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide, extensions: { derivatives: true } as never,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.mesh.name = 'grid';
  }
  /** Плоскость и точка взгляда (от неё тает), далёкость таяния. */
  update(plane: GridPlane, eye: THREE.Vector3, fade: number) {
    const u = this.mesh.material.uniforms;
    u.plane!.value = plane === 'xz' ? 0 : plane === 'xy' ? 1 : 2;
    (u.eye!.value as THREE.Vector3).copy(eye);
    u.fade!.value = fade;
  }
  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}
