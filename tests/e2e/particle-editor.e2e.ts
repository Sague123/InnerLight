/**
 * Particle Editor (этап P0) в собранном приложении: отдельное рабочее пространство «Частицы» из четырёх докируемых панелей
 * (слева эмиттеры и модули, по центру вьюпорт, справа параметры, снизу таймлайн эмиттеров), переход в него из выбранной
 * системы и обратно без потери состояния, основной вьюпорт в нём не рисуется. Два эмиттера в одном шоте, команды из панелей
 * меняют симуляцию и экспорт (одна запись истории), превью = экспорт, сохранение и повторное открытие, fps и снимки
 * в обычном и узком окне.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { loadProject, saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const P = <T,>(body: string) => page.evaluate(`(async (p) => { ${body} })(window.__innerlightParticles)`) as Promise<T>;
const shot = (name: string) => page.screenshot({ path: path.join(out, `${name}.png`) });
const editor = () => page.getByTestId('particle-editor');
const params = () => page.locator('.pe-inspector');
const timeline = () => page.getByTestId('particle-timeline');
const box = async (testid: string) => (await page.getByTestId(testid).first().boundingBox())!;
/** Группа докинга по заголовку вкладки (панели с канвасом dockview рисует поверх группы, не внутри неё). */
const groupOf = (title: string) => page.locator('.dv-groupview', { has: page.locator('.dv-tab', { hasText: title }) });
const mainViewport = () => page.locator('[data-testid="viewport"]');
/** Замеры для отчёта (vitest не показывает вывод прошедших тестов): test-results/particle-measure.json. */
const measure: Record<string, unknown> = {};
const note = async (k: string, v: unknown) => { measure[k] = v; await fs.writeFile(path.join(out, 'particle-measure.json'), JSON.stringify(measure, null, 2)); };
const SYSTEM = `m.doc.shots[0].layers.find((l) => l.type === 'particleSystem')`;
const emitters = () => M<{ id: string; name: string; enabled: boolean }[]>(`const s = ${SYSTEM}; return m.doc.shots[0].layers.filter((l) => l.parent === s.id).map((l) => ({ id: l.id, name: l.name, enabled: l.enabled }));`);
const total = async () => Object.values(await P<Record<string, number>>('return p.counts();')).reduce((a, b) => a + b, 0);

