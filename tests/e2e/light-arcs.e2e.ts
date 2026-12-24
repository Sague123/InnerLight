/**
 * «Световые дуги» и раздельная яркость окружения в настоящем приложении, на тёмном неоновом кадре:
 * кадры анимации, читаемость титра, независимость фона и света, повтор без шва, «+ Слой» и отмена, экспорт = превью, время кадра.
 * HDRI — нарисованный кодом .hdr 2048×1024 (тот же путь загрузки, что у файла пользователя).
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, openTab, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, work: string, gl = true;
const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
/** Команды проекта; отказ — ошибка теста, а не тост. */
const apply = (commands: unknown[]) => withModel(`if (!m.dispatch(${JSON.stringify(commands)}, 'проверка')) throw new Error('команда отклонена');`);
/**
 * Кадр вьюпорта. Не window.__frame: тот снимок (для Claude) не читает файлы проекта — пользовательский HDRI в нём чёрный.
 */
const frame = (t: number) => page.evaluate(`(() => {
  const m = window.__innerlight;
  m.seek(${t});
  m.renderNow();
  return document.querySelector('[data-testid=viewport]').toDataURL('image/png').split(',')[1];
})()`) as Promise<string>;
const save = (name: string, png: string) => fs.writeFile(path.join(out, name), Buffer.from(png, 'base64'));
const P = (layer: string, name: string) => `shots/s/layers/${layer}/params/${name}`;
const set = (values: [string, string, unknown][]) => apply(values.map(([l, n, value]) => ({ type: 'set_param', target: P(l, n), value })));
const enable = (on: Record<string, boolean>) => apply(Object.entries(on).map(([id, enabled]) => ({ type: 'set_layer', shot: 's', layer: id, enabled })));
const undo = (n = 1) => withModel(`for (let i = 0; i < ${n}; i++) m.undo();`);
/** Каждый тест начинает с сохранённого проекта, даже если предыдущий упал посередине. */
const restore = () => withModel('while (m.store.canUndo) m.undo();');

