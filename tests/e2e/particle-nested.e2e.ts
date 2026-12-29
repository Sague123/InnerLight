/** Полный редактор частиц для системы во вложенной композиции: открыть, править, вернуться во вкладку, увидеть в главной. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { SPARKS_AND_DUST, systemPresetCommand } from '../../src/core/particle-system.js';
import type { LayerT } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('система внутри композиции в композиции открывается в редакторе частиц и правится там', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inner-particles-'));
  const st = new Store(createProject({ duration: 8, fps: 30, w: 1280, h: 720 }));
  const system = systemPresetCommand({ comp: 'inner' }, SPARKS_AND_DUST, { id: 'sys' });
  system.emitters[0]!.id = 'sparks'; system.emitters[1]!.id = 'dust';
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_composition', id: 'inner', name: 'Искры внутри', kind: '3d', duration: 4 },
    { type: 'add_composition', id: 'outer', name: 'Сцена снаружи', kind: '3d', duration: 8 },
    { type: 'add_local_layer', comp: 'outer', layer: { id: 'n', type: 'comp', name: 'Экземпляр', source: 'comp:inner', params: { speed: 50 } } },
    { type: 'add_shot', id: 's', name: 'Шот', start: { s: 2 }, end: { s: 8 }, comp: 'outer' }, system,
  ] });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  let { app, page } = await launch(dir);
  const M = <T>(code: string) => page.evaluate(`(() => { const m = window.__innerlight; ${code} })()`) as Promise<T>;
  const P = <T>(code: string) => page.evaluate(`(() => { const p = window.__innerlightParticles; ${code} })()`) as Promise<T>;
  const poll = <T>(fn: () => Promise<T>) => expect.poll(fn, { timeout: 15000 });
  const layers = () => M<LayerT[]>("return m.doc.compositions.find((c) => c.id === 'inner').layers;");
  const outside = () => M<string>("return JSON.stringify([m.doc.shots, m.doc.compositions.find((c) => c.id === 'outer')]);");
  const undo = () => page.getByRole('button', { name: 'Отменить', exact: true }).click();
  const where = () => M<unknown[]>('return [m.workspaces.active, m.activeComposition, m.selection?.id];');
  /** Сколько светлых точек в кадре главного вьюпорта. */
  const bright = () => M<number>("const s = document.querySelector('[data-testid=viewport]'), k = document.createElement('canvas'); k.width = 320; k.height = 180; const g = k.getContext('2d'); g.drawImage(s, 0, 0, 320, 180); const d = g.getImageData(0, 0, 320, 180).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 120) n++; return n;");
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900));
    await fs.mkdir(out, { recursive: true });
    const outer0 = await outside(), start = await M<string>('return JSON.stringify(m.doc);');
    // во вложенную композицию — двойными кликами: шот → экземпляр → слой частиц
    await M("m.switchComposition('outer');");
    await page.locator('.timeline.scene .n-layer', { hasText: 'Экземпляр' }).dblclick();
    await poll(() => M<string>('return m.activeComposition;')).toBe('inner');
    await M('m.seek(1);');
    await page.locator('.timeline.scene .n-layer', { hasText: 'Искры и пыль' }).dblclick();
    for (const id of ['particle-editor', 'particle-view', 'particle-params', 'particle-timeline']) await page.getByTestId(id).first().waitFor();
    expect(await where()).toEqual(['Частицы', 'inner', 'sys']);
    expect(await page.locator('.pe-row.em').count()).toBe(2);
    expect(await P<number>('return p.time();')).toBeCloseTo(1, 3); // время — композиции, а не главной
    await poll(() => P<number>('return Object.values(p.counts()).filter((n) => n > 0).length;')).toBe(2);

    // правки в редакторе: каждая — одна отмена, вне композиции ничего не меняется
    await page.locator('.pe-row.em', { hasText: 'Искры' }).getByRole('switch').click();
    expect((await layers()).find((l) => l.id === 'sparks')!.enabled).toBe(false);
    await poll(() => P<number>('return p.counts().sparks;')).toBe(0);
    await undo();
    await page.getByRole('button', { name: '+ Эмиттер' }).click();
    expect((await layers()).filter((l) => l.parent === 'sys')).toHaveLength(3);
    await undo();
    await page.locator('.pe-row.em', { hasText: 'Пыль' }).locator('.pe-name').click();
    await page.locator('.pe-mod[data-module=spawnRate]').click();
    const rate = page.getByTestId('particle-params').getByRole('spinbutton').first();
    await rate.fill('600'); await rate.press('Enter');
    const stack = (await layers()).find((l) => l.id === 'dust')!.stack.find((i) => i.type === 'spawnRate')!;
    expect(stack.params.rate!.value).toBe(600);
    await page.getByRole('button', { name: 'Дублировать эмиттер: Пыль' }).click();
    expect((await layers()).map((l) => l.name)).toContain('Пыль копия');
    await page.getByRole('button', { name: 'Удалить эмиттер: Пыль копия' }).click();
    await undo(); await undo(); await undo();
    expect(await M<string>('return JSON.stringify(m.doc);')).toBe(start);
    // полоска эмиттера на таймлайне: начало пишется в композицию
    await M("m.dispatch([{ type: 'set_param', target: 'compositions/inner/layers/dust/stack/' + m.doc.compositions.find((c) => c.id === 'inner').layers.find((l) => l.id === 'dust').stack[0].id + '/params/rate', value: 900 }], 'проверка');");
    await page.getByRole('radio', { name: 'Камера' }).click();
    await page.waitForTimeout(500);
    expect(await outside()).toBe(outer0);
    // «камера» редактора — тот же кадр, что вкладка композиции
    const shotOf = await P<string>("return p.snapshot(1280, 720, 1, 'camera');");
    await page.screenshot({ path: path.join(out, 'particle-nested-editor.png') });

    // закрыть — вернуться в ту же вкладку, к тому же слою и моменту
    await page.getByRole('button', { name: 'Закрыть редактор частиц' }).click();
    const back = await where();
    expect(back.slice(1)).toEqual(['inner', 'dust']);
    expect(back[0]).not.toBe('Частицы');
    expect(await M<number>('return m.time;')).toBeCloseTo(1, 2);
    await page.screenshot({ path: path.join(out, 'particle-nested-tab.png') });
    // сетка и ручки — только во вкладке; размер кадра — полный, как у снимка
    await M("m.select(null); m.setPreviewQuality('full');");
    await page.getByRole('button', { name: 'Ещё настройки вида' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Сетка' }).click();
    await page.waitForTimeout(500);
    const diff = await page.evaluate(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${shotOf}'; await i.decode(); const px = (x) => { const w = x.naturalWidth || x.width, h = x.naturalHeight || x.height, k = document.createElement('canvas'); k.width = w; k.height = h; const g = k.getContext('2d'); g.drawImage(x, 0, 0); const d = g.getImageData(0, 0, w, h).data, o = new Float64Array(32 * 18 * 3), n = new Float64Array(32 * 18); for (let y = 0; y < h; y++) for (let c = 0; c < w; c++) { const q = Math.floor(y * 18 / h) * 32 + Math.floor(c * 32 / w); n[q]++; for (let z = 0; z < 3; z++) o[q * 3 + z] += d[(y * w + c) * 4 + z]; } return o.map((v, z) => v / n[Math.floor(z / 3)]); }; const a = px(i), b = px(document.querySelector('[data-testid=viewport]')); let d = 0; for (let k = 0; k < a.length; k++) d += Math.abs(a[k] - b[k]); return d / a.length; })()`) as number;
    await fs.writeFile(path.join(out, 'particle-nested-diff.json'), String(diff));
    expect(diff).toBeLessThan(2.5); // средняя разница клеток 32×18, 0…255

    // уйти в «Сцену» из редактора и вернуться вкладкой «Частицы» — снова та же система
    await page.locator('.timeline.scene .n-layer', { hasText: 'Искры и пыль' }).dblclick();
    await page.locator('.workspace-switch').getByRole('tab', { name: 'Сцена' }).click();
    expect((await where()).slice(0, 2)).toEqual(['Сцена', null]);
    await page.locator('.workspace-switch').getByRole('tab', { name: 'Частицы' }).click();
    expect(await where()).toEqual(['Частицы', 'inner', 'sys']);
    expect(await page.locator('.pe-row.em').count()).toBe(2);
    await page.locator('.workspace-switch').getByRole('tab', { name: 'Монтаж' }).click();

    // в главной: внутри 1 с → снаружи 2 с (50 %) → на монтаже 4 с; выключенная система гаснет и там
    await M('m.seek(4);');
    await poll(bright).toBeGreaterThan(20);
    await M("m.dispatch([{ type: 'set_local_layer', comp: 'inner', layer: 'sys', enabled: false }], 'проверка');");
    await poll(bright).toBe(0);
    await undo();
    const doc = await M<object>('return m.doc;');
    await M('return m.flush();'); await app.close();
    ({ app, page } = await launch(dir));
    expect(await M<object>('return m.doc;')).toEqual(doc);
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
}, 200000);
