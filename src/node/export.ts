/**
 * Экспорт: кадры (RGBA снизу вверх, как отдаёт WebGL) → FFmpeg → MP4 (H.264 + AAC), MOV (ProRes 422 HQ + PCM) или PNG-секвенция + audio.wav.
 * Звук сводится из дорожек проекта в FFmpeg с их сдвигом, громкостью и mute — так же, как в плеере.
 * Флаги bitexact: два экспорта одного проекта на одной машине дают одинаковые файлы.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { clipGain } from '../core/audio.js';
import { clipFrames } from '../core/range.js';
import type { ProjectDoc } from '../core/schema.js';
import { resolveFile } from './paths.js';

/**
 * Звук для сведения: файл, где на таймлайне экспорта стоит его нулевая секунда (offset),
 * звучащее окно файла [in, in + dur] (dur = null — до конца), громкость, плавные края.
 */
export interface AudioInput { /** id аудиоклипа документа (если есть). */ clip?: string; path: string; offset: number; gain: number; in?: number; dur?: number | null; fadeIn?: number; fadeOut?: number }
export type ExportFormat = 'mp4' | 'prores' | 'png';
/** Расширение файла результата (PNG — папка, без расширения). */
export const exportExt = (f: ExportFormat) => (f === 'mp4' ? '.mp4' : f === 'prores' ? '.mov' : '');

export interface ExportSpec {
  format: ExportFormat;
  /** MP4 / MOV — файл; PNG — папка (frame_00001.png …, audio.wav). */
  out: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  audio: AudioInput[];
  /** Качество H.264 (меньше — лучше), по умолчанию 16. */
  crf?: number;
  /**
   * Потоки кодировщика H.264: по умолчанию X264_THREADS; 1 — эталон (для сверок). Число задано явно, а не по ядрам:
   * при одном и том же числе x264 даёт один и тот же файл на любой машине с любым числом ядер.
   */
  x264Threads?: number;
}

export const X264_THREADS = 4;

/**
 * Клипы для сведения: с файлом и слышимые (клип и его дорожка не заглушены); пути — внутри папки проекта.
 * start — время клипа, с которого начинается экспорт (отрезок): звук сдвигается так, чтобы оно стало нулём файла.
 */
export function audioInputs(doc: ProjectDoc, projectDir: string, start = 0): AudioInput[] {
  return doc.audio
    .filter((a) => a.file && clipGain(doc, a) > 0)
    .map((a) => ({
      clip: a.id, path: resolveFile(projectDir, a.file!), offset: a.offset - start, gain: clipGain(doc, a),
      in: a.in, dur: a.dur, fadeIn: a.fadeIn, fadeOut: a.fadeOut,
    }));
}

export function frameCount(doc: ProjectDoc): number {
  return clipFrames(doc);
}