/** Неоновый город: тёмно-фиолетовое небо, яркая дымка у горизонта и вывески по кругу. Несжатый Radiance RGBE. */
function neonHdr(W = 2048, H = 1024): Buffer {
  const header = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${H} +X ${W}\n`), data = Buffer.alloc(W * H * 4);
  const signs: [number, number, number][] = [[0.05, 1.1, 2.2], [2.4, 0.08, 1.1], [2.6, 0.7, 0.05], [0.1, 1.6, 0.8], [0.9, 0.9, 1.8]];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = 1 - (y / H) * 2, haze = Math.exp(-((v / 0.16) ** 2));
    let r = 0.004 + 0.12 * haze, g = 0.003 + 0.02 * haze, b = 0.012 + 0.16 * haze;
    const cell = Math.floor(x / 64), inX = (x % 64) / 64, c = signs[cell % signs.length]!;
    if (inX > 0.3 && inX < 0.48 && v > -0.12 && v < 0.08 + ((cell * 7) % 5) * 0.05) { r = c[0]; g = c[1]; b = c[2]; }
    if (inX > 0.55 && inX < 0.95 && Math.abs(v - (((cell * 3) % 4) - 1.5) * 0.07) < 0.008) { r = c[2]; g = c[0] * 0.5; b = c[1] + 0.3; }
    const max = Math.max(r, g, b), e = Math.ceil(Math.log2(max) + 1e-9), k = 256 / 2 ** e, i = (y * W + x) * 4;
    data[i] = Math.min(255, r * k); data[i + 1] = Math.min(255, g * k); data[i + 2] = Math.min(255, b * k); data[i + 3] = e + 128;
  }
  return Buffer.concat([header, data]);
}

interface Contrast { text: number; around: number; bright: number; mean: number; worst: number }
/** Контраст титра по WCAG: яркость букв против кольца 3…14 px вокруг них (среднего и 95-го процентиля — самых светлых мест). */
const contrast = (mask: string, png: string) => page.evaluate(`(async () => {
  const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height); };
  const M = await load('${mask}'), F = await load('${png}'), W = M.width, H = M.height;
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const lum = (d, i) => 0.2126 * lin(d[i * 4]) + 0.7152 * lin(d[i * 4 + 1]) + 0.0722 * lin(d[i * 4 + 2]);
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) ink[i] = lum(M.data, i) > 0.02 ? (lum(M.data, i) > 0.7 ? 2 : 1) : 0;
  const near = (x, y, r) => { for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r && ink[(y + dy) * W + x + dx]) return true; return false; };
  let t = 0, nt = 0; const ring = [];
  for (let y = 14; y < H - 14; y++) for (let x = 14; x < W - 14; x++) {
    const i = y * W + x;
    if (ink[i] === 2) { t += lum(F.data, i); nt++; } else if (!ink[i] && near(x, y, 14) && !near(x, y, 3)) ring.push(lum(F.data, i));
  }
  ring.sort((a, b) => a - b);
  const text = t / nt, around = ring.reduce((a, b) => a + b, 0) / ring.length, bright = ring[Math.floor(ring.length * 0.95)];
  return { text, around, bright, mean: (text + 0.05) / (around + 0.05), worst: (text + 0.05) / (bright + 0.05) };
})()`) as Promise<Contrast>;

/** Пиксели маски (объект, без каймы 2 px) и фона (дальше 6 px): наибольшее и среднее различие двух кадров. */
const compare = (mask: string, a: string, b: string) => page.evaluate(`(async () => {
  const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height); };
  const M = await load('${mask}'), A = await load('${a}'), B = await load('${b}'), W = M.width, H = M.height;
  const on = (x, y) => Math.max(M.data[(y * W + x) * 4], M.data[(y * W + x) * 4 + 1], M.data[(y * W + x) * 4 + 2]) > 5;
  const all = (x, y, r, v) => { for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (on(x + dx, y + dy) !== v) return false; return true; };
  const acc = () => ({ n: 0, max: 0, a: 0, b: 0 }), obj = acc(), bg = acc();
  for (let y = 6; y < H - 6; y++) for (let x = 6; x < W - 6; x++) {
    const g = all(x, y, 2, true) ? obj : all(x, y, 6, false) ? bg : null;
    if (!g) continue;
    for (let k = 0; k < 3; k++) { const i = (y * W + x) * 4 + k; g.max = Math.max(g.max, Math.abs(A.data[i] - B.data[i])); g.a += A.data[i]; g.b += B.data[i]; g.n++; }
  }
  for (const g of [obj, bg]) { g.a /= g.n; g.b /= g.n; }
  return { obj, bg };
})()`) as Promise<Record<'obj' | 'bg', { n: number; max: number; a: number; b: number }>>;

const psnr = (a: string, b: string) => page.evaluate(`(async () => {
  const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const x = await load('${a}'), y = await load('${b}');
  let se = 0;
  for (let i = 0; i < x.length; i += 4) for (let k = 0; k < 3; k++) se += (x[i + k] - y[i + k]) ** 2;
  return se === 0 ? 1000 : 10 * Math.log10((255 * 255) / (se / ((x.length / 4) * 3)));
})()`) as Promise<number>;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight неон '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  await fs.mkdir(path.join(dir, 'assets'));
  await fs.writeFile(path.join(dir, 'assets', 'neon.hdr'), neonHdr());
  const st = new Store(createProject({ duration: 8, fps: 30, w: 1920, h: 1080 }));
  const layer = (id: string, type: string, name: string, params: Record<string, unknown>) => ({ type: 'add_layer', shot: 's', layer: { id, type, name, params } });
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Неон', start: { s: 0 }, end: { s: 8 } },
    layer('env', 'environment', 'Фон', { hdri: 'assets/neon.hdr', background: true }),
    layer('arc', 'lightArcs', 'Дуга', { curvature: 70, length: 1750, width: 10, position: [0, 300, 0] }),
    layer('rails', 'lightArcs', 'Полосы', { color: '#FFB020', color2: '#FF2BD6', curvature: -35, length: 1500, width: 4, count: 3, spacing: 34, glow: 22, speed: 0.5, position: [0, -330, 0], gradient: 'copies' }),
    layer('title', 'text2d', 'Титр', { text: 'ТВОЙ ТЕКСТ', size: 180 }),
    { type: 'set_keys', target: P('env', 'rotation'), keys: [{ time: { s: 0 }, v: -16, ease: 'linear' }, { time: { s: 8 }, v: 26, ease: 'linear' }] },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForFunction('window.__innerlight?.doc?.shots.length === 1');
  await frame(1); // первый кадр запускает загрузку .hdr
  await page.waitForTimeout(2500);
}, 120000);
afterAll(async () => {
  await app?.close();
  for (const d of [dir, work]) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

afterEach(async () => { if (gl) await restore(); });

it('читаемость титра: приглушённый фон и дуги на тёмном неоне; три момента анимации', async () => {
  if (!gl) return;
  const T = 1.7;
  await enable({ env: false, arc: false, rails: false });
  const mask = await frame(T);
  await undo();
  const variants: Record<string, Contrast> = {};
  const shot = async (name: string, file: string) => { const png = await frame(T); await save(file, png); variants[name] = await contrast(mask, png); };
  await enable({ arc: false, rails: false });
  await shot('фон 100 %, без дуг', 'neon-before.png');
  await set([['env', 'backgroundIntensity', 0.25]]);
  await shot('фон 25 %, без дуг', 'neon-dimmed.png');
  await undo(2);
  await shot('фон 100 %, дуги', 'neon-arcs-bright-bg.png');
  await set([['env', 'backgroundIntensity', 0.25]]);
  await shot('фон 25 %, дуги', 'neon-arcs-dimmed.png');
  await set([['arc', 'position', [0, -20, 0]]]);
  await shot('фон 25 %, дуга через титр', 'neon-arcs-crossing.png');
  await undo();
  console.log('контраст титра', JSON.stringify(variants, (_k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)));
  await fs.writeFile(path.join(out, 'neon-contrast.json'), JSON.stringify(variants, null, 2));
  expect(variants['фон 25 %, без дуг']!.mean).toBeGreaterThan(variants['фон 100 %, без дуг']!.mean);
  expect(variants['фон 25 %, дуги']!.mean).toBeGreaterThan(variants['фон 100 %, дуги']!.mean);
  expect(variants['фон 25 %, дуги']!.mean).toBeGreaterThan(4.5);

  const moments = [await frame(0.6), await frame(1.7), await frame(2.8)];
  for (const [i, png] of moments.entries()) await save(`neon-moment-${i + 1}.png`, png);
  expect(await psnr(moments[0]!, moments[1]!)).toBeLessThan(35);
  expect(await psnr(moments[1]!, moments[2]!)).toBeLessThan(35);
  expect(await psnr(moments[1]!, await frame(1.7))).toBeGreaterThan(45); // тот же момент — тот же кадр после скраба
  // без окружения (его поворот анимирован) кадры через период импульса совпадают: 4 с у дуги и 2 с у полос
  await enable({ env: false });
  expect(await psnr(await frame(1.3), await frame(5.3))).toBeGreaterThan(45);
  await undo(2);
}, 300000);

it('фон и свет HDRI на объектах меняются независимо', async () => {
  if (!gl) return;
  await apply([{ type: 'add_layer', shot: 's', layer: { id: 'solid3d', type: 'text3d', name: 'Объект', params: { text: 'HDRI', size: 0.8, geometry: 'extruded', position: [0, -0.2, 0] } } }]);
  await enable({ title: false, arc: false, rails: false, env: false });
  // шрифт объёмного текста грузится асинхронно: ждём, пока объект появится и кадр перестанет меняться
  let mask = await frame(1);
  await expect.poll(async () => {
    await page.waitForTimeout(400);
    const next = await frame(1), stable = next === mask && (await compare(next, next, next)).obj.n > 500;
    mask = next;
    return stable;
  }, { timeout: 30000 }).toBe(true);
  await undo();
  await enable({ title: false, arc: false, rails: false });
  const full = await frame(1);
  await set([['env', 'backgroundIntensity', 0.25]]);
  const dimBg = await frame(1);
  await undo();
  await set([['env', 'lightIntensity', 0.15]]);
  const dimLight = await frame(1);
  await save('neon-object-full.png', full); await save('neon-object-dim-bg.png', dimBg); await save('neon-object-dim-light.png', dimLight);
  const bg = await compare(mask, full, dimBg), light = await compare(mask, full, dimLight);
  console.log('фон 25 %', JSON.stringify(bg), 'свет 15 %', JSON.stringify(light));
  expect(bg.obj.n).toBeGreaterThan(500);
  expect(bg.obj.max).toBeLessThanOrEqual(2);
  expect(bg.bg.b).toBeLessThan(bg.bg.a * 0.8);
  expect(light.bg.max).toBeLessThanOrEqual(2);
  expect(light.obj.b).toBeLessThan(light.obj.a * 0.95);
  await undo(3); // свет, видимость, объект
}, 300000);

it('«+ Слой» → «Световые дуги»: параметры в инспекторе, слой виден в кадре, отмена возвращает кадр', async () => {
  if (!gl) return;
  const before = await frame(1.7), layers = () => withModel<number>('return m.doc.shots[0].layers.length;');
  const n = await layers();
  await openTab(page, 'Слои');
  await page.getByRole('button', { name: 'Добавить слой' }).click();
  await page.getByRole('option', { name: 'Световые дуги' }).click();
  expect(await layers()).toBe(n + 1);
  for (const label of ['Толщина', 'Кривизна', 'Скорость импульса', 'Фаза импульса', 'Радиус ореола']) await page.getByText(label, { exact: true }).first().waitFor();
  expect(await psnr(before, await frame(1.7))).toBeLessThan(35);
  await page.screenshot({ path: path.join(out, 'neon-inspector.png') });
  await page.getByRole('button', { name: 'Отменить', exact: true }).click(); // горячую клавишу ловит меню приложения — тесту его не нажать
  await expect.poll(layers).toBe(n);
  expect(await psnr(before, await frame(1.7))).toBeGreaterThan(45);
  await withModel(`m.select({ kind: 'layer', shot: 's', id: 'env' });`);
  for (const label of ['Яркость фона', 'Свет на объекты']) await page.getByText(label, { exact: true }).first().waitFor();
  await page.screenshot({ path: path.join(out, 'neon-inspector-env.png') });
}, 120000);

it('эффект на слое дуг меняет только их: фон и титр на месте', async () => {
  if (!gl) return;
  const before = await frame(1.7);
  await apply([{ type: 'add_stack', target: 'shots/s/layers/arc', item: { type: 'blur', params: { amount: 0.6 } } }]);
  const after = await frame(1.7);
  await save('neon-arc-blur.png', after);
  expect(await psnr(before, after)).toBeLessThan(45);
  // угол кадра далеко от дуги: эффект слоя туда не дотягивается
  const corner = (png: string) => page.evaluate(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return [...g.getImageData(6, Math.round(i.height / 2), 1, 1).data].slice(0, 3); })()`) as Promise<number[]>;
  const a = await corner(before), b = await corner(after);
  for (let k = 0; k < 3; k++) expect(Math.abs(a[k]! - b[k]!)).toBeLessThanOrEqual(2);
}, 120000);

