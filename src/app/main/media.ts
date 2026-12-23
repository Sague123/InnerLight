/**
 * Медиа в основном процессе: импорт ссылкой или копией, чтение файлов окном, прокси и HEIC в cache/,
 * точные кадры видео для экспорта, «Найти файл…», «Собрать файлы».
 *
 * Внешние файлы (ссылки) окно читает только из разрешённых: те, на которые ссылается открытый проект,
 * и те, что человек выбрал сам (импорт, перетаскивание, «Найти файл…»). Так ни окно, ни Claude не прочтут чужой файл.
 */
import { BrowserWindow, dialog, ipcMain, net, protocol } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isLinkedFile } from '../../core/media.js';
import type { ProjectDoc } from '../../core/schema.js';
import {
  AUDIO_EXT, collectFiles, copyIntoProject, extractAudio, heicToPng, isHeic, kindOf, makeProxy, MEDIA_EXT, probeMedia, resolveFile, FrameReaderPool, type MediaInfo,
} from '../../node/media.js';

export type FileMode = 'link' | 'copy';
const allowed = new Set<string>();
const key = (p: string) => { const n = path.normalize(path.resolve(p)); return process.platform === 'win32' || process.platform === 'darwin' ? n.toLowerCase() : n; };
export const allow = (p: string) => { allowed.add(key(p)); };
/** Разрешить внешние файлы, на которые ссылается проект (при открытии и перед экспортом). */
export function allowDoc(doc: ProjectDoc) {
  const local = doc.compositions.flatMap((c) => (c.audio ?? []).map((a) => a.file));
  for (const f of [...doc.media.map((m) => m.file), ...doc.audioAssets.map((a) => a.file), ...doc.audio.map((a) => a.file), ...local]) if (f && isLinkedFile(f)) allow(f);
}

/** Путь документа → путь на диске, если окну можно его читать. */
export function readable(dir: string, file: string): string {
  if (isLinkedFile(file)) {
    if (!allowed.has(key(file))) throw new Error('этот файл не добавлен в проект');
    return path.normalize(file);
  }
  const full = path.resolve(dir, ...file.split('/'));
  if (!full.startsWith(path.resolve(dir) + path.sep)) throw new Error('путь вне папки проекта');
  return full;
}

/** Взять файл в проект по правилу проекта: ссылка (путь как есть) или копия в media/. */
async function take(dir: string, src: string, mode: FileMode): Promise<string> {
  if (mode === 'copy') return copyIntoProject(dir, src);
  allow(src);
  return path.resolve(src);
}

const SCHEME = 'ilmedia';
/**
 * Своя схема для потокового видео (прокси) с перемоткой. Регистрируется вместе со схемой окна app://
 * одним вызовом registerSchemesAsPrivileged (см. app-scheme.ts): второй вызов затёр бы первый.
 */
export const MEDIA_SCHEME_PRIVILEGES: Electron.CustomScheme = { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } };
const urlOf = (abs: string) => `${SCHEME}://f/${Buffer.from(abs, 'utf8').toString('base64url')}`;

const readers = new FrameReaderPool();
export function closeFrameReaders() { readers.close(); }

