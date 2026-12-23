/** Синтетический бит для демо: бочка, снейр, хэт, бас. Ни одного чужого сэмпла. */
import { encodeWav } from '../../../../src/core/analysis/wav.js';
import { rand01 } from '../text/rand.js';

export const SR = 48000;
export interface Beat { samples: Float32Array; kick: number[]; snare: number[]; hat: number[] }

export function makeBeat(bpm: number, duration: number): Beat {
  const n = Math.round(duration * SR), out = new Float32Array(n), P = 60 / bpm;
  const kick: number[] = [], snare: number[] = [], hat: number[] = [];
  const add = (t: number, len: number, fn: (x: number, i: number) => number) => {
    const a = Math.round(t * SR), L = Math.min(Math.round(len * SR), n - a);
    for (let i = 0; i < L; i++) out[a + i]! += fn(i / SR, i) * Math.min(1, (L - i) / 480);
  };
  const noise = (seed: number, i: number) => rand01(seed, i) * 2 - 1;
  for (let b = 0; b * P < duration - 0.05; b++) {
    const t = b * P, bar = b % 8;
    if ([0, 2, 4, 6].includes(bar)) { kick.push(t); if (bar === 4) kick.push(t + P * 0.75); }
    if (b % 2 === 1) snare.push(t);
    for (const h of [0, 0.5]) hat.push(t + h * P);
  }
  // бочка: тон падает со 150 до 45 Гц и быстро гаснет — так её отличает от баса анализ движка
  for (const t of kick) { let ph = 0; add(t, 0.35, (x) => { ph += (2 * Math.PI * (45 + 105 * Math.exp(-x / 0.03))) / SR; return 0.85 * Math.sin(ph) * Math.exp(-x / 0.12); }); }
  snare.forEach((t, k) => add(t, 0.2, (x, i) => (noise(1000 + k, i) * 0.4 + Math.sin(2 * Math.PI * 190 * x) * 0.3) * Math.exp(-x * 22)));
  hat.forEach((t, k) => { let p = 0; add(t, 0.05, (x, i) => { const v = noise(9000 + k, i), d = v - p; p = v; return d * 0.11 * Math.exp(-x * 90); }); });
  const notes = [43.65, 43.65, 51.91, 38.89];
  // бас проваливается под каждой бочкой (сайдчейн), чтобы удар был чистым
  const duck = new Float32Array(n).fill(1);
  for (const t of kick) { const a = Math.max(0, Math.round((t - 0.01) * SR)), L = Math.round(0.3 * SR); for (let i = 0; i < L && a + i < n; i++) duck[a + i] = Math.min(duck[a + i]!, Math.max(0, i / L - 0.35) / 0.65); }
  for (let b = 0; b * P < duration; b += 4) { const at = Math.round(b * P * SR); add(b * P, 4 * P, (x, i) => Math.tanh(1.6 * Math.sin(2 * Math.PI * notes[(b / 4) % 4]! * 2 * x)) * 0.13 * (duck[at + i] ?? 1)); }
  for (let i = 0; i < n; i++) out[i] = Math.tanh(out[i]! * 1.1) * 0.8;
  return { samples: out, kick, snare, hat };
}
export const beatWav = (b: Beat): Uint8Array => encodeWav([b.samples], SR, 16);
