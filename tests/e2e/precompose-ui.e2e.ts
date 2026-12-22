/**
 * «Создать прекомпозицию» руками: выделение нескольких слоёв и клипов → ПКМ → один пункт; один Undo возвращает и объекты,
 * и выделение; двойной клик открывает вкладку; скорость экземпляра двигает всё внутри; отказ ничего не меняет.
 * Экспорт до и после сборки — те же кадры и тот же звук; проект переживает закрытие.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
let app: ElectronApplication, page: Page, dir: string, work: string, gl = true;
const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const frame = (t: number, w = 480) => page.evaluate(`window.__frame(${t}, ${w})`) as Promise<string>;
const doc = async () => JSON.parse(await withModel<string>('return JSON.stringify(m.doc);')) as unknown;
const selected = () => withModel<string[]>('return m.selectedObjects.map((r) => r.id).sort();');
const clip = (name: string) => page.locator('.timeline .clip', { hasText: name }).first();
const row = (name: string) => page.locator('.timeline.scene .names .n-layer', { hasText: name }).first();
const shoot = (name: string) => page.screenshot({ path: path.join(out, `${name}.png`) });
/** Mod+Z ловит меню приложения (Playwright его обходит) — та же отмена кнопкой в шапке. */
const undo = () => page.getByRole('button', { name: 'Отменить', exact: true }).click();
const speedField = (p: string) => page.locator(`[data-path$="/${p}/params/speed"] input`).first();
const precompose = () => page.getByRole('menuitem', { name: 'Создать прекомпозицию' }).click();
const maxDiff = (a: string, b: string) => page.evaluate(`(async () => {
  const px = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const x = await px('${a}'), y = await px('${b}'); let max = 0; for (let i = 0; i < x.length; i++) max = Math.max(max, Math.abs(x[i] - y[i])); return max;
})()`) as Promise<number>;

/** Экспорт PNG + WAV из окна: кадры и момент щелчка в звуке. */
async function exportAll(name: string): Promise<{ frames: string[]; click: number }> {
  const target = path.join(work, name);
  await page.keyboard.press(`${MOD}+E`);
  await page.getByRole('dialog', { name: 'Экспорт' }).waitFor();
  await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
  await page.getByRole('combobox', { name: 'Размер' }).selectOption('0.5');
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  expect(await page.locator('.palette.export .err').count()).toBe(0);
  await page.getByRole('dialog', { name: 'Экспорт' }).getByRole('button', { name: 'Закрыть' }).click();
  await page.getByRole('dialog', { name: 'Экспорт' }).waitFor({ state: 'detached' });
  const files = (await fs.readdir(target)).sort(), wav = files.find((f) => f.endsWith('.wav'))!;
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', path.join(target, wav), '-f', 's16le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength / 2);
  return {
    frames: await Promise.all(files.filter((f) => f.endsWith('.png')).map((f) => fs.readFile(path.join(target, f), 'base64'))),
    click: pcm.findIndex((v) => Math.abs(v) > 6000) / 48000,
  };
}

