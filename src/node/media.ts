/**
 * Медиа на диске: что за файл (FFmpeg), HEIC → PNG, прокси для превью в cache/, точные кадры видео для экспорта,
 * «Собрать файлы» (копии внешних файлов в media/). Пути документа: 'media/…' — внутри проекта, иначе путь ОС (ссылка).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { encodeWav } from '../core/analysis/wav.js';
import { isLinkedFile } from '../core/media.js';
import type { AudioClipT, ProjectDoc } from '../core/schema.js';
import { clipWarp, linkedMediaLayer, renderVarispeed } from '../core/varispeed.js';
import { audioInputs, resolveFfmpeg, type AudioInput } from './export.js';
import { resolveFile as resolveDocFile } from './paths.js';
import { parseVideoColor, PROXY_COLOR_TAGS, scaleInputOptions, scaleProxyOptions, type VideoColor } from './video-color.js';

export const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'heic', 'heif', 'avif', 'bmp'];
export const GIF_EXT = ['gif'];
export const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'];
export const AUDIO_EXT = ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'aif', 'aiff'];
export const MEDIA_EXT = [...IMAGE_EXT, ...GIF_EXT, ...VIDEO_EXT];

const extOf = (f: string) => path.extname(f).slice(1).toLowerCase();
export type MediaKind = 'image' | 'gif' | 'video';
export const kindOf = (f: string): MediaKind | null => {
  const e = extOf(f);
  return IMAGE_EXT.includes(e) ? 'image' : GIF_EXT.includes(e) ? 'gif' : VIDEO_EXT.includes(e) ? 'video' : null;
};
export const isHeic = (f: string) => ['heic', 'heif'].includes(extOf(f));

export { resolveFile } from './paths.js';

export interface MediaInfo { kind: MediaKind; w: number; h: number; dur: number | null; fps: number | null; alpha: boolean; audio: boolean; codec: string }

/** Разбить строку потока FFmpeg по запятым верхнего уровня (внутри скобок запятые свои). */
function topLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Разобрать вывод `ffmpeg -i`: размер (с учётом поворота с телефона), длительность, частота, альфа, звук. */
export function parseProbe(stderr: string, kind: MediaKind): MediaInfo {
  const video = /Stream #\d+:\d+[^\n]*?: Video: ([^\n]*)/.exec(stderr);
  if (!video) throw new Error('в файле нет изображения');
  const parts = topLevel(video[1]!);
  const codec = (parts[0] ?? '').split(' ')[0] ?? '';
  const pix = (parts[1] ?? '').split('(')[0]!.trim();
  const size = parts.map((p) => /^(\d+)x(\d+)/.exec(p)).find(Boolean);
  if (!size) throw new Error('не удалось узнать размер кадра');
  let w = Number(size[1]), h = Number(size[2]);
  // видео с телефона: кадры хранятся повёрнутыми, FFmpeg и браузер разворачивают их при показе
  const rot = /rotation of (-?[\d.]+) degrees/.exec(stderr) ?? /rotate\s*:\s*(-?\d+)/.exec(stderr);
  if (rot && Math.abs(Math.round(Number(rot[1])) % 180) === 90) [w, h] = [h, w];
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const dur = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null;
  const fpsPart = parts.map((p) => /^([\d.]+)(k?) fps$/.exec(p)).find(Boolean) ?? parts.map((p) => /^([\d.]+)(k?) tbr$/.exec(p)).find(Boolean);
  const fps = fpsPart ? Number(fpsPart[1]) * (fpsPart[2] ? 1000 : 1) : null;
  const alpha = /^(yuva|rgba|argb|bgra|abgr|ya|gbrap|pal8$)/.test(pix) && !(kind === 'video' && pix === 'pal8') || /alpha_mode\s*:\s*1/.test(stderr);
  return {
    kind, w, h, codec,
    dur: kind === 'image' ? null : dur && dur > 0 ? Math.round(dur * 10000) / 10000 : null,
    fps: kind === 'video' && fps && fps > 0 ? Math.round(fps * 1000) / 1000 : null,
    alpha: kind === 'gif' ? true : alpha,
    audio: kind === 'video' && /Stream #\d+:\d+[^\n]*?: Audio:/.test(stderr),
  };
}

