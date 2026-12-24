/**
 * Сквозной тест приложения: запуск Electron, открытие проекта, импорт трека, анализ по кнопке,
 * шот, слои, рендер кадра, undo, сохранение на диск. Запуск: npm run test:e2e (на Linux — под xvfb-run).
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { createProject } from '../../src/core/defaults.js';
import { launch, openTab, out, runAction, webglOk } from './launch.js';
import { loadProject, saveProject } from '../../src/node/project-file.js';
import { synthTrack } from '../synth.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string, wav: string;

/** Выполнить код с моделью окна (window.__innerlight). */
const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight e2e '));
  await fs.mkdir(path.join(dir, 'media'));
  await saveProject(dir, createProject(), 0);
  const { samples, sampleRate } = synthTrack({ bpm: 120, duration: 12, downbeat: 0.25, music: true });
  wav = path.join(os.tmpdir(), `innerlight-e2e-${process.pid}.wav`);
  await fs.writeFile(wav, encodeWav([samples], sampleRate));
  await fs.mkdir(out, { recursive: true });
  // INNERLIGHT_EXE — проверить собранное приложение (release/…), иначе — dist/app через electron из node_modules
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(wav, { force: true }).catch(() => {});
});

describe('приложение', () => {
  it('открывает проект из INNERLIGHT_OPEN', async () => {
    expect(await page.title()).toBe('InnerLight');
    expect(await page.locator('header .tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент']);
  });

  it('импорт трека: копия в media, длина клипа по треку, анализ сам не запускается', async () => {
    // новый проект по умолчанию берёт файлы ссылкой (этап 17); здесь проверяем режим «копия»
    expect(await withModel<string>('return m.doc.settings.media;')).toBe('link');
    expect(await withModel<boolean>(`return m.dispatch([{ type: 'set_settings', media: 'copy' }], 'копировать файлы');`)).toBe(true);
    await withModel(`await m.importAudio(${JSON.stringify([wav])});`);
    await until(`m.doc.audio.length === 1 && m.audio.has(m.doc.audio[0].file)`);
    const st = await withModel<{ file: string; role: string; analysis: unknown; dur: number }>(`const a = m.doc.audio[0]; return { file: a.file, role: a.role, analysis: a.analysis, dur: m.doc.comp.duration };`);
    expect(st.file).toMatch(/^media\//);
    expect(st.role).toBe('music');
    expect(st.analysis).toBeNull();
    expect(st.dur).toBeCloseTo(12, 1);
    await fs.access(path.join(dir, st.file));
  });

  it('анализ по кнопке даёт темп и удары под дорожкой', async () => {
    await page.locator('.clip.audioclip').first().click({ position: { x: 40, y: 28 } });
    await page.getByRole('button', { name: 'Анализ аудио…' }).first().click();
    await until(`m.doc.audio[0].analysis`, 60000);
    const a = await withModel<{ bpm: number; kick: number }>(`const x = m.doc.audio[0].analysis; return { bpm: x.bpm, kick: x.onsets.kick.length };`);
    expect(Math.abs(a.bpm - 120)).toBeLessThan(0.5);
    expect(a.kick).toBeGreaterThan(10);
    const names = await page.locator('.timeline .names div').allTextContents();
    const ti = names.findIndex((n) => n.startsWith('A1')); // заголовок аудиодорожки, под ним полосы ударов
    expect(names.slice(ti + 1, ti + 5)).toEqual(['Бочка', 'Бас', 'Снейр', 'Хэты']);
    // ручная правка: клик по пустому месту дорожки снейра добавляет удар, Alt+клик по нему — удаляет
    const lane = page.getByLabel('Удары: Снейр');
    const before = await withModel<number>(`return m.doc.audio[0].analysis.onsets.snare.length;`);
    const zoom = await withModel<number>(`return m.zoom;`);
    const free = await withModel<number>(`const on = m.doc.audio[0].analysis.onsets.snare; for (let t = 0.3; t < 11; t += 0.05) if (on.every((o) => Math.abs(o - t) > 0.2)) return t; return -1;`);
    expect(free).toBeGreaterThan(0);
    await withModel(`document.querySelector('.timeline .scroller').scrollLeft = 0;`);
    await lane.click({ position: { x: free * zoom, y: 8 } });
    expect(await withModel<number>(`return m.doc.audio[0].analysis.onsets.snare.length;`)).toBe(before + 1);
    expect(await withModel<string[]>(`return m.doc.audio[0].analysis.edited;`)).toEqual(['snare']);
    await lane.click({ position: { x: free * zoom, y: 8 }, modifiers: ['Alt'] });
    expect(await withModel<number>(`return m.doc.audio[0].analysis.onsets.snare.length;`)).toBe(before);
    // чувствительность хэтов: правее — больше ударов, анализ перезапускается сам
    await page.locator('.clip.audioclip').first().click({ position: { x: 40, y: 28 } });
    const hats = await withModel<number>(`return m.doc.audio[0].analysis.onsets.hat.length;`);
    const slider = page.getByLabel('Чувствительность: Хэты');
    await slider.focus();
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowLeft');
    await until(`m.doc.audio[0].analysis.sensitivity?.hat !== undefined && m.analysis[m.doc.audio[0].id].status === 'done'`, 60000);
    expect(await withModel<number>(`return m.doc.audio[0].analysis.sensitivity.hat;`)).toBeLessThan(0.5);
    expect(await withModel<number>(`return m.doc.audio[0].analysis.onsets.hat.length;`)).toBeLessThanOrEqual(hats);
    await page.getByRole('button', { name: 'Взять сетку из анализа' }).click();
    expect(await withModel<number>(`return m.doc.grid.bpm;`)).toBeCloseTo(a.bpm, 3);
    // метки по бочке, потом по тактам каждый 2-й; «убрать авто-метки» — разом
    await page.getByRole('combobox', { name: 'Метки по' }).selectOption('kick');
    await page.getByRole('button', { name: /^Поставить \d+$/ }).click();
    expect(await withModel<number>(`return m.doc.markers.filter((x) => x.kind === 'auto').length;`)).toBe(a.kick);
    await page.getByRole('combobox', { name: 'Метки по' }).selectOption('bar');
    await page.getByRole('combobox', { name: 'Каждый' }).selectOption('2');
    await page.getByRole('button', { name: /^Поставить \d+$/ }).click();
    expect(await withModel<string[]>(`return m.doc.markers.filter((x) => x.name.startsWith('Такт')).map((x) => x.name).slice(0, 2);`)).toEqual(['Такт 1', 'Такт 3']);
    expect(await page.locator('.timeline .marker.auto').count()).toBeGreaterThan(a.kick);
    await page.getByRole('button', { name: /^Убрать авто-метки/ }).click();
    expect(await withModel<number>(`return m.doc.markers.length;`)).toBe(0);
    // темп вдвое — и сетка следом, одной записью истории
    await page.getByRole('button', { name: 'Темп вдвое быстрее' }).click();
    expect(await withModel<number[]>(`return [m.doc.audio[0].analysis.bpm, m.doc.grid.bpm];`)).toEqual([a.bpm * 2, a.bpm * 2]);
    await withModel(`m.undo();`);
    expect(await withModel<number>(`return m.doc.grid.bpm;`)).toBeCloseTo(a.bpm, 3);
  });

  it('шот, текст, свет, пульс — и кадр рисуется', async () => {
    await withModel(`m.seek(0.3); m.select(null);`);
    await runAction(page, 'Добавить шот (1 такт)');
    await until(`m.doc.shots.length === 1`);
    await withModel(`m.seek(0.6);`);
    await openTab(page, 'Библиотека');
    await page.locator('.tile', { hasText: '3D-текст' }).click();
    await page.locator('.tile', { hasText: 'Пульс на долю' }).click();
    await page.locator('.tile', { hasText: 'Неон-контровой' }).click();
    const layers = await withModel<string[]>(`return m.doc.shots[0].layers.map((l) => l.type);`);
    expect(layers).toEqual(['camera', 'text3d', 'light']);
    expect(await withModel<number>(`return m.doc.shots[0].layers[1].params.scale.behaviors.length;`)).toBe(1);
    await page.waitForTimeout(400);
    const png = await page.locator('[data-testid=viewport]').screenshot({ path: path.join(out, 'viewport.png') });
    expect(png.length).toBeGreaterThan(3000); // не пустой чёрный кадр
    await page.screenshot({ path: path.join(out, 'montage.png') });
  });

  it('инспектор: правка параметра и undo', async () => {
    await withModel(`const s = m.doc.shots[0]; m.select({ kind: 'layer', shot: s.id, id: s.layers[1].id });`);
    const size = page.getByRole('spinbutton', { name: 'Кегль' });
    await size.fill('2');
    await size.press('Enter');
    expect(await withModel<number>(`return m.doc.shots[0].layers[1].params.size.value;`)).toBe(2);
    await withModel(`m.undo();`);
    expect(await withModel<number>(`return m.doc.shots[0].layers[1].params.size.value;`)).toBe(0.4);
  });

  it('таймлайн: шот тянется целиком и меняется местами с соседом, щипок масштабирует, кадр вперёд — ровно кадр', async () => {
    await withModel(`m.seek(6); m.select(null);`);
    await runAction(page, 'Добавить шот (1 такт)');
    await until(`m.doc.shots.length === 2`);
    const spans = await withModel<{ id: string; a: number; b: number }[]>(`const T = (r) => ('s' in r ? r.s : 'beat' in r ? m.doc.grid.downbeat + r.beat * 60 / m.doc.grid.bpm : NaN); return [...m.doc.shots].map((s) => ({ id: s.id, a: T(s.start), b: T(s.end) })).sort((x, y) => x.a - y.a);`);
    const [first, second] = spans as [{ id: string; a: number; b: number }, { id: string; a: number; b: number }];
    await withModel(`document.querySelector('.timeline .scroller').scrollLeft = 0;`);
    const clip = page.locator('.timeline .clip:not(.track):not(.audioclip):not(.word)').filter({ hasText: await withModel<string>(`return m.doc.shots.find((s) => s.id === '${first.id}').name;`) }).first();
    const box = (await clip.boundingBox())!;
    const zoom = await withModel<number>(`return m.zoom;`);
    // середина первого шота — за середину второго
    const dx = ((second.a + second.b) / 2 - (first.a + first.b) / 2 + 0.3) * zoom;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx / 2, box.y + box.height / 2, { steps: 4 });
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    const after = await withModel<string[]>(`const T = (r) => ('s' in r ? r.s : 'beat' in r ? m.doc.grid.downbeat + r.beat * 60 / m.doc.grid.bpm : NaN); return [...m.doc.shots].sort((x, y) => T(x.start) - T(y.start)).map((s) => s.id);`);
    expect(after).toEqual([second.id, first.id]);
    await withModel(`m.undo();`);
    // щипок трекпада = wheel с ctrlKey
    const z0 = await withModel<number>(`return m.zoom;`);
    const sc = (await page.locator('.timeline .scroller').boundingBox())!;
    await page.mouse.move(sc.x + 200, sc.y + 60);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await until(`m.zoom > ${z0} * 1.5`);
    await withModel(`m.seek(1.0);`);
    await page.getByRole('button', { name: 'Кадр вперёд' }).click();
    const fps = await withModel<number>(`return m.doc.comp.fps;`);
    expect(await withModel<number>(`return m.time;`)).toBeCloseTo(1 + 1 / fps, 4);
  });

  it('пререндер шота: все кадры в памяти, полоска на таймлайне, любая правка сбрасывает', async () => {
    if (!gl) return;
    await withModel(`m.setPreviewQuality('half'); m.select({ kind: 'shot', id: m.doc.shots[0].id });`);
    await page.getByRole('button', { name: 'Пререндер', exact: true }).click();
    await until(`!m.prerender && m.cache.size > 0`, 120000);
    const st = await withModel<{ size: number; want: number }>(`const T = (r) => ('s' in r ? r.s : m.doc.grid.downbeat + r.beat * 60 / m.doc.grid.bpm); const s = m.doc.shots[0]; const fps = m.doc.comp.fps; return { size: m.cache.size, want: Math.ceil(T(s.end) * fps - 1e-6) - Math.floor(T(s.start) * fps + 1e-6) };`);
    expect(st.size).toBe(st.want);
    await withModel(`m.dispatch([{ type: 'set_shot', shot: m.doc.shots[0].id, name: 'переименован' }]);`);
    await until(`m.cache.size === 0`);
    await withModel(`m.undo(); m.setPreviewQuality('auto');`);
  });

  it('библиотека: категории и поиск', async () => {
    const names = () => page.locator('.tiles .tile .small').allTextContents();
    await openTab(page, 'Библиотека');
    await page.getByRole('button', { name: 'Переходы', exact: true }).click();
    expect((await names()).every((n) => n.startsWith('Переход'))).toBe(true);
    await page.getByRole('searchbox', { name: 'Поиск в библиотеке' }).fill('бочк');
    expect(await names()).toEqual(['Реакция на бочку', 'Искры на бочку', 'Волна от бочки']);
    await page.getByRole('searchbox', { name: 'Поиск в библиотеке' }).fill('kick');
    expect(await names()).toContain('Реакция на бочку');
    await page.getByRole('button', { name: 'Все', exact: true }).click();
    expect((await names()).length).toBeGreaterThan(14);
  });

  it('раскладка: границы панелей тянутся, раскладка пишется в настройки пользователя и сбрасывается', async () => {
    // левая группа вкладок («Браузер», «Библиотека», «Слои»): её ширина, какая бы вкладка ни была открыта
    const width = () => withModel<number>(`const tab = [...document.querySelectorAll('.dv-tab')].find((el) => el.textContent.trim() === 'Библиотека'); return Math.round(tab.closest('.dv-groupview').getBoundingClientRect().width);`);
    const w0 = await width();
    expect(w0).toBeCloseTo(250, -1);
    // граница между библиотекой и вьюпортом: вертикальная полоса dockview (первая — горизонтальная, над таймлайном)
    const sp = page.locator('.dv-sash').nth(1);
    const b = (await sp.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + 100);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 60, b.y + 100, { steps: 20 });
    await page.mouse.up();
    expect(await width()).toBeGreaterThan(w0 + 10);
    // запись — в файл настроек пользователя (не в проект), с задержкой на «закончил тянуть»
    const ud = await app.evaluate(({ app }) => app.getPath('userData'));
    await withModel(`await new Promise((r) => setTimeout(r, 600));`);
    const saved = JSON.parse(await fs.readFile(path.join(ud, 'ui.json'), 'utf8')) as { workspaces: { items: { name: string; layout: unknown }[] } };
    expect(saved.workspaces.items.find((w) => w.name === 'Монтаж')!.layout).not.toBeNull();
    const vw = await withModel<number>(`return document.querySelector('[data-testid=viewport]').getBoundingClientRect().width;`);
    expect(vw).toBeGreaterThan(150); // окно на CI уже, чем у разработчика
    await page.screenshot({ path: path.join(out, 'layout-center.png') });
    await withModel(`m.resetLayout(); await new Promise((r) => setTimeout(r, 300));`);
    expect(await width()).toBeCloseTo(250, -1);
  });

  it('пробел запускает воспроизведение, Tab переключает режим', async () => {
    await page.locator('.viewport').click();
    await page.keyboard.press('Space');
    await page.waitForTimeout(500);
    expect(await withModel<boolean>(`return m.playing;`)).toBe(true);
    await page.keyboard.press('Space');
    expect(await withModel<boolean>(`return m.playing;`)).toBe(false);
    await page.keyboard.press('Tab');
    expect(await withModel<string>(`return m.mode;`)).toBe('scene');
    await page.screenshot({ path: path.join(out, 'scene.png') });
  });

  it('текст песни: вставить, разложить по долям, слой берёт строку, слово правится на таймлайне, тап', async () => {
    if (await withModel<string>(`return m.mode;`) !== 'montage') await withModel(`m.setMode('montage');`);
    await withModel(`m.seek(0.25); m.select(null);`);
    await runAction(page, 'Текст песни…');
    // заглушки, а не настоящий текст
    await page.getByRole('textbox', { name: 'Текст песни' }).fill('раз два *три*\nчетыре пять');
    await page.getByRole('combobox', { name: 'Шаг слова' }).selectOption('1');
    await page.getByRole('button', { name: 'Разложить' }).click();
    const ws = await withModel<{ text: string; line: number; t: { beat: number } }[]>(`return m.doc.words.map((w) => ({ text: w.text, line: w.line, t: w.t }));`);
    expect(ws.map((w) => w.text)).toEqual(['раз', 'два', '*три*', 'четыре', 'пять']);
    expect(ws.map((w) => w.line)).toEqual([0, 0, 0, 1, 1]);
    expect(ws[3]!.t.beat - ws[2]!.t.beat).toBeCloseTo(2, 6); // доля + пауза между строками
    // слой «строка песни» в шоте под плейхедом
    await withModel(`m.seek(1.3);`);
    await openTab(page, 'Библиотека');
    await page.locator('.tile', { hasText: 'Строка песни' }).click();
    const src = await withModel<string>(`const s = m.selection; return m.doc.shots.find((x) => x.id === s.shot).layers.find((l) => l.id === s.id).source;`);
    expect(src).toBe('lyric:build');
    await withModel(`m.seek(1.9);`);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, 'lyrics.png') });
    // двойной клик по слову — правка; Alt+клик — удалить; undo возвращает
    const word = page.locator('.timeline .clip.word', { hasText: 'пять' });
    await word.dblclick();
    const edit = page.getByRole('textbox', { name: 'Слово' });
    await edit.fill('ПЯТЬ');
    await edit.press('Enter');
    expect(await withModel<string>(`return m.doc.words[4].text;`)).toBe('ПЯТЬ');
    await page.locator('.timeline .clip.word', { hasText: 'ПЯТЬ' }).click({ modifiers: ['Alt'] });
    expect(await withModel<number>(`return m.doc.words.length;`)).toBe(4);
    await withModel(`m.undo();`);
    // тап: трек играет, клавиши ставят начала слов
    await withModel(`m.seek(2);`);
    await runAction(page, 'Текст песни…');
    await page.getByRole('button', { name: 'Начать тап с плейхеда' }).click();
    for (let i = 0; i < 5; i++) { await page.waitForTimeout(250); await page.keyboard.press('KeyJ'); }
    await until(`!m.lyricsOpen`);
    const taps = await withModel<number[]>(`return m.doc.words.map((w) => w.t.s);`);
    expect(taps).toHaveLength(5);
    expect(taps[0]).toBeGreaterThan(2);
    for (let i = 1; i < 5; i++) expect(taps[i]!).toBeGreaterThan(taps[i - 1]!);
    expect(await withModel<boolean>(`return m.playing;`)).toBe(false);
  });

  it('всё сохранено на диск и открывается заново', async () => {
    await withModel(`await m.flush();`);
    const { doc } = await loadProject(dir);
    expect(doc.audio).toHaveLength(1);
    expect(doc.shots.find((s) => s.layers.some((l) => l.type === 'light'))?.layers.map((l) => l.type)).toEqual(['camera', 'text3d', 'light', 'text3d']);
    expect(doc.words).toHaveLength(5);
    expect(doc.grid.source).toBe(doc.audio[0]?.id);
  });
});
