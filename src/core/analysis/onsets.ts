/**
 * Удары по полосам через спектральный поток (STFT), устойчиво к плотному миксу.
 *
 * Почему не громкость полосы: в современном треке низ почти всегда занят басом и хвостами 808 —
 * громкость полосы бочки почти не растёт на ударе. Поток считает рост энергии по каждой частоте отдельно
 * (с поправкой на соседние частоты и кадры, как SuperFlux), поэтому новая нота или удар видны, даже если общий уровень тот же.
 *
 * Полосы: низ 30–160 Гц (бочка и бас), середина 1–5 кГц (снейр, щелчок бочки), верх 7–16 кГц (хэты).
 * Бочка или бас на низу различаются по трём признакам: щелчок в середине, спад высоты тона (свип), быстрый спад энергии.
 * Снейр — всплеск середины, который не гаснет за 30 мс (щелчок бочки гаснет) и не тонет в верхах (хэты).
 */

/** strength — сила всплеска (для порогов); level — громкость удара (линейно), для поиска первой доли. */
export interface Onset { t: number; strength: number; level?: number }
export interface BandOnsets {
  kick: Onset[]; snare: Onset[]; hat: Onset[]; bass: Onset[];
  /** Общая функция ударов (поток полос, нормированный по медиане) с шагом hop — для темпа. */
  odf: Float32Array;
  hop: number;
}
/** Чувствительность 0…1 (0.5 — по умолчанию): выше — находит тише и больше. */
export interface Sensitivity { kick?: number; snare?: number; hat?: number; bass?: number }

const N = 2048;

/* ───────────── БПФ ───────────── */

function makeFft(n: number) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let x = i, r = 0; for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < n; i++) { const j = rev[i]!; if (j > i) { let t = re[i]!; re[i] = re[j]!; re[j] = t; t = im[i]!; im[i] = im[j]!; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b]! * cos[k]! - im[b]! * sin[k]!, ti = re[b]! * sin[k]! + im[b]! * cos[k]!;
          re[b] = re[a]! - tr; im[b] = im[a]! - ti; re[a]! += tr; im[a]! += ti;
        }
      }
    }
  };
}

/* ───────────── Признаки по кадрам ───────────── */

interface Features {
  hop: number; sr: number; frames: number;
  /** Поток (рост) по полосам. */
  fLow: Float32Array; fMid: Float32Array; fHigh: Float32Array;
  /** Энергия по полосам (лог). */
  eLow: Float32Array; eMid: Float32Array; eHigh: Float32Array;
  /** Центр масс спектра низа, Гц. */
  cLow: Float32Array;
}

function features(x: Float32Array, sr: number): Features {
  const hop = Math.max(1, Math.round(sr * 0.005));
  const frames = Math.max(0, Math.floor((x.length - N) / hop) + 1);
  const fft = makeFft(N);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const bin = (hz: number) => Math.max(1, Math.min(N / 2 - 1, Math.round((hz * N) / sr)));
  const [l0, l1] = [bin(30), bin(160)], [m0, m1] = [bin(1000), bin(5000)], [h0, h1] = [bin(7000), bin(16000)];
  const K = h1 + 2;
  const re = new Float64Array(N), im = new Float64Array(N);
  // кольцо из трёх прошлых лог-спектров (для сравнения с кадром n−2 с максимумом по соседним частотам)
  const ring = [new Float32Array(K), new Float32Array(K), new Float32Array(K)];
  const f: Features = {
    hop, sr, frames,
    fLow: new Float32Array(frames), fMid: new Float32Array(frames), fHigh: new Float32Array(frames),
    eLow: new Float32Array(frames), eMid: new Float32Array(frames), eHigh: new Float32Array(frames), cLow: new Float32Array(frames),
  };
  const norm = 2 / N;
  for (let n = 0; n < frames; n++) {
    const o = n * hop;
    for (let i = 0; i < N; i++) { re[i] = x[o + i]! * win[i]!; im[i] = 0; }
    fft(re, im);
    const cur = ring[n % 3]!, ref = ring[(n + 1) % 3]!; // ref — кадр n−2
    let el = 0, em = 0, eh = 0, cw = 0;
    for (let k = 1; k < K; k++) {
      const mag = Math.hypot(re[k]!, im[k]!) * norm;
      cur[k] = Math.log1p(1000 * mag);
      const p = mag * mag;
      if (k >= l0 && k <= l1) { el += p; cw += p * (k * sr) / N; }
      else if (k >= m0 && k <= m1) em += p;
      else if (k >= h0 && k <= h1) eh += p;
    }
    let fl = 0, fm = 0, fh = 0;
    if (n >= 2) {
      for (let k = 1; k < K - 1; k++) {
        const prev = Math.max(ref[k - 1]!, ref[k]!, ref[k + 1]!);
        const d = cur[k]! - prev;
        if (d <= 0) continue;
        if (k >= l0 && k <= l1) fl += d; else if (k >= m0 && k <= m1) fm += d; else if (k >= h0 && k <= h1) fh += d;
      }
    }
    // нормировка на число частот в полосе — полосы сравнимы между собой
    f.fLow[n] = fl / (l1 - l0 + 1); f.fMid[n] = fm / (m1 - m0 + 1); f.fHigh[n] = fh / (h1 - h0 + 1);
    f.eLow[n] = 10 * Math.log10(el + 1e-12); f.eMid[n] = 10 * Math.log10(em + 1e-12); f.eHigh[n] = 10 * Math.log10(eh + 1e-12);
    f.cLow[n] = el > 1e-12 ? cw / el : 0;
  }
  return f;
}

