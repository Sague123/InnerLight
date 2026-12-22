import * as THREE from 'three';
import type { FxPresetItem } from '../../../core/effect-presets.js';
import { FxChain } from './fx-chain.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * Превью эффекта для плиток: та же цепочка, что в кадре, над маленькой картинкой-образцом
 * (надпись и светящийся шар на прозрачном). Один общий WebGL-контекст, результат — data URL в кэше.
 */

const W = 192, H = 108;
let ctx: { renderer: THREE.WebGLRenderer; chain: FxChain; canvas: HTMLCanvasElement } | null = null;
const cache = new Map<string, string>();
const samples = new Map<number, THREE.Texture>();
const LIGHT_FX = new Set(['deepGlow', 'lightStreaks', 'lightSweep', 'flashPro']);
let hdr: { renderer: THREE.WebGLRenderer; chain: FxChain; output: OutputPass; canvas: HTMLCanvasElement; sample: THREE.DataTexture; background: THREE.DataTexture } | null = null;

/** Аналитический линейный HDR-образец, premultiplied: полупрозрачные края и яркость до 4. */
function hdrSample(): THREE.DataTexture {
  const data = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const distance = Math.hypot(x - 61, y - 54);
    const circle = Math.max(0, Math.min(1, 21 - distance));
    const bar = x >= 96 && x < 151 && y >= 40 && y < 68 ? 1 : 0;
    const a = Math.max(circle, bar), i = (y * W + x) * 4;
    const rgb = bar ? [0.35, 1.3, 3] : [4, 1.35, 0.25];
    data[i] = rgb[0]! * a; data[i + 1] = rgb[1]! * a; data[i + 2] = rgb[2]! * a; data[i + 3] = a;
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}

/** Тот же FX-путь и OutputPass ACES/sRGB, что и у кадра; непрозрачная подложка под premul. */
function lightPreview(items: FxPresetItem[]): string | null {
  try {
    if (!hdr) {
      const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
      const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
      renderer.setSize(W, H, false); renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping;
      const background = new THREE.DataTexture(new Float32Array([0.025, 0.03, 0.045, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
      background.needsUpdate = true;
      const output = new OutputPass(); output.renderToScreen = true;
      hdr = { renderer, chain: new FxChain(renderer), output, canvas, sample: hdrSample(), background };
    }
    const { renderer, chain, output, canvas, sample, background } = hdr;
    try {
      let img: THREE.Texture = sample;
      for (const it of items) img = chain.run(img, W, H, [{ fx: { id: 'p', type: it.type, params: it.params as Record<string, never> }, w: 1 }], 0, false, H);
      const composited = chain.rt(W, H);
      chain.over(background, img, composited);
      output.render(renderer, composited, composited, 0, false);
      return canvas.toDataURL('image/png');
    } finally { chain.release(); }
  } catch { return null; }
}

function sample(dx: number): THREE.Texture {
  let t = samples.get(dx);
  if (t) return t;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(54 + dx, 56, 4, 54 + dx, 56, 30);
  grd.addColorStop(0, '#FFF3D6'); grd.addColorStop(0.5, '#FF9F43'); grd.addColorStop(1, 'rgba(255,95,162,0)');
  g.fillStyle = grd;
  g.beginPath(); g.arc(54 + dx, 56, 30, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#F4F5F7';
  g.font = '800 46px Unbounded, Inter, sans-serif';
  g.textBaseline = 'middle';
  g.fillText('Aa', 92 + dx, 58);
  g.fillStyle = '#5B8CFF';
  g.fillRect(96 + dx, 84, 70, 6);
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.premultiplyAlpha = true;
  t.flipY = true;
  samples.set(dx, t);
  return t;
}

/** Картинка превью для набора эффектов (null — нет WebGL). */
export function fxPreview(items: FxPresetItem[]): string | null {
  if (items.some((it) => ['chromaKey', 'colorKey', 'lumaKey', 'despill', 'matteRefine', 'displacementMap', 'differenceMatte', 'trackMatte'].includes(it.type))) return null;   // у displacementMap нужен слой-карта из документа
  const key = JSON.stringify(items);
  const hit = cache.get(key);
  if (hit) return hit;
  if (items.some((it) => LIGHT_FX.has(it.type))) {
    const url = lightPreview(items); if (url) cache.set(key, url); return url;
  }
  try {
    if (!ctx) {
      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
      renderer.setSize(W, H, false);
      ctx = { renderer, chain: new FxChain(renderer), canvas };
    }
    const { chain, renderer, canvas } = ctx;
    let img: THREE.Texture = sample(0);
    for (const it of items) {
      const fx = { id: 'p', type: it.type, params: it.params as Record<string, never> };
      if (it.type === 'echo') {
        const n = Math.max(1, Math.min(8, Math.round(Number(it.params.copies ?? 4))));
        const step = Math.max(2, Number(it.params.delay ?? 0.05) * 160);
        img = chain.composeEcho(img, Array.from({ length: n }, (_, k) => sample(-Math.round(step * (k + 1)))), W, H, fx);
      } else img = chain.run(img, W, H, [{ fx, w: 1 }], 0.7, false, H * 5);
    }
    renderer.setRenderTarget(null);
    renderer.setClearColor(0, 0);
    renderer.clear();
    chain.copy(img, null);
    chain.release();
    const url = canvas.toDataURL('image/png');
    cache.set(key, url);
    return url;
  } catch {
    return null;
  }
}
