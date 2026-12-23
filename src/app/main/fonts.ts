/** Шрифты в основном процессе: импорт в папку проекта, список системных, чтение файла шрифта окном. */
import { BrowserWindow, dialog, ipcMain } from 'electron';
import path from 'node:path';
import type { FontAssetT } from '../../core/schema.js';
import { FONT_EXT, importFont, readProjectFont, SystemFonts } from '../../node/fonts.js';

export function registerFontIpc(getWin: () => BrowserWindow | null) {
  const system = new SystemFonts();

  /** Файлы TTF/OTF/TTC: без paths — диалог. Ошибка одного файла не мешает остальным. null — отменено. */
  ipcMain.handle('fonts:import', async (_e, dir: string, given?: string[]) => {
    let picked = given?.filter((p) => FONT_EXT.includes(path.extname(p).slice(1).toLowerCase()));
    if (!given) {
      const r = await dialog.showOpenDialog(getWin()!, { title: 'Добавить шрифт в проект', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Шрифты', extensions: FONT_EXT }] });
      if (r.canceled) return null;
      picked = r.filePaths;
    }
    const fonts: FontAssetT[] = [], errors: { name: string; error: string }[] = [];
    for (const src of picked ?? []) {
      try { fonts.push(...(await importFont(dir, src))); } catch (e) { errors.push({ name: path.basename(src), error: (e as Error).message }); }
    }
    return { fonts, errors };
  });
  ipcMain.handle('fonts:system', (_e, refresh?: boolean) => system.list(refresh));
  ipcMain.handle('fonts:useSystem', (_e, dir: string, family: string) => system.use(dir, family));

  /** Файл шрифта по записи документа: проекта — из его папки fonts/, системный — только из установленных (путь окно не задаёт). */
  ipcMain.handle('fonts:read', async (_e, dir: string, family: string, file: FontAssetT['files'][number]) => {
    if (file.file === null) return system.read(family, file);
    const bytes = await readProjectFont(dir, file.file);
    return bytes && { bytes, exact: true };
  });
}
