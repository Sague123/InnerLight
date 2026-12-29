/**
 * Вьюпорт: без плашки шота; fps и компактный масштаб — в шапке панели рядом с вкладкой «Вьюпорт»;
 * в 2D-виде колесо масштабирует у курсора, средняя кнопка двигает, щипок и два пальца (как wheel-события) — масштаб и сдвиг.
 * Это только показ: документ, история и экспортируемый кадр не меняются.
 */
import { mkdir, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, gl = true;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
type Box = { x: number; y: number; width: number; height: number };
const rect = async (sel: string) => (await page.locator(sel).first().boundingBox()) as Box;
const canvas = () => rect('[data-testid="viewport"]');
const resize = async (w: number, h: number) => { await app.evaluate(({ BrowserWindow }, [ww, hh]) => { const win = BrowserWindow.getAllWindows()[0]!; win.setMinimumSize(300, 300); win.setContentSize(ww!, hh!); }, [w, h]); await page.waitForTimeout(500); };
const opacity = (sel: string) => page.locator(sel).first().evaluate((el) => Number((el.ownerDocument.defaultView as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(el).opacity));
const snapshot = async () => ({ seq: await read<number>('m.store.seq'), doc: await read<string>('JSON.stringify(m.doc)'), frame: await page.evaluate('window.__frame(1.5, 480)') as string });
const dir = path.join(out, 'viewport-nav');

beforeAll(async () => {
  const d = await mkdtemp(path.join(os.tmpdir(), 'innerlight-vpnav-'));
  await saveProject(d, demoStore().doc, 0);
  ({ app, page } = await launch(d));
  gl = await webglOk(page);
  await mkdir(dir, { recursive: true });
}, 90000);
afterAll(async () => { await app?.close(); });

it('плашки шота нет, fps и масштаб — в шапке панели рядом с вкладкой, нового ряда нет', async () => {
  await resize(1600, 900);
  await page.evaluate('window.__innerlight.seek(1.5)');
  await page.mouse.move(800, 800);
  await page.waitForTimeout(400);
  const vp = '[data-area="viewport"]';
  expect(await page.locator(`${vp} .hud`).count()).toBe(0);
  expect(await page.locator(`${vp}`).getByText('Вступление').count()).toBe(0);
  const c = await canvas();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.waitForTimeout(400);
  expect(await page.locator(`${vp}`).getByText('Вступление').count()).toBe(0); // и при наведении
  expect(await page.locator(`${vp} .fps`).count()).toBe(0);
  // шапка: та же строка, что и вкладка «Вьюпорт»
  const tab = await rect('.dv-tab:has-text("Вьюпорт")'), head = await rect('.vp-head');
  expect(Math.abs(tab.y + tab.height / 2 - (head.y + head.height / 2))).toBeLessThan(3);
  expect(head.x).toBeGreaterThanOrEqual(tab.x + tab.width - 1);
  expect(await page.locator('.vp-head').innerText()).toMatch(/\d+ fps\s+\d+%/);
  expect(await page.locator('.vp-head .vp-zoom').innerText()).toMatch(/^\d+%$/);
  // кадр вписан: полоса плеера и действия скрыты без наведения
  await page.mouse.move(800, 800);
  await page.waitForTimeout(400);
  expect(await opacity('.frame-overlay')).toBe(0);
  expect(await opacity('.view-actions .prerender')).toBe(0);
});

it('колесо держит точку под курсором, средняя кнопка двигает, «100%» и «Вписать»; документ и кадр экспорта не меняются', async () => {
  await resize(1024, 720);
  await page.evaluate('window.__innerlight.seek(1.5)');
  await page.mouse.move(600, 700);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(dir, '1-narrow-1024x720-no-hover.png') });
  const before = await snapshot();
  const fitBox = await canvas(), vpBox = await rect('.viewport');
  // колесо вперёд — приближает, точка кадра под курсором остаётся под ним
  const P = { x: fitBox.x + fitBox.width * 0.7, y: fitBox.y + fitBox.height * 0.4 };
  const u0 = { x: (P.x - fitBox.x) / fitBox.width, y: (P.y - fitBox.y) / fitBox.height };
  await page.mouse.move(P.x, P.y);
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -100);
  await page.waitForTimeout(400);
  const zoomed = await canvas();
  expect(zoomed.width).toBeGreaterThan(fitBox.width * 1.3);
  expect(Math.abs((P.x - zoomed.x) / zoomed.width - u0.x)).toBeLessThan(0.004);
  expect(Math.abs((P.y - zoomed.y) / zoomed.height - u0.y)).toBeLessThan(0.004);
  // и обратно — отдаляет, точка снова на месте
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(300);
  const out1 = await canvas();
  expect(out1.width).toBeLessThan(zoomed.width);
  expect(Math.abs((P.x - out1.x) / out1.width - u0.x)).toBeLessThan(0.004);
  for (let i = 0; i < 2; i++) await page.mouse.wheel(0, -100);
  await page.waitForTimeout(300);
  // средняя кнопка с перетаскиванием — сдвиг ровно на путь мыши
  const a = await canvas();
  await page.mouse.move(P.x, P.y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(P.x - 70, P.y + 25, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  await page.waitForTimeout(300);
  const b = await canvas();
  expect(b.x - a.x).toBeCloseTo(-70, 0); expect(b.y - a.y).toBeCloseTo(25, 0);
  expect(Math.abs(b.width - a.width)).toBeLessThan(0.5);
  // трекпад: щипок = wheel с ctrlKey → масштаб, два пальца = дробные дельты → сдвиг; страница не прокручивается
  const gesture = (init: Record<string, number | boolean>) => page.locator('.viewport').first().evaluate((el, i) => {
    const W = (el.ownerDocument.defaultView as unknown as { WheelEvent: new (t: string, i: object) => { defaultPrevented: boolean } }).WheelEvent;
    const ev = new W('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 250, ...i });
    el.dispatchEvent(ev as unknown as { type: string } as never);
    return ev.defaultPrevented;
  }, init);
  const t0 = await canvas();
  expect(await gesture({ ctrlKey: true, deltaY: -12 })).toBe(true);
  await page.waitForTimeout(200);
  const t1 = await canvas();
  expect(t1.width).toBeGreaterThan(t0.width);
  expect(await gesture({ deltaX: 14.5, deltaY: -9.25 })).toBe(true);
  await page.waitForTimeout(200);
  const t2 = await canvas();
  expect(t2.x - t1.x).toBeCloseTo(-14.5, 0); expect(t2.y - t1.y).toBeCloseTo(9.25, 0);
  expect(Math.abs(t2.width - t1.width)).toBeLessThan(0.5);
  await page.screenshot({ path: path.join(dir, '2-zoomed-and-panned.png') });
  // процент в шапке растёт; оверлей плеера внутри видимой части кадра
  expect(Number.parseInt(await page.locator('.vp-head .vp-zoom').innerText())).toBeGreaterThan(40);
  await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
  await page.waitForTimeout(400);
  const ob = await rect('.frame-overlay'), vb = await rect('.viewport'), cb = await canvas();
  expect(ob.y + ob.height).toBeLessThanOrEqual(Math.min(cb.y + cb.height, vb.y + vb.height) + 1);
  expect(ob.x).toBeGreaterThanOrEqual(vb.x - 1);
  // «100%»: пиксель кадра = пиксель экрана
  await page.locator('.vp-head .vp-zoom').click();
  await page.getByRole('menuitem', { name: '100%' }).click();
  await page.waitForTimeout(300);
  expect(await page.locator('.vp-head .vp-zoom').innerText()).toBe('100%');
  const frameW = await read<number>('m.doc.comp.w');
  expect(Math.abs((await canvas()).width - frameW)).toBeLessThan(1.5);
  // «Вписать»: весь кадр по центру панели и по её размеру — как до зума
  await page.getByRole('button', { name: 'Вписать' }).click();
  await page.mouse.move(600, 700);
  await page.waitForTimeout(500);
  const fitted = await canvas();
  for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(fitted[k] - fitBox[k])).toBeLessThan(1);
  expect(Math.abs(fitted.x + fitted.width / 2 - (vpBox.x + vpBox.width / 2))).toBeLessThan(1.5);
  await page.screenshot({ path: path.join(dir, '3-after-fit.png') });
  // только показ: документ, история и кадр для экспорта те же
  const after = await snapshot();
  expect(after.seq).toBe(before.seq);
  expect(after.doc).toBe(before.doc);
  if (gl) expect(after.frame).toBe(before.frame);
});

it('в 3D-виде сцены кнопок масштаба кадра нет, колесо их не трогает — вид ведёт свой контроллер', async () => {
  await resize(1600, 900); // на узкой панели fps уходит в меню ⋯
  await page.evaluate("window.__innerlight.setMode('scene')");
  await page.waitForTimeout(800);
  expect(await read<string>('m.mode')).toBe('scene');
  await page.evaluate("window.__innerlight.setView('free')");
  await page.waitForTimeout(600);
  expect(await read<string>('m.panes[m.activePane].view')).toBe('free');
  expect(await page.locator('.vp-head .vp-zoom').count()).toBe(0);
  expect(await page.locator('.vp-head').innerText()).toMatch(/\d+ fps/);
  const c = await canvas();
  await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(300);
  expect(await page.locator('.viewport').first().evaluate((el) => (el as unknown as { style: { getPropertyValue(n: string): string } }).style.getPropertyValue('--fz'))).toBe('1');
  const after = await canvas();
  expect(Math.abs(after.width - c.width)).toBeLessThan(0.5); // кадр на месте — менялась бы только свободная камера
});
