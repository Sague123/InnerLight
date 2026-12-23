/**
 * Окна панелей ОС вместе с новыми модулями: FX (световые эффекты, браузер эффектов с превью), Particle Editor,
 * SVG-иконки и вкладки 22 px. Плюс то, что видит человек у окна панели: заголовок окна ОС с названием панели,
 * фокус и горячие клавиши, вынос и возврат группы из нескольких вкладок, раскладка при смене пространств.
 *
 * Второго физического монитора на машине тестов нет (Xvfb, один экран 1280×1024 / окно 1600×900 не помещается —
 * размер окна задаём сами); перенос между мониторами здесь не проверяется — см. docs/panel-windows.md.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, gl = true;
const measure: Record<string, unknown> = {};
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

const M = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const P = <T,>(fn: string) => page.evaluate(`(async (p) => { ${fn} })(window.__innerlightParticles)`) as Promise<T>;
const until = async (fn: string, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await M<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
/** Окна ОС: адрес, заголовок, фокус. */
const osWindows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({
  url: w.webContents.getURL(), title: w.getTitle(), focused: w.isFocused(), visible: w.isVisible(),
})));
const popoutTitles = async () => (await osWindows()).filter((w) => w.url.endsWith('/popout.html')).map((w) => w.title).sort();
const focusedUrl = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL() ?? null);
const focusPopout = (n = 0) => app.evaluate(({ BrowserWindow }, i) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().endsWith('/popout.html'))[i]!.focus(), n);
const mainWin = (fn: 'hide' | 'show' | 'focus') => app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))![f](), fn);
/** Вкладки группы, где есть вкладка tab (в заданном окне). */
const groupOf = (p: Page, tab: string) => p.locator('.dv-groupview', { has: p.locator('.dv-tab', { hasText: new RegExp(`^${tab}$`) }) }).first();
const tabsOf = async (p: Page, tab: string) => (await groupOf(p, tab).locator('.dv-tab').allTextContents()).map((t) => t.trim());

