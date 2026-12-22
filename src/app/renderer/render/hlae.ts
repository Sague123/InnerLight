/**
 * Сведение записанных проходов HLAE в кадре композиции (рендерер). Формулы — src/core/hlae/bw.ts (тот же GLSL).
 *
 * Пара чёрный/белый: слой «на чёрном» и слой «на белом» рисуются каждый отдельно (как в кадре: размещение, обрезка, letterbox),
 * переводятся «как на экране» (ACES + sRGB — у медиа это ровно цвет файла) и кладутся на то, что ниже:
 *   ниже · (белый − чёрный) + чёрный — в пространстве смешивания (линейный свет или sRGB).
 * Где пары нет (вне картинки), кадр не меняется. Результат возвращается в линейный HDR кадра через обратную кривую.
 *
 * Окклюзия по глубине: объект рисуется отдельно (цвет) и ещё раз — только глубина (запись глубины включена у всех его
 * материалов, частицы тоже); расстояние до объекта в каждом пикселе сравнивается с глубиной записи (метры, тот же режим),
 * видимость мягкая (core/hlae/occlusion.ts). Сведение — обычное «поверх» в линейном HDR, умноженное на видимость:
 * при видимости 1 — ровно как без эффекта.
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { BW_GLSL } from '../../../core/hlae/bw.js';
import { OCCLUSION_GLSL } from '../../../core/hlae/occlusion.js';
import type { DepthEncoding } from '../../../core/hlae/depth.js';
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
  #occ: THREE.RawShaderMaterial;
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
    this.#occ = new THREE.RawShaderMaterial({
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: {
        base: { value: null }, img: { value: null }, objDepth: { value: null }, invProj: { value: new THREE.Matrix4() }, recRect: { value: new THREE.Vector4(0, 0, 1, 1) },
        rec: { value: null }, recSize: { value: new THREE.Vector2(1, 1) }, recScale: { value: 1 }, recMpu: { value: 1 }, recMin: { value: 0 }, recMax: { value: 0 }, recPlanar: { value: 0 }, recSoft: { value: 0.05 }, recBias: { value: 0 },
      },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D base, img, objDepth; uniform mat4 invProj; uniform vec4 recRect;
${OCCLUSION_GLSL}
void main() {
  vec4 b = texture2D(base, vUv), o = texture2D(img, vUv);
  float z = texture2D(objDepth, vUv).r, vis = 1.0;
  if (z < 1.0) {
    vec4 v = invProj * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
    v.xyz /= v.w;
    vis = ilOcclusion((vUv - recRect.xy) / recRect.zw, recPlanar > 0.5 ? -v.z : length(v.xyz));
  }
  gl_FragColor = o * vis + b * (1.0 - o.a * vis);
}`,
    });
    this.#quad = new FullScreenQuad(this.#pair);
  }

  /** Объект img (premultiplied, линейный HDR) с глубиной objDepth поверх base, закрытый записанной глубиной rec. */
  occlude(base: THREE.Texture, img: THREE.Texture, objDepth: THREE.Texture, out: THREE.WebGLRenderTarget, o: { rec: THREE.Texture; invProj: THREE.Matrix4; enc: DepthEncoding; metersPerUnit: number; soft: number; bias: number; rect: [number, number, number, number] }) {
    const u = this.#occ.uniforms;
    const im = o.rec.image as { width: number; height: number };
    u.base!.value = base; u.img!.value = img; u.objDepth!.value = objDepth; (u.invProj!.value as THREE.Matrix4).copy(o.invProj);
    u.rec!.value = o.rec; (u.recSize!.value as THREE.Vector2).set(im.width, im.height);
    u.recScale!.value = o.enc.scale; u.recMpu!.value = o.metersPerUnit; u.recMin!.value = o.enc.clampMin ?? 0; u.recMax!.value = o.enc.clampMax ?? 0;
    u.recPlanar!.value = o.enc.mode === 'planar' ? 1 : 0; u.recSoft!.value = o.soft; u.recBias!.value = o.bias;
    (u.recRect!.value as THREE.Vector4).set(...o.rect);
    this.#quad.material = this.#occ;
    this.renderer.setRenderTarget(out);
    this.#quad.render(this.renderer);
  }
  /** Пара поверх base → out. space: 'linear' | 'srgb'; w — непрозрачность слоя. */
  pair(base: THREE.Texture, black: THREE.Texture, white: THREE.Texture, out: THREE.WebGLRenderTarget, w: number, space: string) {
    const u = this.#pair.uniforms;
    u.base!.value = base; u.black!.value = black; u.white!.value = white; u.w!.value = w; u.space!.value = space === 'srgb' ? 1 : 0;
    this.#quad.material = this.#pair;
    this.renderer.setRenderTarget(out);
    this.#quad.render(this.renderer);
  }
  dispose() { this.#pair.dispose(); this.#occ.dispose(); this.#quad.dispose(); }
}
