import { GLOW_HEAD, GLOW_COMMON, GLOW_PASSES, NEAREST_SAMPLERS } from '../../../core/glow/glsl.js';
import { planFor as planGlow } from '../../../core/glow/plan.js';
import type { EffectType as GlowType, ParamValues as GlowParams } from '../../../core/glow/params.js';
import { KEYING_COMMON, KEYING_HEAD, KEYING_PASSES } from '../../../core/keying/glsl.js';
import { planKeyer } from '../../../core/keying/plan.js';
import { lastReads } from '../../../core/keying/liveness.js';
import type { KeyerType, ParamValues } from '../../../core/keying/params.js';
import { FX_HEAD as MOTION_HEAD, FX_PASSES as MOTION_PASSES, NEAREST_SAMPLERS as MOTION_NEAREST } from '../../../core/motion/glsl.js';
import { isIdentityPlan, planFor as planMotion } from '../../../core/motion/plan.js';
import type { EffectType as MotionType, ParamValues as MotionParams } from '../../../core/motion/params.js';
import { FX_HEAD as DIST_HEAD, FX_PASSES as DIST_PASSES, NEAREST_SAMPLERS as DIST_NEAREST } from '../../../core/distortion/glsl.js';
import { DISTORTION_TYPES, SECOND_INPUT_TYPES, type EffectType as DistortionType } from '../../../core/distortion/params.js';
import { effectTime, planEffect as planDistortion, type Quality as DistortionQuality } from '../../../core/distortion/plan.js';
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import type { InstanceFrame } from '../../../core/evaluate.js';

/**
 * Цепочка 2D-эффектов над картинкой с альфой (premultiplied): эффекты слоя и эффекты поста,
 * которых нет в финальном шейдере. Каждый эффект — один или несколько проходов шейдера.
 * Эхо сюда не входит: ему нужны кадры из прошлого — их рисует FrameRenderer, а цепочка их складывает (composeEcho).
 */

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);
const vec2 = (x: unknown, d: [number, number]) => (Array.isArray(x) && x.length === 2 ? (x as [number, number]) : d);

const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const HEAD = /* glsl */ `
uniform sampler2D tex; uniform vec2 res; uniform float time;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

const SHADERS = {
  copy: `void main() { gl_FragColor = texture2D(tex, vUv); }`,
  /** Пипетка: цвет слоя в точке center (UV кадра) КАК НА ЭКРАНЕ — straight sRGB после тональной кривой ACES (то же, что рисует вьюпорт; HDR не режется до кривой, как и у `display`). Пишется в 8-битную цель 1×1; кейер переводит его обратно (`keyOnScreen`). */
  pick: `uniform vec2 center;
const mat3 AIN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
const mat3 AOUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
vec3 acesDisplay(vec3 v) {
  v = AIN * (v / 0.6);   // без обрезки до матрицы: у насыщенных цветов компоненты цепочки бывают отрицательными, и настоящий выход (OutputPass) их сохраняет
  vec3 a = v * (v + 0.0245786) - 0.000090537, b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(AOUT * (a / b), 0.0, 1.0);
}
void main() {
  vec4 c = texture2D(tex, center);
  vec3 rgb = c.a > 1e-5 ? acesDisplay(c.rgb / c.a) : vec3(0.0);
  rgb = mix(pow(rgb, vec3(1.0 / 2.4)) * 1.055 - 0.055, rgb * 12.92, step(rgb, vec3(0.0031308)));
  gl_FragColor = vec4(rgb, c.a);
}`,
  /** Линейный свет сцены → цвет на экране (ACES как в OutputPass + sRGB), premultiplied: карта смещения читается как картинка, а не как физическая яркость. */
  display: `
const mat3 AIN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
const mat3 AOUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
vec3 acesDisplay(vec3 v) {
  v = AIN * (max(v, vec3(0.0)) / 0.6);
  vec3 a = v * (v + 0.0245786) - 0.000090537, b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(AOUT * (a / b), 0.0, 1.0);
}
void main() {
  vec4 c = texture2D(tex, vUv);
  vec3 rgb = c.a > 1e-5 ? c.rgb / c.a : vec3(0.0);
  rgb = acesDisplay(rgb);
  rgb = mix(pow(rgb, vec3(1.0 / 2.4)) * 1.055 - 0.055, rgb * 12.92, step(rgb, vec3(0.0031308)));
  gl_FragColor = vec4(rgb * c.a, c.a);
}`,
  /**
   * Сведение видеодорожек: на основу tex (непрозрачная) ложится кадр дорожки top (premultiplied) с непрозрачностью w.
   * mode: 0 обычный, 1 сложение, 2 экран, 3 умножение, 4 перекрытие. Свечение без альфы (a≈0, rgb>0) в обычном,
   * сложении и экране добавляет свет — как в After Effects.
   */
  blendTrack: `uniform sampler2D top; uniform float w, mode;
