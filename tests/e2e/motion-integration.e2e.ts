import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

/** Реальное видео (H.264, testsrc2 с таймкодом: каждый кадр отличается), импорт тем же путём, что у пользователя. */
function makeVideo(dir: string, w = 640, h = 360, fps = 20, dur = 2): string {
  const file = path.join(dir, 'testsrc.mp4');
  let bin = process.env.INNERLIGHT_FFMPEG ?? 'ffmpeg';
  try { const p = createRequire(import.meta.url)('ffmpeg-static') as string | null; if (!process.env.INNERLIGHT_FFMPEG && p && existsSync(p)) bin = p; } catch { /* нет ffmpeg-static — берём ffmpeg из PATH, как само приложение */ }
  execFileSync(bin, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${w}x${h}:r=${fps}:d=${dur}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', String(dur), file]);
  return file;
}

/** Среднее абсолютное отличие RGB двух PNG (base64 или data URL) в браузере; сравнение по пикселям, без округления. */
const meanDiff = (page: Page, a: string, b: string) => page.evaluate(async ({ a, b }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = s.startsWith('data:') ? s : `data:image/png;base64,${s}`; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  const c = document.createElement('canvas'); c.width = x.width; c.height = x.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(x, 0, 0); const p = g.getImageData(0, 0, c.width, c.height).data; g.clearRect(0, 0, c.width, c.height); g.drawImage(y, 0, 0, c.width, c.height); const q = g.getImageData(0, 0, c.width, c.height).data;
  let sum = 0, max = 0; for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) { const d = Math.abs(p[i + k]! - q[i + k]!); sum += d; max = Math.max(max, d); }
  return { mean: sum / (c.width * c.height * 3), max };
}, { a, b });

const importVideo = async (app: Awaited<ReturnType<typeof launch>>['app'], page: Page, file: string) => {
  await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as never; }, file);
  const browser = page.locator('section.browser'); await browser.waitFor(); await page.waitForTimeout(500);
  const b = (await browser.locator('.br-body').boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height - 6, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Импорт…', exact: true }).click();
  await expect.poll(() => page.evaluate('window.__innerlight.doc.media.length'), { timeout: 20000 }).toBe(1);
  return await page.evaluate('window.__innerlight.doc.media[0].id') as string;
};

const viewport = (page: Page) => page.locator('[data-testid=viewport]').evaluate((c: HTMLCanvasElement) => c.toDataURL('image/png'));
const seek = async (page: Page, t: number) => { await page.evaluate(`window.__innerlight.seek(${t}); window.__innerlight.renderNow()`); await page.waitForTimeout(350); await page.evaluate('window.__innerlight.renderNow()'); await page.waitForTimeout(150); };

