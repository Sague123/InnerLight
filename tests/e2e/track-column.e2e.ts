/**
 * «Монтаж»: левая колонка (дорожка → группа → параметр), линейка в секундах с метками, добавление и удаление дорожек по ПКМ,
 * строки слева и справа одной высоты. Кадры приёмки — test-results/track-column/ (обычное и узкое окно, график свёрнут и развёрнут).
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

const shots = path.join(out, 'track-column');
let app: ElectronApplication, page: Page, dir: string;
const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(shots, `${name}.png`) });
const box = async (sel: string) => (await page.locator(sel).first().boundingBox())!;
const names = () => page.locator('.timeline .names');

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-tc-'));
  const st = new Store(createProject({ duration: 12, fps: 20, w: 320, h: 180 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'Скорость', start: { s: 1 }, end: { s: 6 }, camera: false },
    { type: 'add_shot', id: 'b', name: 'Титры', start: { s: 6 }, end: { s: 11 }, camera: false },
    { type: 'add_layer', shot: 'b', layer: { id: 't', type: 'text3d', name: 'Титр' } },
    { type: 'set_keys', target: 'shots/a/params/speed', keys: [
      { id: 'k1', time: { s: 1 }, v: 100, ease: 'bezier', out: [0.3, 0.1] },
      { id: 'k2', time: { s: 3 }, v: 220, ease: 'bezier', in: [0.6, 0.9], out: [0.35, 0.2] },
      { id: 'k3', time: { s: 6 }, v: 80, ease: 'ease' },
    ] },
  ] as never });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  await mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await page.evaluate('window.__innerlight.snap = false; window.__innerlight.zoom = 90; window.__innerlight.changed()');
}, 120000);
afterAll(async () => { await app?.close(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('Монтаж: левая колонка и линейка', () => {
  it('линейка в секундах, метки на самой линейке, постоянных «+ дорожка» нет', async () => {
    expect(await names().locator('> div').first().getByRole('button', { name: 'Graph Editor', exact: true }).count()).toBe(1); // в шапке колонки — «Ключи | Все» и график
    expect(await names().getByText('Метки', { exact: true }).count()).toBe(0);
    expect(await page.getByText('+ Видеодорожка').count() + await page.getByText('+ Аудиодорожка').count()).toBe(0);
    await read('(m.seek(3), m.addMarker())');
    const marker = page.locator('.marker').first();
    await marker.waitFor();
    const mb = (await marker.boundingBox())!, ruler = (await page.locator('[aria-label="Линейка времени"]').boundingBox())!;
    expect(mb.y).toBeGreaterThanOrEqual(ruler.y);
    expect(mb.y + mb.height).toBeLessThanOrEqual(ruler.y + ruler.height + 1);
  });

  it('дорожка — одна строка «V1 · Видео»: имя правится, справа видимость, Solo, замок с подсказками', async () => {
    const head = page.locator('.v-head').first();
    expect((await head.boundingBox())!.height).toBeLessThanOrEqual(40);
    expect(await head.locator('.track-kind').count()).toBe(0); // имя V1 уже обозначает видеодорожку
    for (const [label, hint] of [['Скрыть V1', /Скрыть дорожку/], ['Solo V1', /Solo/], ['Замок V1', /Замок/]] as const)
      expect(await head.getByLabel(label).getAttribute('title')).toMatch(hint);
    const input = head.getByLabel('Имя дорожки V1');
    await input.fill('Основа');
    await input.press('Enter');
    await expect.poll(() => read<string>('m.doc.videoTracks[0].name')).toBe('Основа');
    await read('m.undo()');
    await expect.poll(() => read<string>('m.doc.videoTracks[0].name')).toBe('V1');
  });

  it('ПКМ на пустом месте добавляет дорожку, ПКМ на заголовке — удаляет', async () => {
    const nb = (await names().boundingBox())!;
    await page.mouse.click(nb.x + 40, nb.y + nb.height - 8, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Добавить видеодорожку' }).click();
    await expect.poll(() => read<number>('m.doc.videoTracks.length')).toBe(2);
    const head = page.locator('.v-head').first(); // верхняя — V2
    await head.click({ button: 'right', position: { x: 120, y: 12 } });
    await page.getByRole('menuitem', { name: 'Удалить видеодорожку' }).click();
    await expect.poll(() => read<number>('m.doc.videoTracks.length')).toBe(1);
  });

  it('группы у раскрытого клипа; отступы дорожка → группа → параметр; пустых групп и Time Remap без ключей нет; выделение раскрытие не меняет', async () => {
    await read('m.clearSelection()');
    expect(await page.locator('.names .t-group').count()).toBe(0);
    await page.getByRole('button', { name: 'Развернуть кривые Скорость' }).click();
    const group = page.locator('.names .t-group').first();
    await group.waitFor();
    expect(await names().getByText('Эффекты').count()).toBe(0); // эффектов с ключами нет — пустой группы нет
    expect(await names().locator('.n-param', { hasText: 'Time Remap' }).count()).toBe(0); // у ремапа нет ключей
    const pad = (sel: string) => page.evaluate(`parseFloat(getComputedStyle(document.querySelector('${sel}')).paddingLeft)`) as Promise<number>;
    const trackPad = await page.locator('.v-head .fold').first().evaluate((el) => el.getBoundingClientRect().left - el.closest('.v-head')!.getBoundingClientRect().left);
    const g = await pad('.names .t-group'), p = await pad('.names .n-param');
    expect(trackPad).toBeLessThan(g);
    expect(g).toBeLessThan(p);
    // другой клип выбран — у «Скорости» всё раскрыто как было
    const rows = await page.locator('.names [data-row]').count();
    await page.locator('.clip', { hasText: 'Титры' }).click({ position: { x: 40, y: 10 } });
    await page.waitForTimeout(100);
    expect(await page.locator('.names [data-row]').count()).toBe(rows);
    await page.locator('.clip', { hasText: 'Скорость' }).click({ position: { x: 40, y: 10 } });
    expect(await page.locator('.names [data-row]').count()).toBe(rows);
  });

  it('строки слева и справа совпадают по высоте — свёрнутые и развёрнутые параметры, обычная и узкая колонка', async () => {
    const same = async () => {
      const left = await names().evaluate((el) => [...el.children].map((c) => Math.round(c.getBoundingClientRect().height)));
      const right = await page.locator('.timeline .scroller .vrow').evaluateAll((els) => els.map((c) => Math.round(c.getBoundingClientRect().height)));
      const headHeights = await page.locator('.track-curve-header').evaluateAll((els) => els.map((c) => Math.round(c.getBoundingClientRect().height)));
      expect(headHeights).toEqual(right);
      const total = left.reduce((a, b) => a + b, 0), content = Math.round((await box('.timeline .scroller .content')).height);
      expect(total).toBe(content);
    };
    await same();
    await shot('1-wide-expanded');
    await page.getByRole('button', { name: 'Свернуть кривые Скорость' }).click();
    await same();
    await shot('2-wide-collapsed');
    // узкое окно и узкая колонка: имя остаётся, редкие действия — в «⋯»
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setMinimumSize(300, 300); w.setSize(840, 820); });
    await expect.poll(() => page.evaluate('innerWidth')).toBeLessThan(900);
    const handle = (await page.locator('.names-resize').boundingBox())!;
    await page.mouse.move(handle.x + 3, handle.y + 200);
    await page.mouse.down();
    await page.mouse.move(handle.x - 90, handle.y + 200, { steps: 8 });
    await page.mouse.up();
    const more = page.getByRole('button', { name: /^Ещё: / });
    await more.waitFor();
    expect(await page.locator('.v-head .track-name').first().evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(30);
    expect(await page.locator('.v-head').first().getByLabel('Solo V1').count()).toBe(0);
    await same();
    await shot('3-narrow-collapsed');
    await more.click();
    await page.getByRole('menuitem', { name: /Solo/ }).waitFor();
    expect(await page.getByRole('menuitem', { name: /Замок/ }).count()).toBe(1);
    await shot('4-narrow-more-menu');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Развернуть кривые Скорость' }).click();
    await same();
    await shot('5-narrow-expanded');
  });
});
