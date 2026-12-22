/**
 * Приёмка 25A — Track Matte на реальном H.264 (Electron, SwiftShader — программный рендерер, не физический GPU).
 * Слой-матте выбирается в инспекторе; режимы Alpha/Luma и инверсия; источник скрывается «Только как источник»;
 * совпадение координат, масштаба и времени (в т.ч. реверс, стоп-кадр, ускорение по ключам); удаление источника, цикл, Undo, сохранение;
 * превью = экспортный кадр; настоящий экспорт MP4.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { coverage, diffOf, edges, ENC, mean, pixelAt, run } from './matte-helpers.js';
import { launch, out } from './launch.js';

const SIZE = 1280;     // __frame(t, 1280): кадр 1280×720 при проекте 640×360 (масштаб 2)

it('Track Matte: слой в инспекторе, Alpha/Luma, инверсия, скрытие источника, координаты, время (реверс, стоп-кадр, ускорение), Undo, экспорт', async () => {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-tm-'));
  const src = path.join(dir, 'src.mp4'), edge = path.join(dir, 'edge.mp4'), patch = path.join(dir, 'patch.mp4');
  run('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=20:d=2', ...ENC, src);
  // матте-видео: белое слева от линии, которая едет вправо со временем файла (x = W·T/2), чёрное справа; в пределах «легального» диапазона 16…235
  run('-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=20:d=2', '-vf', "format=yuv420p,geq=lum='if(lt(X,640*T/2),235,16)':cb=128:cr=128", ...ENC, edge);
  // 320×180 по центру 640×360 (fit: none): альфа = 1 внутри, 0 снаружи
  run('-f', 'lavfi', '-i', 'color=c=0x808080:s=320x180:r=20:d=2', ...ENC, patch);
  const media = (id: string, file: string, w: number, h: number) => ({ type: 'add_media', media: { id, name: id, file, kind: 'video', w, h, dur: 2, fps: 20, alpha: false, audio: false } });
  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    media('msrc', src, 640, 360), media('medge', edge, 640, 360), media('mpatch', patch, 320, 180),
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'Картинка', type: 'media', source: 'media:msrc', params: { fit: 'fill' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'm', name: 'Матте', type: 'media', source: 'media:mpatch', params: { fit: 'none' } } },
    { type: 'add_layer', shot: 's', layer: { id: 'e', name: 'Линия', type: 'media', source: 'media:medge', params: { fit: 'fill', guide: true } } },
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

    // базовые кадры: картинка без матте (base) и фон (картинка выключена)
    expect(await param('shots/s/layers/m/params/guide', true)).toBe(true);
    const base: Record<number, string> = {}; for (const t of [0.5, 1, 1.5]) base[t] = await frameAt(t);
    expect(await dispatch([{ type: 'set_layer', shot: 's', layer: 'a', enabled: false }])).toBe(true);
    const bg = await frameAt(1);
    expect(await dispatch([{ type: 'set_layer', shot: 's', layer: 'a', enabled: true }])).toBe(true);
    expect(await diffOf(page, base[1]!, bg)).toBeGreaterThan(20);                 // фон и картинка различимы

    // ── добавление через интерфейс; без выбранного слоя эффект тождествен, инспектор объясняет почему ──
    const seq0 = await page.evaluate('window.__innerlight.store.seq') as number;
    await page.getByRole('button', { name: 'Добавить эффект: Картинка' }).click();
    await page.getByRole('searchbox', { name: 'Добавить эффект: Картинка: поиск' }).fill('Track');
    await page.getByRole('option', { name: /Track Matte/ }).click();
    expect(await page.evaluate('window.__innerlight.store.seq')).toBe(seq0 + 1);
    const [tm] = await stackIds();
    const FX = `shots/s/layers/a/stack/${tm}`;
    expect(await diffOf(page, await frameAt(1), base[1]!)).toBeLessThan(0.6);
    const picker = page.getByRole('combobox', { name: 'Слой-матте' });
    await picker.waitFor();
    expect(await picker.locator('option').allTextContents()).toEqual(['— не выбран —', 'Матте · только источник', 'Линия · только источник']);
    await page.getByRole('status', { name: /Слой-матте: empty/ }).waitFor({ timeout: 10000 });
    await picker.scrollIntoViewIfNeeded();
    await page.locator('.layer-pick').screenshot({ path: path.join(out, 'matte-track-inspector-empty.png') });

    // ── Alpha: центральный патч 320×180 из 640×360 → в кадре 1280×720 окно x 320…960, y 180…540 ──
    await picker.selectOption('m');
    expect(await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack[0].params.reference.value`)).toBe('m');
    expect(await page.getByRole('status', { name: /Слой-матте/ }).count()).toBe(0);
    expect(await param(`${FX}/params/mode`, 'alpha')).toBe(true);
    const alpha = await frameAt(1);
    await writeFile(path.join(out, 'matte-track-alpha.png'), Buffer.from(alpha, 'base64'));
    const ex = edges(await coverage(page, alpha, base[1]!, bg, 'x', [0.45, 0.55])), ey = edges(await coverage(page, alpha, base[1]!, bg, 'y', [0.45, 0.55]));
    report.alphaEdges = { x: ex, y: ey };
    expect(ex.map((e) => e.rising)).toEqual([true, false]); expect(ey.map((e) => e.rising)).toEqual([true, false]);
    for (const [got, want] of [[ex[0]!.x, 320], [ex[1]!.x, 960], [ey[0]!.x, 180], [ey[1]!.x, 540]] as const) expect(Math.abs(got - want), `край ${got} ≠ ${want}`).toBeLessThanOrEqual(2);
    // внутри окна — ровно картинка, снаружи — ровно фон
    expect(await pixelAt(page, alpha, 0.5, 0.5)).toEqual(await pixelAt(page, base[1]!, 0.5, 0.5));
    expect(await pixelAt(page, alpha, 0.1, 0.1)).toEqual(await pixelAt(page, bg, 0.1, 0.1));

    // ── инверсия: окно ↔ снаружи; сумма двух результатов восстанавливает картинку над фоном ──
    expect(await param(`${FX}/params/invert`, true)).toBe(true);
    const inv = await frameAt(1);
    await writeFile(path.join(out, 'matte-track-alpha-invert.png'), Buffer.from(inv, 'base64'));
    expect(await pixelAt(page, inv, 0.5, 0.5)).toEqual(await pixelAt(page, bg, 0.5, 0.5));
    expect(await pixelAt(page, inv, 0.1, 0.1)).toEqual(await pixelAt(page, base[1]!, 0.1, 0.1));
    const ix = edges(await coverage(page, inv, base[1]!, bg, 'x', [0.45, 0.55]));
    expect(ix.map((e) => e.rising)).toEqual([false, true]);
    expect(Math.abs(ix[0]!.x - 320)).toBeLessThanOrEqual(2); expect(Math.abs(ix[1]!.x - 960)).toBeLessThanOrEqual(2);
    expect(await param(`${FX}/params/invert`, false)).toBe(true);

    // ── Matte preview (output) и Original ──
    expect(await param(`${FX}/params/output`, 'alphaMatte')).toBe(true);
    const prev = await frameAt(1);
    await writeFile(path.join(out, 'matte-track-preview.png'), Buffer.from(prev, 'base64'));
    // белое матте проходит общую кривую вида (ACES: 1,0 → ≈226), как у всех режимов Matte в Keying; важно — оно ровное и серое, не цветное
    const white = await pixelAt(page, prev, 0.5, 0.5);
    expect(white[0]).toBeGreaterThan(215); expect(white[0]).toBe(white[1]); expect(white[1]).toBe(white[2]);
    expect((await pixelAt(page, prev, 0.1, 0.1)).slice(0, 3)).toEqual([0, 0, 0]);
    expect(await param(`${FX}/params/output`, 'original')).toBe(true);
    expect(await diffOf(page, await frameAt(1), base[1]!)).toBeLessThan(0.6);
    expect(await param(`${FX}/params/output`, 'composite')).toBe(true);

    // ── Luma: линия едет по времени файла матте-видео x = 1280·T/2; белое слева ──
    expect(await param(`${FX}/params/reference`, 'e')).toBe(true);
    expect(await param(`${FX}/params/mode`, 'luma')).toBe(true);
    // источник скрыт «Только как источник»: без флага слой-матте остаётся в кадре (он за картинкой и виден там, где картинка вырезана)
    expect(await param(`${FX}/params/invert`, true)).toBe(true);        // с инверсией вырезается белая (левая) часть — за ней лежит светлая картинка слоя-матте
    const hidden = await frameAt(1);
    expect(await param('shots/s/layers/e/params/guide', false)).toBe(true);
    const shownE = await frameAt(1);
    expect(await diffOf(page, shownE, hidden)).toBeGreaterThan(5);
    await writeFile(path.join(out, 'matte-track-source-shown.png'), Buffer.from(shownE, 'base64'));
    expect(await param('shots/s/layers/e/params/guide', true)).toBe(true);
    expect(await diffOf(page, await frameAt(1), hidden)).toBe(0);
    expect(await param(`${FX}/params/invert`, false)).toBe(true);
    const lumaEdge = async (t: number, b: string) => {
      const f = await frameAt(t); const e = edges(await coverage(page, f, b, bg, 'x', [0.1, 0.9]));
      return { f, e };
    };
    const rows: Record<string, unknown> = {};
    for (const t of [0.5, 1, 1.5]) {
      const { f, e } = await lumaEdge(t, base[t]!);
      await writeFile(path.join(out, `matte-track-luma-${t}.png`), Buffer.from(f, 'base64'));
      rows[`luma t=${t}`] = { edge: e[0]?.x, expected: SIZE * t / 2 };
      expect(e.length, `t=${t}`).toBe(1);
      expect(e[0]!.rising, `t=${t}`).toBe(false);
      expect(Math.abs(e[0]!.x - SIZE * t / 2), `t=${t}`).toBeLessThanOrEqual(4);
    }

    // ── время матте: стоп-кадр, реверс, ускорение по ключам; ожидание берём из Frame ядра (не из копии формулы) ──
    const docJson = async () => JSON.parse(await page.evaluate('JSON.stringify(window.__innerlight.doc)'));
    const fileTime = async (t: number) => frameShot(evaluate(await docJson(), t), 's')!.layers.find((l) => l.id === 'e')!.time!;
    const check = async (label: string, ts: number[]) => {
      for (const t of ts) {
        const T = await fileTime(t), want = Math.floor(Math.min(Math.max(T, 0), 2) * 20 + 1e-3) / 20 * SIZE / 2;   // видео 20 к/с: берётся кадр файла не позже момента T (шаг линии 32 px)
        const base2 = await frameAt(t);   // кадр с эффектом; базу берём по coverage относительно ровного слоя a
        void base2;
        const { e } = await lumaEdge(t, base[1]!);
        rows[`${label} t=${t}`] = { fileTime: +T.toFixed(3), expectedEdge: +want.toFixed(1), edge: e[0]?.x };
        if (want > 8 && want < SIZE - 8) { expect(e.length, `${label} t=${t}`).toBe(1); expect(Math.abs(e[0]!.x - want), `${label} t=${t}: край ${e[0]?.x}, ожидали ${want}`).toBeLessThanOrEqual(5); }
      }
    };
    // стоп-кадр: скорость 0, начало в файле 1,0 → линия на 640 во все моменты
    expect(await param('shots/s/layers/e/params/start', 1)).toBe(true);
    expect(await param('shots/s/layers/e/params/speed', 0)).toBe(true);
    await check('freeze', [0.3, 1.2, 1.8]);
    // реверс: скорость −100 %, начало 1,8 → T = 1,8 − t
    expect(await param('shots/s/layers/e/params/start', 1.8)).toBe(true);
    expect(await param('shots/s/layers/e/params/speed', -100)).toBe(true);
    await check('reverse', [0.4, 1, 1.5]);
    // ускорение: 100 % → 200 % за секунду (по ключам), начало 0
    expect(await param('shots/s/layers/e/params/start', 0)).toBe(true);
    expect(await dispatch([{ type: 'set_key', target: 'shots/s/layers/e/params/speed', key: { time: { s: 0 }, v: 100 } }, { type: 'set_key', target: 'shots/s/layers/e/params/speed', key: { time: { s: 1 }, v: 200 } }])).toBe(true);
    await check('ramp', [0.5, 0.8, 1]);
    expect(((rows['ramp t=0.8'] as { fileTime: number }).fileTime)).toBeGreaterThan(0.8);       // ускорение действительно ушло вперёд от обычного времени
    // вернуть как было
    for (let i = 0; i < 6; i++) await page.evaluate('window.__innerlight.undo()');
    expect(await page.evaluate(`JSON.stringify(window.__innerlight.doc.shots[0].layers.find(l=>l.id==='e').params.speed ?? null)`)).not.toContain('"keys":[{');

    // ── превью (viewport) совпадает с экспортным кадром ──
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.seek(1);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(700); await page.evaluate('window.__innerlight.renderNow()'); await page.waitForTimeout(200);
    const exact = await frameAt(1);
    const vp = await page.locator('[data-testid=viewport]').evaluate((c: HTMLCanvasElement) => c.toDataURL('image/png'));
    rows.viewportVsExport = +(await diffOf(page, vp, exact)).toFixed(2);
    expect(rows.viewportVsExport as number).toBeLessThan(6);
    await page.screenshot({ path: path.join(out, 'matte-track-editor.png') });

    // ── HDR и premultiplied: яркость выше 1 проходит через Track Matte без обрезки (экспозиция +2 → матте → экспозиция −2 даёт то же, что без матте) ──
    expect(await dispatch([
      { type: 'set_layer', shot: 's', layer: 'a', enabled: false },
      { type: 'add_layer', shot: 's', layer: { id: 'h', name: 'HDR', type: 'media', source: 'media:msrc', params: { fit: 'fill' } } },
      { type: 'add_stack', target: 'shots/s/layers/h', item: { id: 'up', type: 'grade', params: { exposure: 2 } } },
      { type: 'add_stack', target: 'shots/s/layers/h', item: { id: 'tmh', type: 'trackMatte', params: { reference: 'e', mode: 'alpha' } } },
      { type: 'add_stack', target: 'shots/s/layers/h', item: { id: 'down', type: 'grade', params: { exposure: -2 } } },
    ])).toBe(true);
    const hdrWith = await frameAt(1);
    expect(await dispatch([{ type: 'set_stack', target: 'shots/s/layers/h', item: 'tmh', enabled: false }])).toBe(true);
    const hdrWithout = await frameAt(1);
    rows.hdrRoundTrip = +(await diffOf(page, hdrWith, hdrWithout)).toFixed(3);
    expect(rows.hdrRoundTrip as number).toBeLessThan(0.8);                         // шум 8↔16 бит, не обрезка
    expect(await dispatch([{ type: 'set_stack', target: 'shots/s/layers/h', item: 'up', enabled: false }, { type: 'set_stack', target: 'shots/s/layers/h', item: 'tmh', enabled: true }])).toBe(true);
    expect(await diffOf(page, await frameAt(1), hdrWithout)).toBeGreaterThan(5);   // контроль: без первого подъёма «−2» тот же кадр заметно темнее — тест чувствителен к обрезке
    expect(await dispatch([{ type: 'remove_layer', shot: 's', layer: 'h' }, { type: 'set_layer', shot: 's', layer: 'a', enabled: true }])).toBe(true);

    // ── удаление источника, цикл, Undo ──
    const withM = await frameAt(1);
    expect(await param(`${FX}/params/reference`, 'm')).toBe(true); expect(await param(`${FX}/params/mode`, 'alpha')).toBe(true);
    expect(await dispatch([{ type: 'remove_layer', shot: 's', layer: 'm' }])).toBe(true);
    await page.evaluate(`window.__innerlight.select({kind:'layer',shot:'s',id:'a'})`);
    await page.getByRole('status', { name: /Слой-матте: missing/ }).waitFor({ timeout: 10000 });
    await page.getByRole('combobox', { name: 'Слой-матте' }).scrollIntoViewIfNeeded();
    await page.locator('.layer-pick').screenshot({ path: path.join(out, 'matte-track-inspector-missing.png') });
    expect(await diffOf(page, await frameAt(1), base[1]!)).toBeLessThan(0.6);       // источника нет — слой не меняется, без «скрытых подмен»
    await page.evaluate('window.__innerlight.undo()');
    expect(await diffOf(page, await frameAt(1), alpha)).toBe(0);
    void withM;
    expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/m', item: { id: 'back', type: 'trackMatte', params: { reference: 'a' } } }])).toBe(true);
    await page.getByRole('status', { name: /Слой-матте: cycle/ }).waitFor({ timeout: 10000 });
    expect(await diffOf(page, await frameAt(1), base[1]!)).toBeLessThan(0.6);       // цикл: оба эффекта тождественны, без зависания
    await page.evaluate('window.__innerlight.undo()');
    expect(await diffOf(page, await frameAt(1), alpha)).toBe(0);

    // ── сохранение и повторное открытие ──
    const keep = await frameAt(1);
    await page.evaluate('window.__innerlight.flush()'); await app.close();
    ({ app, page } = await launch(dir));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await expect.poll(async () => diffOf(page, await (page.evaluate(`window.__frame(1, ${SIZE})`) as Promise<string>), keep), { timeout: 30000 }).toBe(0);

    // ── реальный H.264: край окна и край линии в экспортированных кадрах ──
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption('mp4');
    await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
    const exportTo = async (file: string) => { await page.evaluate((p) => (window as unknown as { __exportStart: (o: string) => Promise<void> }).__exportStart(p), file); expect(existsSync(file), file).toBe(true); };
    const png = async (video: string, n: number) => { const f = path.join(dir, `${path.basename(video)}-${n}.png`); run('-i', video, '-vf', `select=eq(n\\,${n})`, '-vframes', '1', f); return (await readFile(f)).toString('base64'); };
    const id = (await stackIds())[0]!;
    const vBase = path.join(out, 'matte-track-before.mp4'), vTm = path.join(out, 'matte-track-after.mp4'), vBg = path.join(out, 'matte-track-bg.mp4');
    await dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: id, enabled: false }]); await exportTo(vBase);
    await dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: id, enabled: true }]); await exportTo(vTm);
    await dispatch([{ type: 'set_layer', shot: 's', layer: 'a', enabled: false }]); await exportTo(vBg);
    const mp4: Record<string, unknown> = {};
    for (const n of [10, 30]) {
      const [b, f, g] = [await png(vBase, n), await png(vTm, n), await png(vBg, n)];
      const e = edges(await coverage(page, f, b, g, 'x', [0.45, 0.55])), W = 640;
      mp4[`n=${n}`] = e;
      expect(e.map((x) => x.rising), `mp4 n=${n}`).toEqual([true, false]);
      expect(Math.abs(e[0]!.x - W * 0.25), `mp4 n=${n}`).toBeLessThanOrEqual(2); expect(Math.abs(e[1]!.x - W * 0.75), `mp4 n=${n}`).toBeLessThanOrEqual(2);
    }
    report.rows = rows; report.mp4 = mp4;
    await writeFile(path.join(out, 'matte-track-measurements.json'), JSON.stringify(report, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 900000);