it('Motion FX на реальном видео: запуск пресета, кадры, Undo, повторное открытие, экспорт', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-motion-project-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-motion-source-'));
  const exportDir = await mkdtemp(path.join(os.tmpdir(), 'inner-motion-export-'));
  const video = makeVideo(mediaDir);
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_marker', marker: { id: 'k1', time: { s: 1 }, name: 'kick' } },
  ] }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  let { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const seqDir = path.join(out, 'motion-sequence'); await mkdir(seqDir, { recursive: true });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const mediaId = await importVideo(app, page, video);
    expect(await page.evaluate(`window.__innerlight.dispatch([{type:'add_layer',shot:'s',layer:{id:'l',name:'Видео',type:'media',source:'media:' + ${JSON.stringify(mediaId)},params:{fit:'fill'}}}])`)).toBe(true);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.setPreviewQuality('full')})(window.__innerlight)`);
    const times = [0.5, 0.95, 1.0, 1.05, 1.1, 1.2, 1.4, 1.9];
    const frameAt = (t: number) => page.evaluate(`window.__frame(${t}, 640)`) as Promise<string>;
    // «до»: кадры экспортного рендера без эффектов (видео подгружается асинхронно — ждём реального кадра)
    await expect.poll(async () => { const f = await frameAt(1.05); const a = await meanDiff(page, f, await frameAt(0.5)); return a.mean; }, { timeout: 30000 }).toBeGreaterThan(5);
    const before: Record<number, string> = {};
    for (const t of times) before[t] = await frameAt(t);
    await seek(page, 1.0); await page.screenshot({ path: path.join(out, 'motion-editor-before.png') });

    // запуск пресета тем же путём, что у человека: браузер эффектов → плитка Zoom Punch → чип «Bass Impact ▶» (на плейхеде = 1.0 с)
    const seqBefore = await page.evaluate('window.__innerlight.store.seq') as number;
    await page.getByRole('button', { name: 'Добавить эффект: Видео' }).click();
    await page.getByRole('button', { name: 'Превью и пресеты…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Эффекты' });
    await dialog.getByRole('searchbox').fill('Zoom Punch');
    await page.screenshot({ path: path.join(out, 'motion-effect-browser.png') });
    await dialog.locator('[data-fx=zoomPunch]').getByRole('button', { name: /^Bass Impact/ }).click();
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.map(x=>x.type)`)).toEqual(['zoomPunch', 'shake']);
    expect(await page.evaluate('window.__innerlight.store.seq') as number).toBe(seqBefore + 1);       // одна запись истории
    const key = await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack[0].params.time.keys.map(k=>[k.time.s ?? null, k.v])`) as [number, number][];
    expect(key.some(([s, v]) => s === 1 && v === 0)).toBe(true);                                       // ключ «возраст = 0» ровно на плейхеде
    await page.evaluate('window.__innerlight.renderNow()'); await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, 'motion-editor-after.png') });

    // кадры «после» экспортным рендером и вьюпортом редактора
    const after: Record<number, string> = {};
    for (const t of times) { after[t] = await frameAt(t); await writeFile(path.join(seqDir, `before_${t}.png`), Buffer.from(before[t]!, 'base64')); await writeFile(path.join(seqDir, `after_${t}.png`), Buffer.from(after[t]!, 'base64')); }
    const d = async (t: number) => (await meanDiff(page, before[t]!, after[t]!)).mean;
    expect(await d(0.5)).toBeLessThan(0.01);               // до удара — кадр бит-в-бит входной (тождественный план пропущен)
    expect(await d(0.95)).toBeLessThan(0.01);
    expect(await d(1.05)).toBeGreaterThan(3);              // в удар кадр заметно меняется
    expect(await d(1.1)).toBeGreaterThan(2);
    // затухание монотонно (постоянная спада Bass Impact ≈ 0.5 с): к 1.9 с остаётся доля пика
    const dv = await Promise.all([1.05, 1.2, 1.4, 1.9].map(d));
    expect(dv[0]! > dv[1]! && dv[1]! > dv[2]! && dv[2]! > dv[3]!, `монотонный спад: ${dv.join(' > ')}`).toBe(true);
    expect(dv[3]!).toBeLessThan(0.45 * dv[0]!);
    const diffs = Object.fromEntries(await Promise.all(times.map(async (t) => [t, +(await d(t)).toFixed(3)])));
    console.log('Motion FX mean abs diff after vs before (0..255):', JSON.stringify(diffs));

    // превью редактора = экспортный кадр (тот же FrameRenderer)
    await seek(page, 1.05);
    const vp = await viewport(page);
    const cmp = await meanDiff(page, vp, after[1.05]!);
    console.log('viewport vs export frame @1.05:', JSON.stringify(cmp));
    expect(cmp.mean).toBeLessThan(6);

    // Undo / Redo: одна запись
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.evaluate('window.__innerlight.undo()');
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.length`)).toBe(0);
    expect(await meanDiff(page, await frameAt(1.05), before[1.05]!).then((x) => x.mean)).toBeLessThan(0.01);
    await page.evaluate('window.__innerlight.redo()');
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.length`)).toBe(2);

    // сохранение → повторное открытие → тот же кадр
    await page.evaluate('window.__innerlight.flush()');
    await app.close();
    ({ app, page } = await launch(dir));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.map(x=>x.type)`)).toEqual(['zoomPunch', 'shake']);
    await expect.poll(async () => (await meanDiff(page, await (page.evaluate('window.__frame(1.05, 640)') as Promise<string>), after[1.05]!)).mean, { timeout: 30000 }).toBeLessThan(0.01);

    // экспорт PNG: кадр 1.05 с (индекс 22 при 20 fps) совпадает с кадром после, остальные — без ошибок
    await page.evaluate(`(m=>{m.setMode('montage');m.seek(1.05);m.renderNow()})(window.__innerlight)`);
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption('png');
    await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
    await page.evaluate((p) => (window as unknown as { __exportStart: (o: string) => Promise<void> }).__exportStart(p), exportDir);
    expect(await page.locator('.palette.export .err').allTextContents()).toEqual([]);
    const exported = (await readFile(path.join(exportDir, 'frame_00022.png'))).toString('base64');
    const ex = await meanDiff(page, exported, after[1.05]!);
    console.log('export PNG frame 22 vs __frame(1.05):', JSON.stringify(ex));
    expect(ex.mean).toBeLessThan(1);
    await writeFile(path.join(out, 'motion-measurements.json'), JSON.stringify({ diffs, viewportVsExport: cmp, exportVsFrame: ex }, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); await rm(mediaDir, { recursive: true, force: true }); await rm(exportDir, { recursive: true, force: true }); }
}, 300000);

