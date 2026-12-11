import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { analyzeAudio, type AnalyzeOptions, type AnalyzeResult } from '../core/analysis/analyze.js';
import { decodeWav, type Pcm } from '../core/analysis/wav.js';

/**
 * Чтение аудиофайла в моно PCM. WAV читается без зависимостей; MP3, M4A, FLAC, OGG и прочее —
 * через FFmpeg (из FFMPEG_PATH или PATH). В приложении (этап 5) FFmpeg будет лежать в сборке.
 */
export async function readAudioFile(file: string, opts: { ffmpeg?: string; sampleRate?: number } = {}): Promise<Pcm> {
  if (path.extname(file).toLowerCase() === '.wav') {
    try {
      return decodeWav(new Uint8Array(await fs.readFile(file)));
    } catch (e) {
      if ((e as Error).name !== 'WavError') throw e; // необычный WAV — пробуем через FFmpeg
    }
  }
  return decodeWithFfmpeg(file, opts.ffmpeg ?? process.env.FFMPEG_PATH ?? 'ffmpeg', opts.sampleRate ?? 44100);
}

function decodeWithFfmpeg(file: string, ffmpeg: string, sampleRate: number): Promise<Pcm> {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(sampleRate), 'pipe:1'];
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let err = '';
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stderr.on('data', (c: Buffer) => { err += c.toString(); });
    proc.on('error', (e) =>
      reject((e as NodeJS.ErrnoException).code === 'ENOENT'
        ? new Error('FFmpeg не найден: установи его или укажи путь в FFMPEG_PATH (для WAV он не нужен)')
        : e));
    proc.on('close', (code) => {
      if (code !== 0) return reject(new Error(`FFmpeg не смог прочитать файл: ${err.trim() || `код ${code}`}`));
      const buf = Buffer.concat(chunks);
      const samples = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength - (buf.byteLength % 4)));
      resolve({ sampleRate, channels: 1, samples });
    });
  });
}

/** Прочитать файл и проанализировать. Результат кладётся в документ командой set_analysis. */
export async function analyzeAudioFile(file: string, opts: AnalyzeOptions & { ffmpeg?: string } = {}): Promise<AnalyzeResult> {
  const pcm = await readAudioFile(file, opts.ffmpeg ? { ffmpeg: opts.ffmpeg } : {});
  return analyzeAudio(pcm.samples, pcm.sampleRate, opts);
}
