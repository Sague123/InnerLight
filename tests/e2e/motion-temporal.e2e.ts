/**
 * Временной Motion Blur (локальный эффект слоя) в настоящем приложении: реальное видео (H.264 через FFmpeg), движущийся белый квадрат на чёрном.
 * Проверяется: размытие по времени при обычной скорости, ускорении 400 %, реверсе и стоп-кадре; порядок «до/после» в стеке; память не растёт
 * с числом выборок; экспорт с глобальным затвором не размывает второй раз; отсутствие ошибок WebGL.
 */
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

const ffmpeg = () => {
  let bin = process.env.INNERLIGHT_FFMPEG ?? 'ffmpeg';
  try { const p = createRequire(import.meta.url)('ffmpeg-static') as string | null; if (!process.env.INNERLIGHT_FFMPEG && p && existsSync(p)) bin = p; } catch { /* ffmpeg из PATH */ }
  return bin;
};

/** Серый (≈50 %) квадрат 60×60 едет вправо со скоростью 300 px/с (15 px за кадр при 20 к/с) по чёрному 640×360. */
function movingBox(dir: string): string {
  const file = path.join(dir, 'box.mp4');
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=20:d=2', '-f', 'lavfi', '-i', 'color=0x808080:s=60x60:r=20',
    '-filter_complex', "[0][1]overlay=x='t*300':y=150:shortest=1", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '2', file]);
  return file;
}

interface Box { minX: number; maxX: number; sum: number; peak: number; ghost: number }
/**
 * Горизонтальный размах яркого (lum > 20) по полосе квадрата, пик яркости и «шлейф»: пиксели заметно темнее пика, но не чёрные.
 * Размытие считается в линейном свете сцены (до тональной кривой), поэтому сумма яркости ПОСЛЕ кривой не обязана сохраняться — сравниваем форму.
 */
const box = (page: Page, png: string): Promise<Box> => page.evaluate(async (src) => {
  const i = await new Promise<HTMLImageElement>((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = `data:image/png;base64,${src}`; });
  const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data; let minX = c.width, maxX = -1, sum = 0, peak = 0;
  const lum = (x: number, y: number) => { const o = (y * c.width + x) * 4; return 0.2126 * d[o]! + 0.7152 * d[o + 1]! + 0.0722 * d[o + 2]!; };
  for (let y = 100; y < 260; y++) for (let x = 0; x < c.width; x++) { const l = lum(x, y); sum += l; peak = Math.max(peak, l); if (l > 20) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); } }
  let ghost = 0;
  for (let y = 100; y < 260; y++) for (let x = 0; x < c.width; x++) { const l = lum(x, y); if (l > 12 && l < peak * 0.85) ghost++; }
  return { minX, maxX, sum, peak, ghost };
}, png);
const meanDiff = (page: Page, a: string, b: string) => page.evaluate(async ({ a, b }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = `data:image/png;base64,${s}`; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  const c = document.createElement('canvas'); c.width = x.width; c.height = x.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(x, 0, 0); const p = g.getImageData(0, 0, c.width, c.height).data; g.clearRect(0, 0, c.width, c.height); g.drawImage(y, 0, 0, c.width, c.height); const q = g.getImageData(0, 0, c.width, c.height).data;
  let sum = 0, max = 0; for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) { const dd = Math.abs(p[i + k]! - q[i + k]!); sum += dd; max = Math.max(max, dd); }
  return { mean: sum / (c.width * c.height * 3), max };
}, { a, b });

