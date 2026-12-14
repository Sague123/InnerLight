/** Синтетические треки с известной правдой: темп, первая доля, удары по полосам, секции. */
import { rng } from './helpers.js';

export interface SynthOptions {
  bpm: number;
  duration: number;
  sampleRate?: number;
  seed?: number;
  /** rock: бочка 1 и 3 (1 громче), снейр 2 и 4, хэты восьмыми; four: бочка каждую долю. */
  pattern?: 'rock' | 'four';
  /** Первая доля (с). */
  downbeat?: number;
  /** «Живой» разброс ударов, ± мс. */
  jitterMs?: number;
  /** Пэд и бас под барабанами. */
  music?: boolean;
  /** Сколько тактов в начале играет только хэт (тихое вступление). */
  introBars?: number;
}

export interface Truth {
  bpm: number;
  downbeat: number;
  kick: number[];
  snare: number[];
  hat: number[];
  /** Начало первой полной части после вступления (с), если вступление есть. */
  sectionAt?: number;
}

export function synthTrack(o: SynthOptions): { samples: Float32Array; sampleRate: number; truth: Truth } {
  const sr = o.sampleRate ?? 44100, r = rng(o.seed ?? 1);
  const n = Math.floor(o.duration * sr);
  const out = new Float32Array(n);
  const P = 60 / o.bpm, d0 = o.downbeat ?? 0.37, jit = (o.jitterMs ?? 0) / 1000;
  const noise = () => r.next() * 2 - 1;
  const truth: Truth = { bpm: o.bpm, downbeat: d0, kick: [], snare: [], hat: [] };

  const add = (t: number, len: number, fn: (x: number) => number) => {
    const s0 = Math.floor(t * sr), total = Math.floor(len * sr), fade = Math.floor(0.01 * sr);
    for (let i = 0; i < total && s0 + i < n; i++) {
      const g = i > total - fade ? (total - i) / fade : 1; // плавный хвост без щелчка
      if (s0 + i >= 0) out[s0 + i]! += fn(i / sr) * g;
    }
  };
  const kick = (t: number, amp: number) => {
    let ph = 0;
    add(t, 0.35, (x) => {
      const f = 45 + 105 * Math.exp(-x / 0.03);
      ph += (2 * Math.PI * f) / sr;
      return amp * Math.sin(ph) * Math.exp(-x / 0.12);
    });
  };
  const snare = (t: number, amp: number) => add(t, 0.25, (x) => amp * (0.8 * noise() * Math.exp(-x / 0.07) + 0.3 * Math.sin(2 * Math.PI * 190 * x) * Math.exp(-x / 0.05)));
  const hat = (t: number, amp: number) => {
    let p1 = 0, p2 = 0;
    add(t, 0.06, (x) => {
      const w = noise(), d1 = w - p1, d2 = d1 - p2; // двойная разность — «яркий» шум
      p1 = w; p2 = d1;
      return amp * 0.5 * d2 * Math.exp(-x / 0.02);
    });
  };

  const intro = o.introBars ?? 0;
  const beats = Math.floor((o.duration - d0) / P);
  for (let k = 0; k < beats; k++) {
    const t = d0 + k * P, beatInBar = k % 4, bar = Math.floor(k / 4);
    const j = () => (r.next() * 2 - 1) * jit;
    const full = bar >= intro;
    if (full) {
      const kickHere = o.pattern === 'four' || beatInBar === 0 || beatInBar === 2;
      if (kickHere) { const tk = t + j(); kick(tk, beatInBar === 0 ? 0.9 : 0.6); truth.kick.push(tk); }
      if (beatInBar === 1 || beatInBar === 3) { const ts = t + j(); snare(ts, 0.7); truth.snare.push(ts); }
    }
    for (const h of [0, 0.5]) { const th = t + h * P + j(); if (th < o.duration - 0.1) { hat(th, full ? 0.35 : 0.2); truth.hat.push(th); } }
  }
  if (intro) truth.sectionAt = d0 + intro * 4 * P;

  if (o.music) {
    // пэд: медленная атака, без ударов
    for (let i = 0; i < n; i++) {
      const x = i / sr;
      out[i]! += 0.05 * Math.min(1, x / 1.5) * (Math.sin(2 * Math.PI * 220 * x) + Math.sin(2 * Math.PI * 277.2 * x) + Math.sin(2 * Math.PI * 329.6 * x));
    }
    // бас вместе с бочкой (как в реальной музыке) — мягкая атака
    for (const t of truth.kick) add(t, P * 0.9, (x) => 0.15 * Math.sin(2 * Math.PI * 55 * x) * Math.min(1, x / 0.03) * Math.exp(-x / 0.4));
  }
  // нормализация к -1 дБFS
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]!));
  const g = peak ? 0.89 / peak : 1;
  for (let i = 0; i < n; i++) out[i]! *= g;
  return { samples: out, sampleRate: sr, truth };
}