vec3 ov(vec3 b, vec3 s) { return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b)); }
void main() {
  vec4 b = texture2D(tex, vUv), l = texture2D(top, vUv) * w;
  float a = clamp(l.a, 0.0, 1.0);
  vec3 lu = a > 1e-4 ? clamp(l.rgb / a, 0.0, 1.0) : vec3(0.0);
  vec3 r;
  if (mode < 0.5) r = l.rgb + b.rgb * (1.0 - a);
  else if (mode < 1.5) r = b.rgb + l.rgb;
  else if (mode < 2.5) r = b.rgb + l.rgb - b.rgb * clamp(l.rgb, 0.0, 1.0);
  else if (mode < 3.5) r = mix(b.rgb, b.rgb * lu, a);
  else r = mix(b.rgb, ov(clamp(b.rgb, 0.0, 1.0), lu), a);
  gl_FragColor = vec4(r, 1.0);
}`,
  /** Смешать результат эффекта с входом (сила корректирующего слоя). */
  mix: `uniform sampler2D base; uniform float w; void main() { gl_FragColor = mix(texture2D(base, vUv), texture2D(tex, vUv), w); }`,
  /** Гаусс по направлению; радиус может спадать к центру (tilt-shift). */
  blur: `uniform vec2 dir; uniform float radius, falloff; uniform vec2 center;
    void main() {
      float r = radius;
      if (falloff > 0.0) { float d = length((vUv - center) * vec2(res.x / res.y, 1.0)); r *= mix(1.0, smoothstep(0.05, 0.6, d), falloff); }
      vec4 c = vec4(0.0); float ws = 0.0;
      for (int i = -8; i <= 8; i++) { float f = float(i) / 8.0; float w = exp(-f * f * 2.0); c += texture2D(tex, vUv + dir * f * r / res) * w; ws += w; }
      gl_FragColor = c / ws;
    }`,
  zoomBlur: `uniform float amount; uniform vec2 center;
    void main() { vec4 c = vec4(0.0); for (int i = 0; i < 16; i++) c += texture2D(tex, mix(vUv, center, float(i) / 15.0 * amount * 0.25)); gl_FragColor = c / 16.0; }`,
  chromatic: `uniform float amount, mode; uniform vec2 center;
    void main() {
      vec2 d = mode < 0.5 ? (vUv - center) * amount * 0.03 : mode < 1.5 ? vec2(amount * 0.01, 0.0) : vec2(0.0, amount * 0.01);
      vec4 r = texture2D(tex, vUv + d), g = texture2D(tex, vUv), b = texture2D(tex, vUv - d);
      gl_FragColor = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));
    }`,
  /** Яркие места — для свечения и bloom. */
  bright: `uniform float threshold; uniform vec3 tint;
    void main() { vec4 c = texture2D(tex, vUv); float k = smoothstep(threshold, threshold + 0.25, luma(c.rgb)); gl_FragColor = vec4(c.rgb * k * tint, luma(c.rgb * k)); }`,
  /** Наложить свечение: 0 — сложение, 1 — экран, 2 — светлее. */
  glowMix: `uniform sampler2D glow; uniform float intensity, mode;
    void main() {
      vec4 s = texture2D(tex, vUv); vec3 g = texture2D(glow, vUv).rgb * intensity;
      vec3 c = mode < 0.5 ? s.rgb + g : mode < 1.5 ? s.rgb + g - s.rgb * clamp(g, 0.0, 1.0) : max(s.rgb, g);
      gl_FragColor = vec4(c, s.a);
    }`,
  /** Жидкость: размытая альфа (или яркость для поста) режется порогом — капли сливаются. */
  gooCut: `uniform float threshold, useLuma;
    void main() {
      vec4 c = texture2D(tex, vUv);
      float a = useLuma > 0.5 ? luma(c.rgb) : c.a;
      float k = smoothstep(threshold - 0.06, threshold + 0.06, a);
      gl_FragColor = useLuma > 0.5 ? vec4(c.rgb * k, 1.0) : vec4(c.rgb / max(c.a, 1e-4) * k, k);
    }`,
  displace: `uniform float amount, scale, speed, noise, direction;
    float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; } return v; }
    float field(vec2 p) {
      if (noise < 0.5) return vnoise(p);
      if (noise < 1.5) return abs(fbm(p) * 2.0 - 1.0);
      if (noise < 2.5) return 1.0 - abs(fbm(p) * 2.0 - 1.0);
      return sin(p.y * 3.0 + sin(p.x * 1.3) * 1.5) * 0.5 + 0.5;
    }
    void main() {
      vec2 q = vUv * 6.0 * scale + time * speed;
      vec2 o = (vec2(field(q), field(q + 17.3)) - 0.5) * amount * 0.1;
      if (direction > 0.5 && direction < 1.5) o.y = 0.0;
      if (direction > 1.5) o.x = 0.0;
      gl_FragColor = texture2D(tex, vUv + o);
    }`,
  /** Цвет: вспышка, цветокор (с lift/gamma/gain), зерно, виньетка, кашетирование. Нейтральные значения ничего не меняют. */
  color: `uniform float exposure, contrast, saturation, temp, tintv, lift, gamma, gain;
    uniform float flash; uniform vec3 flashColor;
    uniform float grain, grainSize, grainAnim;
    uniform float vignette, vigSoft; uniform vec3 vigColor;
    uniform float letterbox, lbOffset; uniform vec3 lbColor;
    void main() {
      vec4 c = texture2D(tex, vUv);
      float a = c.a;
      vec3 col = c.rgb / max(a, 1e-4);
      col *= exp2(exposure);
      col *= vec3(1.0 + temp * 0.1 - tintv * 0.02, 1.0 + tintv * 0.05, 1.0 - temp * 0.1 - tintv * 0.02);
      float l = luma(col);
      col = mix(vec3(l), col, saturation);
      col = (col - 0.18) * contrast + 0.18;
      col = max(col, 0.0);
      col = gain * (col + lift * (1.0 - min(col, 1.0)));
      col = pow(max(col, 0.0), vec3(1.0 / gamma));
      col = mix(col, flashColor * 2.0, flash);
      if (grain > 0.0) {
        float n = hash(floor(vUv * res / max(0.5, grainSize)) + (grainAnim > 0.5 ? fract(time * 24.0) * 97.0 : 0.0)) - 0.5;
        col += n * grain * 0.35 * (0.3 + sqrt(max(l, 0.0)));
      }
      if (vignette > 0.0) {
        float d = length((vUv - 0.5) * vec2(res.x / res.y, 1.0));
        col = mix(col, vigColor, vignette * smoothstep(0.85 - vigSoft * 0.6, 0.85 + vigSoft * 0.2, d));
      }
      vec4 o = vec4(max(col, 0.0) * a, a);
      if (letterbox > 0.0) {
        float bar = max(0.0, (1.0 - (res.x / res.y) / letterbox) * 0.5);
        float y = vUv.y - lbOffset * bar;
        if (y < bar || y > 1.0 - bar) o = vec4(lbColor, 1.0);
      }
      gl_FragColor = o;
    }`,
  glitch: `uniform float strength, blockSize, frequency, rgbShift, seed;
    void main() {
      float st = floor(time * frequency) + seed * 13.7;
      vec2 cell = floor(vec2(vUv.x * res.x / res.y, vUv.y) / blockSize);
      vec2 uv = vUv;
      if (hash(cell + st * 1.31) < strength * 0.5) uv += (vec2(hash(cell.yx + st), hash(cell + st * 2.7)) - 0.5) * vec2(0.3, 0.05) * strength;
      float row = floor(vUv.y / (blockSize * 0.35));
      if (hash(vec2(row, st)) < strength * 0.3) uv.x += (hash(vec2(st, row)) - 0.5) * 0.12 * strength;
      float s = rgbShift * 0.02 * (0.5 + hash(vec2(st, 3.1)));
      vec4 r = texture2D(tex, uv + vec2(s, 0.0)), g = texture2D(tex, uv), b = texture2D(tex, uv - vec2(s, 0.0));
      gl_FragColor = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));
    }`,
  mirror: `uniform float segments, angle; uniform vec2 center;
    void main() {
      float asp = res.x / res.y;
      vec2 p = (vUv - center) * vec2(asp, 1.0);
      float seg = 6.2831853 / segments;
      float a = atan(p.y, p.x) - angle;
      a = mod(a, seg); a = min(a, seg - a); a += angle;
      vec2 uv = vec2(cos(a), sin(a)) * length(p) / vec2(asp, 1.0) + center;
      gl_FragColor = texture2D(tex, clamp(uv, 0.0, 1.0));
    }`,
  pixelate: `uniform float px; void main() { vec2 cell = vec2(px) / res; gl_FragColor = texture2D(tex, (floor(vUv / cell) + 0.5) * cell); }`,
  /** Эхо: накопить копию с весом. 0 — сложение, 1 — экран, 2 — под текущим, 3 — максимум. */
  echo: `uniform sampler2D acc; uniform float w, mode;
    void main() {
      vec4 a = texture2D(acc, vUv), p = texture2D(tex, vUv) * w;
      gl_FragColor = mode < 0.5 ? a + p : mode < 1.5 ? a + p - a * clamp(p, 0.0, 1.0) : mode < 2.5 ? a + p * (1.0 - a.a) : max(a, p);
    }`,
  /** Положить слой (premultiplied) поверх кадра. */
  over: `uniform sampler2D top; void main() { vec4 b = texture2D(tex, vUv), t = texture2D(top, vUv); gl_FragColor = t + b * (1.0 - clamp(t.a, 0.0, 1.0)); }`,
} as const;

type ShaderName = keyof typeof SHADERS;

/** Эффекты, которые цепочка умеет (эхо — вместе с FrameRenderer). */
export const CHAIN_FX = new Set(['glow', 'bloom', 'blur', 'zoomBlur', 'chromatic', 'goo', 'displace', 'flash', 'grade', 'grain', 'vignette', 'letterbox', 'glitch', 'mirror', 'pixelate', 'echo', 'chromaKey', 'colorKey', 'lumaKey', 'despill', 'matteRefine', 'differenceMatte', 'trackMatte', 'deepGlow', 'lightStreaks', 'lightSweep', 'flashPro', 'shake', 'zoomPunch', 'directionalBlur', 'radialBlur', 'vectorMotionBlur', 'motionBlur', ...DISTORTION_TYPES, ...SECOND_INPUT_TYPES]);
/** Эффекты поста, которых нет в финальном шейдере — их пост прогоняет через цепочку. */
export const POST_CHAIN_ONLY = new Set(['goo', 'glitch', 'mirror', 'pixelate', 'echo', 'shake', 'zoomPunch', 'directionalBlur', 'radialBlur', 'vectorMotionBlur', ...DISTORTION_TYPES, ...SECOND_INPUT_TYPES]);

export interface ChainItem { fx: InstanceFrame; w: number }

const NEUTRAL_COLOR = {
  exposure: 0, contrast: 1, saturation: 1, temp: 0, tintv: 0, lift: 0, gamma: 1, gain: 1,
  flash: 0, grain: 0, grainSize: 1, grainAnim: 1, vignette: 0, vigSoft: 0.5, letterbox: 0, lbOffset: 0,
};

export class FxChain {
  #quad = new FullScreenQuad();
  #keyMats = new Map<string, THREE.ShaderMaterial>();
  #mats = new Map<ShaderName, THREE.ShaderMaterial>();
  #pool = new Map<string, THREE.WebGLRenderTarget[]>();
  #used: THREE.WebGLRenderTarget[] = [];

  /** Параметры проекта для эффектов движения: частота кадров (окно затвора) и сид композиции (случайность только из comp.seed). */
  /** Второй вход эффектов (слой-карта): рендерер отдаёт готовую текстуру слоя этой сцены; null — источника нет (эффект тождествен). */
  secondInputs: { get(ref: string, w: number, h: number, space: 'display' | 'linear'): { tex: THREE.Texture; w: number; h: number } | null } | null = null;
  context: { fps: number; seed: number; /** Время сцены шота (часы `scene`). */ sceneT: number; /** preview — живой просмотр и пререндер, final — экспорт и точный кадр. */ quality: DistortionQuality } = { fps: 30, seed: 0, sceneT: 0, quality: 'preview' };

  constructor(readonly renderer: THREE.WebGLRenderer) {}

  #mat(name: ShaderName): THREE.ShaderMaterial {
    let m = this.#mats.get(name);
    if (!m) {
      m = new THREE.ShaderMaterial({
        vertexShader: VERT, fragmentShader: HEAD + SHADERS[name], depthTest: false, depthWrite: false, transparent: false, blending: THREE.NoBlending,
        uniforms: {
          tex: { value: null }, res: { value: new THREE.Vector2(1, 1) }, time: { value: 0 },
          base: { value: null }, glow: { value: null }, acc: { value: null }, top: { value: null },
          w: { value: 1 }, mode: { value: 0 }, dir: { value: new THREE.Vector2() }, radius: { value: 0 }, falloff: { value: 0 }, center: { value: new THREE.Vector2(0.5, 0.5) },
          amount: { value: 0 }, threshold: { value: 0.5 }, tint: { value: new THREE.Color(1, 1, 1) }, intensity: { value: 1 }, useLuma: { value: 0 },
          scale: { value: 1 }, speed: { value: 0 }, noise: { value: 0 }, direction: { value: 0 },
          ...Object.fromEntries(Object.entries(NEUTRAL_COLOR).map(([k, v]) => [k, { value: v }])),
          flashColor: { value: new THREE.Color(1, 1, 1) }, vigColor: { value: new THREE.Color(0, 0, 0) }, lbColor: { value: new THREE.Color(0, 0, 0) },
          strength: { value: 0 }, blockSize: { value: 0.08 }, frequency: { value: 8 }, rgbShift: { value: 0 }, seed: { value: 0 },
          segments: { value: 2 }, angle: { value: 0 }, px: { value: 8 },
        },
      });
      this.#mats.set(name, m);
    }
    return m;
  }

  /** Временная цель нужного размера (возвращается в пул после run). */
  rt(w: number, h: number): THREE.WebGLRenderTarget {
    const key = `${w}x${h}`;
    const free = this.#pool.get(key) ?? [];
    this.#pool.set(key, free);
    const t = free.pop() ?? new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false });
    if (t.texture.minFilter !== THREE.LinearFilter || t.texture.magFilter !== THREE.LinearFilter) { t.texture.minFilter = THREE.LinearFilter; t.texture.magFilter = THREE.LinearFilter; t.texture.needsUpdate = true; }
    this.#used.push(t);
    return t;
  }

  /** Сколько целей (в пуле и в работе) выделено — для проверки, что память не растёт с числом выборок затвора. */
  get targetCount(): number { let n = this.#used.length; for (const l of this.#pool.values()) n += l.length; return n; }

  /** Вернуть все временные цели в пул (кроме keep). */
  release(keep: THREE.WebGLRenderTarget[] = []) {
    for (const t of this.#used) if (!keep.includes(t)) this.#pool.get(`${t.width}x${t.height}`)!.push(t);
    this.#used = this.#used.filter((t) => keep.includes(t));
  }

  /** Освободить промежуточную цель после последнего чтения, не трогая входы других FX. */
  #retire(target: THREE.WebGLRenderTarget) {
    const i = this.#used.indexOf(target);
    if (i < 0) throw new Error('keying: чужая или повторно освобождённая цель');
    this.#used.splice(i, 1);
    this.#pool.get(`${target.width}x${target.height}`)!.push(target);
  }

  /** Единый исполнитель для многопроходных FX. Каждая цель живёт до последнего чтения. */
  #multipass(input: THREE.Texture, w: number, h: number, steps: readonly { shader: string; inputs: Record<string, string>; output: string; uniforms: Record<string, number | number[]>; size?: [number, number] }[], shaders: Record<string, string>, head: string, nearest: (shader: string, sampler: string) => boolean, family: string, externals: Record<string, THREE.Texture> = {}): THREE.Texture {
    const previous = new Set(this.#used);
    try {
      const last = lastReads(steps);
      // Копия принадлежит этому плану: ни один внешний вход не попадёт в пул раньше времени.
      const source = this.rt(w, h);
      this.pass('copy', input, source);
      const buffers = new Map<string, THREE.WebGLRenderTarget>([['src', source]]);
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        const name = family + ':' + step.shader;
        let mat = this.#keyMats.get(name);
        if (!mat) {
          const shader = shaders[step.shader];
          if (!shader) throw new Error(`FX: неизвестный проход ${name}`);
          mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: head + shader, depthTest: false, depthWrite: false, transparent: false, blending: THREE.NoBlending, toneMapped: false, uniforms: {} });
          this.#keyMats.set(name, mat);
        }
        const [tw, th] = step.size ?? [w, h];
        const target = this.rt(tw, th);
        let added = false;
        const set = (name: string, value: unknown) => {
          if (!mat!.uniforms[name]) { mat!.uniforms[name] = { value }; added = true; }
          else mat!.uniforms[name]!.value = value;
        };
        set('res', new THREE.Vector2(tw, th));
        const changed = new Map<THREE.Texture, [THREE.MinificationTextureFilter, THREE.MagnificationTextureFilter]>();
        for (const [sampler, id] of Object.entries(step.inputs)) {
          // внешний вход (второй вход эффекта: слой-карта) принадлежит вызывающему, в пул не возвращается
          const tex = buffers.get(id)?.texture ?? externals[id];
          if (!tex) throw new Error(`FX: нет входа ${id} для ${name}`);
          if (nearest(step.shader, sampler) && !changed.has(tex)) {
            changed.set(tex, [tex.minFilter, tex.magFilter]);
            tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
          }
          set(sampler, tex);
        }
        for (const [key, value] of Object.entries(step.uniforms)) set(key, value);
        if (added) mat.needsUpdate = true;
        mat.uniformsNeedUpdate = true;
        try {
          this.#quad.material = mat;
          this.renderer.setRenderTarget(target);
          this.#quad.render(this.renderer);
        } finally {
          for (const [tex, [min, mag]] of changed) { tex.minFilter = min; tex.magFilter = mag; tex.needsUpdate = true; }
        }
        buffers.set(step.output, target);
        for (const id of new Set(Object.values(step.inputs))) if (last.get(id) === i) {
          const obsolete = buffers.get(id); if (!obsolete) continue;   // внешний вход вызывающему и остаётся
          buffers.delete(id); this.#retire(obsolete);
        }
      }
      const result = buffers.get('out');
      if (!result) throw new Error('FX: результат отсутствует');
      return result.texture;
    } catch (error) {
      for (const target of this.#used.slice()) if (!previous.has(target)) this.#retire(target);
      throw error;
    }
  }

  #keying(input: THREE.Texture, w: number, h: number, type: KeyerType, params: Record<string, unknown>): THREE.Texture | null {
    // второй вход (эталон Difference Matte, слой-матте Track Matte): нет источника (пусто, удалён, выключен, цикл…) — эффект тождествен, причину показывает инспектор
    // Difference Matte сравнивает в линейном свете, как кадр; Track Matte читает яркость «как на экране» (белое непрозрачно)
    const second = type === 'differenceMatte' || type === 'trackMatte' ? this.secondInputs?.get(String(params.reference ?? ''), w, h, type === 'trackMatte' ? 'display' : 'linear') ?? null : null;
    if ((type === 'differenceMatte' || type === 'trackMatte') && !second) return null;
    const plan = planKeyer(type, params as Partial<ParamValues>, { srcLinear: true, premulIn: true, premulOut: true, scale: h / 1080, keyOnScreen: true });
    return this.#multipass(input, w, h, plan, KEYING_PASSES, KEYING_HEAD + KEYING_COMMON, () => true, 'key', second ? { ref: second.tex } : {});
  }

  #glow(input: THREE.Texture, w: number, h: number, type: GlowType, params: Record<string, unknown>): THREE.Texture {
    // Один final-план для превью и экспорта: draft не меняет вид проекта.
    const plan = planGlow(type, params as Partial<GlowParams>, { width: w, height: h, quality: 'final' });
    return this.#multipass(input, w, h, plan.passes, GLOW_PASSES, GLOW_HEAD + GLOW_COMMON, (shader, sampler) => NEAREST_SAMPLERS[shader]?.includes(sampler) ?? false, 'glow');
  }

  /** Motion FX: Shake, Zoom Punch, Directional / Radial / Vector Motion Blur — один план, общий multipass-исполнитель. Тождественный план пропускается. */
  #motion(input: THREE.Texture, w: number, h: number, type: MotionType, params: Record<string, unknown>, t: number): THREE.Texture | null {
    const p = { ...params } as Record<string, unknown>;
    if (type === 'shake') {
      // непрерывная тряска «двигается сама»: время кадра — фаза шума (как у displace/glitch), `time` сдвигает её; удар читает только свой возраст
      if (p.mode !== 'impact') p.time = num(p.time, 0) + t;
      p.seed = (((Math.round(num(p.seed, 0)) + this.context.seed) % 10000) + 10000) % 10000;
    }
    // Один final-план для превью и экспорта: вид не зависит от режима просмотра.
    const plan = planMotion(type, p as Partial<MotionParams>, { width: w, height: h, quality: 'final', fps: this.context.fps });
    if (isIdentityPlan(plan.passes)) return null;
    return this.#multipass(input, w, h, plan.passes, MOTION_PASSES, MOTION_HEAD, (shader, sampler) => MOTION_NEAREST[shader]?.includes(sampler) ?? false, 'motion');
  }

  /** Один шаг накопления времени: out = tex·w (+ acc). Читает по центрам текселей. */
  #accumulate(tex: THREE.Texture, acc: THREE.Texture | null, out: THREE.WebGLRenderTarget, w: number) {
    const name = 'motion:' + (acc ? 'mAcc' : 'mAccFirst');
    let mat = this.#keyMats.get(name);
    if (!mat) {
      mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: MOTION_HEAD + MOTION_PASSES[acc ? 'mAcc' : 'mAccFirst'], depthTest: false, depthWrite: false, transparent: false, blending: THREE.NoBlending, toneMapped: false, uniforms: { tex: { value: tex }, acc: { value: tex }, uW: { value: 1 }, res: { value: new THREE.Vector2(1, 1) } } });
      this.#keyMats.set(name, mat);
    }
    const u = mat.uniforms;
    u.tex!.value = tex; u.acc!.value = acc ?? tex; u.uW!.value = w; (u.res!.value as THREE.Vector2).set(out.width, out.height);
    const nearest = [tex, ...(acc ? [acc] : [])], saved = nearest.map((x) => [x.minFilter, x.magFilter] as const);
    for (const x of nearest) { x.minFilter = THREE.NearestFilter; x.magFilter = THREE.NearestFilter; x.needsUpdate = true; }
    try {
      this.#quad.material = mat;
      this.renderer.setRenderTarget(out);
      this.#quad.render(this.renderer);
    } finally { nearest.forEach((x, i) => { x.minFilter = saved[i]![0]; x.magFilter = saved[i]![1]; x.needsUpdate = true; }); }
  }

  /**
   * Временное накопление: out = Σ weights[k]·sample(k) (premultiplied, линейный свет, half-float — HDR не клипуется).
   * Последовательно: в памяти только аккумулятор и текущая выборка; всё, что выборка создала в пуле, возвращается сразу после добавления.
   */
  accumulate(w: number, h: number, weights: readonly number[], sample: (k: number) => THREE.Texture): THREE.Texture {
    let acc: THREE.WebGLRenderTarget | null = null;
    for (let k = 0; k < weights.length; k++) {
      const before = new Set(this.#used);
      const tex = sample(k);
      const out = this.rt(w, h);
      this.#accumulate(tex, acc?.texture ?? null, out, weights[k]!);
      for (const t of this.#used.slice()) if (!before.has(t) && t !== out) this.#retire(t);
      if (acc) this.#retire(acc);
      acc = out;
    }
    if (!acc) throw new Error('motionBlur: нет выборок');
    return acc.texture;
  }

  /**
   * Distortion FX: Turbulent Displace, Wave Warp, Ripple, Bulge/Pinch, Twirl — один полноразмерный проход «обратного отображения».
   * Время кадра по «Часам» (scene — время сцены шота, track — родительский таймлайн) всегда прибавляется к параметру `time`:
   * непрерывные эффекты (Heat Haze, Liquid Warp) двигаются сами, без выражений. Сид = сид эффекта + comp.seed.
   * Бюджет: просмотр (`preview`) считает ≤ 4 октавы шума и 1 подвыборку на пиксель; экспорт и точный кадр (`final`) — до 8 октав и сетку 2×2…3×3.
   * Нулевая сила даёт тождественный план — проход пропускается.
   */
  #distortion(input: THREE.Texture, w: number, h: number, type: DistortionType, params: Record<string, unknown>, t: number): THREE.Texture | null {
    const p = { ...params };
    p.time = effectTime(p.time, p.clock, t, this.context.sceneT);
    // второй вход (Displacement Map): картинка слоя-карты в размер кадра; нет карты (пусто, нет слоя, цикл…) — эффект тождествен
    const map = type === 'displacementMap' ? this.secondInputs?.get(String(p.reference ?? ''), w, h, 'display') ?? null : null;
    if (type === 'displacementMap' && !map) return null;
    const plan = planDistortion(type, p as Parameters<typeof planDistortion>[1], { width: w, height: h, quality: this.context.quality, fps: this.context.fps }, { compSeed: this.context.seed, ...(map ? { mapSize: [map.w, map.h] as [number, number] } : {}) });
    if (plan.identity) return null;
    return this.#multipass(input, w, h, plan.passes, DIST_PASSES, DIST_HEAD, (shader, sampler) => DIST_NEAREST[shader]?.includes(sampler) ?? false, 'dist', map ? { map: map.tex } : {});
  }

  /** Один проход: шейдер name над tex → out (null — экран/текущая цель не меняется). */
  pass(name: ShaderName, tex: THREE.Texture, out: THREE.WebGLRenderTarget | null, u: Record<string, unknown> = {}, time = 0) {
    const m = this.#mat(name);
    const size = out ? new THREE.Vector2(out.width, out.height) : this.renderer.getDrawingBufferSize(new THREE.Vector2());
    m.uniforms.tex!.value = tex;
    (m.uniforms.res!.value as THREE.Vector2).copy(size);
    m.uniforms.time!.value = time;
    for (const [k, v] of Object.entries(NEUTRAL_COLOR)) if (m.uniforms[k]) m.uniforms[k]!.value = v;
    for (const [k, v] of Object.entries(u)) {
      const slot = m.uniforms[k];
      if (!slot) continue;
      if (slot.value instanceof THREE.Color) slot.value.set(v as string);
      else if (slot.value instanceof THREE.Vector2) slot.value.set(...(v as [number, number]));
      else slot.value = v;
    }
    this.#quad.material = m;
    this.renderer.setRenderTarget(out);
    this.#quad.render(this.renderer);
  }

  #blur2(tex: THREE.Texture, w: number, h: number, radius: number, falloff = 0, center: [number, number] = [0.5, 0.5]): THREE.WebGLRenderTarget {
    const a = this.rt(w, h), b = this.rt(w, h);
    this.pass('blur', tex, a, { dir: [1, 0], radius, falloff, center });
    this.pass('blur', a.texture, b, { dir: [0, 1], radius, falloff, center });
    return b;
  }

  /**
   * Прогнать эффекты по порядку. input — картинка слоя или кадра (premultiplied), размер w×h.
   * post — работа над целым кадром (жидкость берёт яркость, а не альфу). Возвращает цель с результатом.
   */
  /** Одноразовая проба цвета (пипетка): на входе эффекта effect читается цвет точки (u, v) картинки ДО него. Результат — 0…255 RGBA (straight, sRGB). */
  probe: { effect: string; u: number; v: number; result: [number, number, number, number] | null } | null = null;
  #probeRT: THREE.WebGLRenderTarget | null = null;

  #readPixel(tex: THREE.Texture, u: number, v: number): [number, number, number, number] {
    this.#probeRT ??= new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedByteType, depthBuffer: false });
    this.pass('pick', tex, this.#probeRT, { center: [u, v] });
    const px = new Uint8Array(4);
    this.renderer.readRenderTargetPixels(this.#probeRT, 0, 0, 1, 1, px);
    return [px[0]!, px[1]!, px[2]!, px[3]!];
  }

  run(input: THREE.Texture, w: number, h: number, items: ChainItem[], t: number, post = false, refH = h): THREE.Texture {
    let cur = input;
    for (const { fx, w: weight } of items) {
      if (weight <= 0.001 || fx.type === 'echo') continue;
      if (this.probe && !this.probe.result && fx.id === this.probe.effect) this.probe.result = this.#readPixel(cur, this.probe.u, this.probe.v);
      const out = this.#effect(cur, w, h, fx, t, post, refH);
      if (!out) continue;
      if (weight < 0.999) {
        const m = this.rt(w, h);
        this.pass('mix', out, m, { base: cur, w: weight });
        cur = m.texture;
      } else {
        // Промежуточный результат предыдущего эффекта цепочки больше никому не нужен: цель сразу возвращается в пул,
        // поэтому память цепочки из N эффектов не растёт на цель за эффект (вход run и результат эффекта не трогаем).
        if (cur !== input && cur !== out) { const done = this.#used.find((x) => x.texture === cur); if (done) this.#retire(done); }
        cur = out;
      }
    }
    return cur;
  }

  #effect(tex: THREE.Texture, w: number, h: number, fx: InstanceFrame, t: number, post: boolean, refH: number): THREE.Texture | null {
    /** Размеры эффектов (радиусы, пиксели) считаются от этой высоты; превью берёт её крупнее, чтобы было видно. */
    const sh = refH;
    const p = fx.params;
    const out = () => this.rt(w, h);
    switch (fx.type) {
      case 'chromaKey': case 'colorKey': case 'lumaKey': case 'despill': case 'matteRefine': case 'differenceMatte': case 'trackMatte':
        return this.#keying(tex, w, h, fx.type, p);
      case 'deepGlow': case 'lightStreaks': case 'lightSweep': case 'flashPro':
        return this.#glow(tex, w, h, fx.type, p);
      case 'shake': case 'zoomPunch': case 'directionalBlur': case 'radialBlur': case 'vectorMotionBlur':
        return this.#motion(tex, w, h, fx.type, p, t);
      case 'turbulentDisplace': case 'waveWarp': case 'ripple': case 'bulgePinch': case 'twirl': case 'displacementMap':
        return this.#distortion(tex, w, h, fx.type, p, t);
      case 'blur': {
        const amount = num(p.amount, 0.2);
        if (amount <= 0) return null;
        const radius = amount * 0.02 * sh;
        if (p.directional === true) {
          const a = (num(p.angle, 0) * Math.PI) / 180, o = out();
          this.pass('blur', tex, o, { dir: [Math.cos(a), Math.sin(a)], radius: radius * 2, falloff: num(p.falloff, 0), center: vec2(p.center, [0.5, 0.5]) });
          return o.texture;
        }
        return this.#blur2(tex, w, h, radius, num(p.falloff, 0), vec2(p.center, [0.5, 0.5])).texture;
      }
      case 'glow': case 'bloom': {
        const bloom = fx.type === 'bloom';
        const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);
        const br = this.rt(hw, hh);
        this.pass('bright', tex, br, { threshold: num(p.threshold, bloom ? 0.8 : 0.6), tint: str(bloom ? p.tint : p.color, '#FFFFFF') });
        const r = num(p.radius, bloom ? 0.5 : 0.4) * 0.06 * (sh / 2) + 1;
        const g1 = this.#blur2(br.texture, hw, hh, r);
        const g2 = this.#blur2(g1.texture, hw, hh, r * 2.5);
        const o = out();
        const mode = bloom ? 0 : ['add', 'screen', 'lighten'].indexOf(str(p.blend, 'add'));
        this.pass('glowMix', tex, o, { glow: g2.texture, intensity: num(p.intensity, bloom ? 0.6 : 0.8), mode: Math.max(0, mode) });
        return o.texture;
      }
      case 'zoomBlur': { const o = out(); this.pass('zoomBlur', tex, o, { amount: num(p.amount, 0.2), center: vec2(p.center, [0.5, 0.5]) }); return o.texture; }
      case 'chromatic': {
        const o = out();
        this.pass('chromatic', tex, o, { amount: num(p.amount, 0.1), mode: Math.max(0, ['radial', 'horizontal', 'vertical'].indexOf(str(p.mode, 'radial'))), center: vec2(p.center, [0.5, 0.5]) });
        return o.texture;
      }
      case 'goo': {
        const b = this.#blur2(tex, w, h, num(p.viscosity, 0.4) * 0.015 * sh + 1);
        const o = out();
        this.pass('gooCut', b.texture, o, { threshold: num(p.threshold, 0.5), useLuma: post ? 1 : 0 });
        return o.texture;
      }
      case 'displace': {
        const o = out();
        this.pass('displace', tex, o, {
          amount: num(p.amount, 0.1), scale: num(p.scale, 1), speed: num(p.speed, 0.5),
          noise: Math.max(0, ['smooth', 'turbulent', 'ridged', 'waves'].indexOf(str(p.noise, 'smooth'))),
          direction: Math.max(0, ['both', 'horizontal', 'vertical'].indexOf(str(p.direction, 'both'))),
        }, t);
        return o.texture;
      }
      case 'flash': { const o = out(); this.pass('color', tex, o, { flash: Math.min(1, num(p.amount, 0)), flashColor: str(p.color, '#FFFFFF') }, t); return o.texture; }
      case 'grade': {
        const o = out();
        this.pass('color', tex, o, {
          exposure: num(p.exposure, 0), contrast: num(p.contrast, 1), saturation: num(p.saturation, 1), temp: num(p.temperature, 0), tintv: num(p.tint, 0),
          lift: num(p.lift, 0), gamma: num(p.gamma, 1), gain: num(p.gain, 1),
        }, t);
        return o.texture;
      }
      case 'grain': { const o = out(); this.pass('color', tex, o, { grain: num(p.amount, 0.15), grainSize: num(p.size, 1), grainAnim: p.animated === false ? 0 : 1 }, t); return o.texture; }
      case 'vignette': { const o = out(); this.pass('color', tex, o, { vignette: num(p.amount, 0.3), vigSoft: num(p.softness, 0.5), vigColor: str(p.color, '#000000') }, t); return o.texture; }
      case 'letterbox': { const o = out(); this.pass('color', tex, o, { letterbox: num(p.ratio, 2.39), lbColor: str(p.color, '#000000'), lbOffset: num(p.offset, 0) }, t); return o.texture; }
      case 'glitch': {
        const o = out();
        this.pass('glitch', tex, o, { strength: num(p.strength, 0.5), blockSize: num(p.blockSize, 0.08), frequency: num(p.frequency, 8), rgbShift: num(p.rgbShift, 0.3), seed: num(p.seed, 1) }, t);
        return o.texture;
      }
      case 'mirror': {
        const o = out();
        this.pass('mirror', tex, o, { segments: Math.max(2, Math.round(num(p.segments, 2))), angle: (num(p.angle, 0) * Math.PI) / 180, center: vec2(p.center, [0.5, 0.5]) });
        return o.texture;
      }
      case 'pixelate': { const o = out(); this.pass('pixelate', tex, o, { px: Math.max(1, (num(p.size, 12) * sh) / 1080) }); return o.texture; }
    }
    return null;
  }

  /** Сложить копии эха: current и кадры из прошлого (ближние первыми). */
  composeEcho(current: THREE.Texture, past: THREE.Texture[], w: number, h: number, fx: InstanceFrame): THREE.Texture {
    const decay = num(fx.params.decay, 0.6);
    const mode = Math.max(0, ['add', 'screen', 'over', 'max'].indexOf(str(fx.params.blend, 'add')));
    let acc = current;
    past.forEach((tex, i) => {
      const o = this.rt(w, h);
      this.pass('echo', tex, o, { acc, w: Math.pow(decay, i + 1), mode });
      acc = o.texture;
    });
    return acc;
  }

  /** Положить top (premultiplied) поверх base → out. */
  over(base: THREE.Texture, top: THREE.Texture, out: THREE.WebGLRenderTarget | null) {
    this.pass('over', base, out, { top });
  }

  copy(tex: THREE.Texture, out: THREE.WebGLRenderTarget | null) { this.pass('copy', tex, out); }
  /** Картинка слоя «как на экране» (для второго входа эффектов). */
  toDisplay(tex: THREE.Texture, w: number, h: number): THREE.Texture { const o = this.rt(w, h); this.pass('display', tex, o); return o.texture; }

  dispose() {
    for (const list of this.#pool.values()) for (const t of list) t.dispose();
    for (const t of this.#used) t.dispose();
    this.#probeRT?.dispose();
    for (const m of this.#mats.values()) m.dispose();
    for (const m of this.#keyMats.values()) m.dispose();
    this.#quad.dispose();
  }
}
