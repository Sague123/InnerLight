/**
 * Отдельные окна ОС для панелей: адреса схемы app://innerlight и общие слушатели окон (без Electron).
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appUrl, isExternalUrl, isPopoutUrl, POPOUT_URL, resolveAppFile } from '../src/app/main/app-url.js';
import { allDocuments, allWindows, attachWindow, detachWindow, openWindows, popoutTitle, sharedListenerCount, syncWindows } from '../src/app/renderer/host-windows.js';

const root = path.resolve('dist', 'app', 'renderer');

describe('схема app://innerlight', () => {
  it('отдаёт только файлы окна', () => {
    expect(resolveAppFile(root, appUrl('index.html'))).toBe(path.join(root, 'index.html'));
    expect(resolveAppFile(root, 'app://innerlight/assets/main-1.js')).toBe(path.join(root, 'assets', 'main-1.js'));
    expect(resolveAppFile(root, 'app://innerlight/%D1%88%D1%80%D0%B8%D1%84%D1%82.woff2')).toBe(path.join(root, 'шрифт.woff2'));
  });
  it('не выпускает за папку окна и не отвечает чужим адресам', () => {
    for (const bad of [
      'app://innerlight/..%2fmain.cjs', 'app://innerlight/assets/..%2f..%2fmain.cjs',
      'app://innerlight/..%5cmain.cjs', 'app://innerlight/a%00.js', 'app://innerlight/', 'app://evil/index.html',
      'file:///etc/passwd', 'ilmedia://f/abc', 'app://innerlight/%E0%A4%A', 'не адрес',
    ]) expect(resolveAppFile(root, bad), bad).toBeNull();
    // ../ и %2e%2e в самом адресе URL сворачивает ещё при разборе — путь остаётся внутри папки окна
    expect(resolveAppFile(root, 'app://innerlight/../main.cjs')).toBe(path.join(root, 'main.cjs'));
    expect(resolveAppFile(root, 'app://innerlight/%2e%2e/main.cjs')).toBe(path.join(root, 'main.cjs'));
  });
  it('окно панели — только popout.html нашего origin, без запроса и фрагмента', () => {
    expect(isPopoutUrl(POPOUT_URL)).toBe(true);
    for (const bad of ['app://innerlight/index.html', 'app://innerlight/popout.html?x=1', 'app://innerlight/popout.html#a', 'app://evil/popout.html',
      'file:///x/popout.html', 'https://example.com/popout.html', 'javascript:alert(1)', 'data:text/html,<b>', 'about:blank', 'blob:app://innerlight/1'])
      expect(isPopoutUrl(bad), bad).toBe(false);
  });
  it('наружу (в браузер) — только http(s)', () => {
    expect(isExternalUrl('https://example.com')).toBe(true);
    expect(isExternalUrl('http://example.com/a')).toBe(true);
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'app://innerlight/index.html', 'smb://host/share', 'не адрес']) expect(isExternalUrl(bad), bad).toBe(false);
  });
});

/** Окно-заглушка: EventTarget с документом-EventTarget. */
const fakeWindow = () => Object.assign(new EventTarget(), { document: new EventTarget() }) as unknown as Window;
// (capture-слушатели в тестах не используются: EventTarget в Node не снимает их по { capture: true } — в браузере это работает)
const fire = (t: EventTarget, type: string) => t.dispatchEvent(new Event(type));

describe('общие слушатели окон', () => {
  it('мышь и клавиатура слушаются во всех окнах панелей, в том числе открытых позже', () => {
    const hits: string[] = [];
    const pop1 = fakeWindow();
    attachWindow(pop1);
    const move = () => hits.push('move');
    const key = () => hits.push('key');
    allWindows.addEventListener('mousemove', move);
    allDocuments.addEventListener('keydown', key);
    const pop2 = fakeWindow();
    attachWindow(pop2);
    fire(pop1, 'mousemove'); fire(pop2, 'mousemove'); fire(pop2.document, 'keydown');
    expect(hits).toEqual(['move', 'move', 'key']);
    expect(openWindows()).toEqual([pop1, pop2]); // в тестах нет главного окна
    // снятый слушатель не срабатывает нигде
    allWindows.removeEventListener('mousemove', move);
    fire(pop1, 'mousemove'); fire(pop2, 'mousemove');
    expect(hits).toEqual(['move', 'move', 'key']);
    // закрытое окно больше не слушается; повторное добавление того же слушателя не дублирует его
    detachWindow(pop2);
    fire(pop2.document, 'keydown');
    allDocuments.addEventListener('keydown', key);
    fire(pop1.document, 'keydown');
    expect(hits).toEqual(['move', 'move', 'key', 'key']);
    allDocuments.removeEventListener('keydown', key);
    expect(sharedListenerCount()).toBe(0);
    syncWindows([]);
    expect(openWindows()).toEqual([]);
  });
  it('события окна (resize, blur) не уходят в окна панелей', () => {
    const pop = fakeWindow();
    syncWindows([pop]);
    let n = 0;
    const fn = () => { n++; };
    allWindows.addEventListener('resize', fn);
    fire(pop, 'resize');
    expect(n).toBe(0);
    allWindows.removeEventListener('resize', fn);
    syncWindows([]);
  });
});

describe('проверка адреса popout в dockview (не отключена, наш адрес её проходит)', () => {
  it('app://innerlight/popout.html — да; file:, data:, чужой origin — нет', async () => {
    const { getPopoutUrlError } = await import('dockview-core');
    const page = { href: 'app://innerlight/index.html', protocol: 'app:', host: 'innerlight' } as Location;
    expect(getPopoutUrlError(POPOUT_URL, page)).toBeUndefined();
    expect(getPopoutUrlError('./popout.html', page)).toBeUndefined();
    for (const bad of ['file:///x/popout.html', 'data:text/html,x', 'blob:app://innerlight/1', 'javascript:alert(1)', 'app://evil/popout.html', 'https://example.com/popout.html'])
      expect(getPopoutUrlError(bad, page), bad).toBeInstanceOf(Error);
    // окно из file:// (как было до схемы app://) dockview не открыл бы вовсе
    const filePage = { href: 'file:///app/index.html', protocol: 'file:', host: '' } as Location;
    expect(getPopoutUrlError('file:///app/popout.html', filePage)).toBeInstanceOf(Error);
  });
});

describe('заголовок окна панели', () => {
  it('— названия активных вкладок окна; пусто — просто InnerLight', () => {
    expect(popoutTitle(['Инспектор'])).toBe('Инспектор — InnerLight');
    expect(popoutTitle(['Вьюпорт частиц', undefined, ' Параметры модуля ', 'Вьюпорт частиц'])).toBe('Вьюпорт частиц · Параметры модуля — InnerLight');
    expect(popoutTitle([])).toBe('InnerLight');
    expect(popoutTitle([undefined, '  '])).toBe('InnerLight');
  });
});
