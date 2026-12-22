/** Тело функции (w, h) → Float32Array RGBA premultiplied, строка 0 сверху. */
export const GEN = `
const d = new Float32Array(w * h * 4);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const u = (x + 0.5) / w, v = 1 - (y + 0.5) / h, o = (y * w + x) * 4;
  const base = 0.45 + 0.35 * Math.sin(u * 17 + v * 5) * Math.cos(v * 11 + u * 3);
  const blob = 12 * Math.exp(-((u - 0.3) ** 2 + (v - 0.6) ** 2) / 0.003) + 5 * Math.exp(-((u - 0.7) ** 2 + (v - 0.35) ** 2) / 0.005);
  const a = Math.min(1, 0.55 + 0.45 * Math.sin(u * 9 - v * 7) ** 2 + blob * 0.1);
  const bar = (u > 0.55 && u < 0.6 && v > 0.25 && v < 0.85) || (v > 0.15 && v < 0.19 && u > 0.1 && u < 0.5) ? 2.5 : 0;   // жёсткие края
  d[o] = (base + blob + bar) * a; d[o + 1] = (base * 0.8 + blob * 0.7 + bar) * a; d[o + 2] = (base * 0.6 + blob * 0.4 + bar) * a; d[o + 3] = a;
}
return d;`;