it('временной Motion Blur: скорость, реверс, стоп-кадр, порядок в стеке, память, глобальный затвор экспорта', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-mb-project-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-mb-source-'));
  const exportA = await mkdtemp(path.join(os.tmpdir(), 'inner-mb-exp-a-'));
  const exportB = await mkdtemp(path.join(os.tmpdir(), 'inner-mb-exp-b-'));
  const video = movingBox(mediaDir);
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [{ type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false }] }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const report: Record<string, unknown> = {};
  try {
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as never; }, video);
    const browser = page.locator('section.browser'); await browser.waitFor(); await page.waitForTimeout(500);
    const b = (await browser.locator('.br-body').boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height - 6, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Импорт…', exact: true }).click();
    await expect.poll(() => page.evaluate('window.__innerlight.doc.media.length'), { timeout: 20000 }).toBe(1);
    const mediaId = await page.evaluate('window.__innerlight.doc.media[0].id') as string;
    const dispatch = (cmds: unknown[]) => page.evaluate((c) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(c), cmds);
    expect(await dispatch([{ type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Квадрат', type: 'media', source: `media:${mediaId}`, params: { fit: 'fill' } } }])).toBe(true);
    const frame = (t: number) => page.evaluate(`window.__frame(${t}, 640)`) as Promise<string>;
    const L = 'shots/s/layers/l';
    const stackOf = () => page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x => x.type + ':' + x.id)`) as Promise<string[]>;
    const setMb = (on: boolean) => page.evaluate(`(m=>{const l=m.doc.shots[0].layers[0];const it=l.stack.find(x=>x.type==='motionBlur');m.dispatch([{type:'set_stack',target:'${L}',item:it.id,enabled:${on}}])})(window.__innerlight)`);
    const pair = async (t: number) => { await setMb(false); const a = await frame(t); await setMb(true); const c = await frame(t); return { a, c, ba: await box(page, a), bc: await box(page, c) }; };

    expect(await dispatch([{ type: 'add_stack', target: L, item: { id: 'mb', type: 'motionBlur', params: { shutterAngle: 360, shutterPhase: -180, samples: 16 } } }])).toBe(true);

    // 1) обычная скорость: квадрат едет 15 px за кадр — окно в 1 кадр добавляет ≈15 px размаха и полутона; свет сохраняется
    const n100 = await pair(1.0);
    await writeFile(path.join(out, 'mb-100-off.png'), Buffer.from(n100.a, 'base64')); await writeFile(path.join(out, 'mb-100-on.png'), Buffer.from(n100.c, 'base64'));
    console.log('100 %:', JSON.stringify({ off: n100.ba, on: n100.bc }));
    expect(n100.bc.maxX - n100.bc.minX).toBeGreaterThan(n100.ba.maxX - n100.ba.minX + 8);
    expect(n100.bc.ghost).toBeGreaterThan(n100.ba.ghost + 300);             // появился шлейф-полутон, а не жёсткий «двойник»
    expect(n100.bc.peak).toBeLessThanOrEqual(n100.ba.peak + 2);             // свет не набирается сверх исходного

    // 2) ускорение 400 %: за окно файл проходит в 4 раза больше — размах растёт сам
    expect(await dispatch([{ type: 'set_param', target: `${L}/params/speed`, value: 400 }])).toBe(true);
    const n400 = await pair(0.3);
    console.log('400 %:', JSON.stringify({ off: n400.ba, on: n400.bc }));
    const grow100 = n100.bc.maxX - n100.bc.minX - (n100.ba.maxX - n100.ba.minX), grow400 = n400.bc.maxX - n400.bc.minX - (n400.ba.maxX - n400.ba.minX);
    expect(grow400).toBeGreaterThan(grow100 * 2.5);
    expect(n400.bc.ghost).toBeGreaterThan(n400.ba.ghost + 600);
    await writeFile(path.join(out, 'mb-400-on.png'), Buffer.from(n400.c, 'base64'));

    // 3) реверс: файл идёт назад от 1.8 с — квадрат едет влево, размытие по ходу времени слоя; положение — по моменту файла, а не по треку
    expect(await dispatch([{ type: 'set_param', target: `${L}/params/speed`, value: -100 }, { type: 'set_param', target: `${L}/params/start`, value: 1.8 }])).toBe(true);
    const rev = await pair(0.5);                 // файл: 1.8 − 0.5 = 1.3 с → квадрат на x ≈ 390
    console.log('реверс:', JSON.stringify({ off: rev.ba, on: rev.bc }));
    expect(rev.ba.minX).toBeGreaterThan(375); expect(rev.ba.minX).toBeLessThan(405);
    expect(rev.bc.maxX - rev.bc.minX).toBeGreaterThan(rev.ba.maxX - rev.ba.minX + 8);
    await writeFile(path.join(out, 'mb-reverse-on.png'), Buffer.from(rev.c, 'base64'));

    // 4) стоп-кадр: все выборки показывают один момент файла — размывать нечего, кадр совпадает с кадром без эффекта
    expect(await dispatch([{ type: 'set_param', target: `${L}/params/speed`, value: 0 }, { type: 'set_param', target: `${L}/params/start`, value: 1.0 }])).toBe(true);
    const fr = await pair(0.7);
    const frz = await meanDiff(page, fr.a, fr.c);
    console.log('стоп-кадр: разница с и без эффекта', JSON.stringify(frz));
    expect(frz.mean).toBeLessThan(0.05);
    expect(fr.bc.maxX - fr.bc.minX).toBe(fr.ba.maxX - fr.ba.minX);

    // 5) порядок в стеке на неподвижном квадрате: Shake ДО Motion Blur двигается внутри затвора и размывается; Shake ПОСЛЕ — только сдвигает размытое
    await dispatch([{ type: 'remove_stack', target: L, item: 'mb' }]);
    expect(await dispatch([{ type: 'add_stack', target: L, item: { id: 'sk', type: 'shake', params: { mode: 'continuous', amount: 90, frequency: 24, seed: 3, edge: 'clamp' } } }])).toBe(true);
    const shakeOnly = await frame(0.7), shakeBox = await box(page, shakeOnly);
    expect(await dispatch([{ type: 'add_stack', target: L, item: { id: 'mb2', type: 'motionBlur', params: { shutterAngle: 360, shutterPhase: -180, samples: 16 } } }])).toBe(true);
    const shakeThenMb = await frame(0.7), a = await box(page, shakeThenMb);
    console.log('Shake→MB:', JSON.stringify({ shakeOnly: shakeBox, shakeThenMb: a }));
    expect(a.maxX - a.minX).toBeGreaterThan(shakeBox.maxX - shakeBox.minX + 4);
    expect(a.ghost).toBeGreaterThan(shakeBox.ghost);
    await dispatch([{ type: 'remove_stack', target: L, item: 'mb2' }]);
    // [mb, shake]: порядок добавления — новый эффект в конец, поэтому переставляем: убрать shake, добавить MB, потом Shake
    await dispatch([{ type: 'remove_stack', target: L, item: 'sk' }]);
    await dispatch([{ type: 'add_stack', target: L, item: { id: 'mb3', type: 'motionBlur', params: { shutterAngle: 360, shutterPhase: -180, samples: 16 } } }, { type: 'add_stack', target: L, item: { id: 'sk2', type: 'shake', params: { mode: 'continuous', amount: 90, frequency: 24, seed: 3, edge: 'clamp' } } }]);
    expect(await stackOf()).toEqual(['motionBlur:mb3', 'shake:sk2']);
    const mbThenShake = await frame(0.7);
    const sameAsShake = await meanDiff(page, mbThenShake, shakeOnly);
    console.log('MB→Shake против одного Shake (неподвижный источник):', JSON.stringify(sameAsShake));
    expect(sameAsShake.mean).toBeLessThan(0.5);

    // 6) память: цели цепочки, GL-текстуры и точные кадры видео не растут с числом выборок (накопление последовательное, кадры ограничены)
    expect(await dispatch([{ type: 'set_param', target: `${L}/params/speed`, value: 400 }, { type: 'set_param', target: `${L}/params/start`, value: 0 }])).toBe(true);
    const stats = async (n: number) => { await dispatch([{ type: 'set_param', target: `${L}/stack/mb3/params/samples`, value: n }]); await frame(0.3); return await page.evaluate('window.__fxStats()') as { targets: number; textures: number; exactFrames: number }; };
    const few = await stats(4), many = await stats(64);
    console.log('память: 4 выборки →', JSON.stringify(few), ', 64 выборки →', JSON.stringify(many));
    expect(few.exactFrames).toBeGreaterThan(1);                              // окно затвора на 400 % действительно охватывает несколько кадров файла
    expect(many.targets).toBeLessThanOrEqual(few.targets);
    expect(many.textures).toBeLessThanOrEqual(few.textures + 2);
    expect(many.exactFrames).toBeLessThanOrEqual(1 + 8 + 2);                 // текущий + не больше MAX_EXTRA на файл (+ запас на округление окна)
    report.memory = { samples4: few, samples64: many };
    expect(await dispatch([{ type: 'set_param', target: `${L}/params/speed`, value: 100 }])).toBe(true);

    // 7) конфликт затворов: локальный Motion Blur слоя + глобальный затвор экспорта — выбор обязателен, молчаливых отключений нет
    await dispatch([{ type: 'remove_stack', target: L, item: 'sk2' }, { type: 'set_param', target: `${L}/stack/mb3/params/samples`, value: 8 }, { type: 'set_param', target: `${L}/params/start`, value: 0 }]);
    await page.evaluate(`(m=>{m.setMode('montage');m.seek(1);m.renderNow()})(window.__innerlight)`);
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption('png');
    await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
    const exportMb = async (dst: string) => { await page.evaluate((p) => (window as unknown as { __exportStart: (o: string) => Promise<void> }).__exportStart(p), dst); };
    const frame20 = async (dir2: string) => (await readFile(path.join(dir2, 'frame_00020.png'))).toString('base64');
    const dlg = page.locator('.palette.export');
    // 7a) без глобального затвора — конфликта нет, панели нет; экспорт локального MB = кадр __frame (все выборки, точные кадры)
    expect(await dlg.getByRole('radiogroup', { name: 'Конфликт затворов' }).count()).toBe(0);
    await exportMb(exportA);
    const localOnly = await frame20(exportA);
    const vsFrame = await meanDiff(page, localOnly, await frame(0.95));   // frame_00020 — 20-й кадр, 1-based: t = 19/20
    console.log('экспорт (локальный MB) против __frame(0.95):', JSON.stringify(vsFrame));
    expect(vsFrame.mean).toBeLessThan(0.05);
    report.exportVsFrame = vsFrame;
    // 7b) включаем глобальный затвор: появляется панель конфликта, «Экспортировать» заблокирован, прямой запуск отказывает и ничего не пишет
    await page.getByRole('combobox', { name: 'Motion blur', exact: true }).selectOption('8');
    await page.getByRole('spinbutton', { name: 'Угол затвора' }).fill('180');
    await expect.poll(() => dlg.getByRole('radiogroup', { name: 'Конфликт затворов' }).isVisible()).toBe(true);
    await expect.poll(() => dlg.getByRole('button', { name: /Экспортировать/ }).isDisabled()).toBe(true);
    const refused = await mkdtemp(path.join(os.tmpdir(), 'inner-mb-exp-refused-'));
    await exportMb(refused);
    expect(await dlg.locator('.err').allTextContents()).toEqual(expect.arrayContaining([expect.stringMatching(/Конфликт затворов/)]));
    expect(existsSync(path.join(refused, 'frame_00020.png'))).toBe(false);
    await rm(refused, { recursive: true, force: true });
    // 7c) правило «глобальный»: кадр = экспорт только с глобальным затвором (локальный не применяется, двойного размытия нет)
    await dlg.getByRole('radio', { name: /Использовать глобальный затвор/ }).check();
    await exportMb(exportB);
    const globalRule = await frame20(exportB);
    await setMb(false);
    await page.getByRole('combobox', { name: 'Motion blur', exact: true }).selectOption('8');
    const exportG = await mkdtemp(path.join(os.tmpdir(), 'inner-mb-exp-g-'));
    await exportMb(exportG);                                            // локального эффекта нет вовсе: только глобальный затвор
    const dbl = await meanDiff(page, globalRule, await frame20(exportG));
    console.log('правило global: против чистого глобального затвора:', JSON.stringify(dbl));
    expect(dbl.mean).toBeLessThan(0.05);
    report.doubleBlur = dbl;
    // 7d) правило «локальный»: глобальный выключается — кадр = экспорт только с локальным MB
    await setMb(true);
    await expect.poll(() => dlg.getByRole('radiogroup', { name: 'Конфликт затворов' }).isVisible()).toBe(true);
    await dlg.getByRole('radio', { name: /Использовать локальный Motion Blur/ }).check();
    const exportL = await mkdtemp(path.join(os.tmpdir(), 'inner-mb-exp-l-'));
    await exportMb(exportL);
    const localRule = await meanDiff(page, await frame20(exportL), localOnly);
    console.log('правило local: против экспорта только с локальным MB:', JSON.stringify(localRule));
    expect(localRule.mean).toBeLessThan(0.05);
    // правила действительно различаются: глобальный затвор ≠ локальный
    const differ = await meanDiff(page, globalRule, localOnly);
    console.log('глобальный против локального кадр:', JSON.stringify(differ));
    expect(differ.mean).toBeGreaterThan(0.05);
    report.shutterRule = { localRule, differ };
    for (const d of [exportG, exportL]) await rm(d, { recursive: true, force: true });
    await page.getByRole('combobox', { name: 'Motion blur', exact: true }).selectOption('1');
    await page.keyboard.press('Escape');

    // 8) превью/пререндер/экспорт: бейдж «≈ превью», точный кадр во вьюпорте = кадр экспорта, различие превью и точного измерено
    await dispatch([{ type: 'set_param', target: `${L}/params/speed`, value: 100 }]);
    await page.evaluate(`(m=>{m.setMode('montage');m.setPreviewQuality('full');m.seek(1);m.renderNow()})(window.__innerlight)`);
    const badge = page.locator('.mb-badge');
    await expect.poll(() => badge.isVisible(), { timeout: 15000 }).toBe(true);
    await expect.poll(async () => (await badge.textContent()) ?? '', { timeout: 60000 }).toMatch(/^Motion Blur: точный кадр/);   // на паузе в полном качестве строится сам
    expect(await badge.textContent()).toMatch(/^Motion Blur: точный кадр/);
    const exactView = await page.locator('canvas.cached').evaluate((c: HTMLCanvasElement) => c.style.visibility === 'visible' ? c.toDataURL('image/png') : null);
    expect(exactView).not.toBeNull();
    const exVsFrame = await meanDiff(page, exactView!.split(',')[1]!, await frame(1.0));
    console.log('точный кадр во вьюпорте против __frame:', JSON.stringify(exVsFrame));
    expect(exVsFrame.mean).toBeLessThan(0.05);
    // живое превью (приблизительное): перемотка сбрасывает точный кадр, бейдж снова «≈ превью»; видео — один кадр, шлейфа от файла нет
    await page.evaluate(`window.__innerlight.setPreviewQuality('half'); window.__innerlight.seek(1.0); window.__innerlight.renderNow()`);
    // точный кадр убран в обход модели, поэтому интерфейс перерисовываем сами: кадры видео уже готовы, и по их загрузке он не обновится
    await page.evaluate(`window.__innerlight.exactFrame = null; window.__innerlight.renderNow(); window.__innerlight.changed()`);
    await expect.poll(async () => (await badge.textContent()) ?? '', { timeout: 15000 }).toMatch(/≈ превью \(\d+ из \d+ выборок\)/);
    const approxText = (await badge.textContent())!;
    const live = await page.locator('[data-testid=viewport]').evaluate((c: HTMLCanvasElement) => c.toDataURL('image/png'));
    const approx = await meanDiff(page, live.split(',')[1]!, await frame(1.0));
    console.log('живое превью (≈) против точного кадра:', approxText, JSON.stringify(approx));
    report.preview = { badge: approxText, liveVsExact: approx, exactVsFrame: exVsFrame };
    // пререндер: кадры из кэша помечены как приблизительные
    await page.evaluate('window.__innerlight.startPrerender()');
    await expect.poll(() => page.evaluate('window.__innerlight.prerender === null'), { timeout: 120000 }).toBe(true);
    await page.evaluate(`window.__innerlight.seek(1.0); window.__innerlight.renderNow()`);
    await expect.poll(async () => (await badge.textContent()) ?? '', { timeout: 15000 }).toMatch(/пререндер/);
    report.speeds = { n100: { off: n100.ba, on: n100.bc }, n400: { off: n400.ba, on: n400.bc }, reverse: { off: rev.ba, on: rev.bc }, freeze: frz };
    await writeFile(path.join(out, 'motion-temporal-measurements.json'), JSON.stringify(report, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); for (const d of [dir, mediaDir, exportA, exportB]) await rm(d, { recursive: true, force: true }); }
}, 480000);
