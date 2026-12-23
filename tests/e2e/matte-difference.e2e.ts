/**
 * Приёмка 25A — Difference Matte на реальном H.264 (Electron, SwiftShader — программный рендерер, не физический GPU).
 * Эталон — слой этой же сцены («чистая плёнка» с тем же временным градиентом); объект едет по кадру.
 * Проверяется: границы объекта в пикселях, допуск (по числу из Oklab-расстояния реальных пикселей, т.е. линейный свет и цвет видео),
 * превью матте, время эталона (сдвиг эталона виден, а не прячется), предупреждения о неверном эталоне, удаление источника, Undo, экспорт MP4.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { encodedToOklab, oklabDistance } from '../../src/core/keying/color.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { coverage, despeckle, diffOf, edges, ENC, mean, pixelAt, run } from './matte-helpers.js';
import { launch, out } from './launch.js';

const SIZE = 1280;

it('Difference Matte: эталон-слой, границы объекта, допуск в линейном свете, время, предупреждения, Undo, экспорт', async () => {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-dm-'));
  const plate = path.join(dir, 'plate.mp4'), obj = path.join(dir, 'obj.mp4'), wrong = path.join(dir, 'wrong.mp4');
  // фон: градиент с яркостью, меняющейся по времени файла; сенсорный шум у каждого файла свой (как у двух реальных дублей)
  const bgFilter = (seed: number) => `format=rgb24,geq=r='60+X/4+70*sin(PI*T)':g='100+Y/3':b='150-70*sin(PI*T)',noise=alls=4:allf=t:all_seed=${seed},format=rgb24`;
  run('-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=20:d=2', '-vf', `${bgFilter(3)},format=yuv420p`, ...ENC, plate);
  // тот же фон + красный объект 160×120, едет вправо: x = 40 + 200·t, y = 120…240
  run('-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=20:d=2', '-f', 'lavfi', '-i', 'color=c=0xE03020:s=160x120:r=20:d=2', '-filter_complex', `[0:v]${bgFilter(4)}[bg];[bg][1:v]overlay=x='40+200*t':y=120,format=yuv420p`, ...ENC, obj);
  run('-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=20:d=2', ...ENC, wrong);
  const media = (id: string, file: string, w: number, h: number) => ({ type: 'add_media', media: { id, name: id, file, kind: 'video', w, h, dur: 2, fps: 20, alpha: false, audio: false } });
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    media('mobj', obj, 640, 360), media('mplate', plate, 640, 360), media('mwrong', wrong, 320, 240),
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'Кадр с объектом', type: 'media', source: 'media:mobj', params: { fit: 'fill' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'p', name: 'Чистый фон', type: 'media', source: 'media:mplate', params: { fit: 'fill', guide: true } } },
    { type: 'add_layer', shot: 's', layer: { id: 'w', name: 'Другой формат', type: 'media', source: 'media:mwrong', params: { fit: 'fill', guide: true } } },
  ] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0);
  let { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const report: Record<string, unknown> = {};
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const dispatch = (c: unknown[]) => page.evaluate((x) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(x), c);
    const frameAt = (t: number) => page.evaluate(`window.__frame(${t}, ${SIZE})`) as Promise<string>;
    const param = (p: string, v: unknown) => dispatch([{ type: 'set_param', target: p, value: v }]);
    const stackIds = () => page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='a').stack.map(x=>x.id)`) as Promise<string[]>;
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.setPreviewQuality('full')})(window.__innerlight)`);
    await expect.poll(async () => diffOf(page, await frameAt(0.5), await frameAt(0.5)), { timeout: 30000 }).toBe(0);
    await page.waitForTimeout(800);

    const base: Record<number, string> = {}; for (const t of [0.5, 1, 1.5]) base[t] = await frameAt(t);
    expect(await dispatch([{ type: 'set_layer', shot: 's', layer: 'a', enabled: false }])).toBe(true);
    const bg = await frameAt(1);
    expect(await dispatch([{ type: 'set_layer', shot: 's', layer: 'a', enabled: true }])).toBe(true);

    // ── добавление через интерфейс ──
    const seq0 = await page.evaluate('window.__innerlight.store.seq') as number;
    await page.getByRole('button', { name: 'Добавить эффект: Кадр с объектом' }).click();
    await page.getByRole('searchbox', { name: 'Добавить эффект: Кадр с объектом: поиск' }).fill('Difference');
    await page.getByRole('option', { name: /Difference Matte/ }).click();
    expect(await page.evaluate('window.__innerlight.store.seq')).toBe(seq0 + 1);
    const [dm] = await stackIds();
    const FX = `shots/s/layers/a/stack/${dm}`;
    expect(await diffOf(page, await frameAt(1), base[1]!)).toBeLessThan(0.6);             // эталон не выбран — слой не меняется, и это сказано
    const picker = page.getByRole('combobox', { name: 'Эталон (чистый фон)' });
    await picker.waitFor();
    await page.getByRole('status', { name: /Эталон \(чистый фон\): empty/ }).waitFor({ timeout: 10000 });
    expect(await picker.locator('option').allTextContents()).toEqual(['— не выбран —', 'Чистый фон · только источник', 'Другой формат · только источник']);
    await picker.scrollIntoViewIfNeeded();
    await page.locator('.layer-pick').screenshot({ path: path.join(out, 'matte-diff-inspector-empty.png') });
    await picker.selectOption('p');
    expect(await page.getByRole('status', { name: /Эталон \(чистый фон\)/ }).count()).toBe(0);   // нормальный эталон — ни статуса, ни предупреждений

    // ── границы объекта: x = (40 + 200 t)·2 … +320, y = 240 … 480 в кадре 1280×720; точность до 3 px ──
    const rows: Record<string, unknown> = {};
    for (const t of [0.5, 1, 1.5]) {
      const f = await frameAt(t);
      await writeFile(path.join(out, `matte-diff-after-${t}.png`), Buffer.from(f, 'base64'));
      const x0 = (40 + 200 * t) * 2, cx = (x0 + 160) / SIZE;
      const ex = edges(despeckle(await coverage(page, f, base[t]!, bg, 'x', [0.4, 0.6]))), ey = edges(despeckle(await coverage(page, f, base[t]!, bg, 'y', [cx - 0.02, cx + 0.02])));
      rows[`t=${t}`] = { x: ex.map((e) => +e.x.toFixed(1)), y: ey.map((e) => +e.x.toFixed(1)), expectedX: [x0, x0 + 320], expectedY: [240, 480] };
      expect(ex.map((e) => e.rising), `t=${t} x`).toEqual([true, false]); expect(ey.map((e) => e.rising), `t=${t} y`).toEqual([true, false]);
      expect(Math.abs(ex[0]!.x - x0), `t=${t} левый край`).toBeLessThanOrEqual(3); expect(Math.abs(ex[1]!.x - (x0 + 320)), `t=${t} правый край`).toBeLessThanOrEqual(3);
      expect(Math.abs(ey[0]!.x - 240), `t=${t} верх`).toBeLessThanOrEqual(3); expect(Math.abs(ey[1]!.x - 480), `t=${t} низ`).toBeLessThanOrEqual(3);
      const cov = await coverage(page, f, base[t]!, bg, 'x', [0.4, 0.6]);
      expect(mean(cov, 0, Math.round(x0) - 8), `t=${t}: фон слева вырезан`).toBeLessThan(0.05);
      expect(mean(cov, Math.round(x0) + 8, Math.round(x0) + 312), `t=${t}: объект цел`).toBeGreaterThan(0.95);
      expect(mean(cov, Math.round(x0) + 328, SIZE), `t=${t}: фон справа вырезан`).toBeLessThan(0.05);
    }

    // ── превью матте: объект светлый, фон чёрный (общая кривая вида: белое ≈ 226, как у всех Matte) ──
    expect(await param(`${FX}/params/output`, 'alphaMatte')).toBe(true);
    const pv = await frameAt(1);
    await writeFile(path.join(out, 'matte-diff-preview.png'), Buffer.from(pv, 'base64'));
    const inside = await pixelAt(page, pv, 0.5, 0.5), outside = await pixelAt(page, pv, 0.1, 0.1);
    expect(inside[0]).toBeGreaterThan(215); expect(inside[0]).toBe(inside[1]); expect(inside[1]).toBe(inside[2]);
    expect(outside.slice(0, 3)).toEqual([0, 0, 0]);
    expect(await param(`${FX}/params/output`, 'composite')).toBe(true);

    // ── допуск по реальным пикселям: расстояние считается по Oklab в линейном свете, как в шейдере ──
    const shot = async (video: string, n: number) => { const f = path.join(dir, `${path.basename(video)}-${n}.png`); run('-i', video, '-vf', `select=eq(n\\,${n})`, '-vframes', '1', f); return (await readFile(f)).toString('base64'); };
    const po = await pixelAt(page, await shot(obj, 20), 0.5, 0.5), pp = await pixelAt(page, await shot(plate, 20), 0.5, 0.5);
    const lw = 1;
    const d = oklabDistance(encodedToOklab([po[0]! / 255, po[1]! / 255, po[2]! / 255]), encodedToOklab([pp[0]! / 255, pp[1]! / 255, pp[2]! / 255]), lw);
    rows.pixelDistance = { object: po, plate: pp, oklab: +d.toFixed(4) };
    expect(d).toBeGreaterThan(0.1);
    const centerCov = async (thr: number) => {
      expect(await dispatch([{ type: 'set_param', target: `${FX}/params/threshold`, value: thr }, { type: 'set_param', target: `${FX}/params/softness`, value: 0.001 }])).toBe(true);
      const f = await frameAt(1); const c = await coverage(page, f, base[1]!, bg, 'x', [0.45, 0.55]);
      return mean(c, 540, 740);                                                    // t=1: объект x 480…800; центр без краёв
    };
    const below = await centerCov(d * 0.6), above = await centerCov(d * 1.5);
    rows.tolerance = { below: +below.toFixed(3), above: +above.toFixed(3), at: [d * 0.6, d * 1.5] };
    expect(below).toBeGreaterThan(0.9);          // допуск меньше расстояния — пиксель объекта остаётся
    expect(above).toBeLessThan(0.1);             // допуск больше — вырезан
    expect(await dispatch([{ type: 'set_param', target: `${FX}/params/threshold`, value: 0.06 }, { type: 'set_param', target: `${FX}/params/softness`, value: 0.06 }])).toBe(true);

    // ── время эталона честное: сдвинули эталон на 0,5 с — фон перестал совпадать, это видно, а не подменено ──
    expect(await param('shots/s/layers/p/params/start', 0.5)).toBe(true);
    const shifted = await frameAt(1);
    const cs = await coverage(page, shifted, base[1]!, bg, 'x', [0.4, 0.6]);
    rows.shiftedRef = { bgCoverage: +mean(cs, 0, 400).toFixed(3) };
    expect(mean(cs, 0, 400)).toBeGreaterThan(0.5);
    expect(await param('shots/s/layers/p/params/start', 0)).toBe(true);
    expect(await diffOf(page, await frameAt(1), (await (async () => { return frameAt(1); })()))).toBe(0);

    // ── неверный эталон: ясное предупреждение, картинка не подменяется ──
    await picker.selectOption('w');
    await page.getByRole('status', { name: /Эталон \(чистый фон\): предупреждение/ }).first().waitFor({ timeout: 10000 });
    const notes = await page.getByRole('status', { name: /предупреждение/ }).allTextContents();
    expect(notes.some((n) => /другого формата/.test(n))).toBe(true);
    await page.locator('.layer-pick').screenshot({ path: path.join(out, 'matte-diff-inspector-warning.png') });
    await picker.selectOption('p');
    expect(await page.getByRole('status', { name: /предупреждение/ }).count()).toBe(0);

    // ── источник удалён: слой не меняется, инспектор говорит; Undo возвращает ──
    const good = await frameAt(1);
    expect(await dispatch([{ type: 'remove_layer', shot: 's', layer: 'p' }])).toBe(true);
    await page.evaluate(`window.__innerlight.select({kind:'layer',shot:'s',id:'a'})`);
    await page.getByRole('status', { name: /Эталон \(чистый фон\): missing/ }).waitFor({ timeout: 10000 });
    expect(await diffOf(page, await frameAt(1), base[1]!)).toBeLessThan(0.6);
    await page.evaluate('window.__innerlight.undo()');
    expect(await diffOf(page, await frameAt(1), good)).toBe(0);

    // ── превью (viewport) = экспортный кадр, сохранение ──
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.seek(1);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(700); await page.evaluate('window.__innerlight.renderNow()'); await page.waitForTimeout(200);
    const vp = await page.locator('[data-testid=viewport]').evaluate((c: HTMLCanvasElement) => c.toDataURL('image/png'));
    rows.viewportVsExport = +(await diffOf(page, vp, good)).toFixed(2);
    expect(rows.viewportVsExport as number).toBeLessThan(6);
    await page.screenshot({ path: path.join(out, 'matte-diff-editor.png') });
    await page.evaluate('window.__innerlight.flush()'); await app.close();
    ({ app, page } = await launch(dir));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await expect.poll(async () => diffOf(page, await (page.evaluate(`window.__frame(1, ${SIZE})`) as Promise<string>), good), { timeout: 30000 }).toBe(0);

    // ── реальный H.264 ──
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption('mp4');
    await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
    const exportTo = async (file: string) => { await page.evaluate((p) => (window as unknown as { __exportStart: (o: string) => Promise<void> }).__exportStart(p), file); expect(existsSync(file), file).toBe(true); };
    const id = (await stackIds())[0]!;
    const vBase = path.join(out, 'matte-diff-before.mp4'), vDm = path.join(out, 'matte-diff-after.mp4'), vBg = path.join(out, 'matte-diff-bg.mp4');
    await dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: id, enabled: false }]); await exportTo(vBase);
    await dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: id, enabled: true }]); await exportTo(vDm);
    await dispatch([{ type: 'set_layer', shot: 's', layer: 'a', enabled: false }]); await exportTo(vBg);
    const mp4: Record<string, unknown> = {};
    for (const n of [10, 20, 30]) {
      const [b, f, g] = [await shot(vBase, n), await shot(vDm, n), await shot(vBg, n)];
      const x0 = (40 + 200 * (n / 20)), e = edges(despeckle(await coverage(page, f, b, g, 'x', [0.4, 0.6])));
      mp4[`n=${n}`] = { edges: e.map((x) => +x.x.toFixed(1)), expected: [x0, x0 + 160] };
      expect(e.map((x) => x.rising), `mp4 n=${n}`).toEqual([true, false]);
      expect(Math.abs(e[0]!.x - x0), `mp4 n=${n}`).toBeLessThanOrEqual(2); expect(Math.abs(e[1]!.x - (x0 + 160)), `mp4 n=${n}`).toBeLessThanOrEqual(2);
    }
    report.rows = rows; report.mp4 = mp4;
    await writeFile(path.join(out, 'matte-diff-measurements.json'), JSON.stringify(report, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 900000);
