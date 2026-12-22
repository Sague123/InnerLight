/**
 * Сканер папки записи HLAE: находит take, проходы, камеру, звук; проверяет файлы; отдаёт ImportPlan.
 * Только чтение: исходники не меняются, не переименовываются и не создаются рядом с ними.
 *
 * Раскладки (см. HLAE-recording-path-reference):
 *   hlae-folders  — <запись>/<take0000>/{cam_main.cam, audio.wav, <поток>/00000.tga | video.mov, <multi>/<настройка>/…}
 *                   (выбрана папка записи — take внутри неё; выбрана папка take — она одна)
 *   flat-prefix   — <запись>/{take0000.cam, take0000.wav, take0000_normal.mov, take0001.cam, …}: take по имени .cam
 *   single-folder — всё в одной папке без камеры
 * Имена take и потоков — любые.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseCam } from '../../core/hlae/cam.js';
import { issue, ranges, type Issue } from '../../core/hlae/issues.js';
import { buildImportPlan, type TakeScan } from '../../core/hlae/plan.js';
import { AUDIO_EXT, AUX_EXT, extOf, findSequences, IMAGE_EXT, stemOf, VIDEO_EXT, type Sequence } from '../../core/hlae/sequence.js';
import type { ImportOptions, ImportPlan, SourceInfo } from '../../core/hlae/types.js';
import { probeAudio, probeVideo, videoTimestamps } from './ffmpeg.js';
import { imageHeader, looksValid, readHead, wavHeader } from './headers.js';

const JUNK = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);
const MAX_CAM_BYTES = 512 << 20;

interface Listing { dir: string; files: string[]; dirs: string[] }

async function list(dir: string): Promise<Listing> {
  const ents = await readdir(dir, { withFileTypes: true });
  const files: string[] = [], dirs: string[] = [];
  for (const e of ents) {
    if (e.name.startsWith('.') || JUNK.has(e.name.toLowerCase())) continue;
    if (e.isDirectory()) dirs.push(e.name); else if (e.isFile()) files.push(e.name);
  }
  files.sort(); dirs.sort();
  return { dir, files, dirs };
}

const isMedia = (f: string) => VIDEO_EXT.includes(extOf(f)) || IMAGE_EXT.includes(extOf(f));
const hasMedia = (l: Listing) => l.files.some(isMedia);
const hasCamOrWav = (l: Listing) => l.files.some((f) => extOf(f) === 'cam' || extOf(f) === 'wav');
const posix = (p: string) => p.split(path.sep).join('/');

export interface ScanOptions extends ImportOptions {
  /** Считать кадры видео демуксером (по умолчанию да). */
  countFrames?: boolean;
}

export async function scanRecording(root: string, opts: ScanOptions = {}): Promise<ImportPlan> {
  const abs = path.resolve(root);
  const issues: Issue[] = [];
  let st;
  try { st = await stat(abs); } catch { return buildImportPlan(abs, [], opts, [], [issue('error', 'scan.missing', `Папка не найдена: ${abs}`)]); }
  if (!st.isDirectory()) return buildImportPlan(abs, [], opts, [], [issue('error', 'scan.not-dir', `Это не папка: ${abs}`)]);
  const top = await list(abs);
  const takes: TakeScan[] = [];
  const unassigned: string[] = [];
  const cams = top.files.filter((f) => extOf(f) === 'cam');

  if (!opts.singleTake && cams.length >= 2) {
    takes.push(...await scanFlat(top, opts, unassigned));
  } else if (opts.singleTake || cams.length === 1 || hasCamOrWav(top)) {
    takes.push(await scanTake(top, path.basename(abs), 'hlae-folders', opts));
  } else {
    const subs = await Promise.all(top.dirs.map((d) => list(path.join(abs, d))));
    const streamsHere = hasMedia(top) || subs.some(hasMedia);
    const takeLike = subs.filter((s) => hasCamOrWav(s));
    if (takeLike.length) {
      for (const s of subs) {
        if (hasCamOrWav(s) || hasMedia(s) || (await Promise.all(s.dirs.map((d) => list(path.join(s.dir, d))))).some(hasMedia)) takes.push(await scanTake(s, path.basename(s.dir), 'hlae-folders', opts));
        else unassigned.push(posix(path.relative(abs, s.dir)) + '/');
      }
      for (const f of top.files) unassigned.push(f);
    } else if (streamsHere) {
      takes.push(await scanTake(top, path.basename(abs), hasMedia(top) && !subs.some(hasMedia) ? 'single-folder' : 'hlae-folders', opts));
    } else {
      for (const s of subs) {
        const inner = await Promise.all(s.dirs.map((d) => list(path.join(s.dir, d))));
        if (inner.some(hasMedia)) takes.push(await scanTake(s, path.basename(s.dir), 'hlae-folders', opts));
        else unassigned.push(posix(path.relative(abs, s.dir)) + '/');
      }
    }
  }
  return buildImportPlan(abs, takes, opts, unassigned, issues);
}

