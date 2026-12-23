/**
 * Приёмка 25D (P0): Distortion FX в приложении на реальном H.264 (Electron, SwiftShader — программный рендерер, не физический GPU).
 *  1) Shockwave и Beat Distortion запускаются на метках через интерфейс при speed ramp / 400 % / реверсе: удар в кадре метки, до/после/контроль «scene».
 *  2) Непрерывные Heat Haze и Liquid Warp движутся сами (без ключей и выражений), детерминированы, Undo/сохранение/экспорт.
 *  3) Совместно с Keying, Glow и Motion; preview / final бюджет; качество превью; пререндер.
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
/** Средняя яркость |A − B| по кадрам двух роликов (YAVG signalstats), индекс = номер кадра. */
const frameDiffs = (a: string, b: string): number[] => {
  const log = execFileSync(ffmpeg(), ['-loglevel', 'error', '-i', a, '-i', b, '-lavfi', '[0:v][1:v]blend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return [...log.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+(?:e[-+]?\d+)?)/g)].map((m) => Number(m[1]));
};
/** Различие соседних кадров одного ролика: движется ли картинка сама. */
const selfDiffs = (a: string): number[] => {
  const log = execFileSync(ffmpeg(), ['-loglevel', 'error', '-i', a, '-vf', 'tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return [...log.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+(?:e[-+]?\d+)?)/g)].map((m) => Number(m[1]));
};
const FPS = 20;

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
const dispatchOf = (page: Page) => (cmds: unknown[]) => page.evaluate((c) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(c), cmds);
const exportMp4 = async (page: Page, file: string) => {
  await page.evaluate((p) => (window as unknown as { __exportStart: (o: string) => Promise<void> }).__exportStart(p), file);
  expect(existsSync(file), file).toBe(true);
};
const openExport = async (page: Page, fmt: 'mp4' | 'png') => {
  await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
  await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption(fmt);
  await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
};

const openFx = async (page: Page, layerName: string, layerId: string) => {
  await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'${layerId}'});m.renderNow()})(window.__innerlight)`);
  await page.waitForTimeout(600);
  await page.getByRole('button', { name: `Добавить эффект: ${layerName}` }).click({ timeout: 15000 });
  await page.getByRole('button', { name: 'Превью и пресеты…' }).click();
  return page.getByRole('dialog', { name: 'Эффекты' });
};
const HITS = { k1: 0.8, k2: 2.0, k3: 3.3 } as const;

it('Shockwave и Beat Distortion на метках при speed ramp / 400 % / реверсе: удар в кадре метки, реальный H.264 до/после/контроль', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-dist-acc-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-dist-src-'));
  const clip = path.join(mediaDir, 'clip.mp4');
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=${FPS}:d=5`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '5', clip]);
  const st = new Store(createProject({ duration: 4, fps: FPS, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 4 }, camera: false },
    ...Object.entries(HITS).map(([id, s]) => ({ type: 'add_marker', marker: { id, time: { s }, name: id } })),
  ] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const report: Record<string, unknown> = {};
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const mediaId = await importVideo(app, page, clip);
    const dispatch = dispatchOf(page);
    expect(await dispatch([
      { type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Клип', type: 'media', source: `media:${mediaId}`, params: { fit: 'fill' } } },
      // 100 % → 400 % (1.2–1.7 с) → реверс −100 % (с 3.1 с): k1 на обычной скорости, k2 внутри 400 %, k3 в реверсе
      { type: 'set_keys', target: 'shots/s/params/speed', keys: [{ time: { s: 0 }, v: 100 }, { time: { s: 1.2 }, v: 100 }, { time: { s: 1.7 }, v: 400 }, { time: { s: 2.6 }, v: 400 }, { time: { s: 3.1 }, v: -100 }] },
    ])).toBe(true);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.setPreviewQuality('full');m.seek(0.8);m.renderNow()})(window.__innerlight)`);

    // оба ударных пресета — через интерфейс на выбранных метках; одна запись истории на запуск
    const launchUi = async (query: string, fx: string, name: RegExp, count: number) => {
      const seq0 = await page.evaluate('window.__innerlight.store.seq') as number;
      const dialog = await openFx(page, 'Клип', 'l');
      await page.evaluate('window.__innerlight.clearSelection()');
      for (const id of Object.keys(HITS)) await page.evaluate(`window.__innerlight.pick({kind:'marker',id:'${id}'},'toggle')`);
      await dialog.getByRole('radio', { name: /на выбранных метках \(3\)/ }).check();
      await dialog.getByRole('searchbox').fill(query);
      if (query === 'Ripple') await page.screenshot({ path: path.join(out, 'dist-effect-browser.png') });
      await dialog.locator(`[data-fx=${fx}]`).getByRole('button', { name }).click();
      expect(await page.evaluate('window.__innerlight.store.seq')).toBe(seq0 + 1);
      void count;
    };
    await launchUi('Ripple', 'ripple', /^Shockwave/, 2);
    const stack1 = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x => ({id:x.id,type:x.type,clock:x.params.clock?.value}))`) as { id: string; type: string; clock: string }[];
    expect(stack1.map((x) => x.type)).toEqual(['ripple', 'bulgePinch']);
    expect(stack1.every((x) => x.clock === 'track')).toBe(true);
    const radiusKeys = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack[0].params.radius.keys.map(k=>k.time)`) as { marker?: string }[];
    for (const id of Object.keys(HITS)) expect(radiusKeys.some((k) => k.marker === id), id).toBe(true);     // ключи привязаны к меткам
    await launchUi('Turbulent', 'turbulentDisplace', /^Beat Distortion/, 2);
    const stackAll = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x => ({id:x.id,type:x.type,clock:x.params.clock?.value}))`) as { id: string; type: string; clock: string }[];
    expect(stackAll.map((x) => x.type)).toEqual(['ripple', 'bulgePinch', 'turbulentDisplace', 'bulgePinch']);
    await page.keyboard.press('Escape');

    await openExport(page, 'mp4');
    const f = (n: string) => path.join(out, `dist-${n}.mp4`);
    const toggle = (ids: string[], on: boolean) => Promise.all(ids.map((id) => dispatch([{ type: 'set_stack', target: 'shots/s/layers/l', item: id, enabled: on }])));
    const shock = stackAll.slice(0, 2).map((x) => x.id), beat = stackAll.slice(2).map((x) => x.id);
    await toggle([...shock, ...beat], false); await exportMp4(page, f('before'));
    await toggle(shock, true); await exportMp4(page, f('shockwave'));
    await toggle(shock, false); await toggle(beat, true); await exportMp4(page, f('beat'));
    await toggle(beat, false); await toggle(shock, true);
    for (const x of stackAll.slice(0, 2)) await dispatch([{ type: 'set_param', target: `shots/s/layers/l/stack/${x.id}/params/clock`, value: 'scene' }]);
    await exportMp4(page, f('shockwave-scene'));

    const dShock = frameDiffs(f('before'), f('shockwave')), dBeat = frameDiffs(f('before'), f('beat')), dScene = frameDiffs(f('before'), f('shockwave-scene'));
    expect(dShock.length).toBeGreaterThanOrEqual(78);
    /** Первый кадр около метки, где ролик «после» заметно отличается от «до» (кадр, на котором удар начался). */
    const onset = (d: number[], hit: number, thr = 1.0) => { const n = Math.round(hit * FPS); for (let i = n - 8; i <= n + 8; i++) if (d[i]! > thr) return i - n; return 99; };
    // «в покое» — шум 8-бит округления цепочки (rgba16f ↔ 8 бит): у включённого эффекта с нулевой силой ≈0.1–0.3 YAVG; удар — 2…7
    const quiet = (d: number, name: string) => expect(d, name).toBeLessThan(0.6);
    const rows: Record<string, unknown> = {};
    for (const [id, hit] of Object.entries(HITS)) {
      const n = Math.round(hit * FPS);
      const so = onset(dShock, hit), bo = onset(dBeat, hit, 2.0);
      rows[id] = { hitFrame: n, shockwaveOnset: so, beatOnset: bo, shockwavePeak: +Math.max(...dShock.slice(n, n + 8)).toFixed(2), beatPeak: +Math.max(...dBeat.slice(n, n + 3)).toFixed(2), sceneClockOnset: onset(dScene, hit) };
      quiet(dShock[n - 2]!, `${id}: до метки Shockwave не трогает кадр`);
      quiet(dBeat[n - 2]!, `${id}: до метки Beat Distortion не трогает кадр`);
      expect(so, `${id}: Shockwave начинается в 0…+1 кадре от метки`).toBeGreaterThanOrEqual(0);
      expect(so, id).toBeLessThanOrEqual(1);
      expect(bo, `${id}: Beat Distortion бьёт в кадре метки (0…+1)`).toBeGreaterThanOrEqual(0);
      expect(bo, id).toBeLessThanOrEqual(1);
      expect(Math.max(...dBeat.slice(n, n + 3)), `${id}: удар Beat Distortion заметен`).toBeGreaterThan(1);
      expect(Math.max(...dShock.slice(n, n + 8)), `${id}: фронт Shockwave заметен`).toBeGreaterThan(0.5);
      // через ~1 с эффект полностью угас (кадр снова равен входному)
      if (n + 20 < dShock.length) quiet(dShock[n + 20]!, `${id}: Shockwave угас`);
    }
    // контроль: с часами «scene» на ускоренном/реверсном участках хотя бы один удар уезжает от метки
    const displaced = Object.values(HITS).filter((h) => { const o = onset(dScene, h); return o < 0 || o > 1; }).length;
    console.log('Distortion: удары', JSON.stringify(rows), 'уехали при scene-часах:', displaced);
    expect(displaced).toBeGreaterThanOrEqual(1);
    report.hits = rows; report.sceneClockDisplaced = displaced; report.diffShockwave = dShock.map((x) => +x.toFixed(2)); report.diffBeat = dBeat.map((x) => +x.toFixed(2));

    // контактные листы: до / Shockwave / Beat Distortion в кадрах метки (−1, 0, +2, +5) для трёх ударов
    const picks = Object.values(HITS).flatMap((h) => { const n = Math.round(h * FPS); return [n - 1, n + 1, n + 3, n + 6]; });
    const sel = picks.map((n) => `eq(n\\,${n})`).join('+');
    const sheet = (file: string, name: string) => execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-i', file, '-vf', `select='${sel}',scale=200:-1,tile=${picks.length / 3}x3`, '-frames:v', '1', path.join(out, name)]);
    sheet(f('before'), 'dist-sheet-before.png'); sheet(f('shockwave'), 'dist-sheet-shockwave.png'); sheet(f('beat'), 'dist-sheet-beat.png');

    // график ключей (radius Shockwave) и редактор на кадре удара
    const rid = stackAll[0]!.id;
    await page.evaluate(`(m=>{m.setMode('scene');m.select({kind:'layer',shot:'s',id:'l'});m.openGraph('shots/s/layers/l/stack/${rid}/params/radius');m.changed()})(window.__innerlight)`);
    await page.locator('section.graph-panel').waitFor();
    await expect.poll(() => page.locator('section.graph-panel .gk').count(), { timeout: 15000 }).toBeGreaterThan(5);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, 'dist-key-graph.png') });
    await page.keyboard.press('Escape');
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.seek(0.9);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(out, 'dist-editor-after.png') });
    await writeFile(path.join(out, 'distortion-acceptance-measurements.json'), JSON.stringify(report, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); await rm(mediaDir, { recursive: true, force: true }); }
}, 600000);

