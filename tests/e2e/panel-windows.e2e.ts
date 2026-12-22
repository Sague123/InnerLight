/**
 * Отдельные окна ОС для панелей дока (dockview popout) — для всех панелей InnerLight, не только частиц.
 *
 * Окно грузится из app://innerlight (своя схема вместо file://, вместе с ilmedia:// для видео), окно панели —
 * app://innerlight/popout.html без своего кода: панель рисует главное окно, поэтому проект один, история Undo общая.
 * Проверки: песочница и изоляция в окне панели, запрет чужих окон и адресов, вьюпорт с видео (ilmedia: поток и
 * перемотка), параметры с Undo, таймлайн (тянуть мышью, контекстное меню), импорт, воспроизведение при свёрнутом
 * главном окне, экспорт, возврат в док при закрытии, раскладка с окнами после перезапуска.
 *
 * Второго физического монитора на машине тестов нет (Xvfb, один экран): перенос на другой монитор проверен как
 * восстановление окна на сохранённом месте и как возврат на видимый экран, если сохранённое место вне всех экранов.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, src: string, userData: string, gl = true;
const ffmpeg = resolveFfmpeg();
const VIDEO = 'номера кадров.mp4';
const VIDEO_AT = 12; // видео — после демо-клипа (12 с), на V1
const measure: Record<string, unknown> = {};

const M = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await M<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
/** Окна в основном процессе: адрес, видимость, границы, настройки безопасности. */
const osWindows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => {
  const p = (w.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> | null }).getLastWebPreferences() ?? {};
  return { url: w.webContents.getURL(), visible: w.isVisible(), bounds: w.getBounds(), sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webSecurity: p.webSecurity, preload: p.preload as string | undefined };
}));
const popouts = async () => (await osWindows()).filter((w) => w.url.endsWith('/popout.html'));
/** Вынести группу с панелью кнопкой в шапке группы (как человек) и дождаться окна ОС. */
async function popOut(panel: string, tab: string): Promise<Page> {
  await M(`m.dock.open(${JSON.stringify(panel)});`);
  const header = page.locator('.dv-groupview', { has: page.locator('.dv-tab', { hasText: new RegExp(`^${tab}$`) }) }).first();
  const wait = app.waitForEvent('window', { timeout: 15000 });
  await header.getByRole('button', { name: 'Вынести панель в отдельное окно' }).click();
  const w = await wait;
  await w.waitForLoadState();
  await until(`m.dock.poppedOut().includes(${JSON.stringify(panel)})`);
  return w;
}
const popoutPage = (panel: string) => {
  const p = app.windows().find((w) => w.url().endsWith('/popout.html') && !w.isClosed());
  if (!p) throw new Error(`нет окна панели ${panel}`);
  return p;
};
/** Средний цвет 5×5 в доле (fx, fy) PNG (base64) — декодирует главное окно. */
async function pixel(png: string, fx: number, fy: number): Promise<[number, number, number]> {
  return page.evaluate(`(async () => {
    const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
    const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
    const d = g.getImageData(Math.round(i.width * ${fx}) - 2, Math.round(i.height * ${fy}) - 2, 5, 5).data;
    const s = [0, 0, 0]; for (let k = 0; k < d.length; k += 4) for (let j = 0; j < 3; j++) s[j] += d[k + j];
    return s.map((x) => Math.round(x / 25));
  })()`) as Promise<[number, number, number]>;
}

async function start() {
  ({ app, page } = await launch(dir, userData));
  await until('m.doc && m.dock && m.dock.ids().length > 0');
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight окна панелей '));
  src = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight исходники окон '));
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-ud-windows-'));
  // видео 2 с, 30 к/с: кадр k — серый 4k (номер кадра виден по яркости)
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2', '-vf', "format=gbrp,geq=r='N*4':g='N*4':b='N*4'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '0', path.join(src, VIDEO)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  const st = demoStore();
  // клип длиннее демо (12 с): видео встанет на V1 после сцен и попадёт в экспорт
  const d = st.dispatch({ author: 'user', commands: [{ type: 'set_comp', duration: 15 }] as never });
  if (!d.ok) throw new Error(d.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  await start();
  gl = await webglOk(page);
}, 120000);

afterAll(async () => {
  await fs.writeFile(path.join(out, 'panel-windows-measure.json'), JSON.stringify(measure, null, 2));
  await app?.close();
});