export function registerMediaIpc(getWin: () => BrowserWindow | null) {
  protocol.handle(SCHEME, async (req) => {
    const abs = Buffer.from(new URL(req.url).pathname.slice(1), 'base64url').toString('utf8');
    if (!allowed.has(key(abs))) return new Response('нет доступа', { status: 403 });
    const r = await net.fetch(pathToFileURL(abs).toString(), { headers: req.headers });
    const headers = new Headers(r.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    const range = req.headers.get('range')?.match(/^bytes=(\d+)-(\d*)$/);
    if (range && r.status === 200) {
      const size = (await fs.stat(abs)).size;
      const start = Number(range[1]), end = Math.min(size - 1, range[2] ? Number(range[2]) : size - 1);
      if (start >= size || end < start) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Access-Control-Allow-Origin': '*' } });
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
      headers.set('Content-Length', String(end - start + 1));
      headers.set('Accept-Ranges', 'bytes');
      return new Response(r.body, { status: 206, headers });
    }
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
  });

  ipcMain.handle('media:read', async (_e, dir: string, file: string) => {
    const buf = await fs.readFile(readable(dir, file));
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  /** Фото, GIF и видео: без paths — диалог; каждый файл — с тем, что о нём узнал FFmpeg, или с ошибкой. */
  ipcMain.handle('media:importMedia', async (_e, dir: string, mode: FileMode, given?: string[]) => {
    let picked = given?.filter((p) => kindOf(p));
    if (!given) {
      const r = await dialog.showOpenDialog(getWin()!, { title: 'Добавить фото или видео', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Фото, GIF, видео', extensions: MEDIA_EXT }] });
      if (r.canceled) return [];
      picked = r.filePaths;
    }
    const out: ({ name: string; file: string; info: MediaInfo } | { name: string; error: string })[] = [];
    for (const src of picked ?? []) {
      const name = path.basename(src);
      try {
        const info = await probeMedia(src);
        out.push({ name, file: await take(dir, src, mode), info });
      } catch (e) { out.push({ name, error: (e as Error).message }); }
    }
    return out;
  });

  /** Звук: без paths — диалог. */
  ipcMain.handle('media:import', async (_e, dir: string, given?: string[], mode: FileMode = 'copy') => {
    let picked = given?.filter((p) => AUDIO_EXT.includes(path.extname(p).slice(1).toLowerCase()));
    if (!given) {
      const r = await dialog.showOpenDialog(getWin()!, { title: 'Добавить аудио', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Аудио', extensions: AUDIO_EXT }] });
      if (r.canceled) return [];
      picked = r.filePaths;
    }
    const out: { file: string; name: string }[] = [];
    for (const src of picked ?? []) out.push({ file: await take(dir, src, mode), name: path.basename(src) });
    return out;
  });

  // HDRI и картинки для материалов — по тому же правилу проекта
  ipcMain.handle('media:importAsset', async (_e, dir: string, kind: 'hdri' | 'image', given?: string[], mode: FileMode = 'copy') => {
    const exts = kind === 'hdri' ? ['hdr', 'exr', 'jpg', 'jpeg', 'png'] : ['png', 'jpg', 'jpeg', 'webp'];
    let src = given?.find((p) => exts.includes(path.extname(p).slice(1).toLowerCase()));
    if (!given) {
      const r = await dialog.showOpenDialog(getWin()!, { title: kind === 'hdri' ? 'HDRI для окружения' : 'Текстура', properties: ['openFile'], filters: [{ name: kind === 'hdri' ? 'HDRI' : 'Картинки', extensions: exts }] });
      if (r.canceled) return null;
      src = r.filePaths[0];
    }
    return src ? take(dir, src, mode) : null;
  });

  /**
   * Чем показывать файл в превью: фото — сам файл (HEIC — PNG из cache/), видео — прокси из cache/ (адрес для <video>).
   * read — путь для media:read, url — для <video>.
   */
  ipcMain.handle('media:preview', async (_e, dir: string, file: string, kind: 'image' | 'gif' | 'video', alpha: boolean) => {
    const src = readable(dir, file);
    const cache = path.join(dir, 'cache');
    if (kind === 'image' && isHeic(src)) { const png = await heicToPng(src, cache); allow(png); return { read: png }; }
    if (kind === 'video') { const proxy = await makeProxy(src, cache, { alpha }); allow(proxy); return { url: urlOf(proxy) }; }
    return { read: file };
  });

  /** Звук видео для плеера → путь для media:read (FLAC в cache/). */
  ipcMain.handle('media:audio', async (_e, dir: string, file: string) => {
    const out = await extractAudio(readable(dir, file), path.join(dir, 'cache'));
    allow(out);
    return out;
  });

  /** Точный кадр видео для экспорта (RGBA сверху вниз, w×h). */
  ipcMain.handle('media:frame', async (_e, dir: string, file: string, w: number, h: number, fps: number, index: number) => {
    const buf = await readers.frame(readable(dir, file), w, h, fps, index);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  /** Какие файлы проекта не найдены на диске. */
  ipcMain.handle('media:missing', async (_e, dir: string, files: string[]) => {
    const out: string[] = [];
    for (const f of files) {
      const p = resolveFile(dir, f);
      if (!(await fs.access(p).then(() => true, () => false))) out.push(f);
    }
    return out;
  });

  /** «Найти файл…»: человек показывает, где теперь лежит пропавший файл. */
  ipcMain.handle('media:locate', async (_e, dir: string, file: string, mode: FileMode, folder = false) => {
    if (folder) {
      // последовательность кадров записи — папка целиком
      const r = await dialog.showOpenDialog(getWin()!, { title: `Где теперь папка «${path.basename(file.replace(/\\/g, '/'))}»?`, properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      return take(dir, r.filePaths[0], mode);
    }
    const ext = path.extname(file.replace(/\\/g, '/')).slice(1);
    const r = await dialog.showOpenDialog(getWin()!, { title: `Где теперь «${path.basename(file.replace(/\\/g, '/'))}»?`, properties: ['openFile'], ...(ext ? { filters: [{ name: ext.toUpperCase(), extensions: [ext, ext.toLowerCase(), ext.toUpperCase()] }, { name: 'Все файлы', extensions: ['*'] }] } : {}) });
    if (r.canceled || !r.filePaths[0]) return null;
    return take(dir, r.filePaths[0], mode);
  });

  /** «Собрать файлы»: копии внешних файлов в media/ → новые пути (старые → новые). */
  ipcMain.handle('media:collect', async (_e, dir: string, files: string[]) => {
    for (const f of files) readable(dir, f); // только разрешённые
    return collectFiles(dir, files);
  });
}
