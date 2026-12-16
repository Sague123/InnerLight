/**
 * Браузер проекта в настоящем окне: «Импорт», вкладки «Медиа» и «Шоты», список и плитки, размер значков,
 * новый шот сразу в списке, двойной щелчок, папки, раскрытие шота со ссылками, повторное открытие проекта.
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

it('импорт, новый шот, двойной щелчок, папки, вложение и повторное открытие проекта', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-browser-'));
  const src = await mkdtemp(path.join(os.tmpdir(), 'inner-browser-src-'));
  const userData = await mkdtemp(path.join(os.tmpdir(), 'inner-browser-ud-'));
  const shots = path.join(out, 'browser');
  await mkdir(shots, { recursive: true });
  const photo = path.join(src, 'закат.png'), bars = path.join(src, 'полосы.png'), video = path.join(src, 'ролик.mp4'), sound = path.join(src, 'трек.wav');
  make('-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1', '-frames:v', '1', photo);
  make('-f', 'lavfi', '-i', 'smptebars=s=320x180:d=1', '-frames:v', '1', bars);
  make('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-threads', '1', video);
  make('-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', sound);
  await saveProject(dir, createProject({ duration: 30, bpm: 120 }), 0);

  let { app, page } = await launch(dir, userData);
  const size = (p: typeof page) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080)).then(() => p.waitForTimeout(200));
  const model = <T,>(code: string) => page.evaluate<T>(`(() => { const m = window.__innerlight; return ${code}; })()`);
  const pick = (files: string[]) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: f })) as never; }, files);
  const br = () => page.locator('section.browser');
  const shotRow = (name: string) => br().locator('[data-kind=shot]', { has: page.locator('.br-name', { hasText: new RegExp(`^${name}$`) }) });
  /** Тянем границы панелей мышью, как пользователь: левая колонка выше и шире — на скриншотах виден весь браузер. */
  const sash = async (horizontal: boolean, delta: number) => {
    const boxes = await page.locator('.dv-sash').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    const b = boxes.filter((r) => (r.w > r.h) === horizontal && r.w > 0 && r.h > 0).sort((a, c) => (horizontal ? c.w - a.w : c.h - a.h))[0]!;
    const x = horizontal ? 700 : b.x + b.w / 2, y = horizontal ? b.y + b.h / 2 : b.y + 100;
    await page.mouse.move(x, y); await page.mouse.down();
    await page.mouse.move(horizontal ? x : x + delta, horizontal ? y + delta : y, { steps: 12 });
    await page.mouse.up();
  };
  try {
    await size(page);
    await sash(true, 330);
    await sash(false, 110);

    /* ── 1. Компактная кнопка «Импорт» и две вкладки ── */
    expect(await br().getByRole('button', { name: /^Импорт/ }).count()).toBe(1);
    expect(await br().getByRole('tab').allTextContents()).toEqual(['Медиа', 'Шоты']);
    expect(await br().getByRole('tab', { name: /^Медиа/ }).getAttribute('aria-selected')).toBe('true');
    expect(await br().locator('.br-empty').textContent()).toContain('Импорт');
    await page.screenshot({ path: path.join(shots, '01-empty.png') });

    /* ── 2. Импорт через кнопку: фото, видео и звук; файлы остаются по ссылке ── */
    await pick([photo, bars, video]);
    await br().getByRole('button', { name: /^Импорт/ }).click();
    await page.screenshot({ path: path.join(shots, '02-import-menu.png') });
    expect((await page.getByRole('menuitem').allTextContents()).map((t) => t.trim())).toEqual(['Фото и видео…', 'Аудио…']);
    await page.getByRole('menuitem', { name: 'Фото и видео…' }).click();
    await poll(() => model<number>('m.doc.media.length')).toBe(3);
    await pick([sound]);
    await br().getByRole('button', { name: /^Импорт/ }).click();
    await page.getByRole('menuitem', { name: 'Аудио…' }).click();
    await poll(() => model<number>('m.doc.audioAssets.length')).toBe(1);
    expect(await model<string[]>('m.doc.media.map((x) => x.file)')).toEqual([photo, bars, video]); // ссылки на исходники, не копии
    expect(await model<number>('m.doc.shots.length')).toBe(0); // импорт кладёт файлы в проект, а не на дорожки
    expect(await readdir(dir)).not.toContain('media');
    for (const name of ['закат.png', 'полосы.png', 'ролик.mp4', 'трек.wav']) expect(await br().locator('.br-name', { hasText: name }).count()).toBe(1);
    expect(await br().locator('[data-kind=media], [data-kind=audio]').count()).toBe(4);
    // подпись как в макете: длительность и размер кадра
    expect(await br().locator('[data-kind=media]', { hasText: 'ролик.mp4' }).locator('small').textContent()).toMatch(/^00:02\.00 · 320×180/);
    // поиск
    await br().getByRole('searchbox', { name: 'Поиск в браузере' }).fill('пол');
    expect(await br().locator('[data-kind]').allTextContents()).toEqual([expect.stringContaining('полосы.png')]);
    await br().getByRole('searchbox', { name: 'Поиск в браузере' }).fill('');
    await poll(() => br().locator('.clip-thumb').count()).toBeGreaterThanOrEqual(2); // миниатюры фото и видео
    await page.screenshot({ path: path.join(shots, '03-media-list.png') });

    /* ── 3. Плитки и размер значков ── */
    const slider = br().getByRole('slider', { name: 'Размер значков' });
    const thumbW = () => br().locator('.br-item[data-kind=media] .br-thumb').first().evaluate((el) => el.getBoundingClientRect().width);
    await br().getByRole('button', { name: 'Плитки' }).click();
    expect(await br().locator('.br-items.tiles').count()).toBe(1);
    const small = await thumbW();
    await slider.fill('140');
    const big = await thumbW();
    expect(big).toBeGreaterThan(small);
    await page.screenshot({ path: path.join(shots, '04-media-tiles-big.png') });
    await slider.fill('40');
    expect(await thumbW()).toBeLessThan(big);
    await slider.fill('84');
    await br().getByRole('button', { name: 'Список' }).click();
    expect(await br().locator('.br-items.list').count()).toBe(1);

    /* ── 4. Новый шот сразу в браузере, двойной щелчок открывает ── */
    await br().getByRole('tab', { name: /^Шоты/ }).click();
    expect(await br().locator('[data-kind=shot]').count()).toBe(0);
    await br().getByRole('button', { name: 'Новый шот' }).click();
    expect(await shotRow('Шот 1').count()).toBe(1); // без перезагрузки и переключения вкладок
    expect(await model<number>('m.doc.shots.length')).toBe(1);
    expect(await shotRow('Шот 1').locator('small').textContent()).toBe('Шот · 00:02.00 · 60 FPS'); // длительность и частота кадров
    await model<void>('m.seek(9)'); // плейхед уехал: открытие обязано вернуть его к шоту
    await br().getByRole('button', { name: 'Новый шот' }).click();
    await br().getByRole('button', { name: 'Новый шот' }).click();
    await poll(() => br().locator('[data-kind=shot]').count()).toBe(3);
    const second = await model<{ id: string; start: number }>(`({ id: m.doc.shots[1].id, start: m.doc.shots[1].start.s })`);
    await model<void>('m.setMode("montage"); m.select(null)');
    await page.screenshot({ path: path.join(shots, '05-shots-list.png') });
    await shotRow('Шот 2').dblclick();
    expect(await model<string>('m.mode')).toBe('scene');
    expect(await model<string>('m.selection.id')).toBe(second.id);
    expect(await model<number>('m.time')).toBeCloseTo(second.start, 3);
    await page.screenshot({ path: path.join(shots, '06-shot-opened.png') });
    await model<void>('m.setMode("montage")');

    /* ── 5. Шот с медиа: раскрытие со ссылкой на использованное медиа (без копирования) ── */
    await model<void>('m.placeLibraryMedia(m.doc.media[2].id, { t: 20, track: m.doc.videoTracks[0].id })');
    await poll(() => br().locator('[data-kind=shot]').count()).toBe(4);
    const clip = shotRow('ролик.mp4');
    await clip.getByRole('button', { name: 'Раскрыть ролик.mp4' }).click();
    const link = br().getByRole('button', { name: 'Медиа ролик.mp4 шота ролик.mp4' });
    expect(await link.count()).toBe(1);
    expect(await link.getAttribute('title')).toContain(video); // ссылка на исходный файл
    expect(await readdir(dir)).not.toContain('media');
    await page.screenshot({ path: path.join(shots, '07-shot-expanded.png') });
    await link.click(); // ссылка ведёт на файл во вкладке «Медиа»
    expect(await br().getByRole('tab', { name: /^Медиа/ }).getAttribute('aria-selected')).toBe('true');
    expect(await br().locator('[data-ref^="media:"].flash').count()).toBe(1);

    /* ── 6. Папки: создать, назвать, переложить через меню и перетаскиванием ── */
    await br().getByRole('button', { name: 'Новая папка' }).click();
    const rename = br().getByRole('textbox', { name: /^Имя папки/ });
    await rename.fill('Фото');
    await rename.press('Enter');
    expect(await model<string[]>('m.doc.browser.folders.map((f) => f.name)')).toEqual(['Фото']);
    await br().locator('[data-ref^="media:"]', { hasText: 'закат.png' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Фото', exact: true }).click();
    expect(await model<string[]>('m.doc.browser.folders[0].items')).toEqual([`media:${await model<string>('m.doc.media[0].id')}`]);
    // перетаскивание: «полосы.png» на строку папки
    const from = (await br().locator('[data-ref^="media:"]', { hasText: 'полосы.png' }).boundingBox())!;
    const to = (await br().getByRole('treeitem', { name: 'Папка Фото' }).boundingBox())!;
    await page.mouse.move(from.x + 30, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 60, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
    await poll(() => model<number>('m.doc.browser.folders[0].items.length')).toBe(2);
    expect(await br().locator('.br-fbody .br-item').count()).toBe(2);
    await br().getByRole('tab', { name: /^Шоты/ }).click();
    await br().getByRole('button', { name: 'Новая папка' }).click();
    await br().getByRole('textbox', { name: /^Имя папки/ }).fill('Припев');
    await br().getByRole('textbox', { name: /^Имя папки/ }).press('Enter');
    await shotRow('Шот 3').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Припев', exact: true }).click();
    expect(await br().locator('[data-folder] [data-kind=shot]').count()).toBe(1);

    /* ── 7. Вложение: шот в шот ссылкой; кадр и состав шотов не меняются ── */
    const before = await model<string>('JSON.stringify(m.doc.shots)');
    await shotRow('Шот 3').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Шот 1', exact: true }).click();
    expect(await model<number>('m.doc.browser.nests.length')).toBe(1);
    expect(await model<string>('JSON.stringify(m.doc.shots)')).toBe(before);
    // после «Вложить в…» родитель раскрывается сам — вложенный шот сразу виден
    const sub = br().getByRole('group', { name: 'Содержимое Шот 1' });
    expect(await sub.locator('[data-kind=shot]').count()).toBe(1);
    expect(await sub.locator('.br-name').first().textContent()).toBe('Шот 3');
    // вложение — компактная строка со значком ссылки, без карточки с кадром
    const nested = sub.locator('[data-kind=shot]').first();
    expect(await nested.locator('.br-thumb').count()).toBe(0);
    expect(await nested.locator(':scope > svg.br-glyph').count()).toBe(1);
    expect((await nested.boundingBox())!.height).toBeLessThan(32);
    // выделена только строка, по которой кликнули (Шот 3 стоит и в папке, и внутри Шота 1)
    const lit = br().locator('[data-kind=shot].sel');
    expect(await lit.count()).toBe(1);
    expect(await lit.locator('.br-thumb').count()).toBe(1); // сейчас это строка в папке — по ней щёлкали
    await nested.click();
    expect(await lit.count()).toBe(1);
    expect(await lit.locator('.br-thumb').count()).toBe(0); // теперь только вложенная
    // вложение перетаскиванием: «Шот 2» на строку «Шот 1»
    const f2 = (await shotRow('Шот 2').boundingBox())!, t1 = (await br().locator('[data-kind=shot]', { has: page.locator('.br-name', { hasText: /^Шот 1$/ }) }).first().boundingBox())!;
    await page.mouse.move(f2.x + 40, f2.y + f2.height / 2);
    await page.mouse.down();
    await page.mouse.move(t1.x + 70, t1.y + t1.height / 2, { steps: 12 });
    await page.mouse.up();
    await poll(() => model<number>('m.doc.browser.nests.length')).toBe(2);
    expect(await model<string>('JSON.stringify(m.doc.shots)')).toBe(before);
    await page.screenshot({ path: path.join(shots, '08-nested.png') });
    // круг запрещён: «Шот 1» нельзя вложить в «Шот 3», уже лежащий в нём
    expect(await model<boolean>(`m.nestShot(m.doc.shots[2].id, m.doc.shots[0].id)`)).toBe(false);
    expect(await model<number>('m.doc.browser.nests.length')).toBe(2);
    // двойной щелчок по ссылке на вложенный шот открывает его
    await sub.locator('[data-kind=shot]').first().dblclick();
    expect(await model<string>('m.mode')).toBe('scene');
    expect(await model<string>('m.doc.shots.find((s) => s.id === m.selection.id).name')).toBe('Шот 3');
    await model<void>('m.setMode("montage")');
    await br().getByRole('button', { name: 'Плитки' }).click();
    await page.screenshot({ path: path.join(shots, '09-shots-tiles.png') });
    await br().getByRole('button', { name: 'Список' }).click();

    /* ── 8. Undo откатывает раскладку как обычную запись истории ── */
    await model<void>('m.undo()');
    expect(await model<number>('m.doc.browser.nests.length')).toBe(1);
    await model<void>('m.redo()');
    expect(await model<number>('m.doc.browser.nests.length')).toBe(2);

    /* ── 9. Повторное открытие проекта ── */
    const saved = await model<string>('JSON.stringify(m.doc.browser)');
    await model<void>('m.flush()');
    await app.close();
    ({ app, page } = await launch(dir, userData));
    await size(page);
    expect(await model<string>('JSON.stringify(m.doc.browser)')).toBe(saved);
    expect(await br().getByRole('tab', { name: /^Шоты/ }).getAttribute('aria-selected')).toBe('true'); // вкладка, вид и размер помнятся
    expect(await br().locator('.br-items.list').count()).toBeGreaterThan(0);
    expect(await br().getByRole('slider', { name: 'Размер значков' }).inputValue()).toBe('84');
    expect(await br().getByRole('treeitem', { name: 'Папка Припев' }).count()).toBe(1);
    expect(await br().locator('[data-folder] [data-kind=shot] .br-name').allTextContents()).toEqual(['Шот 3']);
    await br().getByRole('button', { name: 'Раскрыть Шот 1' }).first().click();
    expect(await br().getByRole('group', { name: 'Содержимое Шот 1' }).locator('[data-kind=shot]').count()).toBe(2);
    await br().getByRole('tab', { name: /^Медиа/ }).click();
    expect(await br().getByRole('treeitem', { name: 'Папка Фото' }).count()).toBe(1);
    expect(await br().locator('.br-fbody .br-name').allTextContents()).toEqual(['закат.png', 'полосы.png']);
    expect(await model<string[]>('m.doc.media.map((x) => x.file)')).toEqual([photo, bars, video]);
    expect(await readdir(dir)).not.toContain('media');
    await page.screenshot({ path: path.join(shots, '10-reopened-media.png') });
    await br().getByRole('tab', { name: /^Шоты/ }).click();
    await page.screenshot({ path: path.join(shots, '11-reopened-shots.png') });
  } finally {
    await app.close();
    await Promise.all([dir, src, userData].map((d) => rm(d, { recursive: true, force: true })));
  }
}, 240000);
