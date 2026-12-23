/**
 * Экспорт в основном процессе: проект читается с диска, кадры рисует скрытое окно export.html
 * (тот же FrameRenderer, что и превью, но в полном размере), кадры уходят в FFmpeg.
 * Тот же путь работает без интерфейса: `InnerLight --export <папка проекта> --out <файл>`.
 */
import { resolveShutter, type ShutterRule } from '../../core/motion/shutter-rule.js';
import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import path from 'node:path';
import type { ProjectDoc } from '../../core/schema.js';
import { exportFrames } from '../../core/range.js';
import { exportExt, FrameSink, resolveFfmpeg, type ExportFormat } from '../../node/export.js';
import { exportAudio } from '../../node/media.js';
import { loadProject } from '../../node/project-file.js';
import { allowDoc, closeFrameReaders } from './media.js';
import { SECURE_PREFS } from './app-scheme.js';

export interface ExportRequest {
  dir: string;
  out: string;
  format: ExportFormat;
  /** Доля размера клипа: 1, 0.5, 0.25. */
  scale: number;
  /** Подкадров на кадр для motion blur (1 — без блюра). */
  mb: number;
  /** Угол затвора, ° (180 — как у кино). */
  shutter: number;
  /** Какой затвор использовать, если в проекте есть локальный Motion Blur, а глобальный включён (иначе экспорт откажется стартовать). */
  shutterRule?: ShutterRule;
  /** Только отрезок вход/выход проекта (если он не задан — весь клип). */
  range?: boolean;
  /** Потоки H.264: по умолчанию 4; 1 — эталонный режим (сверки), медленнее. */
  x264Threads?: number;
}
/** first — номер первого кадра клипа (у отрезка не ноль), frames — сколько кадров рисовать. */
export interface ExportJob { doc: ProjectDoc; dir: string; w: number; h: number; fps: number; first: number; frames: number; mb: number; shutter: number; /** Локальный Motion Blur слоёв не применяется: действует глобальный затвор. */ localOff: boolean }
export interface ExportProgress { frame: number; frames: number }

interface Run {
  job: ExportJob;
  sink: FrameSink;
  win: BrowserWindow;
  onProgress: (p: ExportProgress) => void;
  resolve: () => void;
  reject: (e: Error) => void;
  cancelled: boolean;
}

let current: Run | null = null;
const even = (x: number) => Math.max(2, Math.round(x / 2) * 2);

export function exportRunning() { return !!current; }

/** IPC окна экспорта — регистрируется один раз. */
export function registerExportIpc() {
  const runOf = (wc: WebContents) => (current && current.win.webContents.id === wc.id ? current : null);
  ipcMain.handle('export:job', (e) => runOf(e.sender)?.job ?? null);
  ipcMain.handle('export:frame', async (e, i: number, data: Uint8Array) => {
    const r = runOf(e.sender);
    if (!r || r.cancelled) return false;
    await r.sink.write(data);
    r.onProgress({ frame: i + 1, frames: r.job.frames });
    return true;
  });
  ipcMain.handle('export:finish', async (e, error: string | null) => {
    const r = runOf(e.sender);
    if (!r) return;
    current = null;
    r.win.destroy();
    closeFrameReaders();
    if (error) { await r.sink.abort(); r.reject(new Error(error)); return; }
    try { await r.sink.finish(); r.resolve(); } catch (err) { await r.sink.abort(); r.reject(err as Error); }
  });
}

export async function runExport(req: ExportRequest, preload: string, page: string, onProgress: (p: ExportProgress) => void): Promise<void> {
  if (current) throw new Error('экспорт уже идёт');
  const { doc } = await loadProject(req.dir);
  allowDoc(doc); // экспорт без окна (из командной строки) читает внешние файлы проекта
  const scale = Math.max(0.1, Math.min(1, req.scale));
  const { first, count } = exportFrames(doc, !!req.range);
  const shutterRes = resolveShutter(doc, Math.max(1, Math.min(64, Math.round(req.mb))), req.shutterRule);
  if (shutterRes.error) throw new Error(shutterRes.error);
  const job: ExportJob = {
    doc, dir: req.dir, w: even(doc.comp.w * scale), h: even(doc.comp.h * scale), fps: doc.comp.fps, first, frames: count,
    mb: shutterRes.mb, shutter: Math.max(0, Math.min(360, req.shutter)), localOff: shutterRes.localOff,
  };
  // связанный звук видео с изменённым временем картинки — «как пластинка», посчитанным WAV
  const audio = await exportAudio(doc, req.dir, first / doc.comp.fps);
  const sink = await FrameSink.open({ format: req.format, out: path.resolve(req.out), width: job.w, height: job.h, fps: job.fps, frames: job.frames, audio, ...(req.x264Threads ? { x264Threads: req.x264Threads } : {}) }, resolveFfmpeg());
  const win = new BrowserWindow({
    show: false, width: 400, height: 300, paintWhenInitiallyHidden: true,
    webPreferences: { preload, ...SECURE_PREFS, backgroundThrottling: false },
  });
  return new Promise<void>((resolve, reject) => {
    current = { job, sink, win, onProgress, resolve, reject, cancelled: false };
    win.webContents.on('render-process-gone', (_e, d) => { if (current?.win === win) { current = null; void sink.abort(); reject(new Error(`окно экспорта упало: ${d.reason}`)); } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    void win.loadURL(page);
  });
}

export async function cancelExport() {
  const r = current;
  if (!r) return;
  r.cancelled = true;
  current = null;
  r.win.destroy();
  closeFrameReaders();
  await r.sink.abort();
  r.reject(new Error('экспорт отменён'));
}

/** Аргументы командной строки для экспорта без окна; null — обычный запуск. */
export function parseExportArgs(argv: string[]): ExportRequest | null {
  const i = argv.indexOf('--export');
  if (i < 0 || !argv[i + 1]) return null;
  const get = (k: string) => { const j = argv.indexOf(k); return j >= 0 ? argv[j + 1] : undefined; };
  const dir = path.resolve(argv[i + 1]!);
  const f = get('--format');
  const format: ExportFormat = f === 'png' || f === 'prores' ? f : 'mp4';
  return {
    dir, format,
    out: path.resolve(get('--out') ?? path.join(dir, format === 'png' ? 'export-frames' : `export${exportExt(format)}`)),
    scale: Number(get('--scale') ?? 1), mb: Number(get('--mb') ?? 1), shutter: Number(get('--shutter') ?? 180),
    range: argv.includes('--range'),
    // эталонный режим: один поток кодировщика
    ...(get('--x264-threads') ? { x264Threads: Math.max(1, Math.min(16, Math.round(Number(get('--x264-threads'))) || 1)) } : {}),
    shutterRule: get('--shutter-rule') === 'global' || get('--shutter-rule') === 'local' ? (get('--shutter-rule') as ShutterRule) : undefined,
  };
}