/** SFX без ритма: шумовой «вжух» и пара ударов в случайных местах. */
export function synthSfx(duration: number, seed = 5, sampleRate = 44100): Float32Array {
  const r = rng(seed), n = Math.floor(duration * sampleRate), out = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const x = i / n;
    const env = Math.sin(Math.PI * x) ** 2;
    lp += (0.02 + 0.3 * x) * ((r.next() * 2 - 1) - lp);
    out[i] = 0.5 * env * lp;
  }
  for (const t of [0.8, 2.3]) {
    const s0 = Math.floor(t * sampleRate);
    for (let i = 0; i < 0.3 * sampleRate && s0 + i < n; i++) out[s0 + i]! += 0.6 * (r.next() * 2 - 1) * Math.exp(-i / sampleRate / 0.08);
  }
  return out;
}

/** Совпадение найденных ударов с правдой в пределах допуска: точность и полнота. */
export function matchOnsets(found: number[], truth: number[], tol: number) {
  const used = new Set<number>();
  let hit = 0;
  const errors: number[] = [];
  for (const t of truth) {
    let best = -1, bestD = Infinity;
    found.forEach((f, i) => { const d = Math.abs(f - t); if (!used.has(i) && d < bestD) { best = i; bestD = d; } });
    if (best >= 0 && bestD <= tol) { used.add(best); hit++; errors.push(bestD); }
  }
  return {
    recall: truth.length ? hit / truth.length : 1,
    precision: found.length ? hit / found.length : 1,
    maxError: errors.length ? Math.max(...errors) : 0,
  };
}

export interface ModernOptions { bpm: number; duration: number; seed?: number; downbeat?: number; sampleRate?: number; longKick?: boolean; noiseDb?: number }
export interface ModernTruth extends Truth { bass: number[] }

/**
 * «Плотный современный микс» — то, на чём простой анализ ломается:
 * бочка с щелчком и длинным хвостом (вплоть до 808), бас-линия с нотами между бочками и сайдчейном,
 * снейр с хлопком, хэты 16-ми с разной силой, аккорды с атакой на сильные доли, мастер с насыщением.
 */
