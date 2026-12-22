import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createProject } from '../../core/defaults.js';
import type { ProjectDoc } from '../../core/schema.js';
import { sanitizeSetup, type ProjectSetup } from '../shared/project-setup.js';
import type { JournalEntry } from '../../core/store.js';
import { PrefsStore } from '../../node/prefs.js';
import { appendJournal, openProject, PROJECT_FILE, saveProject } from '../../node/project-file.js';
import { registerClaudeIpc } from './claude.js';
import { cancelExport, parseExportArgs, registerExportIpc, runExport, type ExportRequest } from './export.js';
import { allowDoc, readable, registerMediaIpc, registerMediaScheme } from './media.js';
import { registerHlaeIpc } from './hlae.js';

registerMediaScheme();

const PRELOAD = () => path.join(__dirname, 'preload.cjs');
const EXPORT_PAGE = () => path.join(__dirname, 'renderer', 'export.html');

/**
 * Основной процесс: окно, диалоги, файлы проекта. Документ живёт в окне (renderer),
 * сюда приходят только журнал и снимки для записи на диск.
 */

const isMac = process.platform === 'darwin';
let win: BrowserWindow | null = null;
// своя папка настроек (раскладка, недавние проекты) — для тестов, чтобы прогоны не зависели друг от друга
if (process.env.INNERLIGHT_USER_DATA) app.setPath('userData', process.env.INNERLIGHT_USER_DATA);

let prefs: PrefsStore | null = null;
const userPrefs = () => (prefs ??= new PrefsStore(path.join(app.getPath('userData'), 'ui.json')));

const recentFile = () => path.join(app.getPath('userData'), 'recent.json');
async function readRecent(): Promise<string[]> {
  try { return JSON.parse(await fs.readFile(recentFile(), 'utf8')) as string[]; } catch { return []; }
}
async function pushRecent(dir: string) {
  const list = [dir, ...(await readRecent()).filter((d) => d !== dir)].slice(0, 10);
  await fs.mkdir(path.dirname(recentFile()), { recursive: true });
  await fs.writeFile(recentFile(), JSON.stringify(list));
}


async function openDir(dir: string) {
  // старый формат сразу переписывается в текущий (с резервной копией), чтобы журнал и project.json были в одной версии
  const { doc, seq, warnings } = await openProject(dir);
  allowDoc(doc); // внешние файлы проекта окно может читать
  await pushRecent(dir);
  return { dir, name: path.basename(dir), doc, seq, warnings };
}