/* ───────────── Пики потока ───────────── */

function median(a: ArrayLike<number>): number {
  const s = Array.from(a).sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

/**
 * Пики: локальный максимум в ±peakMs, выше скользящего среднего ×1.3 и выше «пола» — медианы ненулевого потока × k.
 * Чувствительность двигает «пол» в 4 раза в каждую сторону.
 */
function peaks(odf: Float32Array, hopS: number, opt: { k: number; sens: number; peakMs: number; minMs: number }): { n: number; s: number }[] {
  const n = odf.length;
  const nz = Array.from(odf).filter((v) => v > 1e-6);
  const floor = median(nz) * opt.k * 4 ** ((0.5 - opt.sens) * 2);
  const W = Math.round(0.1 / hopS), pk = Math.max(1, Math.round(opt.peakMs / 1000 / hopS));
  // скользящее среднее префиксными суммами
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i]! + odf[i]!;
  const out: { n: number; s: number }[] = [];
  let last = -Infinity;
  for (let i = 1; i < n - 1; i++) {
    const v = odf[i]!;
    if (v < floor) continue;
    const a = Math.max(0, i - W), b = Math.min(n, i + W + 1);
    if (v < 1.3 * ((pre[b]! - pre[a]!) / (b - a))) continue;
    let isMax = true;
    for (let j = Math.max(0, i - pk); j <= Math.min(n - 1, i + pk); j++) if (odf[j]! > v || (odf[j] === v && j < i)) { isMax = false; break; }
    if (!isMax) continue;
    if ((i - last) * hopS * 1000 < opt.minMs) {
      if (v > out[out.length - 1]!.s) { out[out.length - 1] = { n: i, s: v }; last = i; }
      continue;
    }
    out.push({ n: i, s: v });
    last = i;
  }
  return out;
}

/** Максимум массива на отрезке кадров. */
const maxIn = (a: Float32Array, from: number, to: number) => { let m = -Infinity; for (let i = Math.max(0, from); i <= Math.min(a.length - 1, to); i++) m = Math.max(m, a[i]!); return m; };

