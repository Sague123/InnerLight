import * as THREE from 'three';
import type { InstanceFrame, ShotFrame, TransitionFrame } from '../../../core/evaluate.js';

/**
 * Пост кадра: эффекты поста шота и корректирующих слоёв (с силой = их «Сила») складываются в одно состояние,
 * которое уходит в bloom и финальный шейдер. Переходы на склейке — тоже через финальный шейдер.
 */

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);

export interface PostState {
  bloom: { strength: number; radius: number; threshold: number };
  apply(u: Record<string, { value: unknown }>, enabled: boolean, size: THREE.Vector2): void;
}

/** Эффекты, которые сейчас понимает пост (для подсказки в инспекторе). */
export const POST_SUPPORTED = new Set(['glow', 'blur', 'zoomBlur', 'chromatic', 'displace', 'flash', 'grade', 'bloom', 'grain', 'vignette', 'letterbox']);
/** Эффекты, которые понимает 3D-текст на слое. */
export const TEXT_FX_SUPPORTED = new Set(['glow', 'blur', 'flash']);

export function collectPost(shot: ShotFrame | undefined, tr: TransitionFrame | null, t: number): PostState {
  const list: { fx: InstanceFrame; w: number }[] = [];
  if (shot) {
    for (const fx of shot.post) list.push({ fx, w: 1 });
    for (const l of shot.layers) if (l.type === 'adjustment') for (const fx of l.stack) list.push({ fx, w: Math.max(0, Math.min(1, num(l.params.opacity, 1))) });
  }
  const s = {
    exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0,
    vignette: 0, vigSoft: 0.5, grain: 0, grainSize: 1, letterbox: 0, chromatic: 0,
    zoomBlur: 0, zoomCenter: [0.5, 0.5], blur: 0, blurDir: [0, 0], flash: 0, flashColor: '#FFFFFF',
    fade: 0, displace: 0, dispScale: 1, dispSpeed: 0.5, zoom: 1, offset: [0, 0],
    bloom: { strength: 0, radius: 0.4, threshold: 0.8 },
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
        break;
      case 'bloom':
        s.bloom.strength += num(p.intensity, 0.6) * w;
        s.bloom.radius = num(p.radius, 0.5);
        s.bloom.threshold = num(p.threshold, 0.8);
        break;
      case 'glow': // в посте свечение = bloom с мягким порогом
        s.bloom.strength += num(p.intensity, 0.8) * w;
        s.bloom.radius = Math.max(s.bloom.radius, num(p.radius, 0.4));
        s.bloom.threshold = Math.min(s.bloom.threshold, num(p.threshold, 0.6));
        break;
      case 'vignette': s.vignette = Math.max(s.vignette, num(p.amount, 0.3) * w); s.vigSoft = num(p.softness, 0.5); break;
      case 'grain': s.grain += num(p.amount, 0.15) * w; s.grainSize = num(p.size, 1); break;
      case 'letterbox': s.letterbox = Math.max(s.letterbox, w > 0.5 ? num(p.ratio, 2.39) : 0); break;
      case 'chromatic': s.chromatic += num(p.amount, 0.1) * w; break;
      case 'zoomBlur': s.zoomBlur += num(p.amount, 0.2) * w; s.zoomCenter = (p.center as number[]) ?? [0.5, 0.5]; break;
      case 'blur': {
        s.blur += num(p.amount, 0.2) * w;
        const a = (num(p.angle, 0) * Math.PI) / 180;
        s.blurDir = p.directional === true ? [Math.cos(a), Math.sin(a)] : [0, 0];
        break;
      }
      case 'flash': s.flash += num(p.amount, 0) * w; s.flashColor = str(p.color, '#FFFFFF'); break;
      case 'displace': s.displace += num(p.amount, 0.1) * w; s.dispScale = num(p.scale, 1); s.dispSpeed = num(p.speed, 0.5); break;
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
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
vec3 samp(vec2 uv) {
  // хром. аберрация: каналы расходятся от центра
  if (uChromatic <= 0.0) return texture2D(tDiffuse, uv).rgb;
  vec2 d = (uv - 0.5) * uChromatic * 0.03;
  return vec3(texture2D(tDiffuse, uv + d).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - d).b);
}
void main() {
  vec2 uv = (vUv - 0.5) / uZoom + 0.5 + uOffset;
  if (uDisplace > 0.0) {
    vec2 q = uv * 6.0 * uDispScale + uTime * uDispSpeed;
    uv += (vec2(vnoise(q), vnoise(q + 17.3)) - 0.5) * uDisplace * 0.1;
  }
  vec3 col = vec3(0.0);
  float wsum = 0.0;
  // размытия: радиальное и обычное/направленное — общий цикл из 16 отсчётов
  if (uZoomBlur > 0.0 || uBlur > 0.0) {
    for (int i = 0; i < 16; i++) {
      float f = float(i) / 15.0;
      vec2 p = uv;
      if (uZoomBlur > 0.0) p = mix(uv, uZoomCenter, f * uZoomBlur * 0.25);
      if (uBlur > 0.0) {
        vec2 dir = length(uBlurDir) > 0.0 ? uBlurDir : vec2(cos(f * 40.0), sin(f * 40.0)) * sqrt(f);
        p += dir * (f - (length(uBlurDir) > 0.0 ? 0.5 : 0.0)) * uBlur * 0.04 * vec2(uRes.y / uRes.x, 1.0);
      }
      col += samp(p); wsum += 1.0;
    }
    col /= wsum;
  } else col = samp(uv);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) col = vec3(0.0);

  // цветокор в линейном пространстве
  col *= exp2(uExposure);
  col *= vec3(1.0 + uTemp * 0.1 - uTint * 0.02, 1.0 + uTint * 0.05, 1.0 - uTemp * 0.1 - uTint * 0.02);
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);
  col = (col - 0.18) * uContrast + 0.18;
  col = max(col, 0.0);

  // виньетка
  if (uVignette > 0.0) {
    float d = length((vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0));
    col *= 1.0 - uVignette * smoothstep(0.85 - uVigSoft * 0.6, 0.85 + uVigSoft * 0.2, d);
  }
  // зерно, детерминированное от времени кадра
  if (uGrain > 0.0) {
    float n = hash(floor(vUv * uRes / max(0.5, uGrainSize)) + fract(uTime * 24.0) * 97.0) - 0.5;
    col += n * uGrain * 0.35 * (0.3 + sqrt(luma));
  }
  col = mix(col, uFlashColor * 2.0, uFlash);
  col *= 1.0 - uFade;
  // кашетирование
  if (uLetterbox > 0.0) {
    float bar = max(0.0, (1.0 - (uRes.x / uRes.y) / uLetterbox) * 0.5);
    if (vUv.y < bar || vUv.y > 1.0 - bar) col = vec3(0.0);
  }
  gl_FragColor = vec4(col, 1.0);
}`,
};
