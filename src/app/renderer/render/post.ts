import * as THREE from 'three';
import type { InstanceFrame, ShotFrame, TransitionFrame } from '../../../core/evaluate.js';

/**
 * Пост кадра: эффекты поста шота и корректирующих слоёв (с силой = их «Сила») складываются в одно состояние,
 * которое уходит в bloom и финальный шейдер. Переходы на склейке — тоже через финальный шейдер.
 */

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);

export interface PostState {
  bloom: { strength: number; radius: number; threshold: number; tint: string };
  /** Размытие по глубине (эффект «Размытие» с галкой «По глубине») — через DOF. */
  depthBlur: { amount: number; focus: number } | null;
  apply(u: Record<string, { value: unknown }>, enabled: boolean, size: THREE.Vector2): void;
}

/** Эффекты, которые 3D-текст рисует сам (по буквам); при любом другом эффекте слой идёт через цепочку целиком. */
export const TEXT_FX_NATIVE = new Set(['glow', 'blur', 'flash']);

export function collectPost(shot: ShotFrame | undefined, tr: TransitionFrame | null, t: number): PostState {
  const list: { fx: InstanceFrame; w: number }[] = [];
  if (shot) {
    for (const fx of shot.post) list.push({ fx, w: 1 });
    for (const l of shot.layers) if (l.type === 'adjustment') for (const fx of l.stack) list.push({ fx, w: Math.max(0, Math.min(1, num(l.params.opacity, 1))) });
  }
  const s = {
    exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0, lift: 0, gamma: 1, gain: 1,
    vignette: 0, vigSoft: 0.5, vigColor: '#000000', grain: 0, grainSize: 1, grainAnim: 1, letterbox: 0, lbColor: '#000000', lbOffset: 0,
    chromatic: 0, chromaMode: 0, chromaCenter: [0.5, 0.5],
    zoomBlur: 0, zoomCenter: [0.5, 0.5], blur: 0, blurDir: [0, 0], blurFalloff: 0, blurCenter: [0.5, 0.5], flash: 0, flashColor: '#FFFFFF',
    fade: 0, displace: 0, dispScale: 1, dispSpeed: 0.5, dispNoise: 0, dispDir: 0, zoom: 1, offset: [0, 0],
    bloom: { strength: 0, radius: 0.4, threshold: 0.8, tint: '#FFFFFF' },
    depthBlur: null as { amount: number; focus: number } | null,
  };
  for (const { fx, w } of list) {
    const p = fx.params;
    switch (fx.type) {
      case 'grade':
        s.exposure += num(p.exposure, 0) * w;
        s.contrast *= 1 + (num(p.contrast, 1) - 1) * w;
        s.saturation *= 1 + (num(p.saturation, 1) - 1) * w;
        s.temperature += num(p.temperature, 0) * w;
        s.tint += num(p.tint, 0) * w;
        s.lift += num(p.lift, 0) * w;
        s.gamma *= 1 + (num(p.gamma, 1) - 1) * w;
        s.gain *= 1 + (num(p.gain, 1) - 1) * w;
        break;
      case 'bloom':
        s.bloom.strength += num(p.intensity, 0.6) * w;
        s.bloom.radius = num(p.radius, 0.5);
        s.bloom.threshold = num(p.threshold, 0.8);
        s.bloom.tint = str(p.tint, '#FFFFFF');
        break;
      case 'glow': // в посте свечение = bloom с мягким порогом
        s.bloom.strength += num(p.intensity, 0.8) * w;
        s.bloom.radius = Math.max(s.bloom.radius, num(p.radius, 0.4));
        s.bloom.threshold = Math.min(s.bloom.threshold, num(p.threshold, 0.6));
        break;
      case 'vignette': s.vignette = Math.max(s.vignette, num(p.amount, 0.3) * w); s.vigSoft = num(p.softness, 0.5); s.vigColor = str(p.color, '#000000'); break;
      case 'grain': s.grain += num(p.amount, 0.15) * w; s.grainSize = num(p.size, 1); s.grainAnim = p.animated === false ? 0 : 1; break;
      case 'letterbox': s.letterbox = Math.max(s.letterbox, w > 0.5 ? num(p.ratio, 2.39) : 0); s.lbColor = str(p.color, '#000000'); s.lbOffset = num(p.offset, 0); break;
      case 'chromatic':
        s.chromatic += num(p.amount, 0.1) * w;
        s.chromaMode = Math.max(0, ['radial', 'horizontal', 'vertical'].indexOf(str(p.mode, 'radial')));
        s.chromaCenter = (p.center as number[]) ?? [0.5, 0.5];
        break;
      case 'zoomBlur': s.zoomBlur += num(p.amount, 0.2) * w; s.zoomCenter = (p.center as number[]) ?? [0.5, 0.5]; break;
      case 'blur': {
        if (p.byDepth === true) { s.depthBlur = { amount: num(p.amount, 0.2) * w, focus: num(p.focus, 5) }; break; }
        s.blur += num(p.amount, 0.2) * w;
        s.blurFalloff = num(p.falloff, 0);
        s.blurCenter = (p.center as number[]) ?? [0.5, 0.5];
        const a = (num(p.angle, 0) * Math.PI) / 180;
        s.blurDir = p.directional === true ? [Math.cos(a), Math.sin(a)] : [0, 0];
        break;
      }
      case 'flash': s.flash += num(p.amount, 0) * w; s.flashColor = str(p.color, '#FFFFFF'); break;
      case 'displace':
        s.displace += num(p.amount, 0.1) * w; s.dispScale = num(p.scale, 1); s.dispSpeed = num(p.speed, 0.5);
        s.dispNoise = Math.max(0, ['smooth', 'turbulent', 'ridged', 'waves'].indexOf(str(p.noise, 'smooth')));
        s.dispDir = Math.max(0, ['both', 'horizontal', 'vertical'].indexOf(str(p.direction, 'both')));
        break;
    }
  }
  // переход на склейке: k — 0 по краям перехода, 1 в момент склейки
  if (tr) {
    const k = 1 - Math.abs(tr.progress - 0.5) * 2;
    const side = tr.progress < 0.5 ? -1 : 1;
    switch (tr.type) {
      case 'fade': case 'silhouette': s.fade = Math.max(s.fade, k); break;
      case 'flash': s.flash += k; s.flashColor = str(tr.params.color, '#FFFFFF'); break;
      case 'zoom': { const a = num(tr.params.amount, 0.6); s.zoom *= 1 + a * k; s.zoomBlur += a * k; break; }
      case 'whip': {
        const d = str(tr.params.direction, 'left');
        const dir = d === 'left' ? [-1, 0] : d === 'right' ? [1, 0] : d === 'up' ? [0, 1] : [0, -1];
        const e = k * k;
        s.offset = [dir[0]! * e * 0.5 * -side, dir[1]! * e * 0.5 * -side];
        s.blur += num(tr.params.blur, 0.8) * k;
        s.blurDir = dir;
        break;
      }
    }
  }
  return {
    bloom: s.bloom,
    depthBlur: s.depthBlur,
    apply(u, enabled, size) {
      const set = (k: string, v: unknown) => { if (u[k]) u[k]!.value = v; };
      const on = enabled ? 1 : 0;
      set('uRes', size);
      set('uTime', t);
      set('uExposure', s.exposure * on);
      set('uContrast', enabled ? s.contrast : 1);
      set('uSaturation', enabled ? s.saturation : 1);
      set('uTemp', s.temperature * on);
      set('uTint', s.tint * on);
      set('uLift', s.lift * on);
      set('uGamma', enabled ? s.gamma : 1);
      set('uGain', enabled ? s.gain : 1);
      (u.uVigColor!.value as THREE.Color).set(s.vigColor);
      (u.uLbColor!.value as THREE.Color).set(s.lbColor);
      set('uLbOffset', s.lbOffset);
      set('uGrainAnim', s.grainAnim);
      set('uChromaMode', s.chromaMode);
      (u.uChromaCenter!.value as THREE.Vector2).set(s.chromaCenter[0] ?? 0.5, s.chromaCenter[1] ?? 0.5);
      set('uBlurFalloff', s.blurFalloff);
      (u.uBlurCenter!.value as THREE.Vector2).set(s.blurCenter[0] ?? 0.5, s.blurCenter[1] ?? 0.5);
      set('uDispNoise', s.dispNoise);
      set('uDispDir', s.dispDir);
      set('uVignette', s.vignette * on);
      set('uVigSoft', s.vigSoft);
      set('uGrain', s.grain * on);
      set('uGrainSize', s.grainSize);
      set('uLetterbox', s.letterbox * on);
      set('uChromatic', s.chromatic * on);
      set('uZoomBlur', s.zoomBlur * on);
      (u.uZoomCenter!.value as THREE.Vector2).set(s.zoomCenter[0] ?? 0.5, s.zoomCenter[1] ?? 0.5);
      set('uBlur', s.blur * on);
      (u.uBlurDir!.value as THREE.Vector2).set(s.blurDir[0] ?? 0, s.blurDir[1] ?? 0);
      set('uFlash', Math.min(1, s.flash) * on);
      (u.uFlashColor!.value as THREE.Color).set(s.flashColor);
      set('uFade', Math.min(1, s.fade) * on);
      set('uDisplace', s.displace * on);
      set('uDispScale', s.dispScale);
      set('uDispSpeed', s.dispSpeed);
      set('uZoom', enabled ? s.zoom : 1);
      (u.uOffset!.value as THREE.Vector2).set(enabled ? s.offset[0]! : 0, enabled ? s.offset[1]! : 0);
    },
  };
}