function run(ffmpeg: string, args: string[], input?: Buffer): Promise<{ code: number; stderr: string; stdout: Buffer }> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-20000); });
    p.on('error', (e) => reject(new Error(`FFmpeg не запустился: ${e.message}`)));
    p.on('close', (code) => resolve({ code: code ?? 1, stderr: err, stdout: Buffer.concat(out) }));
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

/** HEIC с телефона: libheif (WebAssembly) — с сеткой тайлов, как снимает iPhone. */
async function decodeHeic(file: string): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const decode = createRequire(__filename_())('heic-decode') as (o: { buffer: Buffer }) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
  return decode({ buffer: await fs.readFile(file) });
}
function __filename_(): string {
  return typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'package.json');
}

/** Что за файл: тип по расширению, остальное — из FFmpeg (HEIC — из libheif). */
export async function probeMedia(file: string, ffmpeg = resolveFfmpeg()): Promise<MediaInfo> {
  const kind = kindOf(file);
  if (!kind) throw new Error('этот тип файла не поддерживается');
  if (isHeic(file)) {
    const img = await decodeHeic(file);
    let alpha = false;
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i]! < 255) { alpha = true; break; }
    return { kind: 'image', w: img.width, h: img.height, dur: null, fps: null, alpha, audio: false, codec: 'hevc' };
  }
  const r = await run(ffmpeg, ['-hide_banner', '-i', file]);
  if (/No such file|does not exist/i.test(r.stderr)) throw new Error('файл не найден');
  if (/Invalid data found/i.test(r.stderr)) throw new Error('файл повреждён или это не медиа');
  return parseProbe(r.stderr, kind);
}

/** Имя в cache/: зависит от пути, размера и времени изменения файла — изменился файл, пересоберётся. */
export async function cacheName(src: string, suffix: string, salt = ''): Promise<string> {
  const st = await fs.stat(src);
  const h = createHash('sha1').update(`${path.resolve(src)}|${st.size}|${st.mtimeMs}${salt}`).digest('hex').slice(0, 16);
  return `${path.basename(src, path.extname(src)).slice(0, 40)}-${h}${suffix}`;
}

/** Файлы кэша, которые сейчас собираются: второй запрос того же файла ждёт первый, а не пишет в тот же временный. */
const building = new Map<string, Promise<void>>();
async function atomic(out: string, make: (tmp: string) => Promise<void>) {
  const had = building.get(out);
  if (had) return had;
  const job = (async () => {
    await fs.mkdir(path.dirname(out), { recursive: true });
    const tmp = path.join(path.dirname(out), `.${path.basename(out)}.${process.pid}.tmp${path.extname(out)}`);
    try { await make(tmp); await fs.rename(tmp, out); } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
  })();
  building.set(out, job);
  try { await job; } finally { building.delete(out); }
}
const exists = (f: string) => fs.access(f).then(() => true, () => false);

