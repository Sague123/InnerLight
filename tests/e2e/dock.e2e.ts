/**
 * Этап 19.4: панели и рабочие пространства (dockview). Раскладка — в настройках пользователя:
 * Graph editor тянется вкладкой в панель инспектора, раскладка переживает перезапуск, сбрасывается к стандартной;
 * свои рабочие пространства; несколько одинаковых панелей.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, userData: string;

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const panels = () => withModel<string[]>('return m.dock.ids().sort();');
/** Вкладки той группы, где лежит вкладка с этим названием. */
const groupOf = (title: string) => page.evaluate(`(() => {
  const tab = [...document.querySelectorAll('.dv-tab')].find((el) => el.textContent.trim() === ${JSON.stringify(title)});
  const g = tab && tab.closest('.dv-groupview');
  return g ? [...g.querySelectorAll('.dv-tab')].map((el) => el.textContent.trim()) : null;
})()`) as Promise<string[] | null>;
const tab = (title: string) => page.locator('.dv-tab', { hasText: new RegExp(`^${title}$`) });

async function start() {
  ({ app, page } = await launch(dir, userData));
  await until('m.doc && m.dock && m.dock.ids().length > 0');
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight панели '));
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-ud-dock-'));
  const st = new Store(createProject({ duration: 8, bpm: 120, w: 640, h: 360 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's1', name: 'Первый', start: { s: 0 }, end: { s: 8 }, camera: false },
    { type: 'add_layer', shot: 's1', layer: { id: 'tx', type: 'text3d', name: 'Текст' } },
    { type: 'set_keys', target: 'shots/s1/layers/tx/params/scale', keys: [{ time: { s: 1 }, v: 1, ease: 'linear' }, { time: { s: 3 }, v: 2, ease: 'linear' }] },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  await start();
}, 120000);

afterAll(async () => { await app?.close(); });

describe('панели и рабочие пространства', () => {
  it('«Монтаж» и «Сцена» — две стандартные раскладки; панели не зависят от режима', async () => {
    // после редизайна левая группа «Монтажа» — вкладки «Браузер», «Библиотека», «Слои»
    expect(await panels()).toEqual(['claude', 'effects', 'inspector', 'layers', 'library', 'projectMedia', 'timeline', 'viewport']);
    expect(await groupOf('Библиотека')).toEqual(['Браузер', 'Библиотека', 'Слои']);
    expect(await page.locator('header .tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент']);
    await page.screenshot({ path: path.join(out, 'dock-montage.png') });
    await withModel(`m.setMode('scene');`);
    await until(`m.mode === 'scene' && m.dock.ids().includes('sceneTimeline')`);
    expect(await panels()).toEqual(['claude', 'effects', 'inspector', 'layers', 'sceneTimeline', 'viewport']);
    // Claude лежит вкладкой рядом с инспектором, как раньше
    expect(await groupOf('Инспектор')).toEqual(['Инспектор', 'Эффекты', 'AI Агент']);
    await page.screenshot({ path: path.join(out, 'dock-scene.png') });
  });

  it('Graph editor — своя панель: вкладкой в инспектор, раскладка переживает перезапуск, сбрасывается', async () => {
    const param = 'shots/s1/layers/tx/params/scale';
    // сам по себе график раскрывается внутри таймлайна; отдельная панель — своя
    await withModel(`m.openGraph('${param}');`);
    await until(`m.graphDock && !m.dock.has('graph')`);
    expect(await page.locator('.graph-dock .gk').count()).toBe(2);
    await withModel(`m.closeGraphDock(); m.openPanel('graph');`);
    await until(`m.dock.has('graph')`);
    // сначала он рядом с таймлайном слоёв
    expect(await groupOf('Graph editor')).toEqual(['Ключи сцены', 'Graph editor']);
    expect(await page.locator('.timeline.graph-panel .gk').count()).toBe(2);
    // тянем вкладку Graph editor в панель инспектора
    const from = (await tab('Graph editor').boundingBox())!;
    const target = (await page.locator('[data-panel=inspector]').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
    await page.mouse.up();
    await until(`m.dock.has('graph')`);
    await page.waitForTimeout(300);
    expect(await groupOf('Graph editor')).toEqual(['Инспектор', 'Эффекты', 'AI Агент', 'Graph editor']);
    expect(await groupOf('Ключи сцены')).toEqual(['Ключи сцены']);
    // раскладка записана в настройки пользователя (файл), а не в документ
    await page.waitForTimeout(500);
    const saved = JSON.parse(await fs.readFile(path_(userData, 'ui.json'), 'utf8')) as { workspaces: { active: string; items: { name: string; layout: { panels: Record<string, unknown> } | null }[] } };
    expect(saved.workspaces.active).toBe('Сцена');
    expect(Object.keys(saved.workspaces.items.find((w) => w.name === 'Сцена')!.layout!.panels)).toContain('graph');
    expect(JSON.stringify(await withModel('return m.doc;'))).not.toContain('dockview');

    // перезапуск: раскладка та же
    await app.close();
    await start();
    expect(await withModel<string>('return m.workspaces.active;')).toBe('Сцена');
    expect(await withModel<string>('return m.mode;')).toBe('scene');
    expect(await panels()).toEqual(['claude', 'effects', 'graph', 'inspector', 'layers', 'sceneTimeline', 'viewport']);
    expect(await groupOf('Graph editor')).toEqual(['Инспектор', 'Эффекты', 'AI Агент', 'Graph editor']);
    await page.screenshot({ path: path_(out, 'dock-graph-in-inspector.png') });

    // сброс к стандартной
    await page.getByRole('button', { name: 'Панели' }).click();
    await page.getByRole('button', { name: /Сбросить раскладку/ }).click();
    await until(`!m.dock.has('graph') && m.dock.ids().length === 6`);
    expect(await panels()).toEqual(['claude', 'effects', 'inspector', 'layers', 'sceneTimeline', 'viewport']);
    expect(await groupOf('Инспектор')).toEqual(['Инспектор', 'Эффекты', 'AI Агент']);
    await page.waitForTimeout(500);
    const after = JSON.parse(await fs.readFile(path_(userData, 'ui.json'), 'utf8')) as { workspaces: { items: { name: string; layout: { panels: Record<string, unknown> } | null }[] } };
    const l = after.workspaces.items.find((w) => w.name === 'Сцена')!.layout;
    expect(l === null || !Object.keys(l.panels).includes('graph')).toBe(true);
  });

  it('свои рабочие пространства: сохранить раскладку, переключаться, удалить', async () => {
    await withModel(`m.dock.close('claude');`);
    await until(`!m.dock.has('claude')`);
    await page.getByRole('button', { name: 'Панели' }).click();
    await page.getByLabel('Имя нового пространства').fill('Монтаж');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(page.getByText('Такое имя уже есть').isVisible()).resolves.toBe(true);
    await page.getByLabel('Имя нового пространства').fill('Мой монитор');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await until(`m.workspaces.active === 'Мой монитор'`);
    expect(await withModel<string>('return m.mode;')).toBe('scene');
    expect(await page.locator('header .tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент', 'Мой монитор']);
    await page.keyboard.press('Escape');
    // в «Монтаж» и обратно — раскладка «Моего монитора» (без Claude) на месте
    await page.locator('header .tabs button', { hasText: 'Монтаж' }).click();
    await until(`m.mode === 'montage' && m.dock.has('timeline')`);
    expect(await panels()).toContain('claude');
    await page.locator('header .tabs button', { hasText: 'Мой монитор' }).click();
    await until(`m.dock.has('sceneTimeline')`);
    expect(await panels()).toEqual(['effects', 'inspector', 'layers', 'sceneTimeline', 'viewport']);
    // Tab (смена режима) из своего пространства ведёт во встроенное другого режима
    await withModel(`m.setMode('montage');`);
    await until(`m.workspaces.active === 'Монтаж'`);
    await withModel(`m.deleteWorkspace('Мой монитор');`);
    expect(await page.locator('header .tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена', 'AI Агент']);
  });

  it('несколько одинаковых панелей: ещё один инспектор, закрыть, «только вьюпорт» и назад', async () => {
    const n = (await panels()).length;
    await page.getByRole('button', { name: 'Панели' }).click();
    await page.getByRole('button', { name: 'Ещё одна панель Инспектор' }).click();
    await until(`m.dock.ids().includes('inspector:2')`);
    expect((await panels()).length).toBe(n + 1);
    expect(await tab('Инспектор 2').count()).toBe(1);
    await page.keyboard.press('Escape');
    await withModel(`m.dock.close('inspector:2');`);
    await until(`!m.dock.ids().includes('inspector:2')`);
    // Mod+\ — только вьюпорт, ещё раз — всё как было
    const before = await panels();
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+\\`);
    await until(`m.dock.focused()`);
    // dockview не прячет соседние группы, а сжимает их в полоску
    const inspectorWidth = async () => (await page.locator('.dv-groupview', { has: tab('Инспектор') }).boundingBox())!.width;
    expect(await inspectorWidth()).toBeLessThan(5);
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+\\`);
    await until(`!m.dock.focused()`);
    expect(await inspectorWidth()).toBeGreaterThan(200);
    expect(await panels()).toEqual(before);
  });
});

const path_ = path.join;
