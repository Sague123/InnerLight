/**
 * Анализ аудиодорожки. Запускается только вручную, на выбранной дорожке.
 *
 * 1. Три полосы фильтрами: бочка (< 120 Гц), снейр (1–4 кГц), хэты (> 7 кГц).
 * 2. Огибающая громкости каждой полосы с шагом 1 мс → удары по резкому росту громкости.
 * 3. Темп: по ударам бочки и снейра ищется период, на который они ложатся ровнее всего
 *    (векторная сила фазы); из похожих кандидатов берётся самый медленный — это убирает «удвоение».
 * 4. Первая доля: из четырёх вариантов — тот, где бочка в сумме сильнее.
 * 5. Секции: по тактам сравнивается «плотность» до и после; резкие смены — границы секций.
 *
 * Чистый TypeScript без Node и DOM: на вход PCM, на выход — объект Analysis для документа.
 */
import type { AnalysisT } from '../schema.js';

export interface AnalyzeOptions {
  minBpm?: number;
  maxBpm?: number;
  beatsPerBar?: number;
}

export interface AnalyzeResult {
  analysis: AnalysisT;
  /** 0…1: насколько уверенно найден ритм. Низкая — вероятно SFX или речь. */
  confidence: number;
  warnings: string[];
}

/* ───────────── Фильтры (RBJ biquad) ───────────── */

type BiquadKind = 'lowpass' | 'highpass' | 'bandpass';

function biquad(kind: BiquadKind, f0: number, q: number, sr: number) {
  const w = (2 * Math.PI * f0) / sr, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  let b0: number, b1: number, b2: number;
  if (kind === 'lowpass') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0; }
  else if (kind === 'highpass') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0; }
  else { b0 = alpha; b1 = 0; b2 = -alpha; }
  const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function filter(x: Float32Array, stages: ReturnType<typeof biquad>[]): Float32Array {
  let cur = x;
  for (const c of stages) {
    const y = new Float32Array(cur.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < cur.length; i++) {
      const xi = cur[i]!;
      const yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi;
      y[i] = yi;
    }
    cur = y;
  }
  return cur;
}

/** Громкость в дБ: RMS за последние winMs, шаг 1 мс. */
function envelopeDb(x: Float32Array, sr: number, winMs = 5): Float32Array {
  const hop = sr / 1000, win = Math.max(1, Math.round((sr * winMs) / 1000));
  const n = Math.floor(x.length / hop);
  const out = new Float32Array(n);
  // префиксные суммы квадратов
  const pre = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) pre[i + 1] = pre[i]! + x[i]! * x[i]!;
  for (let k = 0; k < n; k++) {
    const end = Math.min(x.length, Math.round((k + 1) * hop)), start = Math.max(0, end - win);
    const ms = (pre[end]! - pre[start]!) / Math.max(1, end - start);
    out[k] = 10 * Math.log10(ms + 1e-12);
  }
  return out;
}

/* ───────────── Удары ───────────── */

interface Onset { t: number; strength: number }

/**
 * Удар — резкий рост громкости полосы за 10 мс (не меньше 6 дБ), локальный максимум роста.
 * Затем отсев по уровню: пик удара не должен быть тише громких ударов этой же полосы больше чем на gateDb.
 * Так хэты, протекающие в полосу снейра, и снейр в полосе бочки не считаются ударами.
 */
function detectOnsets(env: Float32Array, minIntervalMs: number, gateDb: number): Onset[] {
  const n = env.length, lag = 10;
  const rise = new Float32Array(n);
  for (let i = lag; i < n; i++) rise[i] = Math.max(0, env[i]! - env[i - lag]!);
  const half = Math.floor(minIntervalMs / 2);
  const cands: (Onset & { peak: number })[] = [];
  for (let i = lag; i < n - 1; i++) {
    const r = rise[i]!;
    if (r < 6) continue;
    let isMax = true;
    for (let j = Math.max(lag, i - half); j <= Math.min(n - 1, i + half); j++) if (rise[j]! > r || (rise[j] === r && j < i)) { isMax = false; break; }
    if (!isMax) continue;
    // начало удара: первый шаг, где рост уже больше половины пика
    let start = i;
    for (let j = i - lag; j <= i; j++) if (j > 0 && env[j]! - env[j - 1]! > 0 && rise[j]! >= r * 0.5) { start = j - 1; break; }
    const t = Math.max(0, start) / 1000;
    let peak = -Infinity;
    for (let j = i; j < Math.min(n, i + 30); j++) peak = Math.max(peak, env[j]!);
    // удар должен быть заметно громче того, что звучало перед ним (биения баса и хвосты — не удары)
    let before = -Infinity;
    for (let j = Math.max(0, start - 100); j < Math.max(0, start - 5); j++) before = Math.max(before, env[j]!);
    if (peak - before < 6) continue;
    const prev = cands[cands.length - 1];
    if (prev && t - prev.t < minIntervalMs / 1000) {
      if (r > prev.strength) cands[cands.length - 1] = { t, strength: r, peak }; // из двух близких остаётся сильный
      continue;
    }
    cands.push({ t, strength: r, peak });
  }
  if (!cands.length) return [];
  const sorted = cands.map((c) => c.peak).sort((x, y) => x - y);
  const ref = sorted[Math.floor(sorted.length * 0.95)] ?? sorted[sorted.length - 1]!;
  return cands.filter((c) => c.peak >= ref - gateDb).map(({ t, strength }) => ({ t, strength }));
}