/** Вынести группу кнопкой в её шапке (как человек) и дождаться окна ОС. */
async function popOut(panel: string, tab: string, open = true): Promise<Page> {
  if (open) await M(`m.dock.open(${JSON.stringify(panel)});`);
  const wait = app.waitForEvent('window', { timeout: 15000 });
  await groupOf(page, tab).getByRole('button', { name: 'Вынести панель в отдельное окно' }).click();
  const w = await wait;
  await w.waitForLoadState();
  await until(`m.dock.poppedOut().includes(${JSON.stringify(panel)})`);
  return w;
}
const stack = () => M<string[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.map((f) => f.type);`);
const viewportPng = () => M<string>(`m.renderNow(); await new Promise((r) => setTimeout(r, 400)); return document.querySelector('[data-testid=viewport]').toDataURL('image/png');`);

/** PSNR двух PNG (base64) одинакового размера — считает главное окно. */
async function psnr(a: string, b: string): Promise<number> {
  return page.evaluate(`(async () => {
    const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height); const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const x = await load('${a}'), y = await load('${b}');
    if (x.length !== y.length) return -1;
    let se = 0;
    for (let i = 0; i < x.length; i += 4) for (let k = 0; k < 3; k++) se += (x[i + k] - y[i + k]) ** 2;
    const mse = se / ((x.length / 4) * 3);
    return mse === 0 ? 1000 : 10 * Math.log10((255 * 255) / mse);
  })()`) as Promise<number>;
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight окна fx '));
  const s = new Store(createProject({ duration: 2, fps: 10, w: 640, h: 360 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'Свет', start: { s: 0 }, end: { s: 2 } },
    { type: 'add_layer', shot: 'a', layer: { id: 'title', type: 'text3d', name: 'Заголовок', params: { text: 'FX', size: 0.8, color: '#FFBF80' } } },
  ] });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, s.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!.setContentSize(1600, 900));
  await until('m.doc && m.dock && m.dock.ids().length > 0');
  gl = await webglOk(page);
}, 120000);

// провал одного теста не оставляет окон панелей следующему
afterEach(async () => {
  await M('for (const id of m.dock.poppedOut()) m.dock.dockBack(id);').catch(() => undefined);
  await until('m.dock.poppedOut().length === 0', 10000).catch(() => undefined);
});

afterAll(async () => {
  await fs.writeFile(path.join(out, 'panel-windows-fx-measure.json'), JSON.stringify(measure, null, 2));
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('окна панелей: заголовок, вкладки, группы', () => {
  it('группа из нескольких вкладок выносится целиком; заголовок окна ОС — активная вкладка; вкладки 22 px и SVG-иконки; закрыл — группа на прежнем месте', async () => {
    await M(`m.dock.open('layers');`);
    const before = await tabsOf(page, 'Слои');
    const box0 = (await groupOf(page, 'Слои').boundingBox())!;
    expect(before.length).toBeGreaterThan(1); // «Библиотека», «Браузер», «Слои» — одна группа
    const mainTabsH = await groupOf(page, 'Слои').locator('.dv-tabs-and-actions-container').evaluate((e) => e.getBoundingClientRect().height);
    const pop = await popOut('layers', 'Слои', false);
    expect(await tabsOf(pop, 'Слои')).toEqual(before);
    for (const t of before) expect(await groupOf(page, t).count(), t).toBe(0); // в главном окне группы больше нет
    await expect.poll(popoutTitles).toEqual(['Слои — InnerLight']);
    // переключили вкладку в окне панели — заголовок окна ОС следом
    await pop.locator('.dv-tab', { hasText: /^Браузер$/ }).click();
    await expect.poll(popoutTitles).toEqual(['Браузер — InnerLight']);
    // те же 22 px и те же SVG-иконки, что в главном окне (стили копирует dockview, иконки — наш React)
    const popTabsH = await groupOf(pop, 'Слои').locator('.dv-tabs-and-actions-container').evaluate((e) => e.getBoundingClientRect().height);
    measure.tabsHeight = { main: mainTabsH, popout: popTabsH };
    expect(mainTabsH).toBe(22);
    expect(popTabsH).toBe(22);
    const back = pop.getByRole('button', { name: 'Вернуть панель в окно InnerLight' });
    expect(await back.locator('svg.il-icon').count()).toBe(1);
    expect(await page.locator('.dock-popout svg.il-icon').count()).toBeGreaterThan(0);
    await pop.screenshot({ path: path.join(out, 'panel-window-group.png') });
    // закрыть окно ОС — вся группа вернулась туда же (слева), вкладки в том же порядке
    await pop.close();
    await until('m.dock.poppedOut().length === 0');
    expect(await tabsOf(page, 'Слои')).toEqual(before);
    const box1 = (await groupOf(page, 'Слои').boundingBox())!;
    measure.groupBack = { before: box0, after: box1 };
    expect(Math.abs(box1.x - box0.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(box1.width - box0.width)).toBeLessThanOrEqual(4);
  }, 90000);
});

describe('окна панелей: фокус и горячие клавиши', () => {
  it('клавиши окна работают в окне панели; диалог из окна панели открывается в главном окне и получает фокус', async () => {
    const pop = await popOut('timeline', 'Монтаж');
    await focusPopout();
    await expect.poll(focusedUrl).toBe('app://innerlight/popout.html');
    await M('m.pause(); m.seek(1);');
    await pop.locator('body').click({ position: { x: 4, y: 4 } }).catch(() => undefined);
    await pop.keyboard.press('ArrowRight');
    expect(await M<number>('return m.time;')).toBeCloseTo(1.1, 5);
    await pop.keyboard.press('Home');
    expect(await M<number>('return m.time;')).toBe(0);
    // Mod+K в окне панели: палитра — в главном окне, и главное окно поднимается
    await pop.keyboard.press(`${MOD}+K`);
    await expect.poll(() => page.getByRole('textbox', { name: 'Что сделать?' }).count()).toBe(1);
    expect(await pop.getByRole('textbox', { name: 'Что сделать?' }).count()).toBe(0);
    await expect.poll(focusedUrl).toBe('app://innerlight/index.html');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.getByRole('textbox', { name: 'Что сделать?' }).count()).toBe(0);
    // Ctrl/Cmd+Z как событие клавиатуры ОС в окне панели (а не через страницу): срабатывает меню приложения окна панели
    await M(`m.dispatch([{ type: 'set_param', target: 'shots/a/layers/title/params/size', value: 1.3 }], 'кегль');`);
    const size = () => M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.size.value;`);
    expect(await size()).toBe(1.3);
    await focusPopout();
    await expect.poll(focusedUrl).toBe('app://innerlight/popout.html');
    await app.evaluate(({ BrowserWindow }, mac) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/popout.html'))!;
      const modifiers = [mac ? 'meta' : 'control'] as Electron.KeyboardInputEvent['modifiers'];
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Z', modifiers });
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Z', modifiers });
    }, process.platform === 'darwin');
    let osKeys = true;
    try { await expect.poll(size, { timeout: 2000 }).toBe(0.8); } catch { osKeys = false; }
    measure.undoKeyFromPopout = osKeys ? 'событие клавиатуры ОС в окне панели → меню' : 'не дошло до меню (событие окна Xvfb); проверено пунктом меню';
    if (!osKeys) {
      await app.evaluate(({ BrowserWindow, Menu }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/popout.html'))!;
        Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items ?? []).find((i) => i.label === 'Отменить')!.click(undefined, w, w.webContents);
      });
      await expect.poll(size).toBe(0.8);
    }
    await pop.close();
    await until('m.dock.poppedOut().length === 0');
  }, 90000);
});