async function start() {
  ({ app, page } = await launch(dir));
  page.setDefaultTimeout(10000);
  gl = await webglOk(page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 960));
  await page.waitForFunction('window.__innerlight?.doc?.shots.length > 0');
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight прекомп окно '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  await fs.mkdir(path.join(dir, 'media'));
  const sr = 48000, pcm = new Float32Array(sr);
  for (let i = 0; i < 480; i++) pcm[Math.round(0.25 * sr) + i] = Math.sin(i / 4) * 0.9; // щелчок на 0.25 с
  await fs.writeFile(path.join(dir, 'media', 'click.wav'), encodeWav([pcm], sr));
  const st = new Store(createProject({ duration: 4, fps: 12, w: 960, h: 540 }));
  const layer = (shot: string, id: string, type: string, name: string, params: Record<string, unknown> = {}) => ({ type: 'add_layer', shot, layer: { id, type, name, params } });
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_video_track', track: { id: 'v2', name: 'V2' } },
    { type: 'add_shot', id: 'one', name: 'Первый', start: { s: 0 }, end: { s: 1 }, camera: false },
    layer('one', 'back', 'solid', 'Фон', { color: '#1D4E6B', size: [960, 540] }),
    layer('one', 'ring', 'shape', 'Круг', { kind: 'ellipse', size: [260, 260], fillColor: '#F3A712', opacity: 0.8 }),
    layer('one', 'star', 'shape', 'Звезда', { kind: 'star', size: [180, 180], position: [160, 40, 0], fillColor: '#F472B6' }),
    { type: 'set_keys', target: 'shots/one/layers/ring/params/position', keys: [{ time: { s: 0 }, v: [-300, 0, 0], ease: 'linear' }, { time: { s: 1 }, v: [100, 0, 0], ease: 'linear' }] },
    { type: 'add_shot', id: 'two', name: 'Второй', start: { s: 1 }, end: { s: 2 }, camera: false },
    layer('two', 'plate', 'solid', 'Плашка', { color: '#6B2D5C', size: [700, 400] }),
    { type: 'set_keys', target: 'shots/two/layers/plate/params/opacity', keys: [{ time: { s: 1 }, v: 0.2, ease: 'linear' }, { time: { s: 2 }, v: 1, ease: 'linear' }] },
    { type: 'add_shot', id: 'over', name: 'Поверх', start: { s: 0.5 }, end: { s: 1.5 }, track: 'v2', camera: false },
    layer('over', 'bar', 'shape', 'Полоса', { kind: 'roundRect', size: [600, 90], position: [0, -160, 0], radius: 30, fillColor: '#7FE7DC' }),
    { type: 'add_audio', clip: { id: 'click', name: 'щелчок', file: 'media/click.wav', role: 'sfx', offset: 0.5 } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  await start();
}, 120000);
afterAll(async () => { await app?.close(); for (const d of [dir, work]) await fs.rm(d, { recursive: true, force: true }).catch(() => {}); });

describe('слои шота в «Сцене»', () => {
  it('Ctrl-клик по таймлайну слоёв → ПКМ → прекомпозиция; вьюпорт выбирает её целиком; двойной клик, вкладка, Undo', async () => {
    const before = await doc();
    await withModel(`m.select({ kind: 'shot', id: 'one' }); m.seek(0.5); m.setMode('scene');`);
    await row('Круг').click();
    await row('Звезда').click({ modifiers: [MOD] });
    const pic = gl ? await frame(0.5) : '';
    await row('Звезда').click({ button: 'right' });
    await precompose();
    expect(await withModel(`return m.doc.shots[0].layers.map((l) => l.type);`)).toEqual(['solid', 'comp']);
    if (gl) {
      expect(await maxDiff(pic, await frame(0.5))).toBeLessThanOrEqual(3);
      // звезда лежит внутри композиции: щелчок по ней выделяет сам экземпляр, щелчок по пустому месту — фон
      const view = (await page.locator('.viewport canvas').first().boundingBox())!;
      const size = await withModel<{ w: number; h: number }>('return m.doc.comp;'), k = Math.min(view.width / size.w, view.height / size.h);
      const click = (x: number, y: number) => page.mouse.click(view.x + view.width / 2 + x * k, view.y + view.height / 2 - y * k);
      await click(-400, 200); expect(await selected()).toEqual(['back']);
      await click(160, 40); expect(await selected()).toEqual([await withModel(`return m.doc.shots[0].layers[1].id;`)]);
    }
    await shoot('precompose-scene');
    const name = await withModel<string>('return m.doc.shots[0].layers[1].name;');
    await row(name).dblclick();
    await page.getByRole('tab', { name, exact: true }).waitFor();
    expect(await page.locator('.timeline.scene .n-layer').allTextContents()).toEqual(['Круг', 'Звезда']);
    await undo(); // композиции больше нет — вкладка закрылась, слои на месте
    expect(await doc()).toEqual(before);
    expect(await selected()).toEqual(['ring', 'star']);
    await withModel(`m.setMode('montage');`);
  }, 90000);
});