/* ───────────── Темп и первая доля ───────────── */

function vectorStrength(on: Onset[], period: number): { r: number; phase: number } {
  let c = 0, s = 0, w = 0;
  for (const o of on) {
    const a = (2 * Math.PI * o.t) / period;
    c += o.strength * Math.cos(a); s += o.strength * Math.sin(a); w += o.strength;
  }
  if (!w) return { r: 0, phase: 0 };
  return { r: Math.hypot(c, s) / w, phase: Math.atan2(s, c) };
}

function findTempo(on: Onset[], minBpm: number, maxBpm: number): { bpm: number; r: number; phase: number } | null {
  if (on.length < 8) return null;
  const score = (bpm: number) => vectorStrength(on, 60 / bpm);
  const cands: { bpm: number; r: number }[] = [];
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.05) cands.push({ bpm, r: score(bpm).r });
  const best = Math.max(...cands.map((c) => c.r));
  // локальные максимумы, близкие к лучшему; из них — самый медленный (убирает удвоение темпа)
  const peaks = cands.filter((c, i) => c.r >= best * 0.9 && c.r >= (cands[i - 1]?.r ?? 0) && c.r >= (cands[i + 1]?.r ?? 0));
  let bpm = Math.min(...peaks.map((p) => p.bpm));
  // уточнение с шагом 0.002
  let top = score(bpm).r;
  for (let b = bpm - 0.1; b <= bpm + 0.1; b += 0.002) { const r = score(b).r; if (r > top) { top = r; bpm = b; } }
  const { r, phase } = score(bpm);
  return { bpm: Math.round(bpm * 100) / 100, r, phase };
}

/* ───────────── Секции ───────────── */

function findSections(bands: Onset[][], envAll: Float32Array, barStarts: number[], duration: number): { t: number; label: string }[] {
  if (barStarts.length < 9) return [{ t: 0, label: 'Часть 1' }];
  // признаки каждого такта: громкость и плотность ударов по полосам
  const feats = barStarts.slice(0, -1).map((a, i) => {
    const b = barStarts[i + 1]!;
    let e = 0, cnt = 0;
    for (let k = Math.floor(a * 1000); k < Math.min(envAll.length, Math.floor(b * 1000)); k++) { e += envAll[k]!; cnt++; }
    return [cnt ? e / cnt : -120, ...bands.map((on) => on.filter((o) => o.t >= a && o.t < b).length)];
  });
  const dims = feats[0]!.length;
  const mean = Array.from({ length: dims }, (_, d) => feats.reduce((s, f) => s + f[d]!, 0) / feats.length);
  const sd = Array.from({ length: dims }, (_, d) => Math.sqrt(feats.reduce((s, f) => s + (f[d]! - mean[d]!) ** 2, 0) / feats.length) || 1);
  const z = feats.map((f) => f.map((v, d) => (v - mean[d]!) / sd[d]!));
  const W = 4;
  const nov: number[] = z.map((_, i) => {
    if (i < 2 || i > z.length - 2) return 0;
    const avg = (from: number, to: number) => {
      const rows = z.slice(Math.max(0, from), Math.min(z.length, to));
      return Array.from({ length: dims }, (_, d) => rows.reduce((s, r) => s + r[d]!, 0) / rows.length);
    };
    const p = avg(i - W, i), q = avg(i, i + W);
    return Math.sqrt(p.reduce((s, v, d) => s + (v - q[d]!) ** 2, 0));
  });
  const nm = nov.reduce((s, v) => s + v, 0) / nov.length;
  const nsd = Math.sqrt(nov.reduce((s, v) => s + (v - nm) ** 2, 0) / nov.length);
  const out = [{ t: 0, label: 'Часть 1' }];
  let lastBar = 0;
  for (let i = 1; i < nov.length; i++) {
    const v = nov[i]!;
    if (v < Math.max(1.5, nm + 1.5 * nsd)) continue;
    if (v < (nov[i - 1] ?? 0) || v < (nov[i + 1] ?? 0)) continue;
    if (i - lastBar < 4) continue;
    if (barStarts[i]! > duration - 1) continue;
    out.push({ t: Math.round(barStarts[i]! * 1000) / 1000, label: `Часть ${out.length + 1}` });
    lastBar = i;
  }
  return out;
}