/** Нижняя яркость и подсчёт тёмных пикселей кадра (PNG) — для проверки «нет тёмных ореолов». */
const stats = (page: Page, png: string) => page.evaluate(async (src) => {
  const i = await new Promise<HTMLImageElement>((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = `data:image/png;base64,${src}`; });
  const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data; let dark = 0, bright = 0, minX = c.width, maxX = -1, minY = c.height, maxY = -1;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const o = (y * c.width + x) * 4, l = 0.2126 * d[o]! + 0.7152 * d[o + 1]! + 0.0722 * d[o + 2]!;
    if (l < 45) dark++;
    if (d[o]! > 200 && d[o + 1]! > 200 && d[o + 2]! > 200) { bright++; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  return { dark, bright, box: [minX, minY, maxX, maxY], w: c.width, h: c.height };
}, png);

it('Motion FX вместе с Keying и Glow, метки, превью в разных качествах, пререндер', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-motion-combo-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-motion-combo-src-'));
  const video = path.join(mediaDir, 'light-on-black.mp4');
  let bin = process.env.INNERLIGHT_FFMPEG ?? 'ffmpeg';
  try { const p = createRequire(import.meta.url)('ffmpeg-static') as string | null; if (!process.env.INNERLIGHT_FFMPEG && p && existsSync(p)) bin = p; } catch { /* ffmpeg из PATH */ }
  // мягкие края (boxblur): премультипликация и ореолы на полупрозрачной кромке видны сразу
  execFileSync(bin, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=20:d=2,drawbox=x=220:y=80:w=200:h=200:color=white:t=fill,boxblur=3:1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '2', video]);
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'bg', name: 'Синий фон', type: 'environment', params: { background: true, color: '#1b42e8' } } },
    { type: 'add_marker', marker: { id: 'k1', time: { s: 0.8 }, name: 'kick' } },
  ] }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const mediaId = await importVideo(app, page, video);
    expect(await page.evaluate(`window.__innerlight.dispatch([{type:'add_layer',shot:'s',layer:{id:'l',name:'Свет на чёрном',type:'media',source:'media:' + ${JSON.stringify(mediaId)},params:{fit:'fill'}}}])`)).toBe(true);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.setPreviewQuality('full')})(window.__innerlight)`);
    const frameAt = (t: number) => page.evaluate(`window.__frame(${t}, 640)`) as Promise<string>;
    // Keying + Glow — штатные встроенные пресеты общего реестра
    expect(await page.evaluate(`window.__innerlight.addBuiltInFxPreset('shots/s/layers/l','keying-remove-black')`)).toBe(true);
    expect(await page.evaluate(`window.__innerlight.addBuiltInFxPreset('shots/s/layers/l','deepGlow-white-hot')`)).toBe(true);
    await expect.poll(async () => (await stats(page, await frameAt(1.2))).bright, { timeout: 30000 }).toBeGreaterThan(5000);
    const still = await frameAt(1.2), stillStats = await stats(page, still);
    await writeFile(path.join(out, 'motion-combo-before.png'), Buffer.from(still, 'base64'));

    // запуск на выбранной метке (UI): Shake «Snare Hit ▶» после Keying и Glow
    await page.getByRole('button', { name: 'Добавить эффект: Свет на чёрном' }).click();
    await page.getByRole('button', { name: 'Превью и пресеты…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Эффекты' });
    await page.evaluate(`window.__innerlight.pick({kind:'marker',id:'k1'},'toggle')`);
    await dialog.getByRole('radio', { name: /на выбранных метках \(1\)/ }).check();
    await dialog.getByRole('searchbox').fill('Shake');
    await dialog.locator('[data-fx=shake]').getByRole('button', { name: /^Snare Hit/ }).click();
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.map(x=>x.type)`)).toEqual(['lumaKey', 'deepGlow', 'shake', 'zoomPunch']);
    const keyTime = await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack[2].params.time.keys.map(k=>k.time)`) as { marker?: string; offset?: number }[];
    expect(keyTime.some((k) => k.marker === 'k1' && k.offset === 0)).toBe(true);        // ключ привязан к метке, а не к секундам
    await page.screenshot({ path: path.join(out, 'motion-combo-editor.png') });

    const hitFrames: Record<string, string> = {};
    for (const t of [0.7, 0.85, 0.9, 1.0, 1.5]) hitFrames[t] = await frameAt(t);
    for (const [t, f] of Object.entries(hitFrames)) await writeFile(path.join(out, `motion-combo-${t}.png`), Buffer.from(f, 'base64'));
    expect((await meanDiff(page, hitFrames[0.7]!, still)).mean).toBeLessThan(0.01);     // до метки: Motion не трогает кадр Keying+Glow
    const moved = await meanDiff(page, hitFrames[0.85]!, still);
    expect(moved.mean).toBeGreaterThan(0.5);                                             // на ударе кадр сдвинут
    // нет тёмных ореолов: чёрное из-под Luma Key не «возвращается» при передвижении и размытии кромки
    const hs = await stats(page, hitFrames[0.85]!);
    console.log('combo stats still/hit:', JSON.stringify({ still: stillStats, hit: hs, moved }));
    expect(hs.dark).toBeLessThanOrEqual(stillStats.dark + 150);
    // ядро светового пятна сдвинулось, а не только перекрасилось
    expect(Math.abs(hs.box[0]! - stillStats.box[0]!) + Math.abs(hs.box[1]! - stillStats.box[1]!)).toBeGreaterThan(0);

    // Превью в других качествах и пререндер сравниваются с тем же кадром БЕЗ Motion (две пары): всё, что сверх базового различия
    // (масштаб холста, видеодекодер, Glow), относится к Motion FX.
    const setMotion = async (on: boolean) => { for (const idx of [2, 3]) await page.evaluate(`(m=>{const l=m.doc.shots[0].layers.find(l=>l.id==='l');m.dispatch([{type:'set_stack',target:'shots/s/layers/l',item:l.stack[${idx}].id,enabled:${on}}])})(window.__innerlight)`); };
    const pair = async (): Promise<{ quarter: number; cache: number }> => {
      await page.evaluate(`window.__innerlight.setPreviewQuality('full')`); await seek(page, 0.85);
      const full = await viewport(page);
      await page.evaluate(`window.__innerlight.setPreviewQuality('quarter')`); await seek(page, 0.85);
      const quarter = (await meanDiff(page, await viewport(page), full)).mean;
      await page.evaluate(`window.__innerlight.setPreviewQuality('full')`); await seek(page, 0.85);
      const live = await viewport(page);
      await page.evaluate('window.__innerlight.startPrerender()');
      await expect.poll(() => page.evaluate('window.__innerlight.prerender === null'), { timeout: 60000 }).toBe(true);
      await seek(page, 0.85);
      // кадр, показанный из кэша пререндера, лежит на отдельном холсте `.cached`; он должен быть виден (иначе сравнивается живой холст)
      const shown = await page.locator('canvas.cached').evaluate((c: HTMLCanvasElement) => c.style.visibility === 'visible' ? c.toDataURL('image/png') : null);
      expect(shown, 'кадр показан из кэша пререндера').not.toBeNull();
      return { quarter, cache: (await meanDiff(page, shown!, live)).mean };
    };
    await setMotion(false); const base = await pair();
    await setMotion(true); const withFx = await pair();
    console.log('preview quality / prerender (mean abs diff, 0..255) — без Motion:', JSON.stringify(base), ' с Motion:', JSON.stringify(withFx));
    expect(withFx.quarter).toBeLessThan(base.quarter + 3);       // 1/4 разрешения: Shake/Zoom нормируются по высоте цели
    expect(withFx.cache).toBeLessThan(base.cache + 1);           // кадр из пререндера = живой кадр
    // снимок редактора: слой с цепочкой Keying → Glow → Shake → Zoom Punch на ударе, инспектор прокручен к эффекту движения
    await page.evaluate(`(m=>{m.setPreviewQuality('full');m.select({kind:'layer',shot:'s',id:'l'});m.seek(0.85);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(500);
    await page.getByText('Shake', { exact: true }).first().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, 'motion-combo-editor-fx.png') });
    await writeFile(path.join(out, 'motion-combo-measurements.json'), JSON.stringify({ stillStats, hitStats: hs, movedVsStill: moved, previewQualityAndPrerender: { withoutMotion: base, withMotion: withFx } }, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); await rm(mediaDir, { recursive: true, force: true }); }
}, 300000);
