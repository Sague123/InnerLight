/**
 * Своя схема окон приложения: `app://innerlight/…` — файлы собранного окна (dist/app/renderer) и больше ничего.
 *
 * Зачем не file://: у file:// нет origin, и dockview справедливо не открывает из него отдельные окна панелей
 * (popout должен быть того же origin, что и страница). У app://innerlight origin есть, поэтому окно панели —
 * обычное окно ОС той же страницы: тот же JS, тот же проект, та же история Undo.
 *
 * Читать через схему можно только файлы окна: путь проверяется после нормализации, ссылки на родительские
 * папки и чужие хосты отвергаются. Файлы проекта и медиа окно по-прежнему получает только через IPC и ilmedia://.
 */
import { BrowserWindow, Menu, protocol, screen, shell, type BrowserWindowConstructorOptions } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { MEDIA_SCHEME_PRIVILEGES } from './media.js';
import { APP_ORIGIN, APP_SCHEME, isExternalUrl, isPopoutUrl, resolveAppFile } from './app-url.js';

export { APP_ORIGIN, appUrl, POPOUT_PAGE, POPOUT_URL } from './app-url.js';

/** До готовности приложения, одним вызовом: Electron принимает список привилегированных схем один раз. */
export function registerSchemes() {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: false } },
    MEDIA_SCHEME_PRIVILEGES,
  ]);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.hdr': 'application/octet-stream',
  '.map': 'application/json; charset=utf-8',
};

/** Отвечать файлами окна. Регистрируется после готовности приложения. */
export function handleAppScheme(root: string) {
  protocol.handle(APP_SCHEME, async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('метод не поддерживается', { status: 405 });
    const file = resolveAppFile(root, req.url);
    if (!file) return new Response('нет доступа', { status: 403 });
    try {
      const body = await fs.readFile(file);
      return new Response(req.method === 'HEAD' ? null : body, {
        status: 200,
        headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': String(body.byteLength), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' },
      });
    } catch {
      return new Response('не найдено', { status: 404 });
    }
  });
}

/** Настройки окна, общие для всех окон приложения: без Node, изолированный контекст, песочница. */
export const SECURE_PREFS = { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false } as const;

/**
 * Окно на видимом экране: если сохранённое место вне всех мониторов (монитор отключили), — на ближайший.
 * Размер не больше рабочей области этого монитора.
 */
export function fitToDisplay(b: { x?: number; y?: number; width?: number; height?: number }) {
  const width = Math.max(240, Math.round(b.width ?? 640));
  const height = Math.max(160, Math.round(b.height ?? 420));
  const x = Math.round(b.x ?? 0), y = Math.round(b.y ?? 0);
  const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
  const w = Math.min(width, area.width), h = Math.min(height, area.height);
  return { x: Math.min(Math.max(x, area.x), area.x + area.width - w), y: Math.min(Math.max(y, area.y), area.y + area.height - h), width: w, height: h };
}

/** Число из features window.open (`left=…,top=…`). */
const feature = (features: string, key: string) => {
  const m = new RegExp(`(?:^|,)\\s*${key}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`).exec(features);
  return m ? Number(m[1]) : undefined;
};

/**
 * Окна главного окна: разрешено только окно панели dockview (app://innerlight/popout.html), и только из нашей
 * страницы. Оно открывается с теми же ограничениями (песочница, изоляция, без Node и без preload: в нём нет
 * своего кода — панель рисует главное окно), ему запрещено открывать окна и уходить с адреса.
 * Всё остальное — запрет; http(s) открывается в браузере.
 */
export function guardWindows(main: BrowserWindow, opts: { backgroundColor: string; popoutPreload: string; icon?: string }) {
  const children = new Set<BrowserWindow>();
  const lock = (child: BrowserWindow) => {
    const wc = child.webContents;
    wc.setWindowOpenHandler(({ url }) => { if (isExternalUrl(url)) void shell.openExternal(url); return { action: 'deny' }; });
    // единственный адрес окна панели — popout.html, и только первая загрузка (она тоже идёт через will-navigate).
    // Любой переход потом — запрет и закрыть окно: dockview на уход страницы уже вернул панель в док,
    // пустое окно без панели не должно оставаться.
    let loaded = false;
    wc.once('did-finish-load', () => { loaded = true; });
    const refuse = (e: Electron.Event, url: string) => {
      if (!loaded && isPopoutUrl(url)) return;
      e.preventDefault();
      if (loaded && !child.isDestroyed()) setImmediate(() => { if (!child.isDestroyed()) child.close(); });
    };
    wc.on('will-navigate', (e) => refuse(e, e.url));
    wc.on('will-redirect', (e) => refuse(e, e.url));
    wc.on('will-attach-webview', (e) => e.preventDefault());
  };
  main.webContents.setWindowOpenHandler(({ url, features, disposition }) => {
    const fromUs = main.webContents.getURL().startsWith(`${APP_ORIGIN}/`);
    if (fromUs && isPopoutUrl(url) && disposition === 'new-window') {
      const bounds = fitToDisplay({ x: feature(features, 'left'), y: feature(features, 'top'), width: feature(features, 'width'), height: feature(features, 'height') });
      const options: BrowserWindowConstructorOptions = {
        ...bounds,
        minWidth: 240,
        minHeight: 160,
        backgroundColor: opts.backgroundColor,
        autoHideMenuBar: true,
        title: 'InnerLight',
        ...(opts.icon ? { icon: opts.icon } : {}),
        // свой пустой preload: окно панели не получает API приложения; весь код — в главном окне
        webPreferences: { ...SECURE_PREFS, preload: opts.popoutPreload, backgroundThrottling: false },
      };
      return { action: 'allow', overrideBrowserWindowOptions: options };
    }
    if (isExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  main.webContents.on('did-create-window', (child) => {
    children.add(child);
    lock(child);
    // Windows и Linux: меню (и его сочетания — Ctrl+Z, Ctrl+O…) у каждого окна своё; в окне панели — то же, скрытое
    if (process.platform !== 'darwin') child.setMenu(Menu.getApplicationMenu());
    child.on('closed', () => children.delete(child));
  });
  main.webContents.on('will-navigate', (e) => e.preventDefault());
  main.webContents.on('will-attach-webview', (e) => e.preventDefault());
  // главное окно закрыто — окна его панелей тоже (dockview закрывает их сам, это страховка)
  main.on('closed', () => { for (const c of children) if (!c.isDestroyed()) c.destroy(); children.clear(); });
  return { children: () => [...children] };
}
