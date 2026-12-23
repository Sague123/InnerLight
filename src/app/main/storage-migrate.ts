/**
 * Окно раньше грузилось из file://, теперь — из app://innerlight. localStorage привязан к origin, поэтому
 * мелкие настройки окна (последний экспорт, привязка, настройки нового проекта) один раз переносятся
 * из старого origin в новый. Только ключи приложения и только те, которых в новом origin ещё нет.
 */
import { app, BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { appUrl, POPOUT_PAGE, SECURE_PREFS } from './app-scheme.js';

const DONE = 'appOrigin';
/** Какие ключи localStorage принадлежат приложению. */
export const isAppStorageKey = (k: string) => k.startsWith('innerlight');

export async function migrateLocalStorage(prefs: { all: Record<string, unknown>; set(k: string, v: unknown): Promise<void> }, rendererDir: string) {
  if (prefs.all[DONE] === 'app') return;
  // новая установка: хранилища окна ещё нет — переносить нечего, скрытое окно не нужно
  if (!existsSync(path.join(app.getPath('userData'), 'Local Storage', 'leveldb'))) { await prefs.set(DONE, 'app'); return; }
  // пустая страница без скриптов: popout.html есть в обоих origin
  const w = new BrowserWindow({ show: false, webPreferences: { ...SECURE_PREFS } });
  try {
    await w.loadFile(path.join(rendererDir, POPOUT_PAGE));
    const old = JSON.parse(await w.webContents.executeJavaScript(
      `JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('innerlight')).map((k) => [k, localStorage.getItem(k)])))`,
    ) as string) as Record<string, string>;
    const entries = Object.entries(old).filter(([k, v]) => isAppStorageKey(k) && typeof v === 'string');
    if (entries.length) {
      await w.loadURL(appUrl(POPOUT_PAGE));
      await w.webContents.executeJavaScript(
        `(() => { const e = ${JSON.stringify(entries)}; for (const [k, v] of e) if (localStorage.getItem(k) === null) localStorage.setItem(k, v); return e.length; })()`,
      );
    }
    await prefs.set(DONE, 'app');
  } finally {
    w.destroy();
  }
}
