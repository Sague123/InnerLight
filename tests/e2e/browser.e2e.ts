/**
 * Браузер проекта в настоящем окне: вкладки «Все / Медиа / Шоты», импорт из ПКМ-меню, вид и масштаб,
 * новый шот сразу в списке, двойной щелчок, папки и вложение мышью, повторное открытие проекта.
 * Скриншоты — в test-results/browser/.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

const ffmpeg = resolveFfmpeg();
/** Ожидание с запасом: окно под xvfb с программным WebGL бывает занято кадром. */
const poll = <T,>(fn: () => Promise<T>) => ({ toBe: (v: T) => expect.poll(fn, { timeout: 15000 }).toBe(v), toBeGreaterThanOrEqual: (v: number) => expect.poll(fn as () => Promise<number>, { timeout: 15000 }).toBeGreaterThanOrEqual(v) });
const make = (...args: string[]) => execFileSync(ffmpeg, ['-loglevel', 'error', '-y', ...args]);

it('импорт, вкладки, новый шот, двойной щелчок, папки и вложение перетаскиванием, повторное открытие', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-browser-'));
  const src = await mkdtemp(path.join(os.tmpdir(), 'inner-browser-src-'));
  const userData = await mkdtemp(path.join(os.tmpdir(), 'inner-browser-ud-'));
  const shots = path.join(out, 'browser');
  await mkdir(shots, { recursive: true });
  const photo = path.join(src, 'закат.png'), video = path.join(src, 'ролик.mp4'), sound = path.join(src, 'трек.wav');
  make('-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1', '-frames:v', '1', photo);
  make('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-threads', '1', video);
  make('-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', sound);
  await saveProject(dir, createProject({ duration: 30, bpm: 120 }), 0);

  let { app, page } = await launch(dir, userData);
  const model = <T,>(code: string) => page.evaluate<T>(`(() => { const m = window.__innerlight; return ${code}; })()`);
  const pick = (files: string[]) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: f })) as never; }, files);
  const br = () => page.locator('section.browser');
  const row = (name: string) => br().locator('.br-row', { has: page.locator('.br-name', { hasText: new RegExp(`^${name}$`) }) }).first();
  const rightClickBlank = async () => { const b = (await br().locator('.br-body').boundingBox())!; await page.mouse.click(b.x + b.width / 2, b.y + b.height - 6, { button: 'right' }); };
  const sash = async (horizontal: boolean, delta: number) => {
    const boxes = await page.locator('.dv-sash').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    const b = boxes.filter((r) => (r.w > r.h) === horizontal && r.w > 0 && r.h > 0).sort((a, c) => (horizontal ? c.w - a.w : c.h - a.h))[0]!;
    const x = horizontal ? 700 : b.x + b.w / 2, y = horizontal ? b.y + b.h / 2 : b.y + 100;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(horizontal ? x : x + delta, horizontal ? y + delta : y, { steps: 12 });
    await page.mouse.up();
  };
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await page.waitForTimeout(200);
    await sash(true, 330);
    await sash(false, 110);

    /* ── пустой проект; «Все» по умолчанию ── */
    expect(await br().getByRole('tab', { name: 'Все' }).getAttribute('aria-selected')).toBe('true');
    expect(await br().locator('.br-empty').textContent()).toContain('Импорт');

    /* ── импорт через ПКМ: файлы остаются ссылками, ни на дорожки, ни в папку проекта не копируются ── */
    await pick([photo, video]);
    await rightClickBlank();
    await page.getByRole('menuitem', { name: 'Импорт…', exact: true }).click();
    await poll(() => model<number>('m.doc.media.length')).toBe(2);
    await pick([sound]);
    await rightClickBlank();
    await page.getByRole('menuitem', { name: 'Импорт аудио…' }).click();
    await poll(() => model<number>('m.doc.audioAssets.length')).toBe(1);
    expect(await model<string[]>('m.doc.media.map((x) => x.file)')).toEqual([photo, video]);
    expect(await model<number>('m.doc.shots.length')).toBe(0);
    expect(await readdir(dir)).not.toContain('media');
    for (const name of ['закат.png', 'ролик.mp4', 'трек.wav']) expect(await br().locator('.br-name', { hasText: name }).count()).toBe(1);
    expect(await br().locator('.br-row[data-kind=audio] svg.br-glyph').count()).toBe(1);

    /* ── вкладки: «Медиа» — файлы, «Шоты» — шоты ── */
    await br().getByRole('tab', { name: 'Шоты' }).click();
    expect(await br().locator('.br-row').count()).toBe(0);
    await br().getByRole('tab', { name: 'Медиа' }).click();
    expect(await br().locator('.br-row').count()).toBe(3);

    /* ── новый шот сразу в браузере; двойной щелчок открывает ── */
    await rightClickBlank();
    await page.getByRole('menuitem', { name: 'Создать шот' }).click(); // с «Медиа» переключает на «Все»
    await poll(() => model<number>('m.doc.shots.length')).toBe(1);
    expect(await br().getByRole('tab', { name: 'Все' }).getAttribute('aria-selected')).toBe('true');
    expect(await row('Шот 1').count()).toBe(1);
    await page.mouse.move(5, 5);
    await row('Шот 1').dblclick();
    await poll(() => model<string>('m.mode')).toBe('scene');
    expect(await model<boolean>("m.isSelected({ kind: 'shot', id: m.doc.shots[0].id })")).toBe(true);

    await model<void>("m.setMode('montage')"); // вернулись в монтаж, где браузер на виду
    await page.waitForTimeout(300);

    /* ── папка и перетаскивание мышью: шот в папку, папка в папку, шот в шот ── */
    await rightClickBlank();
    await page.getByRole('menuitem', { name: 'Создать папку' }).click();
    await br().getByRole('textbox', { name: /^Имя папки/ }).fill('Припев');
    await br().getByRole('textbox', { name: /^Имя папки/ }).press('Enter');
    await row('Шот 1').dragTo(row('Припев'));
    expect(await model<string[]>('m.doc.browser.folders[0].items')).toEqual([`shot:${await model<string>('m.doc.shots[0].id')}`]);
    await rightClickBlank();
    await page.getByRole('menuitem', { name: 'Создать шот' }).click();
    await poll(() => model<number>('m.doc.shots.length')).toBe(2);
    await row('Шот 2').dragTo(row('Шот 1'));
    expect(await model<number>('m.doc.browser.nests.length')).toBe(1);
    await row('Шот 1').dragTo(row('Шот 2')); // круг не получится
    expect(await model<number>('m.doc.browser.nests.length')).toBe(1);
    expect(await br().locator('.br-row.link').count()).toBe(0); // вложение свёрнуто, пока шот не раскрыт
    await br().getByRole('button', { name: 'Раскрыть Шот 1' }).click();
    expect(await br().locator('.br-row.link').count()).toBe(1);
    await page.mouse.move(5, 5);
    await page.screenshot({ path: path.join(shots, '01-tree.png') });

    /* ── вид и масштаб запоминаются; повторное открытие ── */
    await br().getByRole('button', { name: 'Вид и масштаб' }).click();
    await br().getByRole('button', { name: 'Плитки' }).click();
    await br().getByRole('slider', { name: 'Размер значков' }).fill('96');
    await page.keyboard.press('Escape');
    await br().getByRole('tab', { name: 'Медиа' }).click();
    await model<void>('m.flush()');
    await app.close();
    ({ app, page } = await launch(dir, userData));
    expect(await br().getByRole('tab', { name: 'Медиа' }).getAttribute('aria-selected')).toBe('true');
    expect(await br().locator('.br-tiles .br-row.card').count()).toBe(3);
    expect(await model<string>('JSON.stringify([m.doc.browser.folders.length, m.doc.browser.nests.length])')).toBe('[1,1]');
  } finally {
    await app.close();
    await Promise.all([dir, src, userData].map((d) => rm(d, { recursive: true, force: true })));
  }
}, 240000);