export function detectBands(x: Float32Array, sr: number, sens: Sensitivity = {}): BandOnsets {
  const f = features(x, sr);
  const hopS = f.hop / sr;
  // кадр n покрывает [n·hop, n·hop + N]; поток растёт, когда удар входит в середину окна
  const t = (n: number) => Math.max(0, Math.round(((n * f.hop + N / 2) / sr + 0.013) * 10000) / 10000);
  /** Начало подъёма потока перед пиком (не дальше 40 мс назад): пик бывает поздним, если удар маскирует хвост. */
  const rise = (odf: Float32Array, n: number) => {
    const v = odf[n]!;
    let i = n;
    while (i > 0 && n - i < fr(40) && odf[i - 1]! > v * 0.35 && odf[i - 1]! <= odf[i]! * 1.05) i--;
    return i;
  };
  const fr = (ms: number) => Math.round(ms / 1000 / hopS);

  const pct = (xs: number[], q: number) => { const v = [...xs].sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * q))]! : 0; };
  const scale = (k: keyof Sensitivity) => 4 ** ((0.5 - (sens[k] ?? 0.5)) * 2);

  const low = peaks(f.fLow, hopS, { k: 1.5, sens: 0.5, peakMs: 30, minMs: 70 });
  const lowRef = pct(low.map((p) => p.s), 0.9);
  // низ: бочка и бас. Бочка — спад тона (свип) и/или быстрый спад энергии; бас — ровный тон и долгая нота
  const lowCls = low.map((p) => {
    const n = p.n;
    const jump = maxIn(f.eLow, n, n + fr(25)) - maxIn(f.eLow, n - fr(60), n - fr(20));
    const c0 = maxIn(f.cLow, n - fr(5), n + fr(5)), c1 = f.cLow[Math.min(f.frames - 1, n + fr(40))]!;
    const sweep = c0 > 0 ? c1 / c0 : 1;
    const decay = maxIn(f.eLow, n, n + fr(25)) - f.eLow[Math.min(f.frames - 1, n + fr(150))]!;
    const kickScore = (0.86 - sweep) * 10 + (decay - 1.5) * 0.6;
    return { ...p, jump, sweep, isKick: kickScore > 0.7 || sweep < 0.78 };
  }).filter((p) => p.jump >= -2); // низ не растёт — хвост или шум снейра

  // середина: снейр — всплеск, который держится (щелчок бочки гаснет за миллисекунды), не тонет в верхах
  // (у хэта середина намного тише верха) и гаснет за 120 мс (нота баса — нет); из таких — заметно сильные
  const midCand = peaks(f.fMid, hopS, { k: 1.5, sens: 0.5, peakMs: 30, minMs: 80 }).map((p) => {
    const peak = maxIn(f.eMid, p.n, p.n + fr(15));
    return { ...p, held: peak - f.eMid[Math.min(f.frames - 1, p.n + fr(35))]!, body: peak - maxIn(f.eHigh, p.n, p.n + fr(15)), fade: peak - f.eMid[Math.min(f.frames - 1, p.n + fr(120))]! };
  }).filter((p) => p.held < 4 && p.body > -14 && p.fade > 4);
  const midRef = pct(midCand.map((p) => p.s), 0.9);
  // новая нота баса в тот же момент даёт середине «ложный снейр» — такой засчитываем, только если он громкий
  const bassAt = (n: number) => lowCls.some((q) => !q.isKick && Math.abs(q.n - n) <= fr(15) && q.s >= lowRef * 0.4);
  const snareOk = midCand.filter((p) => p.s >= midRef * 0.55 * scale('snare') && (!bassAt(p.n) || p.s >= midRef * 0.85 * scale('snare')));
  const snare: Onset[] = snareOk.map((p) => ({ t: t(rise(f.fMid, p.n)), strength: p.s }));
  const snareFrames = snareOk.map((p) => p.n);

  const kick: Onset[] = [], bass: Onset[] = [], underSnare: Onset[] = [];
  for (const p of lowCls) {
    const o = { t: t(rise(f.fLow, p.n)), strength: p.s, level: 10 ** (maxIn(f.eLow, p.n, p.n + fr(25)) / 20) };
    const withSnare = snareFrames.some((m) => Math.abs(m - p.n) <= fr(15));
    if (p.isKick) {
      if (p.s < lowRef * 0.12 * scale('kick')) continue;
      // совпало со снейром: бочка, только если по силе как другие бочки (иначе это корпус снейра в низу)
      if (withSnare) underSnare.push({ ...o, sweep: p.sweep } as Onset); else kick.push(o);
    } else if (p.s >= lowRef * 0.12 * scale('bass') && !(withSnare && p.jump < 3)) bass.push(o);
  }
  const kickMed = median(kick.map((o) => o.strength));
  for (const o of underSnare as (Onset & { sweep: number })[]) {
    if (!kick.length || o.strength >= kickMed * 0.85 || (o.sweep < 0.88 && o.strength >= kickMed * 0.7)) kick.push({ t: o.t, strength: o.strength, level: o.level });
  }
  kick.sort((a, b) => a.t - b.t);

  // верх: хэты
  const hatCand = peaks(f.fHigh, hopS, { k: 1.5, sens: 0.5, peakMs: 12, minMs: 40 });
  const hatRef = pct(hatCand.map((p) => p.s), 0.9);
  const hat = hatCand.filter((p) => p.s >= hatRef * 0.15 * scale('hat')).map((p) => ({ t: t(rise(f.fHigh, p.n)), strength: p.s }));
  // общая функция ударов для поиска темпа: полосы приведены к одному масштабу
  const norm = (a: Float32Array) => { const m = median(Array.from(a).filter((v) => v > 1e-6)) || 1; return (i: number) => Math.min(8, a[i]! / m); };
  const nl = norm(f.fLow), nm = norm(f.fMid), nh = norm(f.fHigh);
  const odf = new Float32Array(f.frames);
  for (let i = 0; i < f.frames; i++) odf[i] = nl(i) + nm(i) + 0.5 * nh(i);
  return { kick, snare, hat, bass, odf, hop: hopS };
}
