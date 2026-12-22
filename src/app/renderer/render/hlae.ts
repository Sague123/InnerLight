/**
 * Сведение записанных проходов HLAE в кадре композиции (рендерер). Формулы — src/core/hlae/bw.ts (тот же GLSL).
 *
 * Пара чёрный/белый: слой «на чёрном» и слой «на белом» рисуются каждый отдельно (как в кадре: размещение, обрезка, letterbox),
 * переводятся «как на экране» (ACES + sRGB — у медиа это ровно цвет файла) и кладутся на то, что ниже:
 *   ниже · (белый − чёрный) + чёрный — в пространстве смешивания (линейный свет или sRGB).
 * Где пары нет (вне картинки), кадр не меняется. Результат возвращается в линейный HDR кадра через обратную кривую.
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { BW_GLSL } from '../../../core/hlae/bw.js';
import { ACES_INVERSE_GLSL } from './aces.js';

const VERT = 'precision highp float; attribute vec3 position; attribute vec2 uv; varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }';
const HEAD = /* glsl */ `
precision highp float;
#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
${ACES_INVERSE_GLSL}
varying vec2 vUv;
vec3 show(vec3 c) { return sRGBTransferOETF(vec4(ACESFilmicToneMapping(max(c, 0.0)), 1.0)).rgb; }
vec3 back(vec3 s) { return ilAcesInverse(sRGBTransferEOTF(vec4(clamp(s, 0.0, 1.0), 1.0)).rgb); }
`;

export class HlaeComposite {
  #quad: FullScreenQuad;
  #pair: THREE.RawShaderMaterial;
  constructor(readonly renderer: THREE.WebGLRenderer) {
    this.#pair = new THREE.RawShaderMaterial({
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { base: { value: null }, black: { value: null }, white: { value: null }, w: { value: 1 }, space: { value: 0 }, toneMappingExposure: { value: 1 } },
      vertexShader: VERT,
      fragmentShader: `${HEAD}${BW_GLSL}
uniform sampler2D base, black, white; uniform float w, space;
void main() {
  vec4 hb = texture2D(base, vUv), kb = texture2D(black, vUv), kw = texture2D(white, vUv);
  float cov = clamp(min(kb.a, kw.a), 0.0, 1.0) * w;
  if (cov <= 0.0) { gl_FragColor = hb; return; }
  vec3 S = show(hb.rgb), B = show(kb.rgb / max(kb.a, 1e-4)), W = show(kw.rgb / max(kw.a, 1e-4));
  gl_FragColor = vec4(back(mix(S, ilBwOver(S, B, W, space), cov)), max(hb.a, cov));
}`,
    });
    this.#quad = new FullScreenQuad(this.#pair);
  }
  /** Пара поверх base → out. space: 'linear' | 'srgb'; w — непрозрачность слоя. */
  pair(base: THREE.Texture, black: THREE.Texture, white: THREE.Texture, out: THREE.WebGLRenderTarget, w: number, space: string) {
    const u = this.#pair.uniforms;
    u.base!.value = base; u.black!.value = black; u.white!.value = white; u.w!.value = w; u.space!.value = space === 'srgb' ? 1 : 0;
    this.#quad.material = this.#pair;
    this.renderer.setRenderTarget(out);
    this.#quad.render(this.renderer);
  }
  dispose() { this.#pair.dispose(); this.#quad.dispose(); }
}