/** PSNR двух PNG (base64) одинакового размера. */
async function psnr(a: string, b: string): Promise<number> {
  return page.evaluate(`(async () => {
    const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height); const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const x = await load('${a}'), y = await load('${b}');
    if (x.length !== y.length) return -1;
    let se = 0;
    for (let i = 0; i < x.length; i += 4) for (let k = 0; k < 3; k++) se += (x[i + k] - y[i + k]) ** 2;
    const mse = se / ((x.length / 4) * 3);
    return mse === 0 ? 1000 : 10 * Math.log10((255 * 255) / mse);
  })()`) as Promise<number>;
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight particles '));
  // шот с камерой и текстом; систему частиц ставим из интерфейса (плитка библиотеки)
  const s = new Store(createProject({ duration: 6, fps: 30, w: 1280, h: 720 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'Искры', start: { s: 0 }, end: { s: 6 } },
    { type: 'add_layer', shot: 'a', layer: { id: 'title', type: 'text3d', name: 'Заголовок', params: { text: 'P0', size: 0.7, position: [0, 1.1, 0] } } },
  ] });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, s.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900));
  gl = await webglOk(page);
  await M(`m.seek(1);`);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('Particle Editor — пространство «Частицы»', () => {
  let montage: string[] = [];
  let mainFrame = '';

  it('плитка «Искры и пыль (система)» ставит систему одной записью и переключает в «Частицы»: 4 панели, без слоёв, инспектора и основного вьюпорта', async () => {
    await M(`m.setPreviewQuality('full');`);
    montage = await M<string[]>('return m.dock.ids().sort();');
    expect(await M<string>('return m.workspaces.active;')).toBe('Монтаж');
    // кадр основного вьюпорта до ухода — сравним после возврата
    await note('mainBefore', await M(`const c = document.querySelector('[data-testid=viewport]'); return { w: c.width, h: c.height, layout: m.dock.snapshot().grid };`));
    if (gl) mainFrame = await M<string>(`m.renderNow(); await new Promise((r) => setTimeout(r, 300)); return document.querySelector('[data-testid=viewport]').toDataURL('image/png').split(',')[1];`);
    const h0 = await M<number>('return m.store.history.length;');
    await M(`m.dock.open('library');`);
    await page.getByRole('searchbox', { name: 'Поиск в библиотеке' }).fill('система');
    await page.locator('.tile', { hasText: 'Искры и пыль (система)' }).click();
    await expect.poll(() => M<number>(`return m.doc.shots[0].layers.filter((l) => l.type === 'particleSystem').length;`)).toBe(1);
    expect(await M<number>('return m.store.history.length;')).toBe(h0 + 1);
    expect((await emitters()).map((e) => e.name)).toEqual(['Искры', 'Пыль']);
    await expect.poll(() => M<string>('return m.workspaces.active;'), { timeout: 15000 }).toBe('Частицы');
    await expect.poll(() => M<string[]>('return m.dock.ids().sort();'), { timeout: 15000 }).toEqual(['particleParams', 'particleTimeline', 'particleTree', 'particleView']);
    await expect.poll(() => editor().getByRole('treeitem').count()).toBe(3);
    // основной вьюпорт, слои и инспектор не дублируются и не рисуются в фоне
    expect(await mainViewport().count()).toBe(0);
    expect(await page.locator('[data-panel="layers"], [data-panel="inspector"]').count()).toBe(0);
    expect(await page.locator('header .tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент', 'Частицы']);
    // раскладка: слева дерево, по центру вьюпорт (самый большой), справа параметры, снизу таймлайн во всю ширину
    const [tree, view, par, tl] = [await box('particle-editor'), await box('particle-view'), await box('particle-params'), await box('particle-timeline')];
    expect(tree.x + tree.width).toBeLessThanOrEqual(view.x + 2);
    expect(view.x + view.width).toBeLessThanOrEqual(par.x + 2);
    expect(tl.y).toBeGreaterThanOrEqual(view.y + view.height - 2);
    expect(tl.width).toBeGreaterThan(view.width + par.width);
    expect(view.width).toBeGreaterThan(Math.max(tree.width, par.width));
  });

  it('два эмиттера рисуются в одном шоте; счётчик — фактические частицы обоих; снимок обычного окна', async () => {
    if (!gl) return;
    await M(`m.seek(2.6); m.renderNow();`);
    await expect.poll(() => P<Record<string, number>>('return p.counts();').then((c) => Object.values(c).filter((n) => n > 0).length), { timeout: 10000 }).toBe(2);
    const n = await total();
    expect(Number((await page.getByTestId('particle-count').textContent())!.replace(/\D/g, ''))).toBe(n);
    // дорожки обоих эмиттеров на таймлайне, у искр (цикл 1.2 с) — вспышки в начале каждого цикла
    const [sparks, dust] = await emitters();
    await expect.poll(() => timeline().locator(`[data-emitter-lane="${sparks!.id}"] .pe-burst`).count()).toBe(5);
    expect(await timeline().locator(`[data-emitter-lane="${dust!.id}"] .pe-prewarm`).count()).toBe(0); // прогрев до начала шота за краем
    const [sp] = await emitters();
    await page.locator(`[data-emitter="${sp!.id}"]`).click();
    await page.locator('.pe-mod[data-module="spawnBurst"] .pe-name').click();
    await page.waitForTimeout(300);
    await shot('particle-editor-wide');
  });

  it('fps вьюпорта частиц при игре (обычное окно) — реальный замер, основной вьюпорт не рисуется', async () => {
    if (!gl) return;
    await page.getByRole('button', { name: 'Играть превью' }).click();
    await page.waitForTimeout(3200);
    const fps = await P<number>('return p.fps();');
    const n = await total();
    await page.getByRole('button', { name: 'Пауза превью' }).click();
    await note('fpsWide', { window: '1600x900', fps, particles: n, gl: 'SwiftShader (программный WebGL, без GPU)' });
    expect(fps).toBeGreaterThan(0);
    expect(await mainViewport().count()).toBe(0);
  });

  it('выключение, копия и удаление эмиттера из панели меняют симуляцию; каждое — одна запись истории; undo', async () => {
    if (!gl) return;
    await M(`m.seek(2.6); m.renderNow();`);
    await page.waitForTimeout(400);
    const base = await P<Record<string, number>>('return p.counts();');
    const [sparks, dust] = await emitters();
    const h0 = await M<number>('return m.store.history.length;');
    await editor().getByRole('switch', { name: `Включён: ${dust!.name}` }).click();
    await expect.poll(() => P<Record<string, number>>('return p.counts();').then((c) => c[dust!.id] ?? 0)).toBe(0);
    expect(await M<number>('return m.store.history.length;')).toBe(h0 + 1);
    await editor().getByRole('button', { name: `Дублировать эмиттер: ${sparks!.name}` }).click();
    await expect.poll(async () => (await emitters()).length).toBe(3);
    expect(await M<number>('return m.store.history.length;')).toBe(h0 + 2);
    const copy = (await emitters())[1]!;
    expect(copy.name).toBe('Искры копия');
    await expect.poll(() => timeline().locator('.pe-tl-row').count()).toBe(3);
    await expect.poll(() => P<Record<string, number>>('return p.counts();').then((c) => c[copy.id] ?? 0)).toBeGreaterThan(0);
    // экспортный кадр (камера шота) с копией отличается от кадра без неё
    const withCopy = await P<string>('return p.snapshot(320, 180, 2, "camera");');
    await M('m.undo();');
    await expect.poll(async () => (await emitters()).length).toBe(2);
    const without = await P<string>('return p.snapshot(320, 180, 2, "camera");');
    expect(await psnr(withCopy, without)).toBeLessThan(45);
    await M('m.undo();');
    await expect.poll(() => P<Record<string, number>>('return p.counts();').then((c) => c[dust!.id] ?? 0)).toBe(base[dust!.id]);
  });

  it('параметр модуля в панели «Параметры модуля» виден в превью сразу', async () => {
    if (!gl) return;
    const [sparks] = await emitters();
    await editor().locator(`[data-emitter="${sparks!.id}"]`).click();
    await editor().locator('.pe-mod[data-module="spawnBurst"] .pe-name').click();
    await M(`m.seek(0.5);`);
    const field = params().getByRole('spinbutton').first();
    await field.fill('500');
    await field.press('Enter');
    await expect.poll(() => M<number>(`return m.doc.shots[0].layers.find((l) => l.id === '${sparks!.id}').stack.find((i) => i.type === 'spawnBurst').params.count.value;`)).toBe(500);
    await expect.poll(() => P<Record<string, number>>('return p.counts();').then((c) => c[sparks!.id] ?? 0)).toBeGreaterThan(400);
    await M('m.undo(); m.seek(2);');
  });

  it('модуль встаёт в свою стадию; перестановка внутри стадии', async () => {
    const [, dust] = await emitters();
    await editor().locator(`[data-emitter="${dust!.id}"]`).click();
    const stack = () => M<string[]>(`return m.doc.shots[0].layers.find((l) => l.id === '${dust!.id}').stack.map((i) => i.type);`);
    expect(await stack()).toEqual(['spawnRate', 'shape', 'init', 'drag', 'overLife', 'render']);
    await editor().getByRole('button', { name: 'Модуль: Update · каждый шаг' }).click();
    await page.getByRole('option', { name: 'Гравитация' }).click();
    expect(await stack()).toEqual(['spawnRate', 'shape', 'init', 'drag', 'overLife', 'gravity', 'render']);
    await editor().getByRole('button', { name: 'Модуль выше: Гравитация' }).click();
    expect(await stack()).toEqual(['spawnRate', 'shape', 'init', 'drag', 'gravity', 'overLife', 'render']);
    await M('m.undo(); m.undo();');
    expect(await stack()).toEqual(['spawnRate', 'shape', 'init', 'drag', 'overLife', 'render']);
  });

  it('таймлайн эмиттеров: полосу тянут за середину (начало) и за край (длительность) — одна запись на перетаскивание', async () => {
    const [, dust] = await emitters();
    const par = (k: string) => M<number | undefined>(`return m.doc.shots[0].layers.find((l) => l.id === '${dust!.id}').params.${k}?.value;`);
    const bar = timeline().getByTestId(`emitter-bar-${dust!.id}`);
    const b = (await bar.boundingBox())!;
    const lane = (await timeline().locator('.pe-tl-tracks').boundingBox())!;
    const perSecond = lane.width / 6;
    const h0 = await M<number>('return m.store.history.length;');
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + perSecond * 0.5, b.y + b.height / 2, { steps: 4 });
    await page.mouse.move(b.x + b.width / 2 + perSecond, b.y + b.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => par('start')).toBeCloseTo(1, 1);
    expect(await M<number>('return m.store.history.length;')).toBe(h0 + 1);
    // правый край: длительность (было «до конца шота» → 5 с − 1 с)
    const b2 = (await bar.boundingBox())!;
    await page.mouse.move(b2.x + b2.width - 2, b2.y + b2.height / 2);
    await page.mouse.down();
    await page.mouse.move(b2.x + b2.width - 2 - perSecond * 2, b2.y + b2.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => par('duration')).toBeCloseTo(3, 1);
    expect(await M<number>('return m.store.history.length;')).toBe(h0 + 2);
    // до начала эмиттера частиц пыли нет
    if (gl) {
      await M(`m.seek(0.5); m.renderNow();`);
      await expect.poll(() => P<Record<string, number>>('return p.counts();').then((c) => c[dust!.id] ?? -1)).toBe(0);
    }
    await M('m.undo(); m.undo(); m.seek(2);');
    expect(await par('start')).toBe(0);
  });

  it('скраб назад и вперёд даёт тот же кадр, что проигрывание по порядку', async () => {
    if (!gl) return;
    for (let i = 0; i <= 75; i += 5) await M(`m.seek(${i / 30}); m.renderNow();`);
    const seq = await P<string>('return p.snapshot(320, 180, 2.5, "orbit");');
    await M('m.seek(5.5);');
    await P('p.snapshot(320, 180, 5.5, "orbit"); return 0;');
    await M('m.seek(0.2);');
    await P('p.snapshot(320, 180, 0.2, "orbit"); return 0;');
    const jump = await P<string>('return p.snapshot(320, 180, 2.5, "orbit");');
    expect(await psnr(seq, jump)).toBe(1000);
  });

  it('уход в «Сцену» и «Монтаж» и возврат: состояние редактора и основной сцены не теряется', async () => {
    const [sparks] = await emitters();
    // состояние редактора: выбранный модуль, отрезок, камера шота
    await editor().locator(`[data-emitter="${sparks!.id}"]`).click();
    await editor().locator('.pe-mod[data-module="gravity"] .pe-name').click();
    await page.getByRole('radio', { name: 'Камера шота' }).click();
    await M(`m.seek(2);`);
    const rangeText = async () => (await timeline().locator('.pe-range-text').textContent())!.trim();
    const handle = timeline().getByLabel('Начало отрезка');
    const hb = (await handle.boundingBox())!;
    const lane = (await timeline().locator('.pe-tl-tracks').boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(lane.x + lane.width / 6, hb.y + hb.height / 2, { steps: 4 });
    await page.mouse.up();
    const range = await rangeText();
    expect(range).toMatch(/Отрезок 0?0?:?0?1/);
    // в «Сцену»: стандартная раскладка сцены, основной вьюпорт снова рисует
    await page.locator('header .tabs button', { hasText: 'Сцена' }).click();
    await expect.poll(() => M<string>('return m.workspaces.active;')).toBe('Сцена');
    await expect.poll(() => mainViewport().count()).toBe(1);
    expect(await M<string[]>('return m.dock.ids();')).not.toContain('particleView');
    expect(await M<number>('return m.time;')).toBeCloseTo(2, 5);
    // для сравнения: fps основного вьюпорта «Сцены» при игре в том же окружении
    if (gl) {
      await M('m.play();');
      await page.waitForTimeout(3200);
      await note('fpsSceneViewport', { window: '1600x900', fps: await M<number>('return m.viewportFps;'), gl: 'SwiftShader (программный WebGL, без GPU)' });
      await M('m.pause(); m.seek(2);');
    }
    // в «Монтаж»: раскладка та же, что была до редактора (плюс открытая нами библиотека)
    await page.locator('header .tabs button', { hasText: 'Монтаж' }).click();
    await expect.poll(() => M<string>('return m.workspaces.active;')).toBe('Монтаж');
    expect((await M<string[]>('return m.dock.ids().sort();')).filter((id) => id !== 'library')).toEqual(montage.filter((id) => id !== 'library'));
    // назад в «Частицы»: тот же модуль в параметрах, тот же отрезок, камера шота
    await page.locator('header .tabs button', { hasText: 'Частицы' }).click();
    await expect.poll(() => M<string>('return m.workspaces.active;')).toBe('Частицы');
    await expect.poll(() => params().locator('.pe-h').textContent()).toContain('Гравитация');
    expect(await rangeText()).toBe(range);
    expect(await page.getByRole('radio', { name: 'Камера шота' }).getAttribute('aria-checked')).toBe('true');
    await page.getByRole('radio', { name: 'Орбита' }).click();
    await timeline().getByRole('button', { name: 'Весь шот' }).click();
  });

  it('панель открепляется в плавающее окно и возвращается; превью продолжает рисовать', async () => {
    await groupOf('Вьюпорт частиц').getByRole('button', { name: 'Открепить панель' }).click();
    const floating = page.locator('.dv-resize-container', { has: page.locator('.dv-tab', { hasText: 'Вьюпорт частиц' }) });
    await expect.poll(() => floating.count()).toBe(1);
    if (gl) {
      await M(`m.seek(2.4); m.renderNow();`);
      await expect.poll(() => total()).toBeGreaterThan(0);
    }
    await page.waitForTimeout(500);
    await shot('particle-editor-floating');
    await floating.getByRole('button', { name: 'Вернуть панель в раскладку' }).click();
    await expect.poll(() => floating.count()).toBe(0);
    await page.getByRole('button', { name: 'Панели' }).click();
    await page.getByRole('button', { name: /Сбросить раскладку/ }).click();
    await expect.poll(() => M<string[]>('return m.dock.ids().sort();')).toEqual(['particleParams', 'particleTimeline', 'particleTree', 'particleView']);
  });

  it('превью «камера шота» совпадает с экспортом того же кадра', async () => {
    if (!gl) return;
    await M(`m.dispatch([{ type: 'set_layer', shot: 'a', layer: 'title', enabled: false }]);`);
    const target = path.join(os.tmpdir(), `innerlight-pe-export-${Date.now()}`);
    await fs.mkdir(target, { recursive: true });
    const f = 45; // 1.5 с при 30 fps
    await M(`m.exportOpen = true; m.changed();`);
    await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
    await page.getByRole('combobox', { name: 'Размер' }).selectOption('0.5');
    await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
    await page.evaluate(`window.__exportStart(${JSON.stringify(path.join(target, 'frames'))})`);
    await expect.poll(async () => { try { return (await fs.readdir(path.join(target, 'frames'))).filter((x) => x.endsWith('.png')).length; } catch { return 0; } }, { timeout: 120000 }).toBeGreaterThan(f);
    const files = (await fs.readdir(path.join(target, 'frames'))).filter((x) => x.endsWith('.png')).sort();
    const exported = (await fs.readFile(path.join(target, 'frames', files[f]!))).toString('base64');
    const dims = await page.evaluate(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${exported}'; await i.decode(); return [i.width, i.height]; })()`) as [number, number];
    const preview = await P<string>(`return p.snapshot(${dims[0]}, ${dims[1]}, ${f / 30}, 'camera');`);
    const db = await psnr(preview, exported);
    await note('previewVsExport', { size: dims, frame: f, psnr: db });
    expect(db).toBeGreaterThan(40);
    await M(`m.exportOpen = false; m.changed(); m.undo();`);
    await fs.rm(target, { recursive: true, force: true });
  });

  it('закрытие редактора возвращает туда, откуда пришли; основной вьюпорт показывает тот же кадр', async () => {
    await M('m.seek(1);');
    await editor().getByRole('button', { name: 'Закрыть редактор частиц' }).click();
    await expect.poll(() => M<string>('return m.workspaces.active;')).toBe('Монтаж');
    await expect.poll(() => mainViewport().count()).toBe(1);
    // система закрыта — вкладка «Частицы» уходит из шапки
    expect(await page.locator('header .tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент']);
    if (gl && mainFrame) {
      // система частиц добавлена в шот — поэтому сравниваем кадр с выключенной системой
      await M(`const s = ${SYSTEM}; m.dispatch([{ type: 'set_layer', shot: 'a', layer: s.id, enabled: false }]);`);
      const again = await M<string>(`m.renderNow(); await new Promise((r) => setTimeout(r, 500)); return document.querySelector('[data-testid=viewport]').toDataURL('image/png').split(',')[1];`);
      await note('mainAfter', await M(`const c = document.querySelector('[data-testid=viewport]'); return { w: c.width, h: c.height, layout: m.dock.snapshot().grid };`));
      const db = await psnr(mainFrame, again);
      await note('mainViewportRoundTripPsnr', db);
      expect(db).toBeGreaterThan(45);
      await M('m.undo();');
      await M(`m.seek(2.6); m.renderNow();`);
      await page.waitForTimeout(400);
      await shot('particle-main-scene');
    }
  });

  it('узкое окно: те же четыре панели, вьюпорт по центру; снимок и fps', async () => {
    if (!gl) return;
    const t0 = Date.now();
    await M(`const s = ${SYSTEM}; m.openParticles('a', s.id);`);
    // вход заново: четыре панели и новый рендерер вьюпорта (на программном WebGL компиляция шейдеров — секунды)
    await expect.poll(() => M<string>('return m.workspaces.active;'), { timeout: 15000 }).toBe('Частицы');
    await expect.poll(() => total(), { timeout: 15000 }).toBeGreaterThan(0);
    await note('reopenMs', Date.now() - t0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1024, 700));
    await page.waitForTimeout(700);
    await M(`m.seek(2.6); m.renderNow();`);
    await page.waitForTimeout(300);
    for (const id of ['particle-editor', 'particle-view', 'particle-params', 'particle-timeline']) expect(await page.getByTestId(id).isVisible()).toBe(true);
    const [tree, view, par] = [await box('particle-editor'), await box('particle-view'), await box('particle-params')];
    expect(tree.x).toBeLessThan(view.x);
    expect(par.x).toBeGreaterThan(view.x);
    await shot('particle-editor-narrow');
    await page.getByRole('button', { name: 'Играть превью' }).click();
    await page.waitForTimeout(3200);
    const fps = await P<number>('return p.fps();');
    await page.getByRole('button', { name: 'Пауза превью' }).click();
    await note('fpsNarrow', { window: '1024x700', fps, particles: await total(), gl: 'SwiftShader (программный WebGL, без GPU)' });
    expect(fps).toBeGreaterThan(0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900));
    await page.waitForTimeout(400);
  });

  it('сохранение и повторное открытие: система и эмиттеры на месте, кадр тот же', async () => {
    const before = await M<unknown>(`await m.flush(); return ${SYSTEM};`);
    const docBefore = (await loadProject(dir)).doc;
    expect(docBefore.shots[0]!.layers.filter((l) => l.type === 'emitter')).toHaveLength(2);
    // кадр системы до закрытия: редактор открыт заново, снимок — из его вьюпорта
    await M(`const s = ${SYSTEM}; m.openParticles('a', s.id);`);
    await expect.poll(() => page.getByTestId('particle-view').count(), { timeout: 15000 }).toBe(1);
    const snapA = gl ? await P<string>('return p.snapshot(320, 180, 2, "camera");') : '';
    await app.close();
    ({ app, page } = await launch(dir));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900));
    await expect.poll(() => M<boolean>('return !!m.dock;')).toBe(true);
    await M(`m.seek(2);`);
    expect(await M<unknown>(`return ${SYSTEM};`)).toEqual(before);
    await M(`const s = ${SYSTEM}; m.openParticles('a', s.id);`);
    await expect.poll(() => editor().count(), { timeout: 15000 }).toBe(1);
    if (gl) {
      await page.waitForTimeout(500);
      const snapB = await P<string>('return p.snapshot(320, 180, 2, "camera");');
      expect(await psnr(snapA, snapB)).toBeGreaterThan(45);
      await M(`m.seek(2.6); m.renderNow();`);
      await page.waitForTimeout(300);
      await shot('particle-editor-reopened');
    }
  });
});