describe('клипы монтажа', () => {
  it('выделил три клипа и звук → ПКМ → «Создать прекомпозицию»; экспорт до и после одинаковый; один Undo возвращает всё', async () => {
    const before = await doc(), was = gl ? await exportAll('before') : null;
    await clip('Первый').click();
    for (const n of ['Второй', 'Поверх', 'щелчок']) await clip(n).click({ modifiers: [MOD] });
    expect(await selected()).toEqual(['click', 'one', 'over', 'two']);
    await clip('Второй').click({ button: 'right' });
    await page.getByRole('menu').waitFor();
    await shoot('precompose-menu');
    await precompose();
    expect(await withModel('const c = m.doc.compositions.find((x) => x.id === m.doc.shots[0].comp); return [m.doc.shots.length, m.doc.compositions.length, m.doc.audio.length, c.layers.length, c.audio.length];')).toEqual([1, 4, 0, 3, 1]);
    expect(await selected()).toHaveLength(1);
    await shoot('precompose-montage');
    if (was) {
      const now = await exportAll('after');
      expect(now.frames).toHaveLength(was.frames.length);
      for (const i of [0, 5, 8, 12, 17, 23, 30]) expect(await maxDiff(was.frames[i]!, now.frames[i]!), `кадр ${i}`).toBeLessThanOrEqual(3);
      expect(was.click).toBeCloseTo(0.75, 2);
      expect(now.click).toBeCloseTo(was.click, 2);
    }
    await undo();
    expect(await doc()).toEqual(before);
    expect(await selected()).toEqual(['click', 'one', 'over', 'two']);
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    expect(await withModel('return m.doc.shots.length;')).toBe(1);
  }, 170000);

  it('двойной клик открывает вкладку; скорость экземпляра меняет время всех вложенных слоёв и звука', async () => {
    const comp = await withModel<string>('return m.doc.compositions.at(-1).name;');
    const block = page.locator('.timeline .clip').first(), box = (await block.boundingBox())!;
    await page.mouse.dblclick(box.x + box.width * 0.6, box.y + box.height - 8);
    await page.getByRole('tab', { name: comp }).waitFor();
    expect(await page.getByRole('tab', { name: comp }).getAttribute('aria-selected')).toBe('true');
    expect(await page.locator('.timeline.scene .local-layer-block').count()).toBe(3);
    await withModel('m.seek(0.8);');
    await page.waitForTimeout(400);
    await shoot('precompose-tab');
    const inside = gl ? await frame(0.4) : '';
    await page.getByRole('tab', { name: 'Главная' }).click();
    await clip(comp).click({ position: { x: 110, y: 6 } });
    const speed = speedField(await withModel<string>('return m.doc.shots[0].id;'));
    await speed.fill('50'); await speed.press('Enter');
    expect(await withModel('return m.doc.shots[0].params.speed.value;')).toBe(50);
    await shoot('precompose-speed');
    if (gl) expect(await maxDiff(inside, await frame(0.8))).toBeLessThanOrEqual(3); // 0.8 с на монтаже = 0.4 с внутри
    await undo();
    // назад во времени: первый кадр показывает конец сцены
    await withModel(`m.dispatch([{ type: 'set_param', target: 'shots/' + m.doc.shots[0].id + '/params/speed', value: 0 }, { type: 'set_param', target: 'shots/' + m.doc.shots[0].id + '/params/timeOffset', value: 0.4 }]);`);
    if (gl) for (const t of [0.1, 1.7]) expect(await maxDiff(inside, await frame(t))).toBeLessThanOrEqual(3); // стоп-кадр всей сцены
    await undo();
  }, 120000);

  it('композиция переживает закрытие и открытие проекта', async () => {
    const before = await doc(), pic = gl ? await frame(0.7) : '';
    await page.evaluate('window.__innerlight.flush()');
    await app.close();
    await start();
    expect(await doc()).toEqual(before);
    if (gl) expect(await maxDiff(pic, await frame(0.7))).toBeLessThanOrEqual(1);
  }, 120000);
});

