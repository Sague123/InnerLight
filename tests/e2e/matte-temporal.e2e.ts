/**
 * Приёмка 25A (пункт 4) — слой-карта в Motion Blur и Echo, и метка «превью / финал» у Distortion (Electron, SwiftShader — программный
 * рендерер, не физический GPU).
 *  • Displacement Map до Motion Blur читает слой-карту в момент КАЖДОЙ выборки затвора: кадр с MB = взвешенное среднее кадров, отрисованных в моменты выборок.
 *  • С Echo карта читается в текущий момент и сдвигает весь составной кадр; Motion Blur/Echo у самого слоя-карты в роли источника не применяются (и инспектор об этом говорит).
 *  • Значок «Distortion ≈ превью / точный кадр» появляется у кадров с отличающимся превью, «Точный кадр» строится как экспорт и значок становится зелёным.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { temporalTaps } from '../../src/core/motion/temporal.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { averageOf, averageSceneLinear, diffOf, ENC, run, shiftOf } from './matte-helpers.js';
import { launch, out } from './launch.js';

const SIZE = 1280, SCALE = 720 / 1080;

it('слой-карта в Motion Blur и Echo; метка превью/финал у Distortion', async () => {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-tmap-'));
  const src = path.join(dir, 'src.mp4'), fast = path.join(dir, 'fast.mp4'), slow = path.join(dir, 'slow.mp4');
  run('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=20:d=2', ...ENC, src);
  // карта: R меняется со временем файла; «быстрая» — 4 Гц (внутри окна затвора заметно меняется), «медленная» — 0,25 Гц (R(1 с) = 228)
  const mapVf = (f: number) => `format=rgb24,geq=r='128+100*sin(2*PI*${f}*T)':g=128:b=128,format=yuv420p`;
  run('-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=20:d=2', '-vf', mapVf(4), ...ENC, fast);
  run('-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=20:d=2', '-vf', mapVf(0.25), ...ENC, slow);
  const media = (id: string, file: string) => ({ type: 'add_media', media: { id, name: id, file, kind: 'video', w: 640, h: 360, dur: 2, fps: 20, alpha: false, audio: false } });
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    media('msrc', src), media('mfast', fast), media('mslow', slow),
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'Картинка', type: 'media', source: 'media:msrc', params: { fit: 'fill' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'f', name: 'Карта быстрая', type: 'media', source: 'media:mfast', params: { fit: 'fill', guide: true } } },
    { type: 'add_layer', shot: 's', layer: { id: 'm', name: 'Карта медленная', type: 'media', source: 'media:mslow', params: { fit: 'fill', guide: true } } },
  ] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0);
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const rows: Record<string, unknown> = {};
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    const dispatch = (c: unknown[]) => page.evaluate((x) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(x), c);
    const frameAt = (t: number) => page.evaluate(`window.__frame(${t}, ${SIZE})`) as Promise<string>;
    const stack = (id: string, enabled: boolean) => dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: id, enabled }]);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.setPreviewQuality('full')})(window.__innerlight)`);
    await expect.poll(async () => diffOf(page, await frameAt(0.5), await frameAt(0.5)), { timeout: 30000 }).toBe(0);
    await page.waitForTimeout(800);

    // ── Motion Blur: карта читается в момент каждой выборки ──
    const SHUTTER = { shutterAngle: 360, shutterPhase: -180, samples: 8, intensity: 1 };
    expect(await dispatch([
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm', type: 'displacementMap', params: { reference: 'f', amount: 40 } } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'mb', type: 'motionBlur', params: SHUTTER } },
    ])).toBe(true);
    const T = 1.05;   // быстрая карта: R(1,05 с) ≈ 223, внутри окна затвора она заметно меняется
    const taps = temporalTaps(SHUTTER, { fps: 20, duration: 2, quality: 'final', globalShutter: false }, T);
    expect(taps.identity).toBe(false); expect(taps.times.length).toBe(8);
    const blurred = await frameAt(T);
    await writeFile(path.join(out, 'tmap-mb-blurred.png'), Buffer.from(blurred, 'base64'));
    expect(await stack('mb', false)).toBe(true);
    const single = await frameAt(T);
    const perTap: string[] = []; for (const tk of taps.times) perTap.push(await frameAt(tk));
    const avg = await averageSceneLinear(page, perTap, taps.weights);
    rows.displayAverageVsMb = +(await diffOf(page, blurred, await averageOf(page, perTap, taps.weights))).toFixed(3);   // для справки: среднее по значениям экрана
    await writeFile(path.join(out, 'tmap-mb-average-of-taps.png'), Buffer.from(avg, 'base64'));
    rows.mbVsAverage = +(await diffOf(page, blurred, avg)).toFixed(3);
    rows.mbVsSingle = +(await diffOf(page, blurred, single)).toFixed(3);
    rows.tapSpread = +(await diffOf(page, perTap[0]!, perTap[perTap.length - 1]!)).toFixed(3);
    rows.avgVsSingle = +(await diffOf(page, avg, single)).toFixed(3);
    expect(rows.tapSpread as number, 'карта действительно меняется внутри окна затвора').toBeGreaterThan(2);
    expect(rows.mbVsAverage as number, 'MB = среднее кадров в моменты выборок').toBeLessThan(1.2);
    expect(rows.mbVsSingle as number, 'MB отличается от одного кадра в момент t').toBeGreaterThan(rows.mbVsAverage as number * 2);
    // та же карта ПОСЛЕ Motion Blur читается один раз в момент t по уже размытому кадру — картинка другая
    expect(await stack('mb', true)).toBe(true); expect(await dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: 'dm', enabled: false }])).toBe(true);
    const mbOnly = await frameAt(T);
    expect(await dispatch([{ type: 'remove_stack', target: 'shots/s/layers/a', item: 'dm' }])).toBe(true);
    expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm2', type: 'displacementMap', params: { reference: 'f', amount: 40 } } }])).toBe(true);
    const after = await frameAt(T);
    rows.mapAfterMb = +(await diffOf(page, after, blurred)).toFixed(3);
    expect(rows.mapAfterMb as number).toBeGreaterThan(1.5);
    expect(await diffOf(page, after, mbOnly)).toBeGreaterThan(1.5);                // эффект действует и после размытия
    expect(await dispatch([{ type: 'remove_stack', target: 'shots/s/layers/a', item: 'dm2' }, { type: 'remove_stack', target: 'shots/s/layers/a', item: 'mb' }])).toBe(true);

    // ── Echo: карта читается в текущий момент и сдвигает весь составной кадр ──
    expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'ec', type: 'echo', params: { copies: 2, delay: 0.05 } } }])).toBe(true);
    const echoOnly = await frameAt(1);
    expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm3', type: 'displacementMap', params: { reference: 'm', amount: 40 } } }])).toBe(true);
    const echoMap = await frameAt(1);
    await writeFile(path.join(out, 'tmap-echo-map.png'), Buffer.from(echoMap, 'base64'));
    const want = 2 * (228 / 255 - 0.5) * 40 * SCALE;
    const sh = await shiftOf(page, echoMap, echoOnly, [0.05, 0.95, 0.1, 0.9]);
    rows.echoShift = { measured: sh.shift, expected: +want.toFixed(1), err: sh.err, zero: sh.zeroErr };
    expect(Math.abs(sh.shift - want)).toBeLessThanOrEqual(3);
    expect(sh.zeroErr).toBeGreaterThan(sh.err * 2);

    // ── у слоя-карты свои Motion Blur/Echo: в роли источника не применяются, и об этом сказано ──
    await page.evaluate(`window.__innerlight.select({kind:'layer',shot:'s',id:'a'})`);
    await page.locator('.dv-tab', { hasText: /^Эффекты$/ }).click();
    await page.locator('.fxname', { hasText: /^Displacement Map$/ }).click();
    expect(await page.getByRole('status', { name: /Слой-карта: (предупреждение|примечание)/ }).filter({ hasText: /Echo: слой-источник читается в текущий момент/ }).count()).toBe(1);
    const plain = await frameAt(1);
    expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/m', item: { id: 'e2', type: 'echo', params: { copies: 4, delay: 0.08 } } }])).toBe(true);
    expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/m', item: { id: 'mb2', type: 'motionBlur', params: SHUTTER } }])).toBe(true);
    expect(await diffOf(page, await frameAt(1), plain)).toBe(0);                  // Motion Blur слоя-карты тоже не применяется (и не тащит выборок: см. temporalTimes)
    await page.getByRole('status', { name: /Слой-карта: предупреждение/ }).filter({ hasText: /слоя-источника включены Motion Blur или Echo/ }).waitFor({ timeout: 10000 });
    await page.locator('.layer-pick').first().screenshot({ path: path.join(out, 'tmap-inspector-notes.png') });
    expect(await dispatch([{ type: 'remove_stack', target: 'shots/s/layers/m', item: 'e2' }, { type: 'remove_stack', target: 'shots/s/layers/m', item: 'mb2' }, { type: 'remove_stack', target: 'shots/s/layers/a', item: 'ec' }])).toBe(true);

    // ── метка «превью / финал» ──
    const badge = page.getByTestId('distortion-quality');
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.seek(1);m.setPreviewQuality('full');m.renderNow()})(window.__innerlight)`);
    await badge.waitFor({ timeout: 10000 });
    expect(await badge.textContent()).toMatch(/^Distortion ≈ превью \(сглаживание ×1 вместо ×2\) · Точный кадр$/);
    await page.screenshot({ path: path.join(out, 'tmap-badge-preview.png') });
    await frameAt(1);
    expect(await page.evaluate('window.__fxStats().quality'), '__frame (снимки Claude, экспорт) всегда строят Distortion в финальном качестве').toBe('final');
    await badge.click();
    await expect.poll(() => badge.textContent(), { timeout: 60000 }).toBe('Distortion: точный кадр (как в экспорте)');
    await page.screenshot({ path: path.join(out, 'tmap-badge-final.png') });
    await page.evaluate(`window.__innerlight.seek(1.5)`);                         // другой момент — точный кадр устарел, метка вернулась
    await expect.poll(() => badge.textContent(), { timeout: 10000 }).toMatch(/превью/);
    expect(await dispatch([{ type: 'remove_stack', target: 'shots/s/layers/a', item: 'dm3' }])).toBe(true);
    await page.waitForTimeout(500);
    expect(await badge.count()).toBe(0);                                          // эффекта Distortion нет — метки нет
    await writeFile(path.join(out, 'tmap-measurements.json'), JSON.stringify(rows, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 900000);
