import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ProjectDoc } from '../../core/schema.js';
import type { JournalEntry } from '../../core/store.js';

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
  newProject: (): Promise<OpenedProject | null> => ipcRenderer.invoke('project:new'),
  openProject: (dir?: string): Promise<OpenedProject | null> => ipcRenderer.invoke('project:open', dir),
  recent: (): Promise<{ dir: string; name: string }[]> => ipcRenderer.invoke('project:recent'),
  appendJournal: (dir: string, entries: JournalEntry[]): Promise<void> => ipcRenderer.invoke('project:append', dir, entries),
  saveProject: (dir: string, doc: ProjectDoc, seq: number): Promise<void> => ipcRenderer.invoke('project:save', dir, doc, seq),
  /** Без paths — диалог выбора; с paths — файлы, перетащенные в окно. */
  importAudio: (dir: string, paths?: string[]): Promise<{ file: string; name: string }[]> => ipcRenderer.invoke('media:import', dir, paths),
  pathForFile: (f: File): string => webUtils.getPathForFile(f),
  autoOpen: (): Promise<string | null> => ipcRenderer.invoke('app:autoOpen'),
  showFile: (file: string): Promise<void> => ipcRenderer.invoke('app:showFile', file),
  /** Экспорт из окна: без out — диалог сохранения. Ждёт окончания. */
  startExport: (req: { dir: string; out?: string; format: 'mp4' | 'png'; scale: number; mb: number; shutter: number }): Promise<{ ok: boolean; out?: string; error?: string; cancelled?: boolean }> => ipcRenderer.invoke('export:start', req),
  cancelExport: (): Promise<void> => ipcRenderer.invoke('export:cancel'),
  onExportProgress: (cb: (p: { frame: number; frames: number }) => void) => {
    const h = (_e: unknown, p: { frame: number; frames: number }) => cb(p);
    ipcRenderer.on('export:progress', h);
    return () => { ipcRenderer.off('export:progress', h); };
  },
  /* окно экспорта */
  exportJob: (): Promise<{ doc: ProjectDoc; w: number; h: number; fps: number; frames: number; mb: number; shutter: number } | null> => ipcRenderer.invoke('export:job'),
  exportFrame: (i: number, data: Uint8Array): Promise<boolean> => ipcRenderer.invoke('export:frame', i, data),
  exportFinish: (error: string | null): Promise<void> => ipcRenderer.invoke('export:finish', error),
  readMedia: (dir: string, rel: string): Promise<Uint8Array> => ipcRenderer.invoke('media:read', dir, rel),
  reveal: (dir: string): Promise<string> => ipcRenderer.invoke('app:reveal', dir),
  onMenu: (fn: (cmd: string) => void) => {
    const h = (_e: unknown, cmd: string) => fn(cmd);
    ipcRenderer.on('menu', h);
    return () => { ipcRenderer.removeListener('menu', h); };
  },
};

export type InnerlightApi = typeof api;
contextBridge.exposeInMainWorld('innerlight', api);
