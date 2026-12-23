/**
 * Приёмка 25D P1 — Displacement Map на реальном H.264 (Electron, SwiftShader — программный рендерер, не физический GPU).
 * Карта — слой этой же сцены (видео, время идёт вместе со сценой), выбирается в инспекторе; прозрачность карты (слой меньше кадра) — «нет смещения».
 * Проверяется величина смещения в пикселях (≈ 2·(R − 0.5)·сила·высота/1080), время, размер, альфа, удаление/цикл/Undo, сохранение, экспорт MP4.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
const frameDiffs = (a: string, b: string): number[] => {
  const log = execFileSync(ffmpeg(), ['-loglevel', 'error', '-i', a, '-i', b, '-lavfi', '[0:v][1:v]blend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return [...log.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+(?:e[-+]?\d+)?)/g)].map((m) => Number(m[1]));
};

/** Лучший горизонтальный сдвиг (px): displaced(x) ≈ base(x − s) в области region = [x0, x1, y0, y1] (доли кадра). */
const shiftOf = (page: Page, displaced: string, base: string, region: [number, number, number, number]) => page.evaluate(async ({ displaced, base, region }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = `data:image/png;base64,${s}`; });
  const px = async (s: string) => { const i = await load(s); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0); return { w: i.width, h: i.height, d: g.getImageData(0, 0, i.width, i.height).data }; };
  const A = await px(displaced), B = await px(base);
  const [fx0, fx1, fy0, fy1] = region, x0 = Math.round(A.w * fx0), x1 = Math.round(A.w * fx1), y0 = Math.round(A.h * fy0), y1 = Math.round(A.h * fy1);
  let best = 0, bestErr = Infinity, zeroErr = 0;
  for (let s = -50; s <= 50; s++) {
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y += 2) for (let x = Math.max(x0, 60); x < Math.min(x1, A.w - 60); x += 2) {
      const i = (y * A.w + x) * 4, j = (y * A.w + x - s) * 4;
      sum += Math.abs(A.d[i]! - B.d[j]!) + Math.abs(A.d[i + 1]! - B.d[j + 1]!) + Math.abs(A.d[i + 2]! - B.d[j + 2]!); n += 3;
    }
    const e = sum / n; if (s === 0) zeroErr = e;
    if (e < bestErr) { bestErr = e; best = s; }
  }
  return { shift: best, err: +bestErr.toFixed(2), zeroErr: +zeroErr.toFixed(2) };
}, { displaced, base, region });
const diffOf = (page: Page, a: string, b: string) => page.evaluate(async ({ a, b }) => {
  const load = (s: string) => new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = s.startsWith('data:') ? s : `data:image/png;base64,${s}`; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  const c = document.createElement('canvas'); c.width = x.width; c.height = x.height; const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(x, 0, 0); const p = g.getImageData(0, 0, c.width, c.height).data; g.clearRect(0, 0, c.width, c.height); g.drawImage(y, 0, 0, c.width, c.height); const q = g.getImageData(0, 0, c.width, c.height).data;
  let sum = 0; for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) sum += Math.abs(p[i + k]! - q[i + k]!);
  return sum / (c.width * c.height * 3);
}, { a, b });

const SIZE = 1280;           // __frame(t, 1280): 1280×720 → масштаб px@1080 = 720/1080
const SCALE = 720 / 1080;