export function synthModern(o: ModernOptions): { samples: Float32Array; sampleRate: number; truth: ModernTruth } {
  const sr = o.sampleRate ?? 44100, r = rng(o.seed ?? 7);
  const n = Math.floor(o.duration * sr);
  const out = new Float32Array(n), duck = new Float32Array(n).fill(1);
  const P = 60 / o.bpm, d0 = o.downbeat ?? 0.21;
  const noise = () => r.next() * 2 - 1;
  const truth: ModernTruth = { bpm: o.bpm, downbeat: d0, kick: [], snare: [], hat: [], bass: [] };
  const add = (t: number, len: number, fn: (x: number) => number, target = out) => {
    const s0 = Math.floor(t * sr), total = Math.floor(len * sr), fade = Math.floor(0.008 * sr);
    for (let i = 0; i < total && s0 + i < n; i++) if (s0 + i >= 0) target[s0 + i]! += fn(i / sr) * (i > total - fade ? (total - i) / fade : 1);
  };
  const kick = (t: number) => {
    let ph = 0, hp = 0, prev = 0;
    const tail = o.longKick ? 0.45 : 0.16;
    add(t, o.longKick ? 0.9 : 0.4, (x) => {
      const f = 48 + 110 * Math.exp(-x / 0.025);
      ph += (2 * Math.PI * f) / sr;
      const w = noise(); hp = w - prev; prev = w; // щелчок: короткий яркий шум
      return 0.95 * Math.sin(ph) * Math.exp(-x / tail) + 0.35 * hp * Math.exp(-x / 0.004);
    });
    // сайдчейн: бас и аккорды проседают под бочкой
    const s0 = Math.floor(t * sr);
    for (let i = 0; i < 0.18 * sr && s0 + i < n; i++) duck[s0 + i] = Math.min(duck[s0 + i]!, 0.25 + 0.75 * (i / (0.18 * sr)));
    truth.kick.push(t);
  };
  const snare = (t: number) => {
    let lp = 0;
    add(t, 0.28, (x) => { const w = noise(); lp += 0.5 * (w - lp); return 0.45 * (w - lp) * Math.exp(-x / 0.09) + 0.35 * Math.sin(2 * Math.PI * 185 * x) * Math.exp(-x / 0.045); });
    truth.snare.push(t);
  };
  const hat = (t: number, amp: number, open = false) => {
    let p1 = 0, p2 = 0;
    add(t, open ? 0.25 : 0.05, (x) => { const w = noise(), d1 = w - p1, d2 = d1 - p2; p1 = w; p2 = d1; return amp * 0.4 * d2 * Math.exp(-x / (open ? 0.09 : 0.015)); });
    truth.hat.push(t);
  };
  const bassNote = (t: number, f: number, len: number) => {
    let ph = 0, lp = 0;
    add(t, len, (x) => {
      ph += f / sr; const saw = 2 * (ph - Math.floor(ph)) - 1;
      lp += 0.06 * (saw - lp);
      return 0.55 * lp * Math.min(1, x / 0.004);
    }, bass);
    truth.bass.push(t);
  };
  const bass = new Float32Array(n), chords = new Float32Array(n);
  const roots = [41.2, 41.2, 49, 55];
  const beats = Math.floor((o.duration - d0 - 0.5) / P);
  for (let k = 0; k < beats; k++) {
    const t = d0 + k * P, b = k % 4, bar = Math.floor(k / 4);
    if (b === 0 || b === 2 || (b === 3 && bar % 2 === 1)) kick(b === 3 ? t + P / 2 : t);
    if (b === 1 || b === 3) snare(t);
    for (let s = 0; s < 4; s++) { const th = t + (s * P) / 4; if (th < o.duration - 0.3) hat(th, s % 2 ? 0.35 : 0.7, s === 2 && b === 3); }
    // бас: нота на «и» каждой доли (между бочками), держится до следующей доли
    bassNote(t + P / 2, roots[bar % 4]! * (b === 2 ? 1.5 : 1), P * 0.45);
    if (b === 0) {
      // аккорд с мягкой атакой на первую долю
      add(t, P * 4, (x) => 0.06 * Math.min(1, x / 0.04) * Math.exp(-x / 2) * [261.6, 329.6, 392].reduce((a, f) => a + Math.sin(2 * Math.PI * f * x), 0), chords);
    }
  }
  for (let i = 0; i < n; i++) out[i]! += (bass[i]! + chords[i]!) * duck[i]!;
  // мастер: насыщение и нормализация
  let peak = 0;
  for (let i = 0; i < n; i++) { out[i] = Math.tanh(1.8 * out[i]!); peak = Math.max(peak, Math.abs(out[i]!)); }
  const g = 0.95 / (peak || 1), nz = o.noiseDb !== undefined ? 10 ** (o.noiseDb / 20) : 0;
  for (let i = 0; i < n; i++) out[i] = out[i]! * g + (nz ? nz * noise() : 0);
  truth.kick.sort((a, b) => a - b);
  return { samples: out, sampleRate: sr, truth };
}
