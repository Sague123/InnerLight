/**
 * «Импорт → HLAE Take» в основном процессе: выбрать папку записи, разобрать её (только чтение) и разрешить окну читать
 * файлы записи — те, что войдут в проект ссылками. Сами исходники не меняются и не копируются.
 */
import { BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'node:path';
import type { ImportOptions, ImportPlan } from '../../core/hlae/types.js';
import { scanRecording } from '../../node/hlae/scan.js';
import { readDepthFrame, readSequenceFrame } from '../../node/hlae/seqframe.js';
import { allow, readable } from './media.js';

/** Папки, которые человек выбрал (или перетащил) для импорта: пересканировать с другими настройками можно только их. */
const roots = new Set<string>();

function allowPlan(plan: ImportPlan) {
  for (const t of plan.takes) {
    for (const s of t.sources) allow(s.kind === 'sequence' ? path.dirname(s.path) : s.path);
    if (t.camera) allow(t.camera.path);
  }
}

export function registerHlaeIpc(getWin: () => BrowserWindow | null) {
  /** Без root — диалог выбора папки; root — перетащенная папка или повтор разбора с новыми настройками. */
  ipcMain.handle('hlae:scan', async (_e, opts: ImportOptions = {}, root?: string) => {
    let dir = root;
    if (!dir) {
      const r = await dialog.showOpenDialog(getWin()!, { title: 'Папка записи HLAE (take)', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    dir = path.resolve(dir);
    roots.add(dir);
    const plan = await scanRecording(dir, opts);
    allowPlan(plan);
    return plan;
  });

  /** Кадр последовательности: PNG — байты, TGA — RGBA сверху вниз. folder — путь документа (папка), name — имя кадра. */
  /** Кадр глубины EXR — float как есть (данные для точки привязки, не картинка). */
  ipcMain.handle('hlae:depthFrame', async (_e, dir: string, folder: string, name: string, channel: string) => readDepthFrame(readable(dir, folder), name, channel));

  ipcMain.handle('media:seqFrame', async (_e, dir: string, folder: string, name: string) => readSequenceFrame(readable(dir, folder), name));
}
