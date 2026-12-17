/**
 * Действия с шотом в браузере: карандаш «Переименовать», ⋯, «Настройки шота», подписи «Шот / Источник»,
 * «Убрать из шота» (удаляет только связь). Скриншоты — в test-results/browser-actions/.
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

it('переименование шота, настройки, «Источник», «Убрать из шота» не трогает оригинал', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-acts-'));
  const src = await mkdtemp(path.join(os.tmpdir(), 'inner-acts-src-'));
  const userData = await mkdtemp(path.join(os.tmpdir(), 'inner-acts-ud-'));
  const shots = path.join(out, 'browser-actions');
  await mkdir(shots, { recursive: true });
  const video = path.join(src, 'ролик.mp4');
  execFileSync(resolveFfmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=15:d=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-threads', '1', video]);
  await saveProject(dir, createProject({ duration: 30, bpm: 120 }), 0);
  let { app, page } = await launch(dir, userData);
  const model = <T,>(code: string) => page.evaluate<T>(`(() => { const m = window.__innerlight; return ${code}; })()`);
  const br = () => page.locator('section.browser');
  const row = (name: string) => br().locator('[data-kind=shot]', { has: page.locator('.br-name, .br-rename', { hasText: new RegExp(`^${name}$`) }) });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await model<void>(`(async () => { await m.importMedia(${JSON.stringify([video])}, undefined, null, true); })()`);
    await model<void>('m.placeLibraryMedia(m.doc.media[0].id, { t: 0, track: m.doc.videoTracks[0].id })');
    await model<void>(`m.dispatch([{ type: 'add_shot', id: 'sa', name: 'Куплет', start: { s: 4 }, end: { s: 6 }, camera: false }, { type: 'add_shot', id: 'sb', name: 'Припев', start: { s: 6 }, end: { s: 8 }, camera: false }, { type: 'add_folder', id: 'fx', name: 'Сцены', tab: 'shots' }, { type: 'nest_shot', parent: 'sb', child: 'sa' }], 'подготовка')`);
    await model<void>(`m.moveToFolder(['shot:sa'], 'fx')`);
    await br().getByRole('tab', { name: 'Шоты' }).click();

    /* подписи: «Шот» у шота, «Источник» у файла под ним */
    const mp4 = row('ролик.mp4');
    expect(await mp4.getAttribute('aria-label')).toBe('Шот ролик.mp4'); // шот назван шотом, длительность справа
    expect(await mp4.locator('.br-tail').textContent()).toMatch(/^\d\d:\d\d\.\d\d$/);
    await mp4.getByRole('button', { name: 'Раскрыть ролик.mp4' }).click();
    const srcRow = br().getByRole('button', { name: 'Медиа ролик.mp4 шота ролик.mp4' });
    expect(await br().getByText('Источник', { exact: true }).count()).toBe(0); // у файла только имя и значок типа
    expect(await srcRow.locator('svg.br-glyph').count()).toBe(1);
    await br().getByRole('button', { name: 'Раскрыть Припев' }).click();

    /* карандаш: виден при наведении, Esc отменяет, Enter сохраняет; обе ссылки показывают новое имя */
    const folderRow = br().locator('[data-folder] [data-kind=shot]').first();
    await folderRow.hover();
    await page.screenshot({ path: path.join(shots, '01-hover-pencil.png') });
    await folderRow.getByRole('button', { name: 'Переименовать Куплет' }).click();
    const box = br().getByRole('textbox', { name: 'Новое имя шота Куплет' });
    await box.fill('Черновик');
    await page.screenshot({ path: path.join(shots, '02-renaming.png') });
    await box.press('Escape');
    expect(await model<string>(`m.doc.shots.find((s) => s.id === 'sa').name`)).toBe('Куплет');
    await folderRow.hover();
    await folderRow.getByRole('button', { name: 'Переименовать Куплет' }).click();
    await br().getByRole('textbox', { name: 'Новое имя шота Куплет' }).fill('Куплет 1');
    await br().getByRole('textbox', { name: 'Новое имя шота Куплет' }).press('Enter');
    expect(await model<string>(`m.doc.shots.find((s) => s.id === 'sa').name`)).toBe('Куплет 1');
    expect(await br().locator('[data-kind=shot] .br-name', { hasText: /^Куплет 1$/ }).count()).toBe(2); // в папке и внутри «Припева»
    expect(await model<string>('m.doc.media[0].name')).toBe('ролик.mp4'); // имя исходного файла не меняется
    await page.screenshot({ path: path.join(shots, '03-renamed-both-links.png') });

    /* ⋯ и «Настройки шота» */
    await row('Припев').hover();
    await row('Припев').getByRole('button', { name: 'Действия с шотом Припев' }).click();
    expect((await page.getByRole('menuitem').allTextContents()).map((t) => t.trim()).slice(0, 3)).toEqual(['Открыть', 'Настройки шота…', 'Переименовать']);
    await page.screenshot({ path: path.join(shots, '04-menu.png') });
    await page.getByRole('menuitem', { name: 'Настройки шота…' }).click();
    const dlg = page.getByRole('dialog', { name: 'Настройки шота Припев' });
    expect(await dlg.getByLabel('Размер кадра шота').textContent()).toBe('1920×1080'); // общие с проектом, не копия
    await dlg.getByLabel('Название шота').fill('Припев А');
    await dlg.getByLabel('Название шота').press('Enter');
    await dlg.getByLabel('Длительность шота, с').fill('3');
    await dlg.getByLabel('Длительность шота, с').press('Enter');
    expect(await model<string>(`m.doc.shots.find((s) => s.id === 'sb').name`)).toBe('Припев А');
    expect(await model<number>(`m.doc.shots.find((s) => s.id === 'sb').end.s`)).toBe(9);
    await page.screenshot({ path: path.join(shots, '05-shot-settings.png') });
    await dlg.getByRole('button', { name: 'Готово' }).click();

    /* «Убрать из шота»: только связь; шот и оригинал целы */
    const nested = br().locator('.br-row.link');
    expect(await nested.count()).toBe(1);
    const x = nested.getByRole('button', { name: /^Убрать из шота/ });
    expect(await x.getAttribute('title')).toContain('только связь');
    await x.click();
    expect(await model<number>('m.doc.browser.nests.length')).toBe(0);
    expect(await model<boolean>(`m.doc.shots.some((s) => s.id === 'sa')`)).toBe(true);
    expect(await model<number>('m.doc.media.length')).toBe(1);
    await access(video); // файл на диске на месте
    expect(await br().locator('.br-row.link').count()).toBe(0);

    /* после переоткрытия проекта настройки и имена те же */
    await model<void>('m.flush()');
    await app.close();
    ({ app, page } = await launch(dir, userData));
    expect(await model<string[]>(`m.doc.shots.map((s) => s.name)`)).toEqual(['ролик.mp4', 'Куплет 1', 'Припев А']);
    await br().getByRole('tab', { name: 'Шоты' }).click();
    await br().getByRole('button', { name: 'Действия с шотом Припев А' }).click({ force: true });
    await page.getByRole('menuitem', { name: 'Настройки шота…' }).click();
    const dlg2 = page.getByRole('dialog', { name: 'Настройки шота Припев А' });
    expect(await dlg2.getByLabel('Название шота').inputValue()).toBe('Припев А');
    expect(await dlg2.getByLabel('Длительность шота, с').inputValue()).toBe('3');
    await access(video);
  } finally {
    await app.close();
    await Promise.all([dir, src, userData].map((d) => rm(d, { recursive: true, force: true })));
  }
}, 240000);