it('Heat Haze и Liquid Warp: движутся сами без ключей и выражений, детерминированы, превью = экспорт, Undo, сохранение, MP4', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-dist-haze-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-dist-haze-src-'));
  const clip = path.join(mediaDir, 'still.mp4');
  // неподвижный клип: любое движение в результате — работа эффекта
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x203060:s=640x360:r=20:d=2,drawgrid=w=80:h=80:t=2:c=white,drawbox=x=220:y=80:w=200:h=200:color=orange:t=fill,boxblur=1:1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '2', clip]);
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [{ type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false }] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  let { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const mediaId = await importVideo(app, page, clip);
    expect(await dispatchOf(page)([{ type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Клип', type: 'media', source: `media:${mediaId}`, params: { fit: 'fill' } } }])).toBe(true);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.setPreviewQuality('full')})(window.__innerlight)`);
    const frameAt = (t: number) => page.evaluate(`window.__frame(${t}, 640)`) as Promise<string>;
    await expect.poll(async () => (await meanDiff(page, await frameAt(0.5), await frameAt(0.5))).mean, { timeout: 30000 }).toBe(0);
    await page.waitForTimeout(800);
    const before = { a: await frameAt(0.5), b: await frameAt(1.0) };
    expect((await meanDiff(page, before.a, before.b)).mean).toBeLessThan(0.01);                // клип неподвижен

    const addPreset = async (query: string, fx: string, name: RegExp) => {
      const seq0 = await page.evaluate('window.__innerlight.store.seq') as number;
      const dialog = await openFx(page, 'Клип', 'l');
      await dialog.getByRole('searchbox').fill(query);
      if (query === 'Turbulent') await page.screenshot({ path: path.join(out, 'dist-effect-browser-turbulent.png') });
      await dialog.locator(`[data-fx=${fx}]`).getByRole('button', { name }).click();
      expect(await page.evaluate('window.__innerlight.store.seq')).toBe(seq0 + 1);            // одна запись истории
    };
    await addPreset('Turbulent', 'turbulentDisplace', /^Heat Haze/);
    const stack = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x => ({id:x.id,type:x.type,keys:Object.values(x.params).reduce((a,p)=>a+p.keys.length,0),expr:Object.values(x.params).filter(p=>p.expr).length,clock:x.params.clock?.value}))`) as { id: string; type: string; keys: number; expr: number; clock: string }[];
    expect(stack.map((x) => x.type)).toEqual(['turbulentDisplace']);
    expect(stack[0]!.keys + stack[0]!.expr).toBe(0);                                             // ни ключей, ни выражений
    await page.evaluate(`(m=>{m.seek(0.5);m.renderNow()})(window.__innerlight)`);
    await page.screenshot({ path: path.join(out, 'dist-haze-editor.png') });

    // кадры в разное время различаются, один и тот же момент — одинаков (детерминизм); эффект заметен, но мягок
    const h = { a: await frameAt(0.5), b: await frameAt(0.75), c: await frameAt(1.0), a2: await frameAt(0.5) };
    for (const t of ['a', 'b', 'c'] as const) await writeFile(path.join(out, `dist-haze-${t}.png`), Buffer.from(h[t], 'base64'));
    const vsBefore = (await meanDiff(page, h.a, before.a)).mean;
    expect(vsBefore).toBeGreaterThan(0.3);
    expect((await meanDiff(page, h.a, h.b)).mean).toBeGreaterThan(0.2);                          // узор плывёт
    expect((await meanDiff(page, h.b, h.c)).mean).toBeGreaterThan(0.2);
    expect((await meanDiff(page, h.a, h.a2)).mean).toBe(0);                                      // тот же момент — тот же кадр, побитово

    // превью редактора ≈ экспортный кадр (preview-бюджет vs final: aa и октавы)
    await seek(page, 0.75);
    expect(await page.evaluate('window.__innerlight.fxQuality')).toBe('preview');
    const vp = await viewport(page), cmp = await meanDiff(page, vp, h.b);
    console.log('Heat Haze: viewport(preview) vs export(final) @0.75:', JSON.stringify(cmp));
    expect(cmp.mean).toBeLessThan(6);
    expect(await page.evaluate('window.__fxStats().quality')).toBe('final');                      // __frame — экспортный (точный) путь

    // добавим Liquid Warp тем же путём (второй эффект, тоже без ключей)
    await addPreset('Wave', 'waveWarp', /^Liquid Warp/);
    const stack2 = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x => ({type:x.type,keys:Object.values(x.params).reduce((a,p)=>a+p.keys.length+(p.expr?1:0),0)}))`) as { type: string; keys: number }[];
    expect(stack2.map((x) => x.type)).toEqual(['turbulentDisplace', 'waveWarp', 'waveWarp', 'turbulentDisplace']);
    expect(stack2.every((x) => x.keys === 0)).toBe(true);
    await page.evaluate(`window.__innerlight.dispatch(${JSON.stringify([{ type: 'set_stack', target: 'shots/s/layers/l', item: 'x', enabled: true }])})`).catch(() => undefined);

    // реальные MP4: без эффектов (кадры одинаковы), с эффектами (кадры движутся), повтор экспорта (побитово тот же результат)
    await openExport(page, 'mp4');
    const ids = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x=>x.id)`) as string[];
    const toggle = (on: boolean) => Promise.all(ids.map((id) => dispatchOf(page)([{ type: 'set_stack', target: 'shots/s/layers/l', item: id, enabled: on }])));
    const f = (n: string) => path.join(out, `dist-haze-${n}.mp4`);
    await toggle(false); await exportMp4(page, f('off'));
    await toggle(true); await exportMp4(page, f('on')); await exportMp4(page, f('on2'));
    const self = selfDiffs(f('on')), selfOff = selfDiffs(f('off'));
    const rep = frameDiffs(f('on'), f('on2'));
    console.log('Heat Haze+Liquid: соседние кадры off/on (YAVG):', Math.max(...selfOff.slice(1, 36)).toFixed(3), Math.min(...self.slice(1, 36)).toFixed(3), 'повтор экспорта, макс:', Math.max(...rep).toFixed(4));
    expect(Math.max(...selfOff.slice(1, 36))).toBeLessThan(0.05);                                    // без эффекта ролик неподвижен (последние кадры клипа — край исходника, не эффект)
    expect(Math.min(...self.slice(1, 36))).toBeGreaterThan(0.15);                                    // с эффектом каждый кадр отличается от предыдущего
    expect(Math.max(...rep)).toBeLessThan(0.005);                                                // детерминизм экспорта
    expect(frameDiffs(f('off'), f('on')).length).toBeGreaterThanOrEqual(38);
    execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-i', f('on'), '-vf', 'select=eq(n\\,2)+eq(n\\,10)+eq(n\\,20)+eq(n\\,30),scale=320:-1,tile=4x1', '-frames:v', '1', path.join(out, 'dist-haze-sheet-on.png')]);
    execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-i', f('off'), '-vf', 'select=eq(n\\,2)+eq(n\\,10)+eq(n\\,20)+eq(n\\,30),scale=320:-1,tile=4x1', '-frames:v', '1', path.join(out, 'dist-haze-sheet-off.png')]);

    // Undo: переключения экспорта — отдельные записи; затем Liquid Warp — одна запись, Heat Haze — одна; после этого кадр = входному
    const len = () => page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.length`) as Promise<number>;
    let undos = 0; while ((await len()) === 4 && undos < 40) { await page.evaluate('window.__innerlight.undo()'); undos++; }
    console.log('Undo: записей до удаления Liquid Warp (переключения экспорта + он сам) =', undos);
    expect(await len()).toBe(1);                                                                  // Liquid Warp (3 эффекта) ушёл одной записью
    await page.evaluate('window.__innerlight.undo()');
    expect(await len()).toBe(0);                                                                  // Heat Haze — одной
    expect((await meanDiff(page, await frameAt(0.75), before.a)).mean).toBeLessThan(0.01);
    for (let i = 0; i < undos + 1; i++) await page.evaluate('window.__innerlight.redo()');
    expect(await len()).toBe(4);

    // сохранение → повторное открытие → тот же кадр
    const keep = await frameAt(0.75);
    await page.evaluate('window.__innerlight.flush()'); await app.close();
    ({ app, page } = await launch(dir));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x=>x.type)`)).toEqual(['turbulentDisplace', 'waveWarp', 'waveWarp', 'turbulentDisplace']);
    await expect.poll(async () => (await meanDiff(page, await (page.evaluate('window.__frame(0.75, 640)') as Promise<string>), keep)).mean, { timeout: 30000 }).toBeLessThan(0.01);
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); await rm(mediaDir, { recursive: true, force: true }); }
}, 600000);

/** Нижняя яркость и подсчёт тёмных/ярких пикселей кадра (PNG). */
const stats = (page: Page, png: string) => page.evaluate(async (src) => {
  const i = await new Promise<HTMLImageElement>((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = `data:image/png;base64,${src}`; });
  const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data; let dark = 0, bright = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
    const o = (y * c.width + x) * 4, l = 0.2126 * d[o]! + 0.7152 * d[o + 1]! + 0.0722 * d[o + 2]!;
    if (l < 45) dark++;
    if (d[o]! > 200 && d[o + 1]! > 200 && d[o + 2]! > 200) bright++;
  }
  return { dark, bright };
}, png);

it('Distortion FX вместе с Keying, Glow и Motion; preview / final бюджет; качество превью и пререндер', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-dist-combo-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-dist-combo-src-'));
  const video = path.join(mediaDir, 'light-on-black.mp4');
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=20:d=2,drawbox=x=220:y=80:w=200:h=200:color=white:t=fill,boxblur=3:1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '2', video]);
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'bg', name: 'Синий фон', type: 'environment', params: { background: true, color: '#1b42e8' } } },
    { type: 'add_marker', marker: { id: 'k1', time: { s: 0.8 }, name: 'kick' } },
  ] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const mediaId = await importVideo(app, page, video);
    expect(await dispatchOf(page)([{ type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Свет на чёрном', type: 'media', source: `media:${mediaId}`, params: { fit: 'fill' } } }])).toBe(true);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.setPreviewQuality('full')})(window.__innerlight)`);
    const frameAt = (t: number) => page.evaluate(`window.__frame(${t}, 640)`) as Promise<string>;
    expect(await page.evaluate(`window.__innerlight.addBuiltInFxPreset('shots/s/layers/l','keying-remove-black')`)).toBe(true);
    expect(await page.evaluate(`window.__innerlight.addBuiltInFxPreset('shots/s/layers/l','deepGlow-white-hot')`)).toBe(true);
    await expect.poll(async () => (await stats(page, await frameAt(0.5))).bright, { timeout: 30000 }).toBeGreaterThan(5000);
    const still = await frameAt(0.5), stillStats = await stats(page, still);
    await writeFile(path.join(out, 'dist-combo-before.png'), Buffer.from(still, 'base64'));

    // Motion (Snare Hit) на метке + Distortion (Shockwave) на той же метке — один путь, один порядок цепочки
    const launchUi = async (query: string, fx: string, name: RegExp) => {
      const dialog = await openFx(page, 'Свет на чёрном', 'l');
      await page.evaluate(`window.__innerlight.pick({kind:'marker',id:'k1'},'replace')`);
      await dialog.getByRole('radio', { name: /на выбранных метках \(1\)/ }).check();
      await dialog.getByRole('searchbox').fill(query);
      await dialog.locator(`[data-fx=${fx}]`).getByRole('button', { name }).click();
    };
    await launchUi('Shake', 'shake', /^Snare Hit/);
    await launchUi('Ripple', 'ripple', /^Shockwave/);
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.map(x=>x.type)`)).toEqual(['lumaKey', 'deepGlow', 'shake', 'zoomPunch', 'ripple', 'bulgePinch']);
    const hitFrames: Record<string, string> = {};
    for (const t of [0.7, 0.85, 0.95, 1.2, 1.6]) hitFrames[t] = await frameAt(t);
    for (const [t, fr] of Object.entries(hitFrames)) await writeFile(path.join(out, `dist-combo-${t}.png`), Buffer.from(fr, 'base64'));
    expect((await meanDiff(page, hitFrames[0.7]!, still)).mean).toBeLessThan(0.3);               // до метки: все эффекты тождественны
    const moved = await meanDiff(page, hitFrames[0.95]!, still);
    expect(moved.mean).toBeGreaterThan(0.5);
    expect((await meanDiff(page, hitFrames[1.6]!, still)).mean).toBeLessThan(0.3);               // всё затухло
    const hs = await stats(page, hitFrames[0.95]!);
    expect(hs.dark).toBeLessThanOrEqual(stillStats.dark + 400);                                    // нет тёмных ореолов вокруг искажённого света
    console.log('combo stats still/hit:', JSON.stringify({ still: stillStats, hit: hs, moved }));

    // бюджет: viewport = preview, __frame (экспортный путь) = final; Turbulent 8 октав — измеряем оба
    expect(await page.evaluate(`window.__innerlight.addEffects('shots/s/layers/l',[{type:'turbulentDisplace',params:{amount:60,scale:120,complexity:8,seed:1}}])`)).toBe(true);
    const ms = async (fn: string, n = 3) => { const r: number[] = []; for (let i = 0; i < n; i++) { const t0 = await page.evaluate('performance.now()') as number; await page.evaluate(fn); r.push((await page.evaluate('performance.now()') as number) - t0); } return Math.min(...r); };
    await seek(page, 0.3);
    const previewMs = await ms(`window.__innerlight.renderNow(); document.querySelector('[data-testid=viewport]').toDataURL('image/png').length`);
    expect(await page.evaluate('window.__innerlight.fxQuality')).toBe('preview');
    const finalMs = await ms(`window.__frame(0.3, 640)`);
    expect(await page.evaluate('window.__fxStats().quality')).toBe('final');
    console.log('8 октав Turbulent, 640×360, SwiftShader: preview кадр, мс =', previewMs.toFixed(0), ' final кадр, мс =', finalMs.toFixed(0));

    // Preview в другом качестве и пререндер сравниваются с тем же кадром БЕЗ Distortion
    const setDist = async (on: boolean) => { for (const idx of [4, 5, 6]) await page.evaluate(`(m=>{const l=m.doc.shots[0].layers.find(l=>l.id==='l');m.dispatch([{type:'set_stack',target:'shots/s/layers/l',item:l.stack[${idx}].id,enabled:${on}}])})(window.__innerlight)`); };
    const pair = async (): Promise<{ quarter: number; cache: number }> => {
      await page.evaluate(`window.__innerlight.setPreviewQuality('full')`); await seek(page, 0.95);
      const full = await viewport(page);
      await page.evaluate(`window.__innerlight.setPreviewQuality('quarter')`); await seek(page, 0.95);
      const quarter = (await meanDiff(page, await viewport(page), full)).mean;
      await page.evaluate(`window.__innerlight.setPreviewQuality('full')`); await seek(page, 0.95);
      const live = await viewport(page);
      await page.evaluate('window.__innerlight.startPrerender()');
      await expect.poll(() => page.evaluate('window.__innerlight.prerender === null'), { timeout: 120000 }).toBe(true);
      await seek(page, 0.95);
      const shown = await page.locator('canvas.cached').evaluate((c: HTMLCanvasElement) => c.style.visibility === 'visible' ? c.toDataURL('image/png') : null);
      expect(shown, 'кадр показан из кэша пререндера').not.toBeNull();
      return { quarter, cache: (await meanDiff(page, shown!, live)).mean };
    };
    await setDist(false); const base = await pair();
    await setDist(true); const withFx = await pair();
    console.log('качество превью / пререндер (mean abs diff) — без Distortion:', JSON.stringify(base), ' с Distortion:', JSON.stringify(withFx));
    expect(withFx.quarter).toBeLessThan(base.quarter + 4);       // 1/4 разрешения: размеры в px@1080 нормируются по высоте цели
    expect(withFx.cache).toBeLessThan(base.cache + 1);           // кадр из пререндера = живой кадр
    await page.evaluate(`(m=>{m.setPreviewQuality('full');m.select({kind:'layer',shot:'s',id:'l'});m.seek(0.95);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, 'dist-combo-editor.png') });
    await writeFile(path.join(out, 'distortion-combo-measurements.json'), JSON.stringify({ stillStats, hitStats: hs, movedVsStill: moved, previewQualityAndPrerender: { withoutDistortion: base, withDistortion: withFx }, turbulent8Octaves640x360: { previewMs, finalMs, note: 'SwiftShader (программный рендерер), не физический GPU' } }, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); await rm(mediaDir, { recursive: true, force: true }); }
}, 600000);
void readFile;
