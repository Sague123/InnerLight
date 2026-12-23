/**
 * Картинка текста → линейная текстура, которая верно сходится с кадром в HDR.
 *
 * Медиа-слой движка пропускает цвет через обратную кривую ACES («цвет как в файле»), а смешивает по альфе уже в HDR. Для белого обратная
 * кривая даёт очень большое число, поэтому край буквы с альфой 3 % светится на 60 % — буквы толстеют, у размытия появляется резкая кайма.
 * Поправка меняет только альфу: светлый текст над тёмным сходится так, как на обычном холсте и в After Effects (в sRGB, без кривой),
 * тёмный текст над светлым — по обычной альфе. Между ними — по яркости цвета. Приближение: фон на этом шаге ещё неизвестен,
 * поэтому над средним по яркости фоном полутон края чуть отличается от точного смешения; сплошная заливка точна всегда.
 */
import * as THREE from 'three';
import { acesInverse } from '../../../../src/app/renderer/render/aces.js';

const half = THREE.DataUtils.toHalfFloat;
const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
let color: Uint16Array | null = null, alpha: Uint16Array | null = null;

function tables() {
  if (color && alpha) return;
  color = Uint16Array.from({ length: 256 }, (_, i) => half(lin(i / 255)));
  alpha = new Uint16Array(65536);
  const inv = (x: number) => { const c = acesInverse([x, x, x]); return Math.max(0, c[1]); };
  for (let m = 0; m < 256; m++) {
    const v = m / 255, full = inv(Math.max(lin(v), 1e-4)), zero = inv(0);
    for (let a = 0; a < 256; a++) {
      const k = a / 255, onBlack = full > zero ? (inv(lin(v * k)) - zero) / (full - zero) : k;
      alpha[m * 256 + a] = half(a === 0 ? 0 : a === 255 ? 1 : Math.min(1, Math.max(0, k + (onBlack - k) * v)));
    }
  }
}

/** Холст (sRGB, строки сверху) → RGBA half float (линейно, строки снизу). */
export function toLinear(c: CanvasRenderingContext2D, out: Uint16Array): void {
  tables();
  const { width: w, height: h } = c.canvas, src = c.getImageData(0, 0, w, h).data, C = color!, A = alpha!;
  out.fill(0);
  for (let y = 0; y < h; y++) {
    let s = y * w * 4, d = (h - 1 - y) * w * 4;
    for (let x = 0; x < w; x++, s += 4, d += 4) {
      const a = src[s + 3]!;
      if (!a) continue;
      let r = src[s]!, g = src[s + 1]!, b = src[s + 2]!;
      const m = Math.max(r, g, b);
      // при малой альфе цвет хранится с точностью ±128/a: разница каналов в этих пределах — шум, а не оттенок
      if (a < 128) { const e = 192 / a; if (m - r < e) r = m; if (m - g < e) g = m; if (m - b < e) b = m; }
      out[d] = C[r]!; out[d + 1] = C[g]!; out[d + 2] = C[b]!;
      out[d + 3] = A[m * 256 + a]!;
    }
  }
}
