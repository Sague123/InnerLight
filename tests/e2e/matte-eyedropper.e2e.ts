/**
 * Приёмка 25A — пипетка Chroma/Color Key (Electron, SwiftShader — программный рендерер, не физический GPU).
 * Цвет берётся из слоя ДО эффекта, по клику во вьюпорте при любом зуме и сдвиге, в sRGB-кодировке keyColor; одна запись истории, Esc и прозрачные точки ничего не меняют.
 */
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { pixelAt, run } from './matte-helpers.js';
import { launch, openTab, out } from './launch.js';

const hexOf = (c: number[]) => `#${c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;

it('Пипетка: клик по кадру пишет цвет слоя до эффекта, верно при зуме и сдвиге, одним Undo', async () => {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-eye-'));
  const clip = path.join(dir, 'quads.mp4');
  // четыре плоских цвета: слева сверху — зелёный фон, справа сверху — синий, снизу — жёлтый и малиновый; цвета в BT.709 помечены явно
  const vf = "format=rgb24,geq=r='if(lt(Y,180),if(lt(X,320),0,40),if(lt(X,320),230,200))':g='if(lt(Y,180),if(lt(X,320),177,80),if(lt(X,320),200,60))':b='if(lt(Y,180),if(lt(X,320),64,220),if(lt(X,320),20,160))',scale=out_color_matrix=bt709:out_range=tv,format=yuv420p";
  run('-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=20:d=2', '-vf', vf, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-g', '1', '-t', '2', clip);
  const png = path.join(dir, 'f.png'); run('-i', clip, '-vframes', '1', png);
  const decoded = (await readFile(png)).toString('base64');
  const QUADS = { TL: [0.25, 0.25], TR: [0.75, 0.25], BL: [0.25, 0.75], BR: [0.75, 0.75] } as const;
  const truth: Record<string, number[]> = {};

  const st = new Store(createProject({ duration: 2, fps: 20, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'q', name: 'q', file: clip, kind: 'video', w: 640, h: 360, dur: 2, fps: 20, alpha: false, audio: false } },
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'Кадр', type: 'media', source: 'media:q', params: { fit: 'fill' } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'ka', type: 'chromaKey', params: { keyColor: '#00B140' } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'gr', type: 'grade', params: { saturation: 0 } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'kb', type: 'colorKey', params: { keyColor: '#00FF00' } } },
  ] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0);
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const report: Record<string, unknown> = {};
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    // эталон — как этот же файл декодирует сам Chromium приложения (видео-элемент → canvas, sRGB), а не ffmpeg: матрицы YUV у них могут расходиться
    const chromium = await page.evaluate(async ({ file, quads }) => {
      // окно живёт в app://innerlight и file:// не видит: тот же адрес ilmedia://, по которому видео читает вьюпорт
      const w = window as unknown as { __innerlight: { project: { dir: string } }; innerlight: { mediaPreview: (dir: string, file: string, kind: string, alpha: boolean) => Promise<{ url: string }> } };
      const v = document.createElement('video'); v.muted = true; v.crossOrigin = 'anonymous'; v.src = (await w.innerlight.mediaPreview(w.__innerlight.project.dir, file, 'video', false)).url;
      await new Promise<void>((ok, bad) => { v.onloadeddata = () => ok(); v.onerror = () => bad(new Error('video')); });
      v.currentTime = 0.5; await new Promise<void>((ok) => { v.onseeked = () => ok(); });
      const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(v, 0, 0);
      return Object.fromEntries(Object.entries(quads).map(([k, [fx, fy]]) => [k, [...g.getImageData(Math.round((c.width - 1) * fx), Math.round((c.height - 1) * fy), 1, 1).data].slice(0, 3)]));
    }, { file: clip, quads: QUADS });
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'a'});m.seek(0.5);m.setPreviewQuality('full')})(window.__innerlight)`);
    await page.waitForTimeout(1200);
    // Пипетка отдаёт цвет КАК НА ЭКРАНЕ. Эталон — кадр без эффектов (как его рисует вьюпорт, ACES + sRGB), а не файл: тональная кривая медиа
    // не воспроизводит самые насыщенные цвета файла (у жёлтого синяя составляющая 20 → на экране 63), и именно экранный цвет — то, что человек видит и снимает.
    const dis = (on: boolean) => page.evaluate((e) => ['ka', 'gr', 'kb'].every((i) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: i, enabled: e }])), on);
    expect(await dis(false)).toBe(true);
    await page.waitForTimeout(800);
    const bare = (await page.locator('[data-testid=viewport]').screenshot()).toString('base64');        // что реально нарисовал вьюпорт (превью-декод видео)
    expect(await dis(true)).toBe(true);
    await page.waitForTimeout(500);
    const ffm: Record<string, number[]> = {};
    for (const [k, [fx, fy]] of Object.entries(QUADS)) { ffm[k] = (await pixelAt(page, decoded, fx, fy)).slice(0, 3); truth[k] = (await pixelAt(page, bare, fx, fy)).slice(0, 3); }
    report.ffmpegDecode = ffm; report.chromiumDecode = chromium;
    report.truth = truth;
    const val = (id: string) => page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.find(x=>x.id==='${id}').params.keyColor.value`) as Promise<string>;
    const seq = () => page.evaluate('window.__innerlight.store.seq') as Promise<number>;
    const canvasRect = () => page.locator('[data-testid=viewport]').evaluate((c) => { const r = c.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; });
    const row = (id: string) => page.locator(`.param[data-path="shots/s/layers/a/stack/${id}/params/keyColor"]`);
    const arm = async (id: string) => { await row(id).scrollIntoViewIfNeeded(); await row(id).getByRole('button', { name: 'Пипетка: Цвет фона' }).or(row(id).getByRole('button', { name: 'Пипетка: Целевой цвет' })).click(); };
    const near = (a: string, b: number[], tol: number) => [1, 3, 5].every((i, k) => Math.abs(parseInt(a.slice(i, i + 2), 16) - b[k]!) <= tol);
    // ближайший квадрант по цвету: при зуме важно, что взят цвет из-под курсора; обратная ACES у почти белого круто растёт, поэтому допуск шире
    const nearest = (hex: string) => Object.entries(truth).map(([k, c]) => [k, [1, 3, 5].reduce((a, i, j) => a + Math.abs(parseInt(hex.slice(i, i + 2), 16) - c[j]!), 0)] as const).sort((a, b) => a[1] - b[1])[0]![0];
    const clickFrac = async (fx: number, fy: number) => { const r = await canvasRect(); await page.mouse.click(r.l + r.w * fx, r.t + r.h * fy); };

    await openTab(page, 'Эффекты');
    await page.waitForTimeout(1500);
    for (const name of ['Chroma Key', 'Color Key']) await page.locator('.fxname', { hasText: new RegExp(`^${name}$`) }).click();
    // ── в виде «по размеру кадра»: четыре квадранта ──
    expect(await val('ka')).toBe('#00B140');
    for (const [k, [fx, fy]] of Object.entries(QUADS)) {
      const seq0 = await seq();
      await arm('ka');
      await clickFrac(fx, fy);
      const got = await val('ka');
      report[`fit ${k}`] = { got, truth: hexOf(truth[k]!) };
      expect(near(got, truth[k]!, 4), `${k}: ${got} ≠ ${hexOf(truth[k]!)}`).toBe(true);
      expect(await seq(), `${k}: одна запись истории`).toBe(seq0 + 1);
    }
    await page.screenshot({ path: path.join(out, 'eyedropper-fit.png') });
    // Undo — один шаг возвращает прежний цвет; повтор по Redo
    const last = await val('ka');
    await page.evaluate('window.__innerlight.undo()');
    expect(await val('ka')).not.toBe(last);
    expect(near(await val('ka'), truth.BL!, 4)).toBe(true);        // ровно один шаг назад: предыдущий клик был по BL
    await page.evaluate('window.__innerlight.redo()');
    expect(await val('ka')).toBe(last);

    // ── до эффекта, а не до слоя: между «ka» и «kb» стоит Цветокор с нулевой насыщенностью → у «kb» серый ──
    const setKey = (id: string, v: string) => page.evaluate((a) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch([{ type: 'set_param', target: `shots/s/layers/a/stack/${a.id}/params/keyColor`, value: a.v }]), { id, v });
    expect(await setKey('ka', '#00B140')).toBe(true);        // «ka» снова ключит зелёный фон (пипетка выше меняла его цвет)
    const kbBefore = await val('kb');
    await arm('kb'); await clickFrac(...QUADS.BR);
    const gray = await val('kb');
    report.afterGrade = { kb: gray, truthBR: hexOf(truth.BR!) };
    expect(gray).not.toBe(kbBefore);
    const gv = [1, 3, 5].map((i) => parseInt(gray.slice(i, i + 2), 16));
    expect(Math.max(...gv) - Math.min(...gv), `серый после Цветокора: ${gray}`).toBeLessThanOrEqual(3);
    await arm('ka'); await clickFrac(...QUADS.BR);
    expect(near(await val('ka'), truth.BR!, 4)).toBe(true);                   // у «ka» (до Цветокора) тот же клик даёт цвет без обесцвечивания

    // ── зум и сдвиг: цвет по ту сторону границы определяется тем, что под курсором ──
    const wheel = (opts: object) => page.locator('.viewport').first().evaluate((el, o) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, ...(o as object) })); }, opts);
    for (let i = 0; i < 4; i++) await wheel({ ctrlKey: true, deltaY: -300 });          // ≈ ×3,3 к центру панели
    await page.waitForTimeout(500);
    let r = await canvasRect();
    report.zoomRect = r;
    expect(r.w).toBeGreaterThan(1500);
    // граница вертикальная (центр кадра) — клик на 30 экранных пикселей (≈ 9 пикселей кадра: дальше размытия цветовой границы 4:2:0) правее и левее, в нижней и верхней половине
    const box = await page.locator('.viewport').first().evaluate((el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height }; });
    const cx = r.l + r.w / 2, cy = r.t + r.h / 2;
    expect(cx).toBeGreaterThan(box.l); expect(cx).toBeLessThan(box.l + box.w);
    const clickAt = async (x: number, y: number) => { await page.mouse.click(x, y); };
    const cases = [[cx + 30, cy + 80, 'BR'], [cx - 30, cy + 80, 'BL'], [cx + 30, cy - 80, 'TR'], [cx - 30, cy - 80, 'TL']] as const;
    for (const [x, y, k] of cases) {
      if (k === 'TL') continue;                               // зелёный — цвет самого ключа: проверяем только отличимые углы
      await arm('ka'); await clickAt(x, y);
      const got = await val('ka');
      report[`zoom ${k}`] = { got, truth: hexOf(truth[k]!) };
      expect(nearest(got), `зум: ${k}: ${got}`).toBe(k); expect(near(got, truth[k]!, 10), `зум: ${k}: ${got} ≠ ${hexOf(truth[k]!)}`).toBe(true);
    }
    // сдвиг: тянем кадр колёсиком без Ctrl (нецелая дельта → сдвиг) и проверяем, что координаты следуют за кадром
    for (let i = 0; i < 2; i++) await wheel({ deltaX: -80.5, deltaY: -40.25 });
    await page.waitForTimeout(500);
    const r2 = await canvasRect();
    expect(Math.abs(r2.l - r.l) + Math.abs(r2.t - r.t)).toBeGreaterThan(100);   // кадр действительно сдвинулся
    report.panRect = r2;
    const cx2 = r2.l + r2.w / 2, cy2 = r2.t + r2.h / 2;
    const visible = (x: number, y: number) => x > box.l + 10 && x < box.l + box.w - 10 && y > box.t + 10 && y < box.t + box.h - 10;
    const pcases = [[cx2 + 30, cy2 + 80, 'BR'], [cx2 - 30, cy2 + 80, 'BL'], [cx2 + 30, cy2 - 80, 'TR']] as const;
    let checked = 0;
    for (const [x, y, k] of pcases) {
      if (!visible(x, y)) continue;
      await arm('ka'); await clickAt(x, y);
      const got = await val('ka');
      report[`pan ${k}`] = { got, truth: hexOf(truth[k]!) };
      expect(nearest(got), `сдвиг: ${k}: ${got}`).toBe(k); expect(near(got, truth[k]!, 10), `сдвиг: ${k}: ${got} ≠ ${hexOf(truth[k]!)}`).toBe(true);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    await page.screenshot({ path: path.join(out, 'eyedropper-zoom-pan.png') });

    // ── Esc отменяет; клик по зелёному фону (после ключа слой прозрачен) на ключевом слое «kb» читается до ключа ──
    await page.locator('.viewport').first().evaluate(() => (window as unknown as { __innerlight: { paneApi: Map<number, { frame: { fit(): void } }> } }).__innerlight.paneApi.get(0)!.frame.fit());
    await page.waitForTimeout(300);
    expect(await setKey('ka', '#00B140')).toBe(true);
    const s1 = await seq(), v1 = await val('ka');
    await arm('ka'); await page.keyboard.press('Escape');
    await clickFrac(...QUADS.TR);
    expect(await seq()).toBe(s1); expect(await val('ka')).toBe(v1);
    expect(await page.evaluate('window.__innerlight.eyedropper')).toBeNull();
    // у «kb» зелёный фон уже вырезан «ka» → точка прозрачна: ничего не меняется, пользователь видит сообщение
    const kb1 = await val('kb'), s2 = await seq();
    await arm('kb'); await clickFrac(...QUADS.TL);
    expect(await seq()).toBe(s2); expect(await val('kb')).toBe(kb1);
    await page.getByText(/прозрачно/).first().waitFor({ timeout: 5000 });
    expect(await page.evaluate('window.__innerlight.eyedropper !== null')).toBe(true);        // остаётся включённой — можно кликнуть в другое место
    await page.keyboard.press('Escape');

    // ── пипетка и ключ согласованы: снятый цвет вырезается (матта 0), остальные цвета остаются (матта > 0) ──
    const setP = (id: string, name: string, v: unknown) => page.evaluate((a) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch([{ type: 'set_param', target: `shots/s/layers/a/stack/${a.id}/params/${a.name}`, value: a.v }]), { id, name, v });
    for (const id of ['gr', 'kb']) expect(await page.evaluate((i) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch([{ type: 'set_stack', target: 'shots/s/layers/a', item: i, enabled: false }]), id)).toBe(true);
    for (const [n, v] of [['tolerance', 0.04], ['softness', 0.05], ['edgeSolve', 0], ['output', 'alphaMatte']] as const) expect(await setP('ka', n, v)).toBe(true);
    await page.evaluate(`window.__innerlight.select({kind:'layer',shot:'s',id:'a'})`);        // Esc выше мог снять выделение слоя
    await page.waitForTimeout(500);
    for (const k of Object.keys(QUADS) as (keyof typeof QUADS)[]) {
      await arm('ka'); await clickFrac(QUADS[k][0], QUADS[k][1]);
      await page.waitForTimeout(700);
      const f = (await page.locator('[data-testid=viewport]').screenshot()).toString('base64');        // тот же вьюпорт, в котором снят цвет (превью-декод Chromium)
      const m: Record<string, number> = {};
      for (const q of Object.keys(QUADS) as (keyof typeof QUADS)[]) m[q] = (await pixelAt(page, f, QUADS[q][0], QUADS[q][1]))[0]!;
      report[`key after pick ${k}`] = { picked: await val('ka'), matteRed: m };
      expect(m[k], `${k}: выбранный цвет не вырезан (${JSON.stringify(m)})`).toBeLessThan(25);
      for (const q of Object.keys(QUADS)) if (q !== k) expect(m[q], `${k}: ${q} вырезан зря (${JSON.stringify(m)})`).toBeGreaterThan(150);
    }

    await writeReport(report);
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 600000);

async function writeReport(report: unknown) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(out, 'eyedropper-measurements.json'), JSON.stringify(report, null, 2));
}