/* ───────────── Take в своей папке ───────────── */

async function scanTake(l: Listing, name: string, layout: TakeScan['layout'], opts: ScanOptions): Promise<TakeScan> {
  const sources: SourceInfo[] = [];
  const issues: Issue[] = [];
  const takeDir = l.dir;
  const relOf = (p: string) => posix(path.relative(takeDir, p));
  const { cam, camSource, camPath } = await pickCam(l.files.filter((f) => extOf(f) === 'cam').map((f) => path.join(takeDir, f)), name, relOf, opts, issues);
  for (const f of l.files.filter((x) => AUDIO_EXT.includes(extOf(x)))) sources.push(await audioSource(path.join(takeDir, f), stemOf(f), name, relOf));
  noteAux(l.files, issues);
  // медиа в корне take: запись экрана (00000.tga / screen.mov)
  sources.push(...await mediaIn(takeDir, l.files, null, name, relOf, opts));
  for (const d of l.dirs) {
    const sl = await list(path.join(takeDir, d));
    if (hasMedia(sl)) { sources.push(...await mediaIn(sl.dir, sl.files, d, name, relOf, opts)); noteAux(sl.files, issues, d); continue; }
    // multi-поток: <поток>/<настройка>/…
    const kids = await Promise.all(sl.dirs.map((k) => list(path.join(sl.dir, k))));
    const group: SourceInfo[] = [];
    for (const k of kids) if (hasMedia(k)) group.push(...(await mediaIn(k.dir, k.files, d, name, relOf, opts)).map((s) => ({ ...s, setting: path.basename(k.dir) })));
    if (group.length) { linkAlternates(group); sources.push(...group); continue; }
    issues.push(issue('info', 'scan.dir.empty', `Папка «${d}» без кадров и видео — пропущена`, d));
  }
  return { name, dir: takeDir, layout, sources, cam, camSource, camPath, issues };
}

/** Один проход из нескольких настроек (afxClassic + afxFfmpeg): основным берём самый точный, остальные — запасные. */
function linkAlternates(group: SourceInfo[]) {
  const order: Record<string, number> = { exr: 0, tga: 1, png: 1, tif: 2, tiff: 2, dpx: 2, bmp: 3, mov: 4, mkv: 5, avi: 5, mp4: 6 };
  const rank = (s: SourceInfo) => (s.issues.some((i) => i.level === 'error') ? 100 : 0) + (order[s.format] ?? 7);
  const byPass = new Map<string, SourceInfo[]>();
  for (const s of group) byPass.set(s.pass, [...(byPass.get(s.pass) ?? []), s]);
  for (const xs of byPass.values()) {
    if (xs.length < 2) continue;
    xs.sort((a, b) => rank(a) - rank(b));
    xs[0]!.alternates = xs.slice(1).map((s) => s.id);
    xs[0]!.issues.push(issue('info', 'pass.alternates', `Проход «${xs[0]!.pass}» записан в ${xs.length} вариантах — взят «${xs[0]!.setting}» (${xs[0]!.format}), остальные: ${xs.slice(1).map((s) => s.setting).join(', ')}`, xs[0]!.rel));
  }
}

function noteAux(files: string[], issues: Issue[], where?: string) {
  for (const f of files) {
    const e = extOf(f);
    if (e === 'xml') issues.push(issue('info', 'aux.campath', `${f}: путь камеры HLAE (campath) не нужен — камера берётся из .cam`, where ?? f));
    else if (AUX_EXT.includes(e)) issues.push(issue('info', 'aux.ignored', `${f}: служебный файл HLAE, не импортируется`, where ?? f));
    else if (!isMedia(f) && !AUDIO_EXT.includes(e) && e !== 'cam') issues.push(issue('warning', 'file.unknown', `${f}: неизвестный формат — пропущен`, where ?? f));
  }
}

