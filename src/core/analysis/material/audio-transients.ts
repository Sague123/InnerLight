/**
 * Широкополосные транзиенты в звуке игрового клипа.
 *
 * Почему не detectBands из onsets.ts: он настроен на музыку (полосы бочки, снейра, хэтов), его порог — от медианы потока,
 * так что на ровном шуме он всё равно что-то находит. Здесь нужен обратный характер: молчать, пока нет резкого подъёма
 * над местным фоном, и давать время с точностью до миллисекунд. Для музыки по-прежнему используется готовый анализ.
 *
 * Метод: громкость (RMS) по кадрам 1 мс; фон — медиана предыдущих 100 мс; кандидат — подъём на riseDb над фоном
 * и скачок не меньше 9 дБ за последние 5 мс.
 * Память: один float на миллисекунду.
 */
import { round4, type Refusal } from './types.js';

export interface TransientOptions {
  /** Подъём над местным фоном, дБ. */
  riseDb?: number;
  /** Тише этого (дБFS) — не событие. */
  floorDb?: number;
  /** Всплески ближе этого объединяются в одно событие (очередь), с. */
  burstGap?: number;
  /** Больше стольких событий в секунду в среднем — отказ: это не отдельные акценты (музыка, речь, сплошной бой). */
  maxPerSecond?: number;
  /** Защита памяти: дольше этого не анализируем, с. */
  maxDuration?: number;
}

export interface Transient {
  time: number;
  range: [number, number];
  count: number;
  /** Наибольший подъём над фоном, дБ. */
  riseDb: number;
  peakDb: number;
  confidence: number;
}

export interface TransientResult { transients: Transient[]; refusal: Refusal | null }

const refuse = (code: Refusal['code'], message: string): TransientResult => ({ transients: [], refusal: { code, input: 'audio', message } });

export function detectTransients(samples: Float32Array, sampleRate: number, o: TransientOptions = {}): TransientResult {
  const riseMin = o.riseDb ?? 15, floorDb = o.floorDb ?? -45, gap = o.burstGap ?? 0.2;
  const maxRate = o.maxPerSecond ?? 4, maxDur = o.maxDuration ?? 1200;
  if (!(sampleRate >= 8000) || !samples.length) return refuse('no_audio', 'звука нет или частота дискретизации не годится');
  const duration = samples.length / sampleRate;
  if (duration > maxDur) return refuse('too_long', `звук длиннее ${maxDur} с — разбей на части`);

  let peak = 0;
  for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]!); if (a > peak) peak = a; }
  if (!(peak >= 10 ** (-50 / 20))) return refuse('silence', 'тишина (пик ниже −50 дБFS): акценты искать не по чему');

  const hop = sampleRate / 1000, n = Math.max(1, Math.floor(samples.length / hop));
  const env = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const a = Math.floor(k * hop), b = Math.min(samples.length, Math.floor((k + 1) * hop));
    let s = 0;
    for (let i = a; i < b; i++) s += samples[i]! * samples[i]!;
    env[k] = 10 * Math.log10(s / Math.max(1, b - a) + 1e-12);
  }

  // скользящая медиана фона гистограммой (шаг 0.5 дБ): 100 кадров до текущего; в начале файла фон — тишина
  const BIN = 0.5, LOW = -120, BINS = 260, W = 100;
  const hist = new Int32Array(BINS);
  const binOf = (db: number) => Math.max(0, Math.min(BINS - 1, Math.floor((db - LOW) / BIN)));
  hist[0] = W;
  const background = () => {
    let c = 0;
    for (let b = 0; b < BINS; b++) { c += hist[b]!; if (c >= W / 2) return LOW + (b + 0.5) * BIN; }
    return 0;
  };

  const found: { k: number; end: number; rise: number; peak: number }[] = [];
  let busyUntil = -1;
  for (let k = 0; k < n; k++) {
    const e = env[k]!;
    if (k > busyUntil && e >= floorDb) {
      const bg = background();
      // и резкий скачок к только что бывшему уровню: иначе затухающий хвост прошлого всплеска считался бы новым
      let before = k > 0 ? Infinity : -120;
      for (let j = Math.max(0, k - 5); j < k; j++) before = Math.min(before, env[j]!);
      if (e - bg >= riseMin && e - before >= 9) {
        let top = e, topAt = k;
        for (let j = k + 1; j < Math.min(n, k + 20); j++) if (env[j]! > top) { top = env[j]!; topAt = j; }
        let end = topAt;
        while (end + 1 < n && end - k < 300 && env[end + 1]! > Math.max(bg + 6, top - 20)) end++;
        found.push({ k, end, rise: top - bg, peak: top });
        // пока всплеск не затух, новым он не считается
        busyUntil = Math.max(k + 30, end);
      }
    }
    hist[binOf(k >= W ? env[k - W]! : LOW)]!--;
    hist[binOf(e)]!++;
  }

  if (!found.length) return refuse('noise', 'резких всплесков над фоном нет — ровный звук или шум; акценты не выделить');

  // уточнить начало до сэмпла: первый, что достигает 30 % пика окна
  const onset = (k: number) => {
    const a = Math.max(0, Math.floor((k - 1) * hop)), b = Math.min(samples.length, Math.floor((k + 4) * hop));
    let m = 0;
    for (let i = a; i < b; i++) m = Math.max(m, Math.abs(samples[i]!));
    for (let i = a; i < b; i++) if (Math.abs(samples[i]!) >= 0.3 * m) return i / sampleRate;
    return (k * hop) / sampleRate;
  };

  const groups: { time: number; last: number; end: number; count: number; rise: number; peak: number }[] = [];
  for (const f of found) {
    const t = onset(f.k), end = ((f.end + 1) * hop) / sampleRate;
    const g = groups.at(-1);
    if (g && t - g.last <= gap) { g.last = t; g.end = Math.max(g.end, end); g.count++; g.rise = Math.max(g.rise, f.rise); g.peak = Math.max(g.peak, f.peak); }
    else groups.push({ time: t, last: t, end, count: 1, rise: f.rise, peak: f.peak });
  }
  if (groups.length > maxRate * Math.max(3, duration)) {
    return refuse('too_dense', `всплесков слишком много (${groups.length} за ${duration.toFixed(1)} с) — это не отдельные акценты; похоже на музыку, речь или сплошной бой`);
  }

  return {
    refusal: null,
    transients: groups.map((g) => ({
      time: round4(g.time),
      range: [round4(g.time), round4(g.end)],
      count: g.count,
      riseDb: Math.round(g.rise * 10) / 10,
      peakDb: Math.round(g.peak * 10) / 10,
      // 15 дБ над фоном — слабый кандидат (0.3), 40 дБ и выше — потолок эвристики (0.65)
      confidence: Math.round(Math.max(0.3, Math.min(0.65, 0.3 + ((g.rise - 15) / 25) * 0.35)) * 100) / 100,
    })),
  };
}