describe('слои сцены', () => {
  it('во вкладке: Ctrl и Shift, ПКМ, вложение ещё глубже, двойной клик по блоку, Undo', async () => {
    const comp = await withModel<string>('return m.doc.compositions.at(-1).id;');
    // внутрь клипа «Первый»: композиция в композиции
    await withModel(`m.switchComposition('${comp}');`);
    const first = page.locator('.timeline.scene .local-layer-block', { hasText: 'Первый' });
    await first.dblclick();
    await page.getByRole('tab', { name: 'Первый' }).waitFor();
    expect(await page.locator('.timeline.scene .n-layer').allTextContents()).toEqual(['Фон', 'Круг', 'Звезда']);
    const before = await doc();
    await row('Фон').click();
    await row('Звезда').click({ modifiers: ['Shift'] });
    expect(await selected()).toEqual(['back', 'ring', 'star']);
    await row('Фон').click({ modifiers: [MOD] });
    expect(await selected()).toEqual(['ring', 'star']);
    const pic = gl ? await frame(0.5) : '';
    await row('Круг').click({ button: 'right' });
    await shoot('precompose-layers-menu');
    await precompose();
    expect(await page.locator('.timeline.scene .n-layer').count()).toBe(2);
    if (gl) expect(await maxDiff(pic, await frame(0.5))).toBeLessThanOrEqual(3);
    const name = await withModel<string>('return m.doc.compositions.at(-1).name;');
    // у глубоко вложенной композиции нет своего клипа на монтаже — вкладка всё равно показывает её и правит
    await page.locator('.timeline.scene .local-layer-block', { hasText: name }).dblclick();
    await page.getByRole('tab', { name, exact: true }).waitFor();
    await row('Звезда').click();
    await page.getByRole('textbox', { name: 'Название слоя' }).fill('Звёздочка');
    await page.getByRole('textbox', { name: 'Название слоя' }).press('Enter');
    await shoot('precompose-nested-tab');
    expect(await row('Звёздочка').count()).toBe(1);
    await undo();
    await page.getByRole('tab', { name: 'Первый' }).click();
    await undo();
    expect(await doc()).toEqual(before);
    expect(await selected()).toEqual(['ring', 'star']);
  }, 120000);

  it('чужой слой между выделенными — отказ с причиной, проект не тронут', async () => {
    const before = await doc();
    await row('Фон').click();
    await row('Звезда').click({ modifiers: [MOD] });
    await row('Фон').click({ button: 'right' });
    await precompose();
    const toast = page.locator('.toast', { hasText: 'Прекомпозиция не создана' });
    await toast.waitFor();
    expect(await toast.textContent()).toContain('«Круг»');
    await shoot('precompose-refusal');
    expect(await doc()).toEqual(before);
    expect(await selected()).toEqual(['back', 'star']);
  });

  it('скорость слоя-композиции в инспекторе: с одним полем едут все вложенные', async () => {
    await withModel(`m.switchComposition(m.doc.shots[0].comp);`);
    await row('Первый').click();
    await page.getByRole('button', { name: 'Открыть композицию', exact: true }).waitFor();
    const speed = speedField(await withModel<string>(`return m.composition.layers.find((l) => l.name === 'Первый').id;`));
    await speed.fill('-100'); await speed.press('Enter');
    expect(await withModel(`return m.composition.layers.find((l) => l.name === 'Первый').params.speed.value;`)).toBe(-100);
    await undo();
  });
});