function registerIpc() {
  // настройки пользователя: окно читает их разом при старте (синхронно), пишет по ключу
  ipcMain.on('prefs:read', (e) => { e.returnValue = userPrefs().all; });
  ipcMain.handle('prefs:set', (_e, key: string, value: unknown) => userPrefs().set(String(key), value));
  ipcMain.on('edit:native', (e, cmd: string) => {
    if (cmd === 'cut' || cmd === 'copy' || cmd === 'paste' || cmd === 'selectAll') e.sender[cmd]();
  });
  // настройки выбраны в окне «Новый проект»; dir — только для автотестов (без диалога сохранения)
  ipcMain.handle('project:new', async (_e, setup?: Partial<ProjectSetup>, given?: string) => {
    let dir = given;
    if (!dir) {
      const r = await dialog.showSaveDialog(win!, { title: 'Новый проект', buttonLabel: 'Создать', defaultPath: path.join(app.getPath('documents'), 'Новый клип') });
      if (r.canceled || !r.filePath) return null;
      dir = r.filePath;
    }
    try {
      const existing = await fs.readdir(dir);
      if (existing.length) throw new Error('папка уже существует и не пустая — выбери другое имя');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    await fs.mkdir(path.join(dir, 'media'), { recursive: true });
    const doc = createProject(sanitizeSetup(setup ?? {}));
    await saveProject(dir, doc, 0);
    return openDir(dir);
  });

  ipcMain.handle('project:open', async (_e, dir?: string) => {
    let target = dir;
    if (!target) {
      const r = await dialog.showOpenDialog(win!, { title: 'Открыть проект', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      target = r.filePaths[0];
    }
    return openDir(target);
  });

  ipcMain.handle('project:recent', async () => {
    const out: { dir: string; name: string }[] = [];
    for (const dir of await readRecent()) {
      try { await fs.access(path.join(dir, PROJECT_FILE)); out.push({ dir, name: path.basename(dir) }); } catch { /* удалён */ }
    }
    return out;
  });

  ipcMain.handle('project:append', (_e, dir: string, entries: JournalEntry[]) => appendJournal(dir, entries));
  ipcMain.handle('project:save', (_e, dir: string, doc: ProjectDoc, seq: number) => saveProject(dir, doc, seq));

  registerMediaIpc(() => win);
  registerHlaeIpc(() => win);

  // папка проекта из командной строки (`InnerLight путь/к/проекту`) или INNERLIGHT_OPEN — для автотестов
  ipcMain.handle('app:autoOpen', async () => {
    const arg = process.env.INNERLIGHT_OPEN ?? process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith('-') && a !== '.');
    if (!arg) return null;
    try { await fs.access(path.join(arg, PROJECT_FILE)); return path.resolve(arg); } catch { return null; }
  });

  ipcMain.handle('app:reveal', (_e, dir: string) => shell.openPath(dir));
  ipcMain.handle('app:showFile', (_e, file: string) => shell.showItemInFolder(file));
  ipcMain.handle('app:showMedia', (_e, dir: string, rel: string) => shell.showItemInFolder(readable(dir, rel)));

  // экспорт из окна: без out — диалог сохранения
  registerExportIpc();
  ipcMain.handle('export:start', async (e, req: Omit<ExportRequest, 'out'> & { out?: string }) => {
    let out = req.out;
    if (!out) {
      const name = path.basename(req.dir);
      const r = await dialog.showSaveDialog(win!, req.format === 'png'
        ? { title: 'Папка для PNG-секвенции', defaultPath: path.join(path.dirname(req.dir), `${name} кадры`), buttonLabel: 'Экспортировать' }
        : req.format === 'prores'
          ? { title: 'Экспорт ProRes 422 HQ', defaultPath: path.join(path.dirname(req.dir), `${name}.mov`), filters: [{ name: 'QuickTime MOV', extensions: ['mov'] }], buttonLabel: 'Экспортировать' }
          : { title: 'Экспорт видео', defaultPath: path.join(path.dirname(req.dir), `${name}.mp4`), filters: [{ name: 'Видео MP4', extensions: ['mp4'] }], buttonLabel: 'Экспортировать' });
      if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
      out = r.filePath;
    }
    try {
      await runExport({ ...req, out }, PRELOAD(), EXPORT_PAGE(), (p) => { if (!e.sender.isDestroyed()) e.sender.send('export:progress', p); });
      return { ok: true, out };
    } catch (err) {
      return { ok: false, error: (err as Error).message, cancelled: (err as Error).message === 'экспорт отменён' };
    }
  });
  ipcMain.handle('export:cancel', () => cancelExport());
  registerClaudeIpc(() => win);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#16171A',
    title: 'InnerLight',
    show: false,
    webPreferences: {
      preload: PRELOAD(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
  // внешние ссылки — в браузере, не в окне приложения
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  void win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
}

function buildMenu() {
  const send = (cmd: string) => () => win?.webContents.send('menu', cmd);
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'Файл',
      submenu: [
        { label: 'Новый проект…', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: 'Открыть проект…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Добавить аудио…', accelerator: 'CmdOrCtrl+I', click: send('import') },
        { label: 'Добавить медиа…', accelerator: 'CmdOrCtrl+Shift+M', click: send('importMedia') },
        { label: 'Собрать файлы в проект…', click: send('collect') },
        { type: 'separator' },
        { label: 'Настройки проекта…', click: send('settings') },
        { type: 'separator' },
        isMac ? { role: 'close', label: 'Закрыть окно' } : { role: 'quit', label: 'Выход' },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { label: 'Отменить', accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: 'Повторить', accelerator: 'Shift+CmdOrCtrl+Z', click: send('redo') },
        { type: 'separator' },
        // своё, а не роли: в полях ввода работает как обычно, а в «Сцене» — с ключами
        { label: 'Вырезать', accelerator: 'CmdOrCtrl+X', click: send('cut') },
        { label: 'Копировать', accelerator: 'CmdOrCtrl+C', click: send('copy') },
        { label: 'Вставить', accelerator: 'CmdOrCtrl+V', click: send('paste') },
        { label: 'Выделить всё', accelerator: 'CmdOrCtrl+A', click: send('selectAll') },
      ],
    },
    { label: 'Вид', submenu: [{ role: 'reload', label: 'Перезагрузить' }, { role: 'toggleDevTools', label: 'Инструменты разработчика' }, { type: 'separator' }, { role: 'togglefullscreen', label: 'Во весь экран' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const headless = parseExportArgs(process.argv);

void app.whenReady().then(async () => {
  registerIpc();
  if (headless) {
    // экспорт без окна: прогресс — в stdout, код выхода — результат
    let last = -1;
    try {
      await runExport(headless, PRELOAD(), EXPORT_PAGE(), ({ frame, frames }) => {
        const pct = Math.floor((frame / frames) * 100);
        if (pct !== last) { last = pct; process.stdout.write(`кадр ${frame}/${frames} (${pct}%)\n`); }
      });
      process.stdout.write(`готово: ${headless.out}\n`);
      app.exit(0);
    } catch (e) {
      process.stderr.write(`ошибка экспорта: ${(e as Error).message}\n`);
      app.exit(1);
    }
    return;
  }
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});

app.on('window-all-closed', () => { if (!isMac && !headless) app.quit(); });