/** HEIC → PNG в cache/ (Chromium HEIC не показывает). Готовый файл переиспользуется. */
export async function heicToPng(src: string, cacheDir: string, ffmpeg = resolveFfmpeg()): Promise<string> {
  const out = path.join(cacheDir, await cacheName(src, '.png'));
  if (await exists(out)) return out;
  const img = await decodeHeic(src);
  await atomic(out, async (tmp) => {
    const r = await run(ffmpeg, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${img.width}x${img.height}`, '-i', 'pipe:0', '-frames:v', '1', '-f', 'image2', '-c:v', 'png', tmp],
      Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength));
    if (r.code !== 0) throw new Error(`HEIC не перевёлся в PNG: ${r.stderr.trim()}`);
  });
  return out;
}

/**
 * Прокси для превью в cache/: до 1920 по ширине, ключевой кадр каждые 6 кадров (перемотка без рывков), без звука.
 * С альфой — VP9 в WebM (Chromium его показывает с прозрачностью), иначе H.264.
 */
export async function makeProxy(src: string, cacheDir: string, info: Pick<MediaInfo, 'alpha'>, ffmpeg = resolveFfmpeg()): Promise<string> {
  // PROXY_REV в имени: прокси прежних версий (без явного цвета) не переиспользуются — пересоберутся при первом показе
  const out = path.join(cacheDir, await cacheName(src, info.alpha ? '.webm' : '.mp4', PROXY_REV));
  if (await exists(out)) return out;
  await atomic(out, async (tmp) => {
    const color = await probeVideoColor(src, ffmpeg);
    const scale = `scale='min(1920,iw)':-2:flags=${SWS_FLAGS}${scaleProxyOptions(color)}`;
    const tags = color?.hdr ? [] : PROXY_COLOR_TAGS;
    const args = info.alpha
      ? ['-v', 'error', '-y', '-i', src, '-an', '-vf', `${scale},format=yuva420p`, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '32', '-deadline', 'realtime', '-cpu-used', '8', '-g', '6', ...tags, '-f', 'webm', tmp]
      : ['-v', 'error', '-y', '-i', src, '-an', '-vf', `${scale},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-g', '6', ...tags, '-movflags', '+faststart', '-f', 'mp4', tmp];
    const r = await run(ffmpeg, args);
    if (r.code !== 0) throw new Error(`прокси не собрался: ${r.stderr.trim()}`);
  });
  return out;
}

/**
 * Флаги swscale для YUV→RGB и перевода матриц: без `full_chroma_int` FFmpeg занижает цвет на 1–3 единицы (зелёный экран #00B140 → 0,175,63
 * вместо 1,177,64, как у Chromium и в исходнике), а для узкого хромакея это разница между «вырезано» и «осталось».
 */
export const SWS_FLAGS = 'bicubic+accurate_rnd+full_chroma_int';

/** Версия правил сборки прокси: меняется — старые файлы в cache/ игнорируются. rev2 — явный цвет BT.709 limited с полными тегами. */
export const PROXY_REV = '|proxy-rev2-color';

const colorCache = new Map<string, Promise<VideoColor | null>>();
/** Цвет видеопотока файла (матрица, диапазон, HDR) по выводу `ffmpeg -i`; результат запоминается на файл+размер+время. */
export async function probeVideoColor(file: string, ffmpeg = resolveFfmpeg()): Promise<VideoColor | null> {
  const st = await fs.stat(file).catch(() => null);
  const key = `${path.resolve(file)}|${st?.size}|${st?.mtimeMs}`;
  let p = colorCache.get(key);
  if (!p) { p = run(ffmpeg, ['-hide_banner', '-i', file]).then((r) => parseVideoColor(r.stderr)).catch(() => null); colorCache.set(key, p); }
  return p;
}

/**
 * Точные кадры видео для экспорта: FFmpeg декодирует оригинал в RGBA с постоянной частотой файла,
 * кадр k — момент k / fps. Кадры читаются подряд; назад или далеко вперёд — перезапуск с точного места.
 */
export class VideoFrameReader {
  #proc: ChildProcessWithoutNullStreams | null = null;
  #next = 0;
  #buf: Buffer[] = [];
  #have = 0;
  #waiters: (() => void)[] = [];
  #ended = false;
  #err = '';
  readonly size: number;

  constructor(readonly file: string, readonly w: number, readonly h: number, readonly fps: number, readonly ffmpeg = resolveFfmpeg()) {
    this.size = w * h * 4;
  }

  #start(index: number) {
    this.close();
    const ss = index / this.fps;
    const args = ['-v', 'error', ...(index > 0 ? ['-ss', ss.toFixed(6)] : []), '-i', this.file, '-an',
      '-vf', `fps=${this.fps},scale=${this.w}:${this.h}:flags=${SWS_FLAGS}${scaleInputOptions(this.#color)},format=rgba`, '-f', 'rawvideo', 'pipe:1'];
    const p = spawn(this.ffmpeg, args, { windowsHide: true });
    this.#proc = p;
    this.#next = index;
    this.#lastIndex = -1;
    this.#buf = [];
    this.#have = 0;
    this.#ended = false;
    p.stdout.on('data', (d: Buffer) => { this.#buf.push(d); this.#have += d.length; this.#wake(); if (this.#have > this.size * 3) p.stdout.pause(); });
    p.stderr.on('data', (d: Buffer) => { this.#err = (this.#err + d.toString()).slice(-4000); });
    p.on('close', () => { if (this.#proc === p) { this.#ended = true; this.#wake(); } });
    p.on('error', (e) => { this.#err = e.message; this.#ended = true; this.#wake(); });
  }
  #wake() { const w = this.#waiters.splice(0); for (const f of w) f(); }

  async #take(): Promise<Buffer | null> {
    while (this.#have < this.size) {
      if (this.#ended) return null;
      this.#proc?.stdout.resume();
      await new Promise<void>((r) => this.#waiters.push(r));
    }
    const all = Buffer.concat(this.#buf);
    const frame = Buffer.from(all.subarray(0, this.size));
    this.#buf = [all.subarray(this.size)];
    this.#have = all.length - this.size;
    this.#next++;
    return frame;
  }

  /** RGBA кадра index (сверху вниз). Кадры после конца файла — последний кадр. Запросы идут по очереди. */
  frame(index: number): Promise<Buffer> {
    const r = this.#queue.then(() => this.#frame(index));
    this.#queue = r.catch(() => {});
    return r;
  }
  #queue: Promise<unknown> = Promise.resolve();
  #lastIndex = -1;

  /** Цвет файла (матрица и диапазон явно, как у прокси): узнаётся один раз перед первым запуском FFmpeg. */
  #color: VideoColor | null = null;
  #colorKnown = false;

  async #frame(index: number): Promise<Buffer> {
    if (!this.#colorKnown) { this.#color = await probeVideoColor(this.file, this.ffmpeg); this.#colorKnown = true; }
    // тот же кадр ещё раз (60 fps из 30, подкадры motion blur) — без перезапуска
    if (index === this.#lastIndex && this.#last) return this.#last;
    if (!this.#proc || index < this.#next || index > this.#next + 90) this.#start(index);
    let f: Buffer | null = null;
    while (this.#next <= index) {
      const got = await this.#take();
      if (!got) break;
      f = got;
      this.#last = got;
      this.#lastIndex = this.#next - 1;
    }
    if (f) return f;
    if (this.#last) return this.#last;
    throw new Error(`кадр ${index} не прочитан: ${this.#err.trim() || 'файл кончился'}`);
  }
  #last: Buffer | null = null;

  close() {
    if (this.#proc) { const p = this.#proc; this.#proc = null; p.stdout.destroy(); p.kill('SIGKILL'); }
  }
}

/** Звук видео для плеера: FLAC в cache/ (браузер не читает звук из любого контейнера, а FLAC — всегда). */
export async function extractAudio(src: string, cacheDir: string, ffmpeg = resolveFfmpeg()): Promise<string> {
  const out = path.join(cacheDir, await cacheName(src, '.flac'));
  if (await exists(out)) return out;
  await atomic(out, async (tmp) => {
    const r = await run(ffmpeg, ['-v', 'error', '-y', '-i', src, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'flac', '-f', 'flac', tmp]);
    if (r.code !== 0) throw new Error(`звук из видео не извлёкся: ${r.stderr.trim()}`);
  });
  return out;
}

/** Внешние файлы (ссылки) документа: путь документа → копия в media/ (с уникальным именем). */
export async function collectFiles(projectDir: string, files: string[]): Promise<Record<string, string>> {
  const media = path.join(projectDir, 'media');
  await fs.mkdir(media, { recursive: true });
  const out: Record<string, string> = {};
  for (const f of [...new Set(files)].filter(isLinkedFile)) out[f] = await copyIntoProject(projectDir, f);
  return out;
}

/** Скопировать файл в media/ проекта (имя не затирает существующие) → путь документа 'media/…'. Атомарно. */
export async function copyIntoProject(projectDir: string, src: string): Promise<string> {
  const media = path.join(projectDir, 'media');
  await fs.mkdir(media, { recursive: true });
  const ext = path.extname(src), base = path.basename(src, ext);
  let name = `${base}${ext}`, i = 1;
  while (await exists(path.join(media, name))) name = `${base} (${++i})${ext}`;
  await atomic(path.join(media, name), (tmp) => fs.copyFile(src, tmp));
  return `media/${name}`;
}

/** Частота звука «как пластинка» в экспорте. */
const VARISPEED_RATE = 48000;

/**
 * Звук связанного клипа «как пластинка» для экспорта: файл → 48 кГц стерео → то же ядро, что в плеере (renderVarispeed) →
 * WAV во float в cache/. null — клип звучит как обычно. Готовый файл переиспользуется, пока не поменялось время шота и слоя.
 */
export async function varispeedAudio(projectDir: string, doc: ProjectDoc, clip: AudioClipT, ffmpeg = resolveFfmpeg()): Promise<{ path: string; start: number; dur: number } | null> {
  const warp = clipWarp(doc, clip);
  if (!warp || warp.end <= warp.start || !clip.file) return null;
  const src = resolveDocFile(projectDir, clip.file);
  const ml = linkedMediaLayer(doc, clip)!;
  const sig = JSON.stringify([clip.offset, clip.in, clip.dur, ml.shot.start, ml.shot.end, ml.shot.params, ml.layer.params, doc.grid, doc.markers, doc.media.find((m) => m.file === clip.file)?.dur]);
  const name = (await cacheName(src, '')) + '-vs-' + createHash('sha1').update(sig).digest('hex').slice(0, 12) + '.wav';
  const out = path.join(projectDir, 'cache', name);
  if (!(await exists(out))) {
    await fs.mkdir(path.dirname(out), { recursive: true });
    await atomic(out, async (tmp) => {
      const r = await run(ffmpeg, ['-v', 'error', '-i', src, '-vn', '-ac', '2', '-ar', String(VARISPEED_RATE), '-f', 'f32le', 'pipe:1']);
      if (r.code !== 0) throw new Error(`звук не прочитался: ${r.stderr.trim()}`);
      const all = new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.byteLength & ~3)));
      const n = all.length >> 1, L = new Float32Array(n), R = new Float32Array(n);
      for (let i = 0; i < n; i++) { L[i] = all[2 * i]!; R[i] = all[2 * i + 1]!; }
      await fs.writeFile(tmp, encodeWav(renderVarispeed([L, R], VARISPEED_RATE, warp, VARISPEED_RATE), VARISPEED_RATE, 32));
    });
  }
  return { path: out, start: warp.start, dur: warp.end - warp.start };
}

/** Звук для экспорта: как audioInputs, но связанные клипы с изменённым временем картинки — посчитанным WAV. */
export async function exportAudio(doc: ProjectDoc, projectDir: string, start = 0, ffmpeg = resolveFfmpeg()): Promise<AudioInput[]> {
  const plain = audioInputs(doc, projectDir, start);
  const clips = doc.audio.filter((a) => plain.some((x) => x.clip === a.id));
  const out: AudioInput[] = [];
  for (const x of plain) {
    const clip = clips.find((c) => c.id === x.clip)!;
    const v = await varispeedAudio(projectDir, doc, clip, ffmpeg);
    out.push(v ? { ...x, path: v.path, offset: v.start - start, in: 0, dur: v.dur } : x);
  }
  return out;
}