export const FINISH_SHADER = {
  name: 'InnerLightFinish',
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 },
    uExposure: { value: 0 }, uContrast: { value: 1 }, uSaturation: { value: 1 }, uTemp: { value: 0 }, uTint: { value: 0 },
    uVignette: { value: 0 }, uVigSoft: { value: 0.5 }, uGrain: { value: 0 }, uGrainSize: { value: 1 }, uLetterbox: { value: 0 },
    uChromatic: { value: 0 }, uZoomBlur: { value: 0 }, uZoomCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uBlur: { value: 0 }, uBlurDir: { value: new THREE.Vector2() }, uFlash: { value: 0 }, uFlashColor: { value: new THREE.Color(1, 1, 1) },
    uFade: { value: 0 }, uDisplace: { value: 0 }, uDispScale: { value: 1 }, uDispSpeed: { value: 0.5 },
    uZoom: { value: 1 }, uOffset: { value: new THREE.Vector2() },
    uLift: { value: 0 }, uGamma: { value: 1 }, uGain: { value: 1 }, uVigColor: { value: new THREE.Color(0, 0, 0) }, uLbColor: { value: new THREE.Color(0, 0, 0) }, uLbOffset: { value: 0 },
    uGrainAnim: { value: 1 }, uChromaMode: { value: 0 }, uChromaCenter: { value: new THREE.Vector2(0.5, 0.5) }, uBlurFalloff: { value: 0 }, uBlurCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uDispNoise: { value: 0 }, uDispDir: { value: 0 },
    /** 1 — кадр шота верхней видеодорожки: фон прозрачный, всё считается с альфой (premultiplied); 0 — непрозрачный кадр. */
    uKeepAlpha: { value: 0 },
  },
  vertexShader: /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uRes; uniform float uTime;
