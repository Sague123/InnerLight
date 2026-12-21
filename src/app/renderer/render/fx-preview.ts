import * as THREE from 'three';
import type { FxPresetItem } from '../../../core/effect-presets.js';
import { FxChain } from './fx-chain.js';

/**
 * Превью эффекта для плиток: та же цепочка, что в кадре, над маленькой картинкой-образцом
 * (надпись и светящийся шар на прозрачном). Один общий WebGL-контекст, результат — data URL в кэше.
 */

const W = 192, H = 108;
let ctx: { renderer: THREE.WebGLRenderer; chain: FxChain; canvas: HTMLCanvasElement } | null = null;
const cache = new Map<string, string>();
const samples = new Map<number, THREE.Texture>();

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
  // Общий sRGB-образец не подходит keying и линейным HDR-эффектам; не выдаём
  // неверную миниатюру и не запускаем десятки тяжёлых проходов на плитку.
  if (items.some((it) => ['chromaKey', 'colorKey', 'lumaKey', 'despill', 'matteRefine', 'deepGlow', 'lightStreaks', 'lightSweep', 'flashPro'].includes(it.type))) return null;
  const key = JSON.stringify(items);
  const hit = cache.get(key);
  if (hit) return hit;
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
