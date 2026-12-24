/**
 * Лаборатория согласования декодов видео (preview / prerender / export): клипы с цветными плашками в разных цветовых
 * профилях. Истина — исходный RGB плашек: клип кодируется из него объявленной матрицей и диапазоном, и любой
 * корректный декод обязан вернуть те же цвета (с точностью до сжатия и округления).
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpeg } from './matte-helpers.js';

export const COLORS = ['#00B140', '#0047BB', '#E5C814', '#C73CA0', '#FF0000', '#00FF00', '#808080', '#202020', '#EBEBEB', '#000000', '#FFFFFF', '#C68642'];
export const rgbOf = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const hexOf = (c: number[]) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
/** Центр плашки i в сетке 4×3 кадра w×h (px). */
export const centre = (w: number, h: number, i: number): [number, number] => [Math.round(((i % 4) + 0.5) * (w / 4)), Math.round((Math.floor(i / 4) + 0.5) * (h / 3))];
/** Центры плашек в долях кадра. */
export const centreFrac = (i: number): [number, number] => [((i % 4) + 0.5) / 4, (Math.floor(i / 4) + 0.5) / 3];

export function platesPpm(w: number, h: number): Buffer {
  const b = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b.set(rgbOf(COLORS[Math.floor(y / (h / 3)) * 4 + Math.floor(x / (w / 4))]!), (y * w + x) * 3);
  return Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), b]);
}

export interface Profile {
  id: string;
  w?: number; h?: number;
  /** Матрица, которой плашки переведены в YUV (и которую клип объявляет, если tags ≠ 'none'). */
  matrix: 'bt709' | 'smpte170m' | 'bt470bg' | 'bt2020nc';
  range: 'tv' | 'pc';
  /** full — матрица, примари, передача и диапазон; none — ничего не объявлено; matrix — только матрица; range — только диапазон. */
  tags: 'full' | 'none' | 'matrix' | 'range';
  pix?: string;
  codec?: string;
  trc?: string;
  primaries?: string;
}

export const PROFILES: Profile[] = [
  { id: 'bt709-tv', matrix: 'bt709', range: 'tv', tags: 'full' },
  { id: 'bt709-pc', matrix: 'bt709', range: 'pc', tags: 'full' },
  { id: 'bt601-tv', matrix: 'smpte170m', range: 'tv', tags: 'full' },
  { id: 'bt470bg-tv', matrix: 'bt470bg', range: 'tv', tags: 'full' },
  { id: 'bt709-tv-matrix-only', matrix: 'bt709', range: 'tv', tags: 'matrix' },
  { id: 'bt709-tv-untagged-360', matrix: 'bt709', range: 'tv', tags: 'none' },
  { id: 'bt601-tv-untagged-360', matrix: 'smpte170m', range: 'tv', tags: 'none' },
  { id: 'bt709-tv-untagged-720', w: 1280, h: 720, matrix: 'bt709', range: 'tv', tags: 'none' },
  { id: 'bt601-tv-untagged-480', w: 720, h: 480, matrix: 'smpte170m', range: 'tv', tags: 'none' },
  { id: 'bt709-tv-srgb-trc', matrix: 'bt709', range: 'tv', tags: 'full', trc: 'iec61966-2-1' },
  { id: 'bt709-tv-yuv444', matrix: 'bt709', range: 'tv', tags: 'full', pix: 'yuv444p' },
  { id: 'bt709-tv-10bit', matrix: 'bt709', range: 'tv', tags: 'full', pix: 'yuv420p10le' },
  { id: 'bt709-tv-1080p', w: 1920, h: 1080, matrix: 'bt709', range: 'tv', tags: 'full' },
];

/** Дополнительные профили для узла (не для E2E-таблицы): RGB-источник и HDR (PQ). */
export const EXTRA_PROFILES: Profile[] = [
  { id: 'rgb-h264', matrix: 'bt709', range: 'pc', tags: 'none', codec: 'libx264rgb', pix: 'rgb24' },
  { id: 'hdr-pq', matrix: 'bt2020nc', range: 'tv', tags: 'full', primaries: 'bt2020', trc: 'smpte2084', pix: 'yuv420p10le' },
];

const tmpPpm = (id: string) => join(tmpdir(), `inner-plates-${process.pid}-${id}.ppm`);

/** Имена матриц для фильтра scale: короткие понимают все версии FFmpeg, `bt470bg` и `bt2020nc` — не все (ffmpeg-static 7.0.2 — нет). */
const SWS: Record<Profile['matrix'], string> = { bt709: 'bt709', smpte170m: 'smpte170m', bt470bg: 'bt470', bt2020nc: 'bt2020' };
/** Клип «без тегов»: FFmpeg 7 сам передаёт цвет из scale в кодировщик — снимаем его с кадров. */
const UNTAG = ',setparams=range=unknown:color_primaries=unknown:color_trc=unknown:colorspace=unknown';

/** Закодировать клип профиля (1 с, 20 к/с, почти без потерь), вернуть путь. */
export function encodeProfile(out: string, p: Profile): void {
  const w = p.w ?? 640, h = p.h ?? 360, ppm = tmpPpm(p.id);
  writeFileSync(ppm, platesPpm(w, h));
  const rng = p.range === 'pc' ? 'pc' : 'tv';
  const tags = p.tags === 'none' ? []
    : p.tags === 'matrix' ? ['-colorspace', p.matrix]
    : p.tags === 'range' ? ['-color_range', rng]
    : ['-colorspace', p.matrix, '-color_primaries', p.primaries ?? (p.matrix === 'bt709' ? 'bt709' : p.matrix === 'bt470bg' ? 'bt470bg' : 'smpte170m'), '-color_trc', p.trc ?? (p.matrix === 'bt709' ? 'bt709' : 'smpte170m'), '-color_range', rng];
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-loop', '1', '-framerate', '20', '-i', ppm, '-t', '1',
    '-vf', `scale=out_color_matrix=${SWS[p.matrix]}:out_range=${rng}:flags=accurate_rnd+full_chroma_int,format=${p.pix ?? 'yuv420p'}${p.tags === 'none' && p.codec !== 'libx264rgb' ? UNTAG : ''}`,
    '-c:v', p.codec ?? 'libx264', '-crf', '8', '-g', '1', ...tags, out], { stdio: 'pipe' });
}

/** Наибольшее отклонение канала от истины по всем плашкам. */
export const worstOf = (at: (i: number) => number[]): { worst: number; per: Record<string, number[]> } => {
  let worst = 0; const per: Record<string, number[]> = {};
  COLORS.forEach((c, i) => { const g = at(i), t = rgbOf(c); per[c] = g; worst = Math.max(worst, ...g.map((v, k) => Math.abs(v - t[k]!))); });
  return { worst, per };
};