async function pickCam(files: string[], take: string, relOf: (p: string) => string, opts: ScanOptions, issues: Issue[]) {
  if (!files.length) {
    issues.push(issue('warning', 'take.camera.none', 'В take нет файла .cam: импорт без 3D-камеры (включите mirv_streams record cam enabled 1)'));
    return { cam: null, camSource: null, camPath: null };
  }
  const main = files.find((f) => path.basename(f).toLowerCase() === 'cam_main.cam') ?? files[0]!;
  if (files.length > 1) issues.push(issue('warning', 'take.camera.multiple', `Несколько файлов камеры — взят ${path.basename(main)}`, relOf(main)));
  const st = await stat(main);
  if (st.size > MAX_CAM_BYTES) { issues.push(issue('error', 'cam.size', `Файл камеры слишком большой (${(st.size / 1e6).toFixed(0)} МБ)`, relOf(main))); return { cam: null, camSource: `${take}/${relOf(main)}`, camPath: main }; }
  const text = await readFile(main, 'utf8');
  const cam = parseCam(text, relOf(main), opts.fovMode ? { fovMode: opts.fovMode } : {});
  return { cam, camSource: `${take}/${relOf(main)}`, camPath: main };
}

/* ───────────── Медиа ───────────── */

function blank(take: string, kind: SourceInfo['kind'], pass: string, file: string, rel: string, format: string): SourceInfo {
  return {
    id: `${take}/${rel}`, kind, pass, setting: null, path: file, rel, format, codec: null, w: null, h: null, alpha: null,
    fps: null, fpsSource: null, frameCount: null, firstNumber: null, pattern: null, startTime: null, timeBase: null, duration: null, missing: [],
    exr: null, audio: null, alternates: [], issues: [],
  };
}

/** Имя прохода для файла в папке: папка потока, или имя файла без номера/расширения (в корне take). */
const passName = (dirPass: string | null, stem: string) => dirPass ?? (stem.replace(/[_\-. ]+$/, '') || 'screen');

async function mediaIn(dir: string, files: string[], dirPass: string | null, take: string, relOf: (p: string) => string, opts: ScanOptions): Promise<SourceInfo[]> {
  const { sequences, rest } = findSequences(files);
  const out: SourceInfo[] = [];
  const videos = rest.filter((f) => VIDEO_EXT.includes(extOf(f)));
  const multi = sequences.length + videos.length > 1;
  for (const seq of sequences) {
    const s = await sequenceSource(dir, seq, passName(dirPass, seq.prefix), take, relOf);
    if (multi && dirPass) s.pass = `${dirPass}${seq.prefix ? `:${seq.prefix.replace(/[_\-. ]+$/, '')}` : `:${seq.ext}`}`;
    out.push(s);
  }
  for (const v of videos) {
    const s = await videoSource(path.join(dir, v), passName(dirPass, stemOf(v)), take, relOf, opts);
    if (multi && dirPass) s.pass = `${dirPass}:${stemOf(v)}`;
    out.push(s);
  }
  return out;
}