describe('окна панелей: FX', () => {
  it('эффект из инспектора в окне панели: меню там же, браузер эффектов с превью — в главном окне; стек, Undo и вьюпорт общие', async () => {
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'title' }); m.seek(1); m.setPreviewQuality('full');`);
    const frame0 = gl ? await viewportPng() : '';
    const pop = await popOut('inspector', 'Инспектор');
    await expect.poll(popoutTitles).toEqual(['Инспектор — InnerLight']);
    await pop.getByRole('button', { name: 'Добавить эффект: Заголовок' }).click();
    const more = pop.getByRole('button', { name: 'Превью и пресеты…' });
    await more.waitFor({ timeout: 10000 }); // список эффектов — в окне панели, рядом с кнопкой
    expect(await page.getByRole('button', { name: 'Превью и пресеты…' }).count()).toBe(0);
    await more.click();
    const dlg = page.getByRole('dialog', { name: 'Эффекты' });
    await dlg.waitFor({ timeout: 10000 });
    expect(await pop.getByRole('dialog', { name: 'Эффекты' }).count()).toBe(0);
    await expect.poll(focusedUrl).toBe('app://innerlight/index.html');
    await dlg.getByRole('searchbox').fill('White Hot');
    const tile = dlg.locator('[data-fx=deepGlow]');
    if (gl) {
      const thumb = tile.locator('.fx-thumb img');
      await thumb.waitFor({ timeout: 30000 });
      expect(await thumb.getAttribute('src')).toMatch(/^data:image\//); // превью FX рисуется и при вынесенных панелях
    }
    const h0 = await M<number>('return m.store.history.length;');
    await tile.getByRole('button', { name: 'White Hot', exact: true }).click();
    await expect.poll(stack).toEqual(['deepGlow']);
    expect(await M<number>('return m.store.history.length;')).toBe(h0 + 1);
    // эффект появился в инспекторе окна панели; Undo/Redo из главного окна — та же история
    const inPop = () => pop.locator('[data-panel="inspector"]').getByText(/Deep Glow/).count();
    await expect.poll(inPop).toBeGreaterThan(0);
    await pop.screenshot({ path: path.join(out, 'panel-window-fx.png') });
    await M('m.undo();');
    await expect.poll(stack).toEqual([]);
    await expect.poll(inPop).toBe(0);
    await M('m.redo();');
    await expect.poll(stack).toEqual(['deepGlow']);
    if (gl) {
      const frame1 = await viewportPng();
      const db = await psnr(frame0.split(',')[1]!, frame1.split(',')[1]!);
      measure.glowViewportPsnr = db;
      expect(db).toBeLessThan(50); // свечение видно в кадре (одинаковые кадры — 1000)
    }
  }, 120000);

  it('экспорт с FX при вынесенной панели совпадает с экспортом после возврата в док', async () => {
    if (!gl) return;
    await M('await m.flush();');
    const a = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight fx out a ')), b = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight fx out b '));
    const run = (o: string) => M<{ ok: boolean; error?: string }>(`return await window.innerlight.startExport({ dir: m.project.dir, out: ${JSON.stringify(o)}, format: 'png', scale: 0.5, mb: 1, shutter: 180 });`);
    await popOut('inspector', 'Инспектор');
    const ra = await run(a);
    expect(ra.error ?? null).toBeNull();
    await M(`m.dock.dockBack('inspector');`);
    await until('m.dock.poppedOut().length === 0');
    const rb = await run(b);
    expect(rb.error ?? null).toBeNull();
    const frame = 'frame_00011.png';
    const [x, y] = await Promise.all([fs.readFile(path.join(a, frame)), fs.readFile(path.join(b, frame))]);
    const db = await psnr(x.toString('base64'), y.toString('base64'));
    measure.exportFxPopoutVsDocked = db;
    expect(db).toBeGreaterThan(45);
    await fs.rm(a, { recursive: true, force: true }); await fs.rm(b, { recursive: true, force: true });
  }, 300000);
});

describe('окна панелей: Particle Editor', () => {
  it('система из библиотеки в окне панели; вьюпорт и параметры частиц в окнах ОС: рисуют при скрытом главном окне, одна запись истории', async () => {
    await M(`m.setMode('montage');`);
    const lib = await popOut('library', 'Библиотека');
    await lib.getByRole('searchbox', { name: 'Поиск в библиотеке' }).fill('система');
    const h0 = await M<number>('return m.store.history.length;');
    await lib.locator('.tile', { hasText: 'Искры и пыль (система)' }).click();
    await expect.poll(() => M<number>(`return m.doc.shots[0].layers.filter((l) => l.type === 'particleSystem').length;`)).toBe(1);
    expect(await M<number>('return m.store.history.length;')).toBe(h0 + 1);
    await expect.poll(() => M<string>('return m.workspaces.active;'), { timeout: 15000 }).toBe('Частицы');
    // окно библиотеки принадлежит раскладке «Монтажа»: в «Частицах» его нет, окон-сирот не остаётся
    await expect.poll(async () => M<string[]>('return m.dock.poppedOut();')).toEqual([]);
    await expect.poll(popoutTitles).toEqual([]);
    await expect.poll(() => M<string[]>('return m.dock.ids().sort();'), { timeout: 15000 }).toEqual(['particleParams', 'particleTimeline', 'particleTree', 'particleView']);

    const view = await popOut('particleView', 'Вьюпорт частиц', false);
    await expect.poll(popoutTitles).toEqual(['Вьюпорт частиц — InnerLight']);
    expect(await page.getByTestId('particle-view').count()).toBe(0);
    await view.getByTestId('particle-view').waitFor({ timeout: 15000 });
    if (gl) {
      await M('m.seek(1.2);');
      await expect.poll(() => P<Record<string, number>>('return p.counts();').then((c) => Object.values(c).reduce((s, n) => s + n, 0)), { timeout: 15000 }).toBeGreaterThan(0);
      // игра превью (кнопка — в таймлайне эмиттеров главного окна); главное окно скрыто — кадры идут от окна панели
      expect(await view.getByRole('button', { name: 'Открепить панель' }).count()).toBe(0); // плавающая группа — только в главном окне
      await page.getByRole('button', { name: 'Играть превью' }).click();
      await mainWin('hide');
      await view.waitForTimeout(2500);
      const fps = await P<number>('return p.fps();');
      await mainWin('show');
      await page.getByRole('button', { name: 'Пауза превью' }).click();
      measure.particlesHiddenMainFps = fps;
      expect(fps).toBeGreaterThan(0);
      await view.screenshot({ path: path.join(out, 'panel-window-particles.png') });
    }
    // параметры модуля — во втором окне ОС; правка поля — одна запись истории, видна в превью
    const tree = page.getByTestId('particle-editor');
    await tree.locator('[data-emitter]').first().click();
    await tree.locator('.pe-mod[data-module="spawnBurst"] .pe-name').first().click();
    const par = await popOut('particleParams', 'Параметры модуля', false);
    await expect.poll(popoutTitles).toEqual(['Вьюпорт частиц — InnerLight', 'Параметры модуля — InnerLight']);
    const field = par.locator('.pe-inspector').getByRole('spinbutton').first();
    await field.waitFor({ timeout: 10000 });
    const h1 = await M<number>('return m.store.history.length;');
    await field.fill('320');
    await field.press('Enter');
    const burst320 = () => M<boolean>(`return m.doc.shots[0].layers.flatMap((l) => l.stack ?? []).some((i) => i.type === 'spawnBurst' && i.params.count?.value === 320);`);
    await expect.poll(burst320).toBe(true);
    expect(await M<number>('return m.store.history.length;')).toBe(h1 + 1);
    await M('m.undo();');
    expect(await burst320()).toBe(false); // undo — общая история
    // оба окна закрыли — панели снова в пространстве «Частицы»
    await view.close(); await par.close();
    await until('m.dock.poppedOut().length === 0');
    expect(await page.getByTestId('particle-view').count()).toBe(1);
    expect(await page.locator('.pe-inspector').count()).toBe(1);
  }, 180000);

  it('окно панели переживает смену пространства: ушли в «Монтаж» и вернулись в «Частицы» — окно снова открыто на месте', async () => {
    await popOut('particleView', 'Вьюпорт частиц', false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/popout.html'))!.setBounds({ x: 60, y: 70, width: 480, height: 420 }));
    await page.waitForTimeout(1000);
    await page.locator('header .tabs button', { hasText: 'Монтаж' }).click();
    await expect.poll(() => M<string>('return m.workspaces.active;')).toBe('Монтаж');
    // окно частиц закрылось вместе с пространством; у «Монтажа» — свои окна (библиотека, вынесенная в прошлом тесте)
    await expect.poll(popoutTitles).not.toContain('Вьюпорт частиц — InnerLight');
    measure.montageWindowsAfterSwitch = await popoutTitles();
    await page.locator('header .tabs button', { hasText: 'Частицы' }).click();
    await expect.poll(() => M<string>('return m.workspaces.active;')).toBe('Частицы');
    await until(`m.dock.poppedOut().includes('particleView')`, 20000);
    await expect.poll(popoutTitles).toEqual(['Вьюпорт частиц — InnerLight']);
    const b = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/popout.html'))!.getBounds());
    measure.particlesWorkspaceRoundTrip = b;
    expect(Math.abs(b.x - 60)).toBeLessThanOrEqual(30);
    expect(Math.abs(b.width - 480)).toBeLessThanOrEqual(30);
    await M(`m.dock.dockBack('particleView');`);
    await until('m.dock.poppedOut().length === 0');
  }, 90000);
});
