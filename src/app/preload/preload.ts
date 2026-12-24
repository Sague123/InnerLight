import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { FontAssetT, ProjectDoc } from '../../core/schema.js';
import type { ClaudeEvent } from '../../node/claude-cli.js';
import type { ToolResult } from '../../node/mcp-http.js';
import type { ProjectSetup } from '../shared/project-setup.js';
import type { MediaInfo } from '../../node/media.js';
import type { SystemFamily } from '../../node/fonts.js';
import type { JournalEntry } from '../../core/store.js';
import type { ImportOptions, ImportPlan } from '../../core/hlae/types.js';
import type { SeqFrame } from '../../node/hlae/seqframe.js';
import type { DepthFrame } from '../../core/hlae/depth.js';

export interface OpenedProject {
  dir: string;
  name: string;
  doc: ProjectDoc;
  seq: number;
  warnings: string[];
}

/** Всё, что окно может попросить у системы. Больше ничего из Node в окно не попадает. */
const api = {
  platform: process.platform,
  /** Настройки пользователя (раскладка и т. п.), прочитанные при запуске окна. */
  prefs: ipcRenderer.sendSync('prefs:read') as Record<string, unknown>,
  setPref: (key: string, value: unknown): Promise<void> => ipcRenderer.invoke('prefs:set', key, value),
  /** Новый проект с настройками из окна; dir — только для автотестов. */
  newProject: (setup?: Partial<ProjectSetup>, dir?: string): Promise<OpenedProject | null> => ipcRenderer.invoke('project:new', setup, dir),
  openProject: (dir?: string): Promise<OpenedProject | null> => ipcRenderer.invoke('project:open', dir),
  recent: (): Promise<{ dir: string; name: string }[]> => ipcRenderer.invoke('project:recent'),
  appendJournal: (dir: string, entries: JournalEntry[]): Promise<void> => ipcRenderer.invoke('project:append', dir, entries),
  saveProject: (dir: string, doc: ProjectDoc, seq: number): Promise<void> => ipcRenderer.invoke('project:save', dir, doc, seq),
  /** Без paths — диалог выбора; с paths — файлы, перетащенные в окно. */
  importAudio: (dir: string, paths?: string[], mode?: 'link' | 'copy'): Promise<{ file: string; name: string }[]> => ipcRenderer.invoke('media:import', dir, paths, mode),
  /** Фото, GIF, видео по правилу проекта (ссылка или копия); каждый файл — со сведениями из FFmpeg или с ошибкой. */
  importMedia: (dir: string, mode: 'link' | 'copy', paths?: string[]): Promise<({ name: string; file: string; info: MediaInfo } | { name: string; error: string })[]> => ipcRenderer.invoke('media:importMedia', dir, mode, paths),
  /** Чем показывать файл: read — путь для readMedia (фото, HEIC → PNG из cache/), url — прокси для <video>. */
  mediaPreview: (dir: string, file: string, kind: 'image' | 'gif' | 'video', alpha: boolean): Promise<{ read?: string; url?: string }> => ipcRenderer.invoke('media:preview', dir, file, kind, alpha),
  /** Точный кадр видео для экспорта: RGBA сверху вниз. */
  /** Звук видео для плеера: путь для readMedia (FLAC из cache/). */
  mediaAudio: (dir: string, file: string): Promise<string> => ipcRenderer.invoke('media:audio', dir, file),
  mediaFrame: (dir: string, file: string, w: number, h: number, fps: number, index: number): Promise<Uint8Array> => ipcRenderer.invoke('media:frame', dir, file, w, h, fps, index),
  mediaMissing: (dir: string, files: string[]): Promise<string[]> => ipcRenderer.invoke('media:missing', dir, files),
  mediaLocate: (dir: string, file: string, mode: 'link' | 'copy', folder?: boolean): Promise<string | null> => ipcRenderer.invoke('media:locate', dir, file, mode, folder),
  /** Кадр последовательности записи: PNG — байты, TGA — RGBA сверху вниз. */
  mediaSeqFrame: (dir: string, folder: string, name: string): Promise<SeqFrame> => ipcRenderer.invoke('media:seqFrame', dir, folder, name),
  /** Кадр глубины записи (EXR) — float как есть: для Depth Pick. */
  hlaeDepthFrame: (dir: string, folder: string, name: string, channel: string): Promise<DepthFrame> => ipcRenderer.invoke('hlae:depthFrame', dir, folder, name, channel),
  /** «Импорт → HLAE Take»: без root — диалог выбора папки; null — отменено. */
  hlaeScan: (opts?: ImportOptions, root?: string): Promise<ImportPlan | null> => ipcRenderer.invoke('hlae:scan', opts, root),
  mediaCollect: (dir: string, files: string[]): Promise<Record<string, string>> => ipcRenderer.invoke('media:collect', dir, files),
  pathForFile: (f: File): string => webUtils.getPathForFile(f),
  autoOpen: (): Promise<string | null> => ipcRenderer.invoke('app:autoOpen'),
  showFile: (file: string): Promise<void> => ipcRenderer.invoke('app:showFile', file),
  /** Показать файл из папки проекта (путь внутри проекта) в Finder / проводнике. */
  showMedia: (dir: string, rel: string): Promise<void> => ipcRenderer.invoke('app:showMedia', dir, rel),
  /** Экспорт из окна: без out — диалог сохранения. Ждёт окончания. */
  startExport: (req: { dir: string; out?: string; format: 'mp4' | 'prores' | 'png'; scale: number; mb: number; shutter: number; shutterRule?: 'global' | 'local'; range?: boolean; x264Threads?: number }): Promise<{ ok: boolean; out?: string; error?: string; cancelled?: boolean }> => ipcRenderer.invoke('export:start', req),
  cancelExport: (): Promise<void> => ipcRenderer.invoke('export:cancel'),
  onExportProgress: (cb: (p: { frame: number; frames: number }) => void) => {
    const h = (_e: unknown, p: { frame: number; frames: number }) => cb(p);
    ipcRenderer.on('export:progress', h);
    return () => { ipcRenderer.off('export:progress', h); };
  },
  /* Локальная сессия агента; запускается только доверенным контроллером окна. */
  agentStart: (): Promise<{ mcpServers: Record<string, { type: string; url: string; headers: { Authorization: string } }> }> => ipcRenderer.invoke('agent:start'),
  agentStop: (): Promise<void> => ipcRenderer.invoke('agent:stop'),
  agentResult: (id: number, result: unknown): Promise<void> => ipcRenderer.invoke('agent:result', id, result),
  onAgentCall: (cb: (call: { id: number; method: string; args: unknown[] }) => void) => {
    const h = (_e: unknown, c: { id: number; method: string; args: unknown[] }) => cb(c);
    ipcRenderer.on('agent:call', h);
    return () => { ipcRenderer.off('agent:call', h); };
  },
  /* Claude */
  claudeStatus: (force?: boolean): Promise<{ found: boolean; version?: string; path?: string; error?: string }> => ipcRenderer.invoke('claude:status', force),
  claudeSettings: (patch?: { path?: string | null; model?: string | null }): Promise<{ path: string | null; model: string | null }> => ipcRenderer.invoke('claude:settings', patch),
  claudeSend: (req: { prompt: string; resume?: string | null }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('claude:send', req),
  claudeStop: (): Promise<void> => ipcRenderer.invoke('claude:stop'),
  onClaudeEvent: (cb: (e: ClaudeEvent) => void) => {
    const h = (_e: unknown, ev: ClaudeEvent) => cb(ev);
    ipcRenderer.on('claude:event', h);
    return () => { ipcRenderer.off('claude:event', h); };
  },
  onClaudeTool: (cb: (call: { id: number; name: string; args: Record<string, unknown> }) => void) => {
    const h = (_e: unknown, c: { id: number; name: string; args: Record<string, unknown> }) => cb(c);
    ipcRenderer.on('claude:tool', h);
    return () => { ipcRenderer.off('claude:tool', h); };
  },
  claudeToolResult: (id: number, result: ToolResult): Promise<void> => ipcRenderer.invoke('claude:toolResult', id, result),
  /* окно экспорта */
  exportJob: (): Promise<{ doc: ProjectDoc; dir: string; w: number; h: number; fps: number; first: number; frames: number; mb: number; shutter: number; localOff: boolean } | null> => ipcRenderer.invoke('export:job'),
  exportFrame: (i: number, data: Uint8Array): Promise<boolean> => ipcRenderer.invoke('export:frame', i, data),
  exportFinish: (error: string | null): Promise<void> => ipcRenderer.invoke('export:finish', error),
  readMedia: (dir: string, rel: string): Promise<Uint8Array> => ipcRenderer.invoke('media:read', dir, rel),
  importAsset: (dir: string, kind: 'hdri' | 'image', paths?: string[]): Promise<string | null> => ipcRenderer.invoke('media:importAsset', dir, kind, paths),
  /* шрифты 2D-текста */
  /** TTF, OTF, TTC → fonts/ проекта: без paths — диалог; null — отменено. */
  importFonts: (dir: string, paths?: string[]): Promise<{ fonts: FontAssetT[]; errors: { name: string; error: string }[] } | null> => ipcRenderer.invoke('fonts:import', dir, paths),
  systemFonts: (refresh?: boolean): Promise<SystemFamily[]> => ipcRenderer.invoke('fonts:system', refresh),
  useSystemFont: (dir: string, family: string): Promise<FontAssetT[]> => ipcRenderer.invoke('fonts:useSystem', dir, family),
  readFont: (dir: string, family: string, file: FontAssetT['files'][number]): Promise<{ bytes: Uint8Array; exact: boolean } | null> => ipcRenderer.invoke('fonts:read', dir, family, file),
  reveal: (dir: string): Promise<string> => ipcRenderer.invoke('app:reveal', dir),
  /** Обычное «вырезать/копировать/вставить/выделить всё» браузера — когда дело в поле ввода, а не в ключах. */
  editNative: (cmd: 'cut' | 'copy' | 'paste' | 'selectAll'): void => ipcRenderer.send('edit:native', cmd),
  /** Поднять главное окно (диалог вызвали из окна вынесенной панели). */
  focusMain: (): void => ipcRenderer.send('window:focusMain'),
  onMenu: (fn: (cmd: string) => void) => {
    const h = (_e: unknown, cmd: string) => fn(cmd);
    ipcRenderer.on('menu', h);
    return () => { ipcRenderer.removeListener('menu', h); };
  },
};

export type InnerlightApi = typeof api;
contextBridge.exposeInMainWorld('innerlight', api);
