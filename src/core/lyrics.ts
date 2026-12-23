/**
 * Текст песни: разбор вставленного текста на слова и строки, раскладка по долям,
 * какой текст показывает слой, привязанный к словам. Сами слова человек вставляет сам —
 * в репозитории только заглушки.
 */
import type { GridT, ProjectDoc, WordT } from './schema.js';
import { beatLength, resolveTime, type TimeContext } from './time.js';

export interface ParsedWord { text: string; accent: boolean; line: number }

/** Строки → слова. Пустые строки пропускаются; *слово* — акцент (звёздочки в тексте остаются как разметка). */
export function parseLyrics(src: string): ParsedWord[] {
  const out: ParsedWord[] = [];
  let line = 0;
  for (const raw of src.replace(/\r\n?/g, '\n').split('\n')) {
    const words = raw.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    for (const w of words) out.push({ text: w.slice(0, 200), accent: /^\*.+\*[.,!?…:;»"']*$/.test(w), line });
    line++;
  }
  return out;
}

/** Слово без разметки для показа. */
export const plain = (text: string) => text.replace(/\*/g, '');

/**
 * Раскладка по долям: с доли start каждое слово — на step долей, между строками — пауза lineGap долей.
 * Время слов — в долях, чтобы при правке темпа текст ехал вместе с сеткой.
 */
export function layoutByBeats(words: ParsedWord[], grid: GridT, startSec: number, step = 1, lineGap = 1): { t: { beat: number }; d: number; text: string; accent: boolean; line: number }[] {
  const P = beatLength(grid.bpm);
  let beat = Math.round(((startSec - grid.downbeat) / P) * 1000) / 1000;
  return words.map((w, i) => {
    if (i > 0 && w.line !== words[i - 1]!.line) beat += lineGap;
    const r = { t: { beat: Math.round(beat * 1000) / 1000 }, d: Math.round(step * P * 0.95 * 10000) / 10000, text: w.text, accent: w.accent, line: w.line };
    beat += step;
    return r;
  });
}

/**
 * Раскладка по нажатиям (тап под музыку): моменты taps — начала слов по порядку.
 * Длина слова — до следующего нажатия (не дольше maxD), у последнего в строке — maxD/2.
 */
export function layoutByTaps(words: ParsedWord[], taps: number[], maxD = 1.2): { t: { s: number }; d: number; text: string; accent: boolean; line: number }[] {
  const n = Math.min(words.length, taps.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const w = words[i]!, t = taps[i]!, next = taps[i + 1];
    const sameLine = i + 1 < words.length && words[i + 1]!.line === w.line;
    const d = next !== undefined && sameLine ? Math.min(maxD, Math.max(0.05, next - t)) : maxD / 2;
    out.push({ t: { s: Math.round(t * 10000) / 10000 }, d: Math.round(d * 10000) / 10000, text: w.text, accent: w.accent, line: w.line });
  }
  return out;
}

/**
 * Что показывает текстовый слой со ссылкой на слова в момент t:
 * lyric:<id> — одно слово; lyric:line — вся текущая строка; lyric:build — строка, слова появляются по мере пения.
 * Текущая строка — та, чьё последнее начавшееся слово не позже t (держится до следующей). null — не ссылка на слова.
 */
export function lyricText(doc: Pick<ProjectDoc, 'words'>, tc: TimeContext, source: string | null, t: number): string | null {
  if (!source?.startsWith('lyric:')) return null;
  const what = source.slice(6);
  if (what !== 'line' && what !== 'build') return plain(doc.words.find((w) => w.id === what)?.text ?? '');
  return currentLine(doc, tc, t).filter((x) => what === 'line' || x.s <= t + 1e-6).map((x) => plain(x.w.text)).join(' ');
}

/** Слова текущей строки с моментами (пусто — первое слово ещё впереди). */
function currentLine(doc: Pick<ProjectDoc, 'words'>, tc: TimeContext, t: number): { w: WordT; s: number }[] {
  const timed = doc.words.map((w) => ({ w, s: resolveTime(tc, w.t) })).sort((a, b) => a.s - b.s);
  let cur = -1;
  for (let i = 0; i < timed.length; i++) if (timed[i]!.s <= t + 1e-6) cur = i;
  if (cur < 0) return [];
  const lineOf = (x: { w: WordT }, i: number) => x.w.line ?? lineByGap(timed, i);
  const line = lineOf(timed[cur]!, cur);
  return timed.filter((x, i) => lineOf(x, i) === line);
}

/** Моменты слов текущей строки. */
export const lineTimes = (doc: Pick<ProjectDoc, 'words'>, tc: TimeContext, t: number): number[] => currentLine(doc, tc, t).map((x) => x.s);

/** Для слов без номера строки (старые проекты): новая строка после паузы больше секунды. */
function lineByGap(timed: { w: WordT; s: number }[], i: number): number {
  let line = 0;
  for (let k = 1; k <= i; k++) if (timed[k]!.s - (timed[k - 1]!.s + timed[k - 1]!.w.d) > 1) line++;
  return line;
}