async function sequenceSource(dir: string, seq: Sequence, pass: string, take: string, relOf: (p: string) => string): Promise<SourceInfo> {
  const rel = relOf(path.join(dir, seq.pattern));
  const s = blank(take, 'sequence', pass, path.join(dir, seq.pattern), rel, seq.ext);
  s.pattern = seq.pattern;
  s.firstNumber = seq.first;
  s.frameCount = seq.last - seq.first + 1;
  // пустые и битые файлы (оборванная запись, чужой файл) — тоже пропуски: сигнатура проверяется у каждого кадра
  const heads = await headAll(seq.files.map((f) => path.join(dir, f)));
  const numOf = (f: string) => Number(/(\d+)\.[^.]+$/.exec(f)![1]);
  const emptyNums = seq.files.filter((_, i) => heads[i]!.length === 0).map(numOf);
  const brokenNums = seq.files.filter((_, i) => heads[i]!.length > 0 && !looksValid(heads[i]!, seq.ext)).map(numOf);
  const missingNums = [...new Set([...seq.missingNumbers, ...emptyNums, ...brokenNums])].sort((a, b) => a - b);
  s.missing = missingNums.map((n) => n - seq.first);
  if (seq.missingNumbers.length) s.issues.push(issue('warning', 'seq.gap', `Пропущены кадры ${ranges(seq.missingNumbers)} (${seq.missingNumbers.length} шт.): вместо них будет держаться предыдущий кадр`, rel));
  if (emptyNums.length) s.issues.push(issue('warning', 'seq.empty-frame', `Пустые файлы кадров ${ranges(emptyNums)}: считаются пропущенными`, rel));
  if (brokenNums.length) s.issues.push(issue('warning', 'seq.broken-frame', `Битые кадры ${ranges(brokenNums)} (не ${seq.ext.toUpperCase()}): считаются пропущенными, держится предыдущий`, rel));
  if (seq.duplicates.length) s.issues.push(issue('warning', 'seq.duplicate', `Номера кадров повторяются с разной шириной: ${ranges(seq.duplicates)} — взят первый`, rel));
  if (seq.files.length === 1) s.issues.push(issue('info', 'seq.single', 'Один кадр — будет неподвижной картинкой', rel));
  const good = seq.files.filter((_, i) => heads[i]!.length > 0 && looksValid(heads[i]!, seq.ext));
  if (!good.length) { s.issues.push(issue('error', 'seq.invalid', `Ни один файл не читается как ${seq.ext.toUpperCase()}`, rel)); return s; }
  if (good.length < seq.files.length / 2) s.issues.push(issue('error', 'seq.mostly-broken', `Читается только ${good.length} из ${seq.files.length} кадров`, rel));
  try {
    const h = await imageHeader(path.join(dir, good[0]!), seq.ext);
    s.w = h.w; s.h = h.h; s.alpha = h.alpha; s.codec = h.codec;
    if (h.exr) s.exr = { channels: h.exr.channels, compression: h.exr.compression, depthChannel: h.exr.depthChannel, pixelType: h.exr.pixelType };
    if (good.length > 1) {
      try {
        const hl = await imageHeader(path.join(dir, good.at(-1)!), seq.ext);
        if (hl.w !== h.w || hl.h !== h.h) s.issues.push(issue('warning', 'seq.size-changed', `Размер кадров меняется: ${h.w}×${h.h} → ${hl.w}×${hl.h}`, rel));
      } catch (e) { s.issues.push(issue('warning', 'seq.broken-frame', `${good.at(-1)}: ${(e as Error).message}`, rel)); }
    }
  } catch (e) {
    s.issues.push(issue('error', 'seq.invalid', `${good[0]}: ${(e as Error).message}`, rel));
  }
  return s;
}

async function headAll(files: string[]): Promise<Buffer[]> {
  const out: Buffer[] = new Array(files.length);
  for (let i = 0; i < files.length; i += 128) {
    const chunk = await Promise.all(files.slice(i, i + 128).map((f) => readHead(f, 32).catch(() => Buffer.alloc(0))));
    chunk.forEach((v, j) => { out[i + j] = v; });
  }
  return out;
}

