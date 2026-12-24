/** Искусственный материал для анализа монтажа: импульсы и картинки с известной правдой. Не музыка и не запись игры. */
import { rng } from './helpers.js';

/** Тихий шум + короткие затухающие всплески в заданные моменты. */
export function impulseTrack(times: number[], o: { duration: number; sampleRate?: number; noise?: number; amp?: number; seed?: number }) {
  const sr = o.sampleRate ?? 48000, r = rng(o.seed ?? 3);
  const x = new Float32Array(Math.round(o.duration * sr));
  const noise = o.noise ?? 0.002, amp = o.amp ?? 0.8;
  for (let i = 0; i < x.length; i++) x[i] = noise * (r.next() * 2 - 1);
  for (const t of times) {
    const s0 = Math.round(t * sr);
    for (let i = 0; i < 0.08 * sr && s0 + i < x.length; i++) x[s0 + i]! += amp * (r.next() * 2 - 1) * Math.exp(-i / sr / 0.012);
  }
  return x;
}

export const W = 64, H = 36;
export interface Scene { flashes?: number[]; jolts?: number[]; cuts?: number[] }

/** Серый кадр k: узор, медленная «панорама», вспышки, рывки (сдвиг картинки на 2 кадра) и смены сцены. */
export function frameOf(k: number, fps: number, s: Scene = {}, moving = true): Uint8Array {
  const t = k / fps, eps = 1e-9;
  const scene = (s.cuts ?? []).filter((c) => t >= c - eps).length;
  const jolt = (s.jolts ?? []).some((j) => t >= j - eps && t < j + Math.max(2 / fps, 0.05) - eps) ? 9 : 0;
  const flash = (s.flashes ?? []).some((f) => t >= f - eps && t < f + Math.max(1 / fps, 0.04) - eps) ? 110 : 0;
  const pan = moving ? Math.floor(t * 4) : 0;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x + pan + jolt;
    const base = scene % 2 ? 150 + ((Math.floor(u / 3) + Math.floor(y / 9)) % 2) * 60 : 40 + ((Math.floor(u / 8) + Math.floor(y / 8)) % 2) * 50;
    out[y * W + x] = Math.min(255, base + flash);
  }
  return out;
}

/** Текст .cam (формат HLAE) с заданными рысканием и FOV по времени. */
export function camText(fps: number, seconds: number, at: (t: number) => { yaw: number; fov: number }) {
  const rows = [];
  for (let k = 0; k < Math.round(seconds * fps); k++) { const p = at(k / fps); rows.push(`${(100 + k / fps).toFixed(6)} 0 0 64 0 0 ${p.yaw.toFixed(4)} ${p.fov}`); }
  return `advancedfx Cam\nversion 2\nchannels time xPosition yPosition zPosition xRotation yRotation zRotation fov\nDATA\n${rows.join('\n')}\n`;
}
