/**
 * Компактный браузер проекта в настоящем окне: один ряд «Все / Медиа / Шоты» + поиск + вид, единая высота строк,
 * ПКМ на папке и на пустом месте, меню поверх дерева без сдвига строк, цвет папки, удаление папки и ссылки.
 * Скриншоты — в test-results/browser-compact/.
 */
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

const poll = <T,>(fn: () => Promise<T>) => ({ toBe: (v: T) => expect.poll(fn, { timeout: 15000 }).toBe(v) });

it('компактный браузер: шапка в одну строку, дерево, ПКМ, цвет, удаление, ссылка не удаляет оригинал', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-compact-'));
  const src = await mkdtemp(path.join(os.tmpdir(), 'inner-compact-src-'));
  const userData = await mkdtemp(path.join(os.tmpdir(), 'inner-compact-ud-'));
  const shots = path.join(out, 'browser-compact');
  await mkdir(shots, { recursive: true });
  const video = path.join(src, 'ролик.mp4'), photo = path.join(src, 'закат.png');
  const ff = resolveFfmpeg();
  execFileSync(ff, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-threads', '1', video]);
  execFileSync(ff, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x180:d=1', '-frames:v', '1', photo]);
  await saveProject(dir, createProject({ duration: 30, bpm: 120 }), 0);
  let { app, page } = await launch(dir, userData);
  const model = <T,>(code: string) => page.evaluate<T>(`(() => { const m = window.__innerlight; return ${code}; })()`);
  const br = () => page.locator('section.browser');
  const rows = () => br().locator('.br-row');
  const row = (label: RegExp | string) => br().locator('.br-row', { has: page.locator('.br-name', { hasText: label }) });
  const nameRow = (name: string) => row(new RegExp(`^${name}$`));
  const pick = (files: string[]) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: f })) as never; }, files);
  const sash = async (delta: number) => {
    const boxes = await page.locator('.dv-sash').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    const b = boxes.filter((r) => r.h > r.w && r.w > 0 && r.h > 0).sort((a, c) => c.h - a.h)[0]!;
    const x = b.x + b.w / 2, y = b.y + 100;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + delta, y, { steps: 12 }); await page.mouse.up();
  };
  const hsash = async (delta: number) => {
    const boxes = await page.locator('.dv-sash').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    const b = boxes.filter((r) => r.w > r.h && r.w > 0 && r.h > 0).sort((a, c) => c.w - a.w)[0]!;
    await page.mouse.move(700, b.y + b.h / 2); await page.mouse.down(); await page.mouse.move(700, b.y + b.h / 2 + delta, { steps: 12 }); await page.mouse.up();
  };
  /** Положение всех строк: у закрытого и открытого меню оно обязано совпадать. */
  const layout = () => rows().evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [el.getAttribute('aria-label') ?? el.textContent, Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]; }));
  const scrollTop = () => br().locator('.br-body').evaluate((el) => { type N = { scrollHeight: number; clientHeight: number; scrollTop: number; parentElement: N | null }; let n: N | null = el as unknown as N; while (n && n.scrollHeight <= n.clientHeight) n = n.parentElement; return n ? n.scrollTop : 0; });
  const rightClickBlank = async () => { const b = (await br().locator('.br-body').boundingBox())!; await page.mouse.click(b.x + b.width / 2, b.y + b.height - 6, { button: 'right' }); };
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await page.waitForTimeout(200);
    await hsash(330);
    await sash(110);

    /* ── шапка: один ряд «Все / Медиа / Шоты» + поиск + вид; отдельных кнопок нет ── */
    expect(await br().getByRole('tab').allTextContents()).toEqual(['Все', 'Медиа', 'Шоты']);
    expect(await br().getByRole('tab', { name: 'Все' }).getAttribute('aria-selected')).toBe('true');
    for (const n of [/^Импорт/, /^\+ Шот/, /^\+ Папка/, /Фильтр/]) expect(await br().getByRole('button', { name: n }).count()).toBe(0);
    expect(await br().locator('input[type=range]').count()).toBe(0); // ползунок спрятан в «Вид и масштаб»
    const head = await br().locator('.br-head > *').evaluateAll((els) => els.filter((e) => (e as unknown as { offsetParent: unknown }).offsetParent && !e.classList.contains('br-pop')).map((el) => { const r = el.getBoundingClientRect(); return { y: r.y + r.height / 2, w: r.width }; }));
    expect(Math.max(...head.map((h) => h.y)) - Math.min(...head.map((h) => h.y))).toBeLessThan(3); // всё в одной строке

    /* ── наполнение: импорт через ПКМ на пустом месте ── */
    await rightClickBlank();
    expect((await page.getByRole('menuitem').allTextContents()).map((t) => t.trim())).toEqual(['Импорт…', 'Импорт аудио…', 'Создать шот', 'Создать папку']);
    await page.screenshot({ path: path.join(shots, '00-empty-menu.png') });
    await pick([video, photo]);
    await page.getByRole('menuitem', { name: 'Импорт…', exact: true }).click();
    await poll(() => model<number>('m.doc.media.length')).toBe(2);
    expect(await model<number>('m.doc.browser.folders.length')).toBe(0); // в корне
    await model<void>('m.placeLibraryMedia(m.doc.media[0].id, { t: 0, track: m.doc.videoTracks[0].id })');
    await model<void>(`m.dispatch([{ type: 'set_shot', shot: m.doc.shots[0].id, name: 'Вступление' }, { type: 'add_shot', id: 'sa', name: 'Куплет 1', start: { s: 4 }, end: { s: 6 }, camera: false }, { type: 'add_shot', id: 'sb', name: 'Припев А', start: { s: 6 }, end: { s: 8 }, camera: false }, { type: 'nest_shot', parent: 'sb', child: 'sa' }], 'подготовка')`);

    /* ── ПКМ на корне: «Создать папку» — в корне; «Создать шот» — в корне ── */
    await rightClickBlank();
    await page.getByRole('menuitem', { name: 'Создать папку' }).click();
    await br().getByRole('textbox', { name: /^Имя папки/ }).fill('Сцены');
    await br().getByRole('textbox', { name: /^Имя папки/ }).press('Enter');
    expect(await model<string>('JSON.stringify(m.doc.browser.folders.map((f) => [f.name, f.parent]))')).toBe('[["Сцены",null]]');
    const f1 = await model<string>('m.doc.browser.folders[0].id');
    await model<void>(`m.moveToFolder(['shot:sa', 'shot:' + m.doc.shots[0].id, 'shot:sb'], '${f1}')`);
    await br().getByRole('button', { name: 'Раскрыть Вступление' }).click();
    await br().getByRole('button', { name: 'Раскрыть Припев А' }).click();
    await page.mouse.move(5, 5);

    /* ── строки: одна высота, соседи одного уровня на одном отступе, «Припев А» сразу под ролик.mp4 ── */
    const base = await layout();
    expect(new Set(base.map((r) => r[4])).size).toBe(1);
    const x = (n: string) => base.find((r) => String(r[0]).includes(n))![1];
    expect(x('Шот Куплет 1')).toBe(x('Шот Вступление'));
    expect(x('Шот Вступление')).toBe(x('Шот Припев А'));
    const y = (re: RegExp) => base.find((r) => re.test(String(r[0])))![2] as number;
    const file = (await nameRow('ролик.mp4').first().boundingBox())!, pr = (await nameRow('Припев А').first().boundingBox())!;
    expect(Math.abs(pr.y - (file.y + file.height))).toBeLessThan(1.5); // без зазора
    expect(y(/Припев А/)).toBeGreaterThan(y(/Вступление/));
    // типы различаются значком: шот, папка, файл, ссылка; «Источник» нет, цепочка только у ссылки на шот
    expect(await br().getByText('Источник', { exact: true }).count()).toBe(0);
    expect(await nameRow('ролик.mp4').first().locator('svg.br-glyph').count()).toBe(1);
    expect(await br().locator('.br-row.link > svg.br-glyph').count()).toBe(1);
    expect(await br().locator('.br-row.file svg.br-glyph, .br-row[data-kind=media] svg.br-glyph').count()).toBeGreaterThan(0);
    // выделена ровно выбранная строка
    await nameRow('Куплет 1').first().click();
    expect(await br().locator('.br-row.sel').count()).toBe(1);
    await nameRow('ролик.mp4').first().click();
    expect(await br().locator('.br-row.sel').count()).toBe(1);

    /* ── одна и та же раскрытая папка: меню закрыто / открыто, обычная ширина ── */
    const checkMenu = async (tag: string) => {
      await page.mouse.move(5, 5);
      const before = await layout(), top0 = await scrollTop();
      await page.screenshot({ path: path.join(shots, `${tag}-1-closed.png`) });
      await row(/^Сцены$/).first().click({ button: 'right' });
      expect(await page.getByRole('menu').isVisible()).toBe(true);
      expect((await page.getByRole('menuitem').allTextContents()).map((t) => t.trim()).slice(0, 4)).toEqual(['Импорт…', 'Импорт аудио…', 'Создать шот', 'Создать папку']);
      expect(await layout()).toEqual(before); // меню не расталкивает строки
      expect(await scrollTop()).toBe(top0);
      await page.screenshot({ path: path.join(shots, `${tag}-2-menu.png`) });
      await page.keyboard.press('Escape');
      await poll(() => page.getByRole('menu').count()).toBe(0);
      expect(await layout()).toEqual(before);
      expect(await scrollTop()).toBe(top0);
    };
    await nameRow('Сцены').first().click(); // открыть/закрыть — оставим раскрытой
    if ((await nameRow('Сцены').first().getAttribute('aria-expanded')) === 'false') await nameRow('Сцены').first().click();
    const wide = (await br().boundingBox())!.width;
    await checkMenu('10-wide');

    /* ── узкая панель ── */
    await sash(-170);
    await page.waitForTimeout(250);
    const narrow = (await br().boundingBox())!.width;
    expect(narrow).toBeLessThan(wide - 100);
    const headN = await br().locator('.br-head > *').evaluateAll((els) => els.filter((e) => (e as unknown as { offsetParent: unknown }).offsetParent && !e.classList.contains('br-pop')).map((el) => { const r = el.getBoundingClientRect(); return { y: r.y + r.height / 2, x: r.right }; }));
    expect(Math.max(...headN.map((h) => h.y)) - Math.min(...headN.map((h) => h.y))).toBeLessThan(3);
    expect(Math.max(...headN.map((h) => h.x))).toBeLessThanOrEqual((await br().boundingBox())!.x + narrow + 1); // ничего не вылезает
    await checkMenu('20-narrow');
    await sash(170);
    await page.waitForTimeout(250);

    /* ── вид и масштаб ── */
    await br().getByRole('button', { name: 'Вид и масштаб' }).click();
    await br().getByRole('button', { name: 'Плитки' }).click();
    await br().getByRole('slider', { name: 'Размер значков' }).fill('96');
    await page.screenshot({ path: path.join(shots, '30-view-tiles.png') });
    expect(await br().locator('.br-tiles .br-row.card').count()).toBe(2);
    await br().getByRole('button', { name: 'Список' }).click();
    await page.keyboard.press('Escape');
    await poll(() => br().locator('.br-pop').count()).toBe(0);

    /* ── ПКМ на папке: создание внутри неё ── */
    const nBefore = await model<number>('m.doc.shots.length');
    await row(/^Сцены$/).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Создать шот' }).click();
    await poll(() => model<number>('m.doc.shots.length')).toBe(nBefore + 1);
    const created = await model<string>('m.doc.shots.at(-1).id');
    expect(await model<boolean>(`m.doc.browser.folders[0].items.includes('shot:${created}')`)).toBe(true);
    await row(/^Сцены$/).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Создать папку' }).click();
    await br().getByRole('textbox', { name: /^Имя папки/ }).fill('Припевы');
    await br().getByRole('textbox', { name: /^Имя папки/ }).press('Enter');
    expect(await model<string>(`JSON.stringify(m.doc.browser.folders.map((f) => [f.name, f.parent === '${f1}']))`)).toBe('[["Сцены",false],["Припевы",true]]');
    const mediaBefore = await model<number>('m.doc.media.length');
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: f })) as never; }, [path.join(src, 'новый.png')]);
    execFileSync(ff, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'smptebars=s=160x90:d=1', '-frames:v', '1', path.join(src, 'новый.png')]);
    await row(/^Припевы$/).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Импорт…', exact: true }).click();
    await poll(() => model<number>('m.doc.media.length')).toBe(mediaBefore + 1);
    await poll(() => model<number>('m.doc.browser.folders[1].items.length')).toBe(1); // файл лёг именно в «Припевы»
    expect(await model<string>('m.doc.browser.folders[1].items[0]')).toBe(`media:${await model<string>('m.doc.media.at(-1).id')}`);

    /* ── цвет папки: только иконка, хранится в проекте ── */
    await row(/^Сцены$/).first().click({ button: 'right' });
    await page.screenshot({ path: path.join(shots, '40-color-menu.png') });
    await page.getByRole('menuitem', { name: 'Цвет #e06c75' }).click();
    expect(await model<string>('m.doc.browser.folders[0].color')).toBe('#e06c75');
    expect(await nameRow('Сцены').first().locator('.br-ficon').evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { color: string } }).getComputedStyle(el).color)).toBe('rgb(224, 108, 117)');
    expect(await nameRow('Сцены').first().locator('.br-name').evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { color: string } }).getComputedStyle(el).color)).not.toBe('rgb(224, 108, 117)'); // текст не перекрашен
    await row(/^Припевы$/).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Цвет #4bc0c8' }).click();
    await page.mouse.move(5, 5);
    await page.screenshot({ path: path.join(shots, '41-colors.png') });
    await row(/^Припевы$/).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Сбросить цвет' }).click();
    expect(await model<boolean>("'color' in m.doc.browser.folders[1]")).toBe(false);

    /* ── поиск находит вложенное и показывает путь ── */
    await br().getByRole('searchbox', { name: 'Поиск в браузере' }).fill('Куплет');
    const hits = await br().locator('[aria-label^="Найдено"]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-kind'), e.getAttribute('data-path')]));
    expect(hits).toContainEqual(['shot', 'Сцены › Припев А']); // ссылка во вложении
    expect(hits).toContainEqual(['shot', 'Сцены']); // сам шот в папке
    await page.screenshot({ path: path.join(shots, '50-search.png') });
    await br().getByRole('searchbox', { name: 'Поиск в браузере' }).fill('ролик');
    expect(await br().locator('[aria-label^="Найдено"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-path')))).toContain('Сцены › Вступление');
    await br().getByRole('searchbox', { name: 'Поиск в браузере' }).fill('');

    /* ── убрать ссылку: оригиналы целы ── */
    const shotsBefore = await model<string>('JSON.stringify(m.doc.shots)'), mediaJson = await model<string>('JSON.stringify(m.doc.media)');
    await br().getByRole('button', { name: 'Убрать из шота Припев А: Куплет 1' }).click();
    expect(await model<number>('m.doc.browser.nests.length')).toBe(0);
    expect(await model<string>('JSON.stringify(m.doc.shots)')).toBe(shotsBefore);
    expect(await model<string>('JSON.stringify(m.doc.media)')).toBe(mediaJson);
    await access(video);
    expect(await nameRow('Куплет 1').count()).toBe(1); // сам шот остался в папке
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect(await model<number>('m.doc.browser.nests.length')).toBe(1);

    /* ── удаление непустой папки: подтверждение, Undo одним шагом ── */
    const folderBefore = await model<string>('JSON.stringify(m.doc.browser)');
    await row(/^Припевы$/).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Удалить' }).click();
    const dlg = page.getByRole('alertdialog');
    expect(await dlg.isVisible()).toBe(true);
    await page.screenshot({ path: path.join(shots, '60-confirm.png') });
    await dlg.getByRole('button', { name: 'Отмена' }).click();
    expect(await model<string>('JSON.stringify(m.doc.browser)')).toBe(folderBefore); // ничего не удалено
    await row(/^Припевы$/).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Удалить' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Удалить папку' }).click();
    expect(await model<number>('m.doc.browser.folders.length')).toBe(1);
    expect(await model<number>('m.doc.media.length')).toBe(mediaBefore + 1); // файл остался в проекте
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect(await model<string>('JSON.stringify(m.doc.browser)')).toBe(folderBefore); // один Undo вернул всё

    /* ── цвет переживает повторное открытие ── */
    await model<void>('m.flush()');
    await app.close();
    ({ app, page } = await launch(dir, userData));
    expect(await model<string>('m.doc.browser.folders[0].color')).toBe('#e06c75');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, '70-reopened.png') });
  } finally {
    await app.close();
    await Promise.all([dir, src, userData].map((d) => rm(d, { recursive: true, force: true })));
  }
}, 300000);
