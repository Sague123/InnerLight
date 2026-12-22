/**
 * Пробы через ffmpeg (тот же ffmpeg-static, что у InnerLight). Только чтение исходников: ffmpeg пишет в null или в stdout.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export function resolveFfmpeg(): string {
  const env = process.env.INNERLIGHT_FFMPEG;
  if (env) return env;
  try {
    const p = (createRequire(import.meta.url)('ffmpeg-static') as string | null) ?? '';
    const unpacked = p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    if (unpacked && existsSync(unpacked)) return unpacked;
    if (p && existsSync(p)) return p;
  } catch { /* нет пакета */ }
  return 'ffmpeg';
}

export function run(args: string[], ffmpeg = resolveFfmpeg()): Promise<{ code: number; stderr: string; stdout: Buffer }> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); if (err.length > 4e6) err = err.slice(-2e6); });
    p.on('error', reject);
    p.on('close', (code) => resolve({ code: code ?? -1, stderr: err, stdout: Buffer.concat(out) }));
  });
}

export interface VideoProbe {
  codec: string;
  pixFmt: string;
  w: number;
  h: number;
  /** Частота из контейнера (r_frame_rate, «N fps»), без округления до «красивой». */
  fps: number | null;
  /** tbr — для проверки: у VFR/битых файлов отличается от fps. */
  tbr: number | null;
  alpha: boolean;
  duration: number | null;
  startTime: number | null;
  hasAudio: boolean;
}

const num = (s: string | undefined) => {
  if (!s) return null;
  const m = /^([\d.]+)(k?)$/.exec(s);
  return m ? Number(m[1]) * (m[2] ? 1000 : 1) : null;
};

/** Разобрать `ffmpeg -i` (первый видеопоток). */
export function parseVideoProbe(stderr: string): VideoProbe | null {
  const line = /Stream #\d+:\d+[^\n]*?: Video: ([^\n]*)/.exec(stderr)?.[1];
  if (!line) return null;
  const parts: string[] = [];
  let depth = 0, cur = '';
  for (const ch of line) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const codec = (parts[0] ?? '').split(' ')[0] ?? '';
  const pixFmt = (parts[1] ?? '').split('(')[0]!.trim();
  const size = parts.map((p) => /^(\d+)x(\d+)/.exec(p)).find(Boolean);
  const fps = num(parts.map((p) => /^([\d.]+k?) fps/.exec(p)?.[1]).find(Boolean));
  const tbr = num(parts.map((p) => /^([\d.]+k?) tbr/.exec(p)?.[1]).find(Boolean));
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const start = /start: (-?[\d.]+)/.exec(stderr);
  return {
    codec, pixFmt, w: size ? Number(size[1]) : 0, h: size ? Number(size[2]) : 0, fps, tbr,
    alpha: /^(yuva|rgba|argb|bgra|abgr|ya|gbrap)/.test(pixFmt) || /alpha_mode\s*:\s*1/.test(stderr),
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null,
    startTime: start ? Number(start[1]) : null,
    hasAudio: /Stream #\d+:\d+[^\n]*?: Audio:/.test(stderr),
  };
}

export async function probeVideo(file: string): Promise<VideoProbe | null> {
  const r = await run(['-hide_banner', '-i', file]);
  return parseVideoProbe(r.stderr);
}

export interface VideoTimestamps {
  /** Пакетов (кадров) в файле. */
  packets: number;
  /** Кадров по сетке времени (с учётом выпавших): последний индекс + 1. */
  frameCount: number;
  /** Частота по медиане шага меток. */
  fps: number | null;
  /** Индексы кадров по сетке времени, которых нет в файле. */
  missing: number[];
  /** Кадров с меткой не на сетке (переменный FPS). */
  offGrid: number;
}

/** Разобрать вывод `-f framecrc` (по строке на пакет, метки в timebase потока). */
export function parseFrameCrc(text: string): VideoTimestamps | null {
  const tb = /^#tb 0: (\d+)\/(\d+)/m.exec(text);
  if (!tb) return null;
  const unit = Number(tb[1]) / Number(tb[2]);
  const pts: number[] = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const f = line.split(',').map((x) => x.trim());
    if (f[0] !== '0') continue;
    pts.push(Number(f[2]) * unit);
  }
  if (!pts.length) return { packets: 0, frameCount: 0, fps: null, missing: [], offGrid: 0 };
  pts.sort((a, b) => a - b);
  const d = pts.slice(1).map((v, i) => v - pts[i]!).filter((x) => x > 0).sort((a, b) => a - b);
  const step = d.length ? d[d.length >> 1]! : 0;
  if (!step) return { packets: pts.length, frameCount: pts.length, fps: null, missing: [], offGrid: 0 };
  const idx = pts.map((p) => (p - pts[0]!) / step);
  const have = new Set<number>();
  let offGrid = 0;
  for (const x of idx) { const k = Math.round(x); if (Math.abs(x - k) > 0.25) offGrid++; have.add(k); }
  const last = Math.round(idx.at(-1)!);
  const missing: number[] = [];
  for (let k = 0; k <= last; k++) if (!have.has(k)) missing.push(k);
  return { packets: pts.length, frameCount: last + 1, fps: 1 / step, missing, offGrid };
}

/** Метки всех кадров: демуксер без декодирования (быстро и для 500 fps). */
export async function videoTimestamps(file: string): Promise<VideoTimestamps | null> {
  const r = await run(['-hide_banner', '-v', 'error', '-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', '-']);
  return r.code === 0 ? parseFrameCrc(r.stdout.toString()) : null;
}

export async function countFrames(file: string): Promise<number | null> {
  return (await videoTimestamps(file))?.packets ?? null;
}

export interface AudioProbe { sampleRate: number; channels: number; duration: number | null; codec: string }
export async function probeAudio(file: string): Promise<AudioProbe | null> {
  const r = await run(['-hide_banner', '-i', file]);
  const a = /Stream #\d+:\d+[^\n]*?: Audio: ([^,\n]+)[^\n]*?, (\d+) Hz, ([^,\n]+)/.exec(r.stderr);
  if (!a) return null;
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.stderr);
  const ch = a[3]!.trim();
  return {
    codec: a[1]!.trim().split(' ')[0]!, sampleRate: Number(a[2]),
    channels: ch === 'mono' ? 1 : ch === 'stereo' ? 2 : Number(/^(\d+)/.exec(ch)?.[1] ?? 0),
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null,
  };
}