uniform float uExposure, uContrast, uSaturation, uTemp, uTint;
uniform float uVignette, uVigSoft, uGrain, uGrainSize, uLetterbox, uChromatic, uZoomBlur, uBlur, uFlash, uFade;
uniform float uDisplace, uDispScale, uDispSpeed, uZoom;
uniform vec2 uZoomCenter, uBlurDir, uOffset;
uniform vec3 uFlashColor;
uniform float uLift, uGamma, uGain, uLbOffset, uGrainAnim, uChromaMode, uBlurFalloff, uDispNoise, uDispDir;
uniform vec3 uVigColor, uLbColor;
uniform vec2 uChromaCenter, uBlurCenter;
uniform float uKeepAlpha;
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * vnoise(p); p *= 2.03; a *= 0.5; } return v; }
float field(vec2 p) {
  if (uDispNoise < 0.5) return vnoise(p);
  if (uDispNoise < 1.5) return abs(fbm(p) * 2.0 - 1.0);
  if (uDispNoise < 2.5) return 1.0 - abs(fbm(p) * 2.0 - 1.0);
  return sin(p.y * 3.0 + sin(p.x * 1.3) * 1.5) * 0.5 + 0.5;
}
vec3 samp(vec2 uv) {
  // хром. аберрация: каналы расходятся от центра
  if (uChromatic <= 0.0) return texture2D(tDiffuse, uv).rgb;
  vec2 d = uChromaMode < 0.5 ? (uv - uChromaCenter) * uChromatic * 0.03 : uChromaMode < 1.5 ? vec2(uChromatic * 0.01, 0.0) : vec2(0.0, uChromatic * 0.01);
  return vec3(texture2D(tDiffuse, uv + d).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - d).b);
}
void main() {
  vec2 uv = (vUv - 0.5) / uZoom + 0.5 + uOffset;
  if (uDisplace > 0.0) {
    vec2 q = uv * 6.0 * uDispScale + uTime * uDispSpeed;
    vec2 o = (vec2(field(q), field(q + 17.3)) - 0.5) * uDisplace * 0.1;
    if (uDispDir > 0.5 && uDispDir < 1.5) o.y = 0.0;
    if (uDispDir > 1.5) o.x = 0.0;
    uv += o;
  }
  vec3 col = vec3(0.0);
  float A = 0.0;
  float wsum = 0.0;
  // размытия: радиальное и обычное/направленное — общий цикл из 16 отсчётов
  float blurK = uBlur;
  if (uBlurFalloff > 0.0) blurK *= mix(1.0, smoothstep(0.05, 0.6, length((uv - uBlurCenter) * vec2(uRes.x / uRes.y, 1.0))), uBlurFalloff);
  if (uZoomBlur > 0.0 || blurK > 0.0) {
    for (int i = 0; i < 16; i++) {
      float f = float(i) / 15.0;
      vec2 p = uv;
      if (uZoomBlur > 0.0) p = mix(uv, uZoomCenter, f * uZoomBlur * 0.25);
      if (blurK > 0.0) {
        vec2 dir = length(uBlurDir) > 0.0 ? uBlurDir : vec2(cos(f * 40.0), sin(f * 40.0)) * sqrt(f);
        p += dir * (f - (length(uBlurDir) > 0.0 ? 0.5 : 0.0)) * blurK * 0.04 * vec2(uRes.y / uRes.x, 1.0);
      }
      col += samp(p); A += texture2D(tDiffuse, p).a; wsum += 1.0;
    }
    col /= wsum;
    A /= wsum;
  } else { col = samp(uv); A = texture2D(tDiffuse, uv).a; }
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { col = vec3(0.0); A = 0.0; }
  // непрозрачный кадр — альфа 1 (как было до видеодорожек); прозрачный — цвет premultiplied, опорные точки масштабируются альфой
  A = mix(1.0, clamp(A, 0.0, 1.0), uKeepAlpha);

  // цветокор в линейном пространстве
  col *= exp2(uExposure);
  col *= vec3(1.0 + uTemp * 0.1 - uTint * 0.02, 1.0 + uTint * 0.05, 1.0 - uTemp * 0.1 - uTint * 0.02);
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);
  // контраст, lift / gain / gamma — только если заданы: нейтральный цветокор не обрезает отрицательные значения
  // (они нужны, чтобы чистые цвета фото и видео прошли через ACES без сдвига, см. aces.ts)
  if (uContrast != 1.0 || uLift != 0.0 || uGain != 1.0 || uGamma != 1.0) {
    col = (col - 0.18 * A) * uContrast + 0.18 * A;
    col = max(col, 0.0);
    col = uGain * (col + uLift * (A - min(col, A)));
    col = pow(max(col, 0.0), vec3(1.0 / uGamma));
  }

  // виньетка
  if (uVignette > 0.0) {
    float d = length((vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0));
    col = mix(col, uVigColor * A, uVignette * smoothstep(0.85 - uVigSoft * 0.6, 0.85 + uVigSoft * 0.2, d));
  }
  // зерно, детерминированное от времени кадра
  if (uGrain > 0.0) {
    float n = hash(floor(vUv * uRes / max(0.5, uGrainSize)) + (uGrainAnim > 0.5 ? fract(uTime * 24.0) * 97.0 : 0.0)) - 0.5;
    col += n * uGrain * 0.35 * (0.3 + sqrt(luma)) * A;
  }
  col = mix(col, uFlashColor * 2.0, uFlash);
  A = mix(A, 1.0, uFlash);
  col *= 1.0 - uFade;
  A *= mix(1.0, 1.0 - uFade, uKeepAlpha);
  // кашетирование
  if (uLetterbox > 0.0) {
    float bar = max(0.0, (1.0 - (uRes.x / uRes.y) / uLetterbox) * 0.5);
    float y = vUv.y - uLbOffset * bar;
    if (y < bar || y > 1.0 - bar) { col = uLbColor; A = 1.0; }
  }
  gl_FragColor = vec4(col, A);
}`,
};