/* ───────────── Главная функция ───────────── */

export function analyzeAudio(samples: Float32Array, sampleRate: number, opts: AnalyzeOptions = {}): AnalyzeResult {
  const minBpm = opts.minBpm ?? 70, maxBpm = opts.maxBpm ?? 180, bpb = opts.beatsPerBar ?? 4;
  const duration = samples.length / sampleRate;
  const warnings: string[] = [];

  const kickSig = filter(samples, [biquad('lowpass', 120, 0.707, sampleRate), biquad('lowpass', 120, 0.707, sampleRate)]);
  const snareSig = filter(samples, [biquad('highpass', 1000, 0.707, sampleRate), biquad('lowpass', 4000, 0.707, sampleRate)]);
  const hatSig = filter(samples, [biquad('highpass', 7000, 0.707, sampleRate), biquad('highpass', 7000, 0.707, sampleRate)]);

  const kick = detectOnsets(envelopeDb(kickSig, sampleRate), 120, 10);
  const snare = detectOnsets(envelopeDb(snareSig, sampleRate), 100, 10);
  const hat = detectOnsets(envelopeDb(hatSig, sampleRate), 50, 14);

  const main = [...kick, ...snare].sort((a, b) => a.t - b.t);
  const tempo = findTempo(main.length >= 8 ? main : hat, minBpm, maxBpm);
  const round = (xs: Onset[]) => xs.map((o) => Math.round(o.t * 10000) / 10000);

  if (!tempo) {
    warnings.push('ритм не найден — похоже на SFX, речь или тишину; сетку лучше задать вручную или tap tempo');
    return {
      analysis: { bpm: 120, downbeat: 0, beatsPerBar: bpb, onsets: { kick: round(kick), snare: round(snare), hat: round(hat) }, sections: [{ t: 0, label: 'Часть 1' }] },
      confidence: 0,
      warnings,
    };
  }

  const P = 60 / tempo.bpm;
  let b0 = ((tempo.phase / (2 * Math.PI)) * P) % P;
  if (b0 < 0) b0 += P;
  // первая доля: класс доли (mod bpb), где бочка сильнее всего
  const cls = new Array<number>(bpb).fill(0);
  for (const o of kick) {
    const k = Math.round((o.t - b0) / P);
    if (Math.abs(o.t - (b0 + k * P)) < P * 0.15) cls[((k % bpb) + bpb) % bpb]! += o.strength;
  }
  const c = cls.indexOf(Math.max(...cls));
  const downbeat = Math.round((b0 + c * P) * 10000) / 10000;

  const barStarts: number[] = [];
  for (let t = downbeat; t < duration; t += P * bpb) barStarts.push(t);
  const envAll = envelopeDb(samples, sampleRate, 20);
  const sections = findSections([kick, snare, hat], envAll, barStarts, duration);

  const confidence = Math.max(0, Math.min(1, tempo.r * Math.min(1, main.length / 32)));
  if (confidence < 0.35) warnings.push('ритм найден неуверенно — проверь сетку на слух и поправь downbeat или BPM');

  return {
    analysis: { bpm: tempo.bpm, downbeat, beatsPerBar: bpb, onsets: { kick: round(kick), snare: round(snare), hat: round(hat) }, sections },
    confidence: Math.round(confidence * 100) / 100,
    warnings,
  };
}

/** Tap tempo: по нажатиям (с) — BPM и первая доля линейной регрессией. Нужно минимум 4 нажатия. */
export function tapTempo(taps: number[]): { bpm: number; downbeat: number } | null {
  if (taps.length < 4) return null;
  const n = taps.length, xs = taps.map((_, i) => i);
  const mx = (n - 1) / 2, my = taps.reduce((s, t) => s + t, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i]! - mx) * (taps[i]! - my); den += (xs[i]! - mx) ** 2; }
  const period = num / den;
  if (!(period > 0)) return null;
  return { bpm: Math.round((60 / period) * 100) / 100, downbeat: Math.max(0, Math.round((my - period * mx) * 10000) / 10000) };
}
