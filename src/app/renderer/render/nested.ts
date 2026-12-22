import * as THREE from 'three';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ACES_INVERSE_GLSL } from './aces.js';
import { FxChain } from './fx-chain.js';
import { FINISH_SHADER } from './post.js';

/**
 * Рендер вложенных композиций. Каждая рисуется тем же путём, что и шот (сцена → слои с эффектами → DOF → bloom → пост), но в
 * свою текстуру: линейный HDR, premultiplied, с альфой. Тональная кривая — одна, в самом конце кадра, поэтому «свет» вложенных
 * слоёв складывается с родителем так же, как если бы они лежали в нём сами.
 */

/** Проход композера, который делает работу колбэком (слои с эффектами, цепочка поста). */
export class FnPass extends Pass {
  constructor(private fn: (r: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) => void) { super(); this.needsSwap = true; }
  override render(r: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) { this.fn(r, write, read); }
}

export interface StageHooks { layers(write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void; post(write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void }

/** Всё, что нужно, чтобы провести одну сцену через пост: у кадра — своё, у каждого уровня вложенности — своё (они рисуются друг внутри друга). */
export class Stage {
  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly bokeh: BokehPass;
  readonly bloom: UnrealBloomPass;
  readonly finish: ShaderPass;
  readonly layerPass: FnPass;
  readonly postChainPass: FnPass;
  readonly chain: FxChain;
  readonly iso: THREE.WebGLRenderTarget;
  w = 16;
  h = 9;
  used = 0;

  /** output — с тональной кривой (кадр на экран); без неё — линейный HDR вложенной композиции. */
  constructor(readonly renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, hooks: StageHooks, output: boolean) {
    const empty = new THREE.Scene();
    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(empty, camera, null, new THREE.Color(0x0b0b0e), 1);
    this.bokeh = new BokehPass(empty, camera, { focus: 5, aperture: 0, maxblur: 0.012 });
    this.bloom = new UnrealBloomPass(new THREE.Vector2(16, 9), 0, 0.4, 0.8);
    this.finish = new ShaderPass(FINISH_SHADER);
    this.chain = new FxChain(renderer);
    this.iso = new THREE.WebGLRenderTarget(16, 9, { type: THREE.HalfFloatType, samples: 4 });
    this.layerPass = new FnPass((_r, write, read) => hooks.layers(write, read));
    this.postChainPass = new FnPass((_r, write, read) => hooks.post(write, read));
    for (const p of [this.renderPass, this.layerPass, this.bokeh, ...(output ? [] : [new BokehAlpha(this.bokeh)]), this.bloom, this.postChainPass, this.finish]) this.composer.addPass(p);
    if (output) this.composer.addPass(new OutputPass());
  }

  /** Размер в пикселях цели (pixelRatio 1). */
  setPixels(w: number, h: number) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h;
    this.composer.setPixelRatio(1);
    this.composer.setSize(w, h);
    this.iso.setSize(w, h);
  }

  dispose() {
    for (const p of this.composer.passes) p.dispose();
    this.composer.dispose();
    this.chain.dispose();
    this.iso.dispose();
  }
}

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }`;

/**
 * DOF из three.js пишет альфу 1 — вложенная композиция закрыла бы собой всё под ней. Поэтому альфа размывается тем же проходом
 * отдельно (как серая картинка) и возвращается на место. Работает только на прозрачном фоне и включённом DOF.
 */
class BokehAlpha extends Pass {
  #quad: FullScreenQuad;
  #mat: THREE.ShaderMaterial;
  #tmp: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  constructor(readonly bokeh: BokehPass) {
    super();
    this.needsSwap = true;
    this.enabled = false;
    this.#mat = new THREE.ShaderMaterial({
      vertexShader: VERT, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { tex: { value: null }, matte: { value: null }, mode: { value: 0 } },
      fragmentShader: 'uniform sampler2D tex, matte; uniform float mode; varying vec2 vUv;\nvoid main() { vec4 c = texture2D(tex, vUv); gl_FragColor = mode < 0.5 ? vec4(vec3(c.a), 1.0) : vec4(c.rgb, clamp(texture2D(matte, vUv).r, 0.0, 1.0)); }',
    });
    this.#quad = new FullScreenQuad(this.#mat);
  }
  override render(r: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    // после прохода DOF исходник (с альфой) остался во write
    const opts = { type: THREE.HalfFloatType, depthBuffer: false } as const;
    this.#tmp ??= [new THREE.WebGLRenderTarget(read.width, read.height, opts), new THREE.WebGLRenderTarget(read.width, read.height, opts)];
    const [a, b] = this.#tmp;
    for (const t of this.#tmp) t.setSize(read.width, read.height);
    const u = this.#mat.uniforms;
    u.tex!.value = write.texture; u.mode!.value = 0;
    r.setRenderTarget(a); this.#quad.render(r);
    this.bokeh.render(r, b, a, 0, false);
    u.tex!.value = read.texture; u.matte!.value = b.texture; u.mode!.value = 1;
    r.setRenderTarget(write); this.#quad.render(r);
  }
  override dispose() { this.#mat.dispose(); this.#quad.dispose(); for (const t of this.#tmp ?? []) t.dispose(); }
}
export const bokehAlphaOf = (s: Stage): Pass | undefined => s.composer.passes.find((p) => p instanceof BokehAlpha);

/** Плоскость с картинкой вложенной композиции: цвет уже умножен на альфу и линейный. */
export function nestedMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { map: { value: null }, opacity: { value: 1 } },
    vertexShader: 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform sampler2D map; uniform float opacity; varying vec2 vUv;\nvoid main() { vec4 c = texture2D(map, vUv) * opacity; if (c.a <= 0.0 && dot(abs(c.rgb), vec3(1.0)) <= 0.0) discard; gl_FragColor = c; }',
  });
}

/**
 * Сложение света. На прозрачном фоне вложенной композиции свет не должен добавлять альфу: иначе он затемнил бы то, что под ним.
 * glow — обычное поведение three.js (на непрозрачном кадре и на видеодорожках так и остаётся).
 */
export function setAdditive(mat: THREE.Material, keepAlpha: boolean) {
  mat.blending = keepAlpha ? THREE.CustomBlending : THREE.AdditiveBlending;
  if (!keepAlpha) return;
  mat.blendEquation = THREE.AddEquation;
  mat.blendSrc = THREE.SrcAlphaFactor; mat.blendDst = THREE.OneFactor;
  mat.blendSrcAlpha = THREE.ZeroFactor; mat.blendDstAlpha = THREE.OneFactor;
}

/**
 * Сведение «как видеодорожки»: те же формулы, что blendTrack у дорожек монтажа, и в том же цвете — после тональной кривой.
 * Вход и выход — линейный HDR, поэтому результат проходит через обратную кривую; где верхнего нет, нижний не меняется.
 */
export class TrackBlend {
  #quad: FullScreenQuad;
  #mat: THREE.RawShaderMaterial;
  constructor(readonly renderer: THREE.WebGLRenderer) {
    this.#mat = new THREE.RawShaderMaterial({
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      uniforms: { base: { value: null }, top: { value: null }, w: { value: 1 }, mode: { value: 0 }, toneMappingExposure: { value: 1 } },
      vertexShader: 'precision highp float; attribute vec3 position; attribute vec2 uv; varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }',
      fragmentShader: /* glsl */ `