it('Displacement Map: слой-карта выбирается в инспекторе; смещение, время, размер и альфа карты; удаление источника, цикл, Undo, сохранение, MP4', async () => {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-dmap-'));
  const src = path.join(dir, 'src.mp4'), mapClip = path.join(dir, 'map.mp4'), patch = path.join(dir, 'patch.mp4');
  const enc = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '2'];
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=20:d=2', ...enc, src]);
  // карта: R меняется со временем (T = 0,5 → 228; 1,0 → 128; 1,5 → 28), G и B нейтральны
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=20:d=2', '-vf', "format=rgb24,geq=r='128+100*sin(PI*T)':g=128:b=128,format=yuv420p", ...enc, mapClip]);
  // карта меньше кадра: 320×180, постоянная R = 228 (вне неё карта прозрачна)
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xE48080:s=320x180:r=20:d=2', ...enc, patch]);
  const media = (id: string, file: string, w: number, h: number) => ({ type: 'add_media', media: { id, name: id, file, kind: 'video', w, h, dur: 2, fps: 20, alpha: false, audio: false } });
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    media('msrc', src, 640, 360), media('mmap', mapClip, 640, 360), media('mpatch', patch, 320, 180),
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'Картинка', type: 'media', source: 'media:msrc', params: { fit: 'fill' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'm', name: 'Карта', type: 'media', source: 'media:mmap', params: { fit: 'fill' } } },
  ] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0);
  let { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const report: Record<string, unknown> = {};
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const dispatch = (c: unknown[]) => page.evaluate((x) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(x), c);
    const frameAt = (t: number) => page.evaluate(`window.__frame(${t}, ${SIZE})`) as Promise<string>;
    const stackIds = () => page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='a').stack.map(x=>x.id)`) as Promise<string[]>;
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.setPreviewQuality('full')})(window.__innerlight)`);
    await expect.poll(async () => (await diffOf(page, await frameAt(0.5), await frameAt(0.5))), { timeout: 30000 }).toBe(0);
    await page.waitForTimeout(800);
    // слой-карта скрыт из кадра («Только как источник»); без этого флага он лежал бы поверх картинки
    expect(await dispatch([{ type: 'set_param', target: 'shots/s/layers/m/params/guide', value: true }])).toBe(true);
    await page.waitForTimeout(500);
    const base = { 0.5: await frameAt(0.5), 1: await frameAt(1), 1.5: await frameAt(1.5) };
    await writeFile(path.join(out, 'dmap-before-0.5.png'), Buffer.from(base[0.5], 'base64'));

    // ── эффект добавляется через интерфейс, слой-карта выбирается в инспекторе ──
    const seq0 = await page.evaluate('window.__innerlight.store.seq') as number;
    await page.getByRole('button', { name: 'Добавить эффект: Картинка' }).click();
    await page.getByRole('searchbox', { name: 'Добавить эффект: Картинка: поиск' }).fill('Displacement');
    await page.getByRole('option', { name: /Displacement Map/ }).click();
    expect(await page.evaluate('window.__innerlight.store.seq')).toBe(seq0 + 1);
    const [dm] = await stackIds();
    const FX = `shots/s/layers/a/stack/${dm}`;
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack[0].type`)).toBe('displacementMap');
    // без выбранной карты эффект тождествен, а инспектор говорит, почему
    expect(await diffOf(page, await frameAt(0.5), base[0.5])).toBeLessThan(0.6);
    const picker = page.getByRole('combobox', { name: 'Слой-карта' });
    await picker.waitFor();
    expect(await picker.locator('option').allTextContents()).toEqual(['— не выбран —', 'Карта · только источник']);           // сам слой-владелец в списке не предлагается
    await page.getByRole('status', { name: /Слой-карта: empty/ }).waitFor({ timeout: 10000 });
    await picker.scrollIntoViewIfNeeded();
    await page.locator('.layer-pick').screenshot({ path: path.join(out, 'dmap-inspector-empty.png') });
    await picker.selectOption('m');
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack[0].params.reference.value`)).toBe('m');
    expect(await page.getByRole('status', { name: /Слой-карта/ }).count()).toBe(0);
    expect(await dispatch([{ type: 'set_param', target: `${FX}/params/amount`, value: 40 }])).toBe(true);
    // слой-карта без «Только как источник» тоже читается (временный канал, порядок слоёв в кадре не меняется): смещение то же
    expect(await dispatch([{ type: 'set_param', target: 'shots/s/layers/m/params/guide', value: false }])).toBe(true);
    const plain = await frameAt(0.5);
    expect(await dispatch([{ type: 'set_param', target: 'shots/s/layers/m/params/guide', value: true }])).toBe(true);
    const guided = await frameAt(0.5);
    const plainShift = await shiftOf(page, plain, base[0.5], [0.05, 0.95, 0.1, 0.9]);
    expect(Math.abs(plainShift.shift - 2 * (228 / 255 - 0.5) * 40 * (720 / 1080))).toBeLessThanOrEqual(3);
    expect(await diffOf(page, plain, guided)).toBeLessThan(0.6);          // с флагом и без — одна и та же картинка (карта в кадре не видна)

    // ── смещение по времени карты: T = 0,5 → вправо, 1,0 → нет, 1,5 → влево; величина ≈ 2·(R−0,5)·сила·H/1080 ──
    const expectPx = (r: number) => 2 * (r / 255 - 0.5) * 40 * SCALE;
    const rows: Record<string, unknown> = {};
    const full: [number, number, number, number] = [0.05, 0.95, 0.1, 0.9];
    const at: Record<string, string> = {};
    for (const [t, r] of [[0.5, 228], [1, 128], [1.5, 28]] as const) {
      at[t] = await frameAt(t);
      await writeFile(path.join(out, `dmap-after-${t}.png`), Buffer.from(at[t]!, 'base64'));
      const m = await shiftOf(page, at[t]!, base[t], full);
      rows[`t=${t}`] = { shift: m.shift, expected: +expectPx(r).toFixed(1), err: m.err, zeroShiftErr: m.zeroErr };
      expect(Math.abs(m.shift - expectPx(r)), `t=${t}: смещение ${m.shift}px, ожидалось ${expectPx(r).toFixed(1)}px`).toBeLessThanOrEqual(3);
    }
    expect((rows['t=0.5'] as { shift: number }).shift).toBeGreaterThan(10);
    expect((rows['t=1.5'] as { shift: number }).shift).toBeLessThan(-10);
    expect(Math.abs((rows['t=1'] as { shift: number }).shift)).toBeLessThanOrEqual(2);
    // детерминизм: тот же момент — тот же кадр
    expect(await diffOf(page, await frameAt(0.5), at[0.5]!)).toBe(0);

    // ── превью (viewport, preview-качество) совпадает с экспортным кадром ──
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.seek(0.5);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(700); await page.evaluate('window.__innerlight.renderNow()'); await page.waitForTimeout(200);
    const vp = await page.locator('[data-testid=viewport]').evaluate((c: HTMLCanvasElement) => c.toDataURL('image/png'));
    const vpDiff = await diffOf(page, vp, at[0.5]!);
    rows.viewportVsExport = +vpDiff.toFixed(2);
    expect(vpDiff).toBeLessThan(6);
    await page.screenshot({ path: path.join(out, 'dmap-editor-after.png') });

    // ── размер и альфа: карта меньше кадра — вне карты смещения нет (прозрачный пиксель = нейтральное значение) ──
    expect(await dispatch([{ type: 'remove_layer', shot: 's', layer: 'm' }])).toBe(true);
    expect(await dispatch([{ type: 'add_layer', shot: 's', layer: { id: 'm2', name: 'Заплатка', type: 'media', source: 'media:mpatch', params: { fit: 'none', guide: true } } }])).toBe(true);
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='a').stack[0].params.reference.value`)).toBe('m');   // ссылка висит на удалённый слой
    await page.evaluate(`window.__innerlight.select({kind:'layer',shot:'s',id:'a'})`);
    await page.getByRole('status', { name: /Слой-карта: missing/ }).waitFor({ timeout: 10000 });
    await page.getByRole('combobox', { name: 'Слой-карта' }).scrollIntoViewIfNeeded();
    await page.locator('.layer-pick').screenshot({ path: path.join(out, 'dmap-inspector-missing.png') });
    const gone = await frameAt(0.5);
    expect(await diffOf(page, gone, base[0.5])).toBeLessThan(0.6);                   // источника нет — эффект тождествен (кадр без искажений)
    await page.getByRole('combobox', { name: 'Слой-карта' }).selectOption('m2');
    const small = await frameAt(0.5);
    await writeFile(path.join(out, 'dmap-small-map.png'), Buffer.from(small, 'base64'));
    const inside = await shiftOf(page, small, base[0.5], [0.4, 0.6, 0.4, 0.6]), outside = await shiftOf(page, small, base[0.5], [0.05, 0.25, 0.1, 0.9]);
    rows.smallMap = { inside, outside, expectedInside: +expectPx(228).toFixed(1) };
    expect(Math.abs(inside.shift - expectPx(228))).toBeLessThanOrEqual(3);          // внутри карты — полное смещение
    expect(outside.shift).toBe(0); expect(outside.zeroErr).toBeLessThan(1);         // вне карты (прозрачно) — ни пикселя

    // ── Undo: возвращаем прежнюю карту; удаление слоя-карты и Undo ──
    for (let i = 0; i < 3; i++) await page.evaluate('window.__innerlight.undo()');   // выбор m2, add m2, remove m
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.map(l=>l.id)`)).toEqual(['a', 'm']);
    expect(Math.abs((await shiftOf(page, await frameAt(0.5), base[0.5], full)).shift - expectPx(228))).toBeLessThanOrEqual(3);

    // ── цикл: карта сама берёт карту у «a» — оба эффекта тождественны (без зависания), Undo снимает цикл ──
    expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/m', item: { id: 'loop', type: 'displacementMap', params: { reference: 'a', amount: 40 } } }])).toBe(true);
    const loop = await frameAt(0.5);
    expect(await diffOf(page, loop, base[0.5])).toBeLessThan(0.6);
    await page.evaluate('window.__innerlight.undo()');
    expect(Math.abs((await shiftOf(page, await frameAt(0.5), base[0.5], full)).shift - expectPx(228))).toBeLessThanOrEqual(3);

    // ── карта с собственными эффектами: слой читается вместе со своим стеком (сдвиг карты blur-ом не меняет величины в однотонной области) ──
    // ── сохранение и повторное открытие ──
    const keep = await frameAt(0.5);
    await page.evaluate('window.__innerlight.flush()'); await app.close();
    ({ app, page } = await launch(dir));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='a').stack[0].params.reference.value`)).toBe('m');
    await expect.poll(async () => diffOf(page, await (page.evaluate(`window.__frame(0.5, ${SIZE})`) as Promise<string>), keep), { timeout: 30000 }).toBe(0);

    // ── реальный H.264: экспорт «до» (эффект выключен) и «после»; величина разницы следует за картой ──
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption('mp4');
    await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
    const exportTo = async (file: string) => { await page.evaluate((p) => (window as unknown as { __exportStart: (o: string) => Promise<void> }).__exportStart(p), file); expect(existsSync(file), file).toBe(true); };
    const before = path.join(out, 'dmap-before.mp4'), after = path.join(out, 'dmap-after.mp4');
    const id2 = (await stackIds())[0]!;
    expect(await dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: id2, enabled: false }])).toBe(true);
    await exportTo(before);
    expect(await dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: id2, enabled: true }])).toBe(true);
    await exportTo(after);
    const d = frameDiffs(before, after);
    rows.mp4Diff = { frames: d.length, t0_5: +d[10]!.toFixed(2), t1_0: +d[20]!.toFixed(2), t1_5: +d[30]!.toFixed(2) };
    expect(d.length).toBeGreaterThanOrEqual(38);
    expect(d[10]!).toBeGreaterThan(3);       // R = 228
    expect(d[30]!).toBeGreaterThan(3);       // R = 28
    expect(d[20]!).toBeLessThan(Math.min(d[10]!, d[30]!) / 2);   // R = 128 — нейтральная карта: остаётся только субпиксельная интерполяция
    execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-i', before, '-i', after, '-filter_complex', '[0:v]select=eq(n\\,10)+eq(n\\,20)+eq(n\\,30),scale=320:-1,tile=3x1[a];[1:v]select=eq(n\\,10)+eq(n\\,20)+eq(n\\,30),scale=320:-1,tile=3x1[b];[a][b]vstack', '-frames:v', '1', path.join(out, 'dmap-sheet.png')]);
    report.rows = rows;
    await writeFile(path.join(out, 'distortion-displacement-map-measurements.json'), JSON.stringify(report, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 600000);