describe('окна панелей: безопасность', () => {
  it('главное окно — app://innerlight; окно панели — песочница, изоляция, без Node и без API приложения', async () => {
    expect(page.url()).toBe('app://innerlight/index.html');
    const pop = await popOut('inspector', 'Инспектор');
    expect(pop.url()).toBe('app://innerlight/popout.html');
    const wins = await osWindows();
    expect(wins).toHaveLength(2);
    for (const w of wins) expect([w.sandbox, w.contextIsolation, w.nodeIntegration, w.webSecurity], w.url).toEqual([true, true, false, true]);
    // в окне панели нет ни API приложения, ни второй модели проекта: панель рисует главное окно
    expect(await pop.evaluate(() => [typeof (window as never as { innerlight?: unknown }).innerlight, typeof (window as never as { __innerlight?: unknown }).__innerlight, typeof (globalThis as never as { require?: unknown }).require, typeof (globalThis as never as { process?: unknown }).process])).toEqual(['undefined', 'undefined', 'undefined', 'undefined']);
    expect(await pop.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')).toContain("script-src 'none'");
    expect(await pop.locator('[data-panel="inspector"]').count()).toBe(1);
    expect(await page.locator('[data-panel="inspector"]').count()).toBe(0);
    // главное окно видит своё окно панели (тот же процесс, тот же origin) — и это единственный «второй» контекст
    expect(await page.evaluate(() => (window as never as { __innerlightWindows: () => Window[] }).__innerlightWindows().length)).toBe(2);
  }, 60000);

  it('чужие окна и адреса запрещены, проверки dockview не отключены', async () => {
    const before = (await osWindows()).length;
    // из главного окна: другие страницы, popout с «хвостом», file: — ни одного нового окна
    await page.evaluate(() => {
      for (const u of ['app://innerlight/index.html', 'app://innerlight/popout.html?x=1', 'file:///etc/passwd', 'javascript:void 0', 'data:text/html,<b>x</b>']) window.open(u, '_blank', 'width=300,height=200');
    });
    // из окна панели (скриптов там нет, но проверим и это): окна и переходы запрещены
    const pop = popoutPage('inspector');
    await pop.evaluate(() => { window.open('app://innerlight/popout.html', 'p2', 'width=300,height=200'); });
    await page.waitForTimeout(600);
    expect((await osWindows()).length).toBe(before);
    // dockview сам отказывает в popout не своего origin (его проверка URL работает, мы её не трогали)
    expect(await M<boolean>(`return await m.dock.popout('layers', 'file:///tmp/popout.html');`)).toBe(false);
    expect(await M<boolean>(`return await m.dock.popout('layers', 'data:text/html,x');`)).toBe(false);
    expect((await osWindows()).length).toBe(before);
    expect(await M<string[]>(`return m.dock.poppedOut();`)).not.toContain('layers');
    // схема окна отдаёт только файлы окна
    const codes = await page.evaluate(async () => Promise.all(['app://innerlight/..%2fmain.cjs', 'app://innerlight/assets/..%2f..%2fpreload.cjs', 'app://innerlight/main.cjs', 'app://innerlight/index.html']
      .map((u) => fetch(u).then((r) => r.status, () => -1))));
    expect(codes).toEqual([403, 403, 404, 200]);
    measure.securityStatus = codes;
  }, 60000);
});

describe('окна панелей: работа', () => {
  it('импорт видео при вынесенном браузере проекта: файл появляется в окне панели; ilmedia отдаёт кусками (перемотка)', async () => {
    const pop = await popOut('projectMedia', 'Браузер');
    const video = path.join(src, VIDEO);
    await M(`m.seek(${VIDEO_AT}); await m.importMedia(${JSON.stringify([video])}, { t: ${VIDEO_AT} });`);
    await until(`m.doc.media.length === 1`);
    await expect.poll(() => pop.getByText(VIDEO).count(), { timeout: 15000 }).toBeGreaterThan(0);
    // прокси для <video> — по ilmedia://, с поддержкой Range (без неё нет перемотки)
    const r = await M<{ url: string; status: number; range: string | null; len: string | null }>(`
      const p = await window.innerlight.mediaPreview(m.project.dir, m.doc.media[0].file, 'video', false);
      const res = await fetch(p.url, { headers: { Range: 'bytes=10-109' } });
      return { url: p.url, status: res.status, range: res.headers.get('content-range'), len: res.headers.get('content-length') };`);
    expect(r.url).toMatch(/^ilmedia:\/\//);
    expect(r.status).toBe(206);
    expect(r.range).toMatch(/^bytes 10-109\/\d+$/);
    expect(r.len).toBe('100');
    await pop.close(); // закрыть окно ОС — панель вернётся в док
    await until(`!m.dock.poppedOut().includes('projectMedia')`);
  }, 120000);

  it('вьюпорт в окне: видео идёт по кадрам (поток и перемотка ilmedia), воспроизведение не стоит при скрытом главном окне', async () => {
    if (!gl) return;
    const pop = await popOut('viewport', 'Вьюпорт');
    const canvas = pop.locator('[data-panel="viewport"] canvas, .viewport canvas').first();
    await canvas.waitFor({ timeout: 15000 });
    expect(await page.locator('.viewport canvas').count()).toBe(0); // в главном окне вьюпорта больше нет
    // перемотка: кадр видео k — серый 4k; в превью — тот же кадр (допуск — сжатие прокси и цветовое пространство)
    const got: number[] = [];
    const shown = async () => Math.round((await pixel((await canvas.screenshot()).toString('base64'), 0.5, 0.5))[1] / 4);
    for (const k of [3, 30, 12, 50]) {
      await M(`m.seek(${VIDEO_AT + (k + 0.5) / 30});`);
      // перемотка <video> асинхронна: ждём, пока кадр встанет (не дольше 3 с)
      const end = Date.now() + 3000;
      let v = await shown();
      while (Math.abs(v - k) > 1 && Date.now() < end) { await pop.waitForTimeout(250); v = await shown(); }
      got.push(v);
    }
    measure.viewportVideoFrames = { want: [3, 30, 12, 50], got };
    for (const [i, k] of [3, 30, 12, 50].entries()) expect(Math.abs(got[i]! - k), `кадр ${k}: ${got[i]}`).toBeLessThanOrEqual(1);
    await pop.screenshot({ path: path.join(out, 'panel-window-viewport.png') });
    // воспроизведение ведёт вьюпорт окна панели: время идёт и когда главное окно скрыто
    await M(`m.seek(0); m.play();`);
    await page.waitForTimeout(800);
    const t0 = await M<number>('return m.time;');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!.hide());
    await page.waitForTimeout(1500);
    const t1 = await M<number>('return m.time;');
    const fps = await M<number>('return m.viewportFps;');
    await M('m.pause();');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/index.html'))!.show());
    measure.playbackHiddenMain = { t0, t1, fps };
    expect(t1 - t0).toBeGreaterThan(1);
    expect(fps).toBeGreaterThan(0);
    // закрыли окно вьюпорта — вьюпорт снова в главном окне и рисует
    await pop.close();
    await until(`!m.dock.poppedOut().includes('viewport')`);
    await expect.poll(() => page.locator('.viewport canvas').count(), { timeout: 15000 }).toBeGreaterThan(0);
  }, 180000);

  it('параметры в окне: число тянется мышью, одна запись истории; Undo общее — из окна панели и из главного', async () => {
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
    const pop = popoutPage('inspector');
    const size = pop.getByRole('spinbutton', { name: 'Кегль' });
    await size.waitFor({ timeout: 15000 });
    const value = () => M<number>(`return m.doc.shots.find((s) => s.id === 'a').layers.find((l) => l.id === 'title').params.size.value;`);
    const v0 = await value();
    const seq0 = await M<number>('return m.store.seq;');
    const b = (await size.boundingBox())!;
    await pop.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await pop.mouse.down();
    for (let i = 1; i <= 8; i++) await pop.mouse.move(b.x + b.width / 2 + (30 * i) / 8, b.y + b.height / 2);
    await pop.mouse.up();
    const v1 = await value();
    expect(v1).toBeGreaterThan(v0 + 0.1); // слушатели «тянуть» висят и на окне панели
    expect(await M<number>('return m.store.seq;')).toBe(seq0 + 1);
    // Ctrl/Cmd+Z в окне панели: меню приложения (его сочетание) есть и у окна панели
    await pop.locator('body').click({ position: { x: 2, y: 2 } }).catch(() => undefined);
    await pop.keyboard.press(process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z');
    let viaKeys = true;
    if ((await value()) !== v0) {
      // Playwright шлёт клавиши в страницу в обход меню ОС — тогда тот же пункт меню, при фокусе в окне панели
      viaKeys = false;
      await app.evaluate(({ BrowserWindow, Menu }) => {
        const popw = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/popout.html'))!;
        popw.focus();
        const item = Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items ?? []).find((i) => i.label === 'Отменить')!;
        item.click(undefined, popw, popw.webContents);
      });
    }
    measure.undoFromPopout = viaKeys ? 'клавиши в окне панели' : 'пункт меню при фокусе в окне панели';
    await expect.poll(value).toBe(v0);
    await M('m.redo();'); // и из главного окна — та же история
    expect(await value()).toBe(v1);
    await M('m.undo();');
    expect(await value()).toBe(v0);
    // фокус в поле окна панели: «Отменить» из меню отменяет набор текста, а не правку проекта
    await M(`m.dispatch([{ type: 'set_param', target: 'shots/a/layers/title/params/size', value: 0.5 }], 'кегль');`);
    await size.focus();
    await app.evaluate(({ BrowserWindow, Menu }) => {
      const popw = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/popout.html'))!;
      popw.focus();
      Menu.getApplicationMenu()!.items.flatMap((i) => i.submenu?.items ?? []).find((i) => i.label === 'Отменить')!.click(undefined, popw, popw.webContents);
    });
    await pop.waitForTimeout(300);
    expect(await value()).toBe(0.5);
    await size.blur();
    await pop.screenshot({ path: path.join(out, 'panel-window-inspector.png') });
  }, 120000);

  it('таймлайн в окне: линейку тянут мышью, контекстное меню открывается в том же окне', async () => {
    const pop = await popOut('timeline', 'Монтаж');
    const ruler = pop.getByLabel('Линейка времени');
    await ruler.waitFor({ timeout: 15000 });
    const b = (await ruler.boundingBox())!;
    await M('m.seek(0);');
    await pop.mouse.move(b.x + 40, b.y + b.height / 2);
    await pop.mouse.down();
    const t1 = await M<number>('return m.time;');
    await pop.mouse.move(b.x + 240, b.y + b.height / 2, { steps: 6 });
    const t2 = await M<number>('return m.time;');
    await pop.mouse.up();
    expect(t1).toBeGreaterThan(0);
    expect(t2).toBeGreaterThan(t1 + 0.5); // mousemove окна панели дошёл до таймлайна
    await pop.locator('.scroller').first().click({ button: 'right', position: { x: 300, y: 60 } });
    await expect.poll(() => pop.getByRole('menu', { name: 'Контекстное меню' }).count()).toBe(1);
    expect(await page.getByRole('menu', { name: 'Контекстное меню' }).count()).toBe(0);
    await pop.screenshot({ path: path.join(out, 'panel-window-timeline.png') });
    await pop.keyboard.press('Escape');
    await expect.poll(() => pop.getByRole('menu', { name: 'Контекстное меню' }).count()).toBe(0);
    // горячие клавиши окна работают и в окне панели: пробел — играть / пауза
    await pop.keyboard.press('Space');
    await until('m.playing', 5000);
    await pop.keyboard.press('Space');
    await until('!m.playing', 5000);
  }, 90000);

  it('экспорт при вынесенных панелях: окно экспорта (app://) рисует кадры, видео в файле', async () => {
    if (!gl) return;
    const target = path.join(src, 'экспорт.mp4');
    const t0 = Date.now();
    const r = await M<{ ok: boolean; error?: string }>(`return await window.innerlight.startExport({ dir: m.project.dir, out: ${JSON.stringify(target)}, format: 'mp4', scale: 0.25, mb: 1, shutter: 180 });`);
    measure.exportMs = Date.now() - t0;
    expect(r.error ?? null).toBeNull();
    expect(r.ok).toBe(true);
    // в файле — кадр видео: на VIDEO_AT + 40,5/30 с яркость 4·40
    const probe = spawnSync(ffmpeg, ['-v', 'error', '-ss', String(VIDEO_AT + 40.5 / 30), '-i', target, '-frames:v', '1', '-vf', 'crop=4:4:(iw-4)/2:(ih-4)/2', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
    expect(probe.status).toBe(0);
    const g = probe.stdout[1]!;
    measure.exportVideoPixel = g;
    expect(Math.abs(Math.round(g / 4) - 40)).toBeLessThanOrEqual(1);
    expect((await osWindows()).filter((w) => w.url.endsWith('/export.html'))).toHaveLength(0); // окно экспорта закрыто
  }, 600000);

  it('закрыл окно — панель на прежнем месте в доке; раскладка с окнами переживает перезапуск', async () => {
    // вынесены инспектор и таймлайн; окно таймлайна закрываем как окно ОС (крестик)
    expect(await M<string[]>('return m.dock.poppedOut();')).toEqual(expect.arrayContaining(['inspector', 'timeline']));
    await M(`m.dock.dockBack('timeline');`);
    await until(`!m.dock.poppedOut().includes('timeline')`);
    expect(await page.getByLabel('Линейка времени').count()).toBe(1); // снова в главном окне
    // окно инспектора двигаем «на другой монитор» (здесь — в другую часть единственного экрана)
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/popout.html'))!;
      w.setBounds({ x: 120, y: 90, width: 520, height: 600 });
    });
    await page.waitForTimeout(1200); // dockview замечает новое место окна и раскладка запоминается
    const displays = await app.evaluate(({ screen }) => screen.getAllDisplays().map((d) => d.bounds));
    measure.displays = displays;
    await app.close();
    await start();
    await until(`m.dock.poppedOut().includes('inspector')`, 20000);
    const restored = (await popouts())[0]!;
    measure.restoredBounds = restored.bounds;
    expect(Math.abs(restored.bounds.x - 120)).toBeLessThanOrEqual(30);
    expect(Math.abs(restored.bounds.width - 520)).toBeLessThanOrEqual(30);
    expect(await M<string[]>('return m.dock.poppedOut();')).not.toContain('timeline');
    await page.screenshot({ path: path.join(out, 'panel-window-main.png') });
    await popoutPage('inspector').screenshot({ path: path.join(out, 'panel-window-restored.png') });
  }, 120000);

  it('сохранённое место вне всех экранов (монитор отключили) — окно открывается на видимом экране', async () => {
    await app.close();
    const file = path.join(userData, 'ui.json');
    const prefs = JSON.parse(await fs.readFile(file, 'utf8')) as { workspaces: { items: { name: string; layout?: { popoutGroups?: { position: { left: number; top: number } }[] } }[]; active: string } };
    const ws = prefs.workspaces.items.find((w) => w.name === prefs.workspaces.active)!;
    expect(ws.layout?.popoutGroups?.length).toBe(1);
    ws.layout!.popoutGroups![0]!.position = { ...ws.layout!.popoutGroups![0]!.position, left: 9000, top: 7000 };
    await fs.writeFile(file, JSON.stringify(prefs));
    await start();
    await until(`m.dock.poppedOut().includes('inspector')`, 20000);
    const w = (await popouts())[0]!;
    const display = (await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea));
    measure.offscreenRestored = { bounds: w.bounds, display };
    expect(w.bounds.x).toBeGreaterThanOrEqual(display.x);
    expect(w.bounds.y).toBeGreaterThanOrEqual(display.y);
    expect(w.bounds.x + w.bounds.width).toBeLessThanOrEqual(display.x + display.width);
    expect(w.bounds.y + w.bounds.height).toBeLessThanOrEqual(display.y + display.height);
    // вернуть в док кнопкой в шапке окна панели
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/popout.html'))!.focus());
    await M(`(window.__innerlightWindows()[1]).document.querySelector('[aria-label="Вернуть панель в окно InnerLight"]').click();`);
    await until(`m.dock.poppedOut().length === 0`);
    await expect.poll(async () => (await popouts()).length).toBe(0);
    expect(await page.locator('[data-panel="inspector"]').count()).toBe(1);
    // окно панели не уходит с адреса: переход запрещён основным процессом, а dockview на попытку
    // ухода (beforeunload) возвращает панель в док — чужая страница с панелью не остаётся ни в каком случае
    expect(await M<boolean>(`return await m.dock.popout('inspector');`)).toBe(true);
    const pop = popoutPage('inspector');
    await pop.evaluate(() => { location.href = 'app://innerlight/index.html'; }).catch(() => undefined);
    await page.waitForTimeout(800);
    await until(`m.dock.poppedOut().length === 0`);
    await expect.poll(async () => (await popouts()).length).toBe(0); // окно закрыто основным процессом
    const urls = (await osWindows()).map((w) => w.url);
    measure.popoutNavigationAttempt = { urls };
    expect(urls).toEqual(['app://innerlight/index.html']);
    expect(await page.locator('[data-panel="inspector"]').count()).toBe(1);
    // главное окно тоже не уходит с адреса
    await page.evaluate(() => { setTimeout(() => { location.href = 'app://innerlight/export.html'; }, 0); });
    await page.waitForTimeout(500);
    expect((await osWindows()).find((w) => w.url.includes('/index.html') || w.url.includes('/export.html'))?.url).toBe('app://innerlight/index.html');
  }, 120000);
});