precision highp float;
uniform sampler2D base, top; uniform float w, mode;
#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
${ACES_INVERSE_GLSL}
varying vec2 vUv;
vec4 show(vec4 c) { return sRGBTransferOETF(vec4(ACESFilmicToneMapping(c.rgb), c.a)); }
vec3 ov(vec3 b, vec3 s) { return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b)); }
void main() {
  vec4 hb = texture2D(base, vUv), ht = texture2D(top, vUv);
  if (ht.a <= 0.0 && dot(abs(ht.rgb), vec3(1.0)) <= 0.0) { gl_FragColor = hb; return; }
  vec4 b = show(hb), l = show(ht) * w;
  float a = clamp(l.a, 0.0, 1.0), ba = clamp(hb.a, 0.0, 1.0);
  vec3 lu = a > 1e-4 ? clamp(l.rgb / a, 0.0, 1.0) : vec3(0.0);
  vec3 bu = ba > 1e-4 ? clamp(b.rgb / ba, 0.0, 1.0) : vec3(0.0);
  vec3 r;
  if (mode < 0.5) r = l.rgb + b.rgb * (1.0 - a);
  else if (mode < 1.5) r = b.rgb + l.rgb;
  else if (mode < 2.5) r = b.rgb + l.rgb - b.rgb * clamp(l.rgb, 0.0, 1.0);
  else r = b.rgb * (1.0 - a) + l.rgb * (1.0 - ba) + a * ba * (mode < 3.5 ? bu * lu : ov(bu, lu));
  gl_FragColor = vec4(ilAcesInverse(sRGBTransferEOTF(vec4(clamp(r, 0.0, 1.0), 1.0)).rgb), a + ba * (1.0 - a));
}`,
    });
    this.#quad = new FullScreenQuad(this.#mat);
  }
  render(base: THREE.Texture, top: THREE.Texture, out: THREE.WebGLRenderTarget, w: number, mode: number) {
    const u = this.#mat.uniforms;
    u.base!.value = base; u.top!.value = top; u.w!.value = w; u.mode!.value = mode;
    this.renderer.setRenderTarget(out);
    this.#quad.render(this.renderer);
  }
  dispose() { this.#mat.dispose(); this.#quad.dispose(); }
}

/** Картинки вложенных композиций по пути экземпляра. */
export interface NestedImage { rt: THREE.WebGLRenderTarget; mips: boolean; used: number; /** Размер плоскости в пикселях композиции: ровно столько, сколько покрывает текстура. */ w: number; h: number }