it('экспорт PNG — тот же кадр, что и превью', async () => {
  if (!gl) return;
  await set([['env', 'backgroundIntensity', 0.25]]);
  const preview = await frame(1), target = path.join(work, 'frames');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
  await page.getByRole('dialog', { name: 'Экспорт' }).waitFor();
  await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
  await page.getByRole('combobox', { name: 'Размер' }).selectOption('0.5');
  await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  const exported = (await fs.readFile(path.join(target, 'frame_00031.png'))).toString('base64'); // нумерация с 1: это t = 1 с
  await save('neon-export-preview.png', preview);
  await save('neon-export-frame.png', exported);
  // вьюпорт и экспорт разного размера: оба кадра приводятся к общему меньшему, чтобы сравнивать картинку, а не сетку пикселей
  const small = (png: string) => page.evaluate(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode(); const c = document.createElement('canvas'); c.width = 240; c.height = 135; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(i, 0, 0, 240, 135); return c.toDataURL('image/png').split(',')[1]; })()`) as Promise<string>;
  const same = await psnr(await small(preview), await small(exported));
  console.log('экспорт против превью, PSNR', same);
  expect(same).toBeGreaterThan(30);
  await page.keyboard.press('Escape');
}, 300000);

it('время кадра во вьюпорте (замер, не порог)', async () => {
  if (!gl) return;
  // рендер вьюпорта без кодирования PNG: readPixels одного пикселя дожидается, пока GPU закончит кадр
  const measure = () => page.evaluate(`(() => {
    const m = window.__innerlight, c = document.querySelector('[data-testid=viewport]'), gl = c.getContext('webgl2'), px = new Uint8Array(4);
    const one = (t) => { m.seek(t); const s = performance.now(); m.renderNow(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return performance.now() - s; };
    one(0.05);
    const all = [];
    for (let i = 1; i <= 15; i++) all.push(one(i * 0.4));
    return all.sort((a, b) => a - b)[7];
  })()`) as Promise<number>;
  const result: Record<string, number> = {};
  await enable({ arc: false, rails: false });
  result['HDRI + титр'] = await measure();
  await undo();
  result['+ 4 дуги (2 слоя)'] = await measure();
  await set([['arc', 'count', 12], ['rails', 'count', 12], ['arc', 'glow', 120], ['rails', 'glow', 120]]);
  result['+ 24 дуги, широкий ореол'] = await measure();
  await undo();
  const gpu = await page.evaluate(`(() => { const g = document.createElement('canvas').getContext('webgl2'); const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'неизвестно'; })()`) as string;
  console.log('время кадра, мс', JSON.stringify(result), gpu);
  const size = await page.evaluate(`(() => { const c = document.querySelector('[data-testid=viewport]'); return c.width + '×' + c.height; })()`) as string;
  console.log('размер вьюпорта', size);
  await fs.writeFile(path.join(out, 'neon-perf.json'), JSON.stringify({ gpu, size, ms: result }, null, 2));
  expect(result['+ 4 дуги (2 слоя)']).toBeGreaterThan(0);
}, 600000);