async function videoSource(file: string, pass: string, take: string, relOf: (p: string) => string, opts: ScanOptions): Promise<SourceInfo> {
  const rel = relOf(file);
  const s = blank(take, 'video', pass, file, rel, extOf(file));
  const st = await stat(file);
  if (st.size === 0) { s.issues.push(issue('error', 'video.empty', 'Пустой файл видео (запись оборвалась?)', rel)); return s; }
  const p = await probeVideo(file);
  if (!p || !p.w) { s.issues.push(issue('error', 'video.invalid', 'Файл не открывается как видео (повреждён или не тот формат)', rel)); return s; }
  Object.assign(s, { codec: p.codec, w: p.w, h: p.h, alpha: p.alpha, fps: p.fps, fpsSource: p.fps ? 'container' : null, duration: p.duration, startTime: p.startTime });
  if (!p.fps) s.issues.push(issue('warning', 'video.fps.unknown', 'В контейнере нет частоты кадров', rel));
  if (p.fps && p.tbr && Math.abs(p.fps - p.tbr) / p.fps > 1e-3) s.issues.push(issue('warning', 'video.vfr', `Частота в контейнере неоднозначна (${p.fps} fps, tbr ${p.tbr}) — возможно, переменный FPS`, rel));
  if (opts.countFrames !== false) {
    const ts = await videoTimestamps(file);
    if (!ts) s.issues.push(issue('warning', 'video.frames.unknown', 'Не удалось прочитать метки кадров — число кадров по длительности', rel));
    else {
      s.frameCount = ts.frameCount;
      s.missing = ts.missing;
      s.timeBase = ts.timeBase;
      if (ts.missing.length) s.issues.push(issue('warning', 'video.gap', `В видео выпали кадры ${ranges(ts.missing)} (${ts.missing.length} шт., по меткам времени): вместо них будет держаться предыдущий`, rel));
      if (ts.offGrid) s.issues.push(issue('warning', 'video.vfr', `${ts.offGrid} кадров не на сетке ${ts.fps?.toFixed(3)} fps — переменный FPS`, rel));
      if (ts.fps && p.fps && Math.abs(ts.fps - p.fps) / p.fps > 1e-3) s.issues.push(issue('warning', 'video.fps.actual', `По меткам кадров ${ts.fps.toFixed(3)} fps, а в заголовке ${p.fps} — FPS не подменяется, кадры берутся по меткам`, rel));
    }
  }
  if (s.frameCount == null && p.fps && p.duration) s.frameCount = Math.round(p.duration * p.fps);
  return s;
}

async function audioSource(file: string, pass: string, take: string, relOf: (p: string) => string): Promise<SourceInfo> {
  const rel = relOf(file);
  const s = blank(take, 'audio', pass, file, rel, extOf(file));
  const st = await stat(file);
  const w = extOf(file) === 'wav' ? await wavHeader(file, st.size) : null;
  const a = w ? { sampleRate: w.sampleRate, channels: w.channels, duration: w.duration } : await probeAudio(file);
  if (!a) { s.issues.push(issue('error', 'audio.invalid', 'Файл не открывается как звук', rel)); return s; }
  s.audio = { sampleRate: a.sampleRate, channels: a.channels };
  s.duration = a.duration;
  return s;
}

/* ───────────── Плоская раскладка: take0000.cam, take0000_normal.mov… ───────────── */

async function scanFlat(top: Listing, opts: ScanOptions, unassigned: string[]): Promise<TakeScan[]> {
  const stems = top.files.filter((f) => extOf(f) === 'cam').map(stemOf).sort((a, b) => b.length - a.length);
  const owner = (name: string) => stems.find((s) => name === s || (name.startsWith(s) && /[_\-. ]/.test(name[s.length]!)));
  const out: TakeScan[] = [];
  for (const stem of [...stems].sort()) {
    const issues: Issue[] = [];
    const relOf = (p: string) => posix(path.relative(top.dir, p));
    const mine = top.files.filter((f) => owner(stemOf(f)) === stem || owner(f) === stem);
    const { cam, camSource, camPath } = await pickCam(mine.filter((f) => extOf(f) === 'cam').map((f) => path.join(top.dir, f)), stem, relOf, opts, issues);
    const sources: SourceInfo[] = [];
    for (const f of mine.filter((x) => AUDIO_EXT.includes(extOf(x)))) sources.push(await audioSource(path.join(top.dir, f), stemOf(f), stem, relOf));
    noteAux(mine, issues);
    const strip = (n: string) => n.slice(stem.length).replace(/^[_\-. ]+/, '').replace(/[_\-. ]+$/, '') || 'screen';
    const media = await mediaIn(top.dir, mine.filter(isMedia), null, stem, relOf, opts);
    for (const s of media) s.pass = strip(s.kind === 'sequence' ? s.pattern!.replace(/%0\d+d\.[^.]+$/, '') : stemOf(path.basename(s.path)));
    sources.push(...media);
    for (const d of top.dirs.filter((x) => owner(x) === stem)) {
      const sl = await list(path.join(top.dir, d));
      sources.push(...(await mediaIn(sl.dir, sl.files, strip(d), stem, relOf, opts)));
    }
    out.push({ name: stem, dir: top.dir, layout: 'flat-prefix', sources, cam, camSource, camPath, issues });
  }
  for (const f of top.files) if (!owner(stemOf(f)) && !owner(f)) unassigned.push(f);
  for (const d of top.dirs) if (!owner(d)) unassigned.push(`${d}/`);
  return out;
}
