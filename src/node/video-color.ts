/**
 * Цвет видео: как читать YUV файла и как его объявлять прокси. Один резолвер для экспорта (FFmpeg на оригинале) и превью
 * (Chromium на прокси), чтобы оба декодировали ОДНИМ способом:
 *  • матрица и диапазон берутся из тегов файла; если тега нет или он неполный — как делают плееры (mpv, QuickTime): ширина ≥ 1280
 *    или высота > 576 → BT.709, иначе BT.601; диапазон — limited (tv), для yuvj — full (pc);
 *  • FFmpeg без явных `in_color_matrix`/`in_range` для файла без тегов всегда берёт BT.601, а Chromium при неполном теге (только
 *    матрица) гадает по высоте — отсюда расхождение превью и экспорта;
 *  • прокси перекодируется в BT.709 limited с ПОЛНЫМИ тегами — Chromium такой клип декодирует однозначно.
 * Примари и передаточная функция не пересчитываются нигде (ни в Chromium, ни в FFmpeg-пути): это общее и измеримое свойство обоих путей.
 * HDR (PQ/HLG) не трогаем: прежнее поведение, не проверялось.
 */

export type SwsMatrix = 'bt709' | 'smpte170m' | 'bt470' | 'fcc' | 'smpte240m' | 'bt2020';

export interface VideoColor {
  /** Файл хранит YUV (иначе RGB/gray: матрица при чтении не нужна). */
  yuv: boolean;
  matrix: SwsMatrix;
  range: 'tv' | 'pc';
  /** Матрица/диапазон не были объявлены в файле — взяты по размеру кадра. */
  guessed: { matrix: boolean; range: boolean };
  /** PQ или HLG: не трогаем. */
  hdr: boolean;
}

const MATRIX_NAMES: Record<string, SwsMatrix | undefined> = {
  bt709: 'bt709', smpte170m: 'smpte170m', bt470bg: 'bt470', fcc: 'fcc', smpte240m: 'smpte240m', bt2020nc: 'bt2020', bt2020c: 'bt2020',
};
const COLOUR_TOKEN = /^(bt709|bt470bg|bt470m|smpte170m|smpte240m|bt2020nc|bt2020c|bt2020|fcc|gbr|ycgco|unknown|ictcp|smpte2085|reserved|chroma-derived-nc|chroma-derived-c|smpte428|smpte431|smpte432|film|ebu3213)(\/[\w-]+){0,2}$/;

/** Разбор строки видеопотока из вывода `ffmpeg -i`: `Video: h264 (High), yuv420p(tv, bt709/bt709/bt709, progressive), 640x360, …`. */
export function parseVideoColor(stderr: string): VideoColor | null {
  const video = /Stream #\d+:\d+[^\n]*?: Video: ([^\n]*)/.exec(stderr);
  if (!video) return null;
  const parts = topLevelParts(video[1]!);
  const pixPart = parts[1] ?? '';
  const pix = pixPart.split('(')[0]!.trim();
  const inner = /\(([^)]*)\)/.exec(pixPart)?.[1] ?? '';
  const tokens = inner.split(',').map((t) => t.trim()).filter(Boolean);
  const size = parts.map((p) => /^(\d+)x(\d+)/.exec(p)).find(Boolean);
  const w = size ? Number(size[1]) : 0, h = size ? Number(size[2]) : 0;
  const yuv = /^(yuv|yuvj|yuva|nv\d|p0\d\d|p2\d\d|p4\d\d|gray|ya\d|y\d)/.test(pix) && !/^(gbr|rgb|bgr|argb|abgr|bgra|rgba)/.test(pix);
  const rangeTok = tokens.find((t) => t === 'tv' || t === 'pc');
  const colourTok = tokens.find((t) => COLOUR_TOKEN.test(t));
  const names = colourTok ? colourTok.split('/') : [];
  const matrixKnown = names[0] ? MATRIX_NAMES[names[0]] : undefined;
  const trc = names.length === 3 ? names[2]! : names[0] ?? '';
  const hdr = trc === 'smpte2084' || trc === 'arib-std-b67';
  const hd = w >= 1280 || h > 576;
  const range: 'tv' | 'pc' = rangeTok ? (rangeTok as 'tv' | 'pc') : pix.startsWith('yuvj') ? 'pc' : 'tv';
  return {
    yuv, hdr, range,
    matrix: matrixKnown ?? (hd ? 'bt709' : 'smpte170m'),
    guessed: { matrix: !matrixKnown, range: !rangeTok && !pix.startsWith('yuvj') },
  };
}

function topLevelParts(s: string): string[] {
  const out: string[] = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++; else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Опции фильтра `scale` для ЧТЕНИЯ файла: явная матрица и диапазон вместо умолчания «BT.601». Для RGB и HDR — пусто. */
export function scaleInputOptions(c: VideoColor | null): string {
  return c && c.yuv && !c.hdr ? `:in_color_matrix=${c.matrix}:in_range=${c.range}` : '';
}

/** Опции `scale` для прокси: читаем как в экспорте и переводим в BT.709 limited (RGB-источник тоже получает BT.709, а не умолчание BT.601). */
export function scaleProxyOptions(c: VideoColor | null): string {
  if (c?.hdr) return '';
  return `${scaleInputOptions(c)}:out_color_matrix=bt709:out_range=tv`;
}

/** Теги кодировщика прокси: полные, чтобы Chromium не гадал. */
export const PROXY_COLOR_TAGS = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
