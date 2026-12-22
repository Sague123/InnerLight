/**
 * Адреса окон приложения (чистые функции, без Electron — проверяются модульными тестами).
 * app://innerlight/… — файлы собранного окна; окно панели — только app://innerlight/popout.html.
 */
import path from 'node:path';

export const APP_SCHEME = 'app';
export const APP_HOST = 'innerlight';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
/** Единственная страница, которую окно может открыть как отдельное окно ОС: пустой контейнер для панели dockview. */
export const POPOUT_PAGE = 'popout.html';
export const POPOUT_URL = `${APP_ORIGIN}/${POPOUT_PAGE}`;
export const appUrl = (page: string) => `${APP_ORIGIN}/${page}`;

/**
 * Путь запроса → файл внутри root, или null, если адрес не наш или ведёт наружу.
 * Чистая функция — проверяется тестами без Electron.
 */
export function resolveAppFile(root: string, url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${APP_SCHEME}:` || u.host !== APP_HOST) return null;
  let rel: string;
  try { rel = decodeURIComponent(u.pathname); } catch { return null; }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '..' || p === '.')) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, ...parts);
  if (!full.startsWith(base + path.sep)) return null;
  return full;
}

/** Адрес — то самое окно панели dockview нашего origin (без хитростей в пути, запросе и фрагменте). */
export function isPopoutUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === `${APP_SCHEME}:` && u.host === APP_HOST && u.pathname === `/${POPOUT_PAGE}` && !u.search && !u.hash && !u.username && !u.password;
  } catch { return false; }
}

/** Внешние ссылки — только http(s), и только в браузере. */
export const isExternalUrl = (url: string) => { try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; } };

