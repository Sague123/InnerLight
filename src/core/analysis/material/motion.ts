/**
 * Изменения картинки по кадрам: смена сцены, вспышка, всплеск движения.
 *
 * Кадры подаются по одному (push) маленькими — серый или RGBA, например 64×36. Память: один предыдущий кадр
 * и несколько чисел на кадр, так что 300 fps и 10 минут — это несколько мегабайт.
 * Время кадра k — k / fps (момент, с которого кадр на экране), как во всём приложении.
 */
import { round4, type Refusal } from './types.js';

export type MotionType = 'scene-change' | 'flash' | 'motion';
export interface MotionEvent { type: MotionType; time: number; range: [number, number]; strength: number; confidence: number }
export interface MotionResult { events: MotionEvent[]; frames: number; refusal: Refusal | null }

export interface MotionOptions { maxFrames?: number }

const BINS = 32;

export function createMotionAnalyzer(fps: number, width: number, height: number, o: MotionOptions = {}) {
  const px = width * height, maxFrames = o.maxFrames ?? 400_000;
  if (!(fps > 0) || !(px > 0)) throw new Error('анализ движения: нужны fps и размер кадра');
  let prev: Uint8Array | null = null, prevHist = new Float64Array(BINS), count = 0, over = false;
  let cap = 1024;
  let diff: Float32Array = new Float32Array(cap), jump: Float32Array = new Float32Array(cap), luma: Float32Array = new Float32Array(cap);
  const widen = (a: Float32Array) => { const next = new Float32Array(cap); next.set(a); return next; };
  const grow = () => { cap *= 2; diff = widen(diff); jump = widen(jump); luma = widen(luma); };

  return {
    /** Кадр: px байт (серый) или px×4 (RGBA). Возвращает false, когда достигнут предел кадров. */
    push(frame: Uint8Array): boolean {
      if (count >= maxFrames) { over = true; return false; }
      const gray = new Uint8Array(px);
      if (frame.length === px) gray.set(frame);
      else if (frame.length === px * 4) for (let i = 0; i < px; i++) gray[i] = (frame[i * 4]! * 54 + frame[i * 4 + 1]! * 183 + frame[i * 4 + 2]! * 19) >> 8;
      else throw new Error(`анализ движения: кадр ${frame.length} байт, ожидалось ${px} или ${px * 4}`);
      if (count >= cap) grow();
      const hist = new Float64Array(BINS);
      let sum = 0, d = 0;
      for (let i = 0; i < px; i++) {
        const v = gray[i]!;
        sum += v; hist[v >> 3]!++;
        if (prev) d += Math.abs(v - prev[i]!);
      }
      let h = 0;
      if (prev) for (let b = 0; b < BINS; b++) h += Math.abs(hist[b]! - prevHist[b]!);
      diff[count] = prev ? d / px / 255 : 0;
      jump[count] = h / px / 2;
      luma[count] = sum / px / 255;
      prev = gray; prevHist = hist; count++;
      return true;
    },

    finish(): MotionResult {
      const refuse = (code: Refusal['code'], message: string): MotionResult => ({ events: [], frames: count, refusal: { code, input: 'video', message } });
      if (over) return refuse('too_long', `кадров больше ${maxFrames} — разбей на части`);
      if (count < 3) return refuse('no_video', 'кадров слишком мало для сравнения');
      let max = 0;
      for (let i = 1; i < count; i++) max = Math.max(max, diff[i]!);
      if (max < 0.004) return refuse('static_video', 'картинка не меняется — по видео искать нечего');

      // порог местный: в 1,5 раза выше третьего по величине изменения в ±1 с (без ±100 мс вокруг). Так повторяющиеся
      // ступеньки панорамы, дубли кадров и сплошное движение поднимают порог сами, а одиночный рывок — нет
      const span = Math.max(2, Math.round(fps)), skip = Math.max(1, Math.round(0.1 * fps));
      const top = new Float64Array(3);
      const threshold = (k: number) => {
        top.fill(0);
        for (let j = Math.max(1, k - span); j <= Math.min(count - 1, k + span); j++) {
          const v = diff[j]!;
          if (Math.abs(j - k) <= skip || v <= top[0]!) continue;
          let i = 0;
          while (i < 2 && v > top[i + 1]!) { top[i] = top[i + 1]!; i++; }
          top[i] = v;
        }
        return Math.max(0.02, 1.5 * top[0]!);
      };
      const near = Math.max(1, Math.round(0.15 * fps));
      const t = (k: number) => round4(k / fps);
      const events: MotionEvent[] = [];
      const used = new Uint8Array(count);
      const conf = (x: number) => Math.round(Math.max(0.2, Math.min(0.55, x)) * 100) / 100;

      // вспышка: яркость подскочила и вернулась за 150 мс
      for (let k = 1; k < count; k++) {
        if (used[k]) continue;
        const rise = luma[k]! - luma[k - 1]!;
        if (rise < 0.06) continue;
        let back = -1;
        for (let j = k + 1; j < Math.min(count, k + near + 1); j++) if (luma[j]! - luma[k - 1]! < rise * 0.35) { back = j; break; }
        if (back < 0) continue;
        for (let j = k; j <= back; j++) used[j] = 1;
        events.push({ type: 'flash', time: t(k), range: [t(k), t(back)], strength: round4(rise), confidence: conf(0.3 + rise) });
      }
      // смена сцены: один кадр резко отличается, гистограмма другая, дальше снова спокойно
      for (let k = 1; k < count; k++) {
        if (used[k] || diff[k]! < 0.08 || jump[k]! < 0.3) continue;
        const next = k + 1 < count ? diff[k + 1]! : 0, before = diff[k - 1]!;
        if (next > diff[k]! / 3 || before > diff[k]! / 3) continue;
        used[k] = 1;
        events.push({ type: 'scene-change', time: t(k), range: [t(k), t(k)], strength: round4(jump[k]!), confidence: conf(0.55) });
      }
      // движение: изменение выше фона; соседние кадры — одно событие
      const gapF = Math.max(1, Math.round(0.1 * fps));
      for (let k = 1; k < count; k++) {
        if (used[k] || diff[k]! <= 0.02) continue;
        const thr = threshold(k);
        if (diff[k]! <= thr) continue;
        let end = k, top = diff[k]!;
        for (let j = k + 1; j < count && j - end <= gapF; j++) if (!used[j] && diff[j]! > thr) { end = j; top = Math.max(top, diff[j]!); }
        // движение, идущее дольше полсекунды, — не акцент (панорама, бег)
        if ((end - k + 1) / fps <= 0.5) events.push({ type: 'motion', time: t(k), range: [t(k), t(end)], strength: round4(top), confidence: conf(0.2 + (top - thr) * 2) });
        k = end;
      }
      events.sort((a, b) => a.time - b.time);
      return { events, frames: count, refusal: null };
    },
  };
}
