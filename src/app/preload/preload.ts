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