/** Аргументы FFmpeg. Вход 0 — сырые кадры из stdin, входы 1…n — аудиофайлы. */
export function ffmpegArgs(s: ExportSpec): string[] {
  const dur = s.frames / s.fps;
  const a: string[] = ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${s.width}x${s.height}`, '-r', String(s.fps), '-i', 'pipe:0'];
  for (const x of s.audio) a.push('-i', x.path);
  // звук клипа: окно файла [in, in + dur], плавные края, затем на место в экспорте (обрезка начала, если клип начался раньше,
  // задержка — если позже), громкость; потом сведение и ровно длина клипа
  const parts: string[] = [];
  const f6 = (x: number) => x.toFixed(6);
  s.audio.forEach((x, i) => {
    const chain = [`aresample=48000`, 'aformat=channel_layouts=stereo'];
    const tin = x.in ?? 0, dur = x.dur ?? null;
    if (tin > 0 || dur !== null) chain.push(`atrim=start=${f6(tin)}${dur !== null ? `:end=${f6(tin + dur)}` : ''}`, 'asetpts=PTS-STARTPTS');
    if (x.fadeIn) chain.push(`afade=t=in:st=0:d=${f6(x.fadeIn)}`);
    if (x.fadeOut && dur !== null) chain.push(`afade=t=out:st=${f6(Math.max(0, dur - x.fadeOut))}:d=${f6(x.fadeOut)}`);
    const rel = x.offset + tin; // где на таймлайне экспорта начинается звучащее окно
    if (rel < 0) chain.push(`atrim=start=${f6(-rel)}`, 'asetpts=PTS-STARTPTS');
    // в сэмплах (точнее миллисекунд); adelay после atrim сбивает метки времени — после него метки заново по счёту сэмплов
    if (rel > 0) chain.push(`adelay=delays=${Math.round(rel * 48000)}S:all=1`, 'asetpts=N/SR/TB');
    chain.push(`volume=${x.gain}`);
    parts.push(`[${i + 1}:a]${chain.join(',')}[a${i}]`);
  });
  const hasAudio = s.audio.length > 0;
  if (hasAudio) {
    // одна дорожка — «[a0]apad,atrim…»; несколько — «[a0][a1]amix…,apad,atrim…» (без нормализации: громкость как в плеере)
    const inputs = s.audio.map((_, i) => `[a${i}]`).join('');
    const mix = s.audio.length > 1 ? `amix=inputs=${s.audio.length}:normalize=0:dropout_transition=0,` : '';
    parts.push(`${inputs}${mix}apad,atrim=0:${dur.toFixed(6)}[aout]`);
  }
  // MP4 — 8 бит 4:2:0; ProRes 422 HQ — 10 бит 4:2:2 (для монтажа и цветокоррекции); PNG — как есть
  const video = s.format === 'mp4' ? 'vflip,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p'
    : s.format === 'prores' ? 'vflip,scale=out_color_matrix=bt709:out_range=tv,format=yuv422p10le' : 'vflip';
  parts.push(`[0:v]${video}[vout]`);
  a.push('-filter_complex', parts.join(';'));
  const exact = ['-map_metadata', '-1', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact'];
  if (s.format === 'mp4') {
    a.push('-map', '[vout]');
    if (hasAudio) a.push('-map', '[aout]');
    a.push('-c:v', 'libx264', '-preset', 'medium', '-crf', String(s.crf ?? 16), '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-x264-params', `threads=${s.x264Threads ?? X264_THREADS}`);
    if (hasAudio) a.push('-c:a', 'aac', '-b:a', '320k');
    a.push('-t', dur.toFixed(6), '-movflags', '+faststart', ...exact, s.out);
  } else if (s.format === 'prores') {
    a.push('-map', '[vout]');
    if (hasAudio) a.push('-map', '[aout]');
    // profile 3 = 422 HQ; vendor apl0 — так файл принимают Final Cut и Resolve
    a.push('-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-threads', '1');
    if (hasAudio) a.push('-c:a', 'pcm_s16le');
    a.push('-t', dur.toFixed(6), '-f', 'mov', ...exact, s.out);
  } else {
    a.push('-map', '[vout]', '-f', 'image2', '-start_number', '1', ...exact, path.join(s.out, 'frame_%05d.png'));
    if (hasAudio) a.push('-map', '[aout]', '-c:a', 'pcm_s16le', ...exact, path.join(s.out, 'audio.wav'));
  }
  return a;
}

/** Путь к FFmpeg: INNERLIGHT_FFMPEG → ffmpeg-static (в собранном приложении — из app.asar.unpacked) → «ffmpeg» из PATH. */
export function resolveFfmpeg(): string {
  const env = process.env.INNERLIGHT_FFMPEG;
  if (env) return env;
  try {
    const p = (createRequire(__filename_())('ffmpeg-static') as string | null) ?? '';
    const unpacked = p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    if (unpacked && existsSync(unpacked)) return unpacked;
    if (p && existsSync(p)) return p;
  } catch { /* нет пакета */ }
  return 'ffmpeg';
}
// в CJS-сборке (Electron) — __filename, в ESM (тесты) — import.meta.url
function __filename_(): string {
  return typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'package.json');
}

/** Поток кадров в FFmpeg с учётом заполнения буфера; abort — убить процесс и удалить частичный результат. */
export class FrameSink {
  #proc: ChildProcessWithoutNullStreams;
  #err = '';
  #done: Promise<void>;
  #aborted = false;
  readonly expected: number;
  written = 0;

  private constructor(readonly spec: ExportSpec, ffmpeg: string, readonly before: Map<string, number> | null) {
    this.expected = spec.width * spec.height * 4;
    this.#proc = spawn(ffmpeg, ffmpegArgs(spec), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#proc.stderr.on('data', (d: Buffer) => { this.#err = (this.#err + d.toString()).slice(-4000); });
    this.#done = new Promise((resolve, reject) => {
      this.#proc.on('error', (e) => reject(new Error(`FFmpeg не запустился: ${e.message}`)));
      this.#proc.on('close', (code) => (code === 0 || this.#aborted ? resolve() : reject(new Error(`FFmpeg завершился с кодом ${code}: ${this.#err.trim()}`))));
    });
    this.#done.catch(() => {});
  }

  static async open(spec: ExportSpec, ffmpeg = resolveFfmpeg()): Promise<FrameSink> {
    // папка PNG может уже существовать и быть не пустой: запомнить, что в ней было, чтобы отмена не тронула чужое
    let before: Map<string, number> | null = null;
    if (spec.format === 'png') {
      before = await snapshotDir(spec.out);
      await fs.mkdir(spec.out, { recursive: true });
    } else await fs.mkdir(path.dirname(spec.out), { recursive: true });
    return new FrameSink(spec, ffmpeg, before);
  }

  async write(frame: Uint8Array): Promise<void> {
    if (frame.byteLength !== this.expected) throw new Error(`кадр ${frame.byteLength} байт, ожидалось ${this.expected}`);
    const ok = this.#proc.stdin.write(frame);
    this.written++;
    if (!ok) await new Promise<void>((resolve, reject) => {
      const onDrain = () => { cleanup(); resolve(); };
      const onClose = () => { cleanup(); reject(new Error(this.#err.trim() || 'FFmpeg закрылся')); };
      const cleanup = () => { this.#proc.stdin.off('drain', onDrain); this.#proc.off('close', onClose); };
      this.#proc.stdin.once('drain', onDrain);
      this.#proc.once('close', onClose);
    });
  }

  async finish(): Promise<void> {
    this.#proc.stdin.end();
    await this.#done;
  }

  async abort(): Promise<void> {
    this.#aborted = true;
    this.#proc.kill('SIGKILL');
    await this.#done.catch(() => {});
    if (this.spec.format === 'png') await this.#removeSequence().catch(() => {});
    else await fs.rm(this.spec.out, { force: true }).catch(() => {});
  }

  /** PNG: убрать только то, что записал этот экспорт (кадры и звук — новые или переписанные), папку — если создали сами. */
  async #removeSequence() {
    for (const [name, mtime] of (await snapshotDir(this.spec.out)) ?? []) {
      if (/^(frame_\d{5}\.png|audio\.wav)$/.test(name) && this.before?.get(name) !== mtime) await fs.rm(path.join(this.spec.out, name), { force: true });
    }
    if (!this.before) await fs.rmdir(this.spec.out);
  }
}

/** Имена в папке и время их изменения; null — папки нет. */
async function snapshotDir(dir: string): Promise<Map<string, number> | null> {
  const names = await fs.readdir(dir).catch(() => null);
  if (!names) return null;
  return new Map(await Promise.all(names.map(async (n) => [n, (await fs.stat(path.join(dir, n)).catch(() => null))?.mtimeMs ?? 0] as const)));
}
