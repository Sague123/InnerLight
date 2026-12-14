/**
 * Анализ аудиодорожки. Запускается только вручную, на выбранной дорожке.
 *
 * 1–2. Удары по полосам — спектральным потоком (onsets.ts): бочка и бас на низу, снейр, хэты; устойчиво к плотному миксу.
 * 3. Темп: по ударам бочки и снейра ищется период, на который они ложатся ровнее всего
 *    (векторная сила фазы); из похожих кандидатов берётся самый медленный — это убирает «удвоение».
 * 4. Первая доля: из четырёх вариантов — тот, где бочка в сумме сильнее.
 * 5. Секции: по тактам сравнивается «плотность» до и после; резкие смены — границы секций.
 *
 * Чистый TypeScript без Node и DOM: на вход PCM, на выход — объект Analysis для документа.
 */
import type { AnalysisT } from '../schema.js';
import { detectBands, type Onset, type Sensitivity } from './onsets.js';

export interface AnalyzeOptions {
  minBpm?: number;
  maxBpm?: number;
  beatsPerBar?: number;
  /** Чувствительность полос 0…1 (0.5 — по умолчанию). */
  sensitivity?: Sensitivity;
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

/**
 * Темп по автокорреляции общей функции ударов: не зависит от того, правильно ли удар отнесён к бочке или снейру.
 * Кандидат T оценивается вместе с кратными (2T, 3T, 4T) — так выигрывает период, на котором держится вся сетка;
 * мягкое предпочтение темпов 80–160. Затем точная подстройка по фазе всех ударов.
 */
function acfTempo(odf: Float32Array, hop: number, main: Onset[], all: Onset[], minBpm: number, maxBpm: number): { bpm: number; r: number; phase: number } | null {
  const n = odf.length;
  if (n < 400) return null;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += odf[i]!;
  mean /= n;
  const x = Float32Array.from(odf, (v) => v - mean);
  const maxLag = Math.min(n - 1, Math.round(((60 / minBpm) * 4) / hop) + 2);
  const acf = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) { let s = 0; for (let i = 0; i + lag < n; i++) s += x[i]! * x[i + lag]!; acf[lag] = s / (n - lag); }
  const at = (sec: number) => { const l = sec / hop, i = Math.floor(l), f = l - i; return i + 1 <= maxLag ? acf[i]! * (1 - f) + acf[i + 1]! * f : 0; };
  const harm: { bpm: number; h: number }[] = [];
  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.1) { const P = 60 / bpm; harm.push({ bpm, h: at(P) + 0.5 * at(2 * P) + 0.33 * at(3 * P) + 0.25 * at(4 * P) }); }
  const hMax = Math.max(...harm.map((c) => c.h));
  if (hMax <= 0) return null;
  // кандидаты — пики автокорреляции; из них тот, на чью сетку лучше ложатся бочка и снейр (бит, а не половина или удвоение)
  const cands = harm.filter((c, i) => c.h >= hMax * 0.5 && c.h >= (harm[i - 1]?.h ?? -Infinity) && c.h >= (harm[i + 1]?.h ?? -Infinity));
  const ref = main.length >= 8 ? main : all;
  let best = { bpm: cands[0]?.bpm ?? 120, score: -Infinity };
  for (const c of cands) {
    const r = vectorStrength(ref, 60 / c.bpm).r;
    const prior = Math.exp(-0.5 * (Math.log2(c.bpm / 115) / 1.5) ** 2);
    const score = r * Math.sqrt(c.h / hMax) * prior;
    if (score > best.score) best = { bpm: c.bpm, score };
  }
  // точнее — по фазе всех ударов около найденного темпа
  let bpm = best.bpm, top = vectorStrength(all, 60 / bpm).r;
  for (let b = best.bpm - 0.6; b <= best.bpm + 0.6; b += 0.002) { const r = vectorStrength(all, 60 / b).r; if (r > top) { top = r; bpm = b; } }
  // целый BPM, если он почти так же хорошо ложится: треки почти всегда в целом темпе
  const whole = Math.round(bpm);
  if (Math.abs(whole - bpm) < 0.08 && vectorStrength(all, 60 / whole).r >= top * 0.97) bpm = whole;
  const { phase } = vectorStrength(all, 60 / bpm);
  return { bpm: Math.round(bpm * 100) / 100, r: vectorStrength(ref, 60 / bpm).r, phase };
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

  const { kick, snare, hat, bass, odf, hop } = detectBands(samples, sampleRate, opts.sensitivity);

  const main = [...kick, ...snare].sort((a, b) => a.t - b.t);
  // сила ударов разных полос несравнима — для фазы и подстройки темпа у всех вес 1 (хэты — 0.5)
  const all = [...main.map((o) => ({ t: o.t, strength: 1 })), ...hat.map((o) => ({ t: o.t, strength: 0.5 }))].sort((a, b) => a.t - b.t);
  const tempo = main.length + hat.length >= 8 ? acfTempo(odf, hop, main, all, minBpm, maxBpm) ?? findTempo(all, minBpm, maxBpm) : null;
  const round = (xs: Onset[]) => xs.map((o) => Math.round(o.t * 10000) / 10000);

  if (!tempo) {
    warnings.push('ритм не найден — похоже на SFX, речь или тишину; сетку лучше задать вручную или tap tempo');
    return {
      analysis: { bpm: 120, downbeat: 0, beatsPerBar: bpb, onsets: { kick: round(kick), snare: round(snare), hat: round(hat), bass: round(bass) }, sections: [{ t: 0, label: 'Часть 1' }] },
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
    if (Math.abs(o.t - (b0 + k * P)) < P * 0.15) cls[((k % bpb) + bpb) % bpb]! += o.level ?? o.strength;
  }
  const c = cls.indexOf(Math.max(...cls));
  // самая ранняя первая доля; фаза около нуля может завернуться на почти целую долю — тогда чуть ниже нуля значит 0
  let d = b0 + c * P;
  while (d - P * bpb > -0.03) d -= P * bpb;
  const downbeat = Math.round(Math.max(0, d) * 10000) / 10000;

  const barStarts: number[] = [];
  for (let t = downbeat; t < duration; t += P * bpb) barStarts.push(t);
  const envAll = envelopeDb(samples, sampleRate, 20);
  const sections = findSections([kick, snare, hat, bass], envAll, barStarts, duration);

  const confidence = Math.max(0, Math.min(1, tempo.r * Math.min(1, (main.length + hat.length / 2) / 32)));
  if (confidence < 0.35) warnings.push('ритм найден неуверенно — проверь сетку на слух и поправь downbeat или BPM');

  return {
    analysis: { bpm: tempo.bpm, downbeat, beatsPerBar: bpb, onsets: { kick: round(kick), snare: round(snare), hat: round(hat), bass: round(bass) }, sections },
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
