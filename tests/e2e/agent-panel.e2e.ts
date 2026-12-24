import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ElectronApplication, Page } from 'playwright-core';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string;
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'il-agent-ui-'));
  const store = demoStore();
  const setup = store.dispatch({ author: 'user', commands: [
    { type: 'add_marker', marker: { id: 'agentbeat', name: 'Удар AI', time: { s: 1 } } },
    { type: 'add_layer', shot: 'a', layer: { id: 'agenttitle', type: 'text2d', name: 'Титр AI', params: { text: 'ТИТР', position: [0, -180, 0] } } },
    { type: 'add_layer', shot: 'a', layer: { id: 'agenttitle2', type: 'text2d', name: 'Титр AI 2', params: { text: 'АКЦЕНТ', position: [0, 220, 0] } } },
  ] });
  if (!setup.ok) throw Error(setup.error.message);
  await saveProject(dir, store.doc, store.seq);
  process.env.INNERLIGHT_CLAUDE_CMD = JSON.stringify([process.execPath, path.join(import.meta.dirname, 'fake-claude.mjs')]);
  ({ app, page } = await launch(dir));
});
afterAll(async () => { await app?.close(); delete process.env.INNERLIGHT_CLAUDE_CMD; await fs.rm(dir, { recursive: true, force: true }); });
it('opens a separate agent workspace, preview and working sections without changing montage', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900));
  const ws = page.getByRole('tablist', { name: 'Рабочее пространство' });
  expect(await ws.getByRole('tab', { name: 'Монтаж' }).getAttribute('aria-selected')).toBe('true');
  await page.evaluate('window.__innerlight.seek(1)');
  await ws.getByRole('tab', { name: 'AI Агент' }).click();
  const panel = page.locator('section.agent-panel');
  expect(await panel.isVisible()).toBe(true);
  expect(await panel.getByRole('tab', { name: 'Чат' }).getAttribute('aria-selected')).toBe('true');
  expect(await panel.getByLabel('Провайдер агента').isVisible()).toBe(true);
  // предпросмотр по умолчанию свёрнут и раскрывается пользователем
  const preview = panel.getByRole('button', { name: 'Просмотр варианта' });
  expect(await preview.getAttribute('aria-expanded')).toBe('false');
  await preview.click();
  expect(await panel.getByLabel('Обновление предпросмотра').isVisible()).toBe(true);
  await panel.getByRole('img', { name: 'Локальный предпросмотр агента' }).waitFor({ state: 'visible', timeout: 45000 });
  await fs.mkdir(path.join(out, 'agent-panel'), { recursive: true });
  await page.screenshot({ path: path.join(out, 'agent-panel', 'early-1600.png') });
  await panel.getByRole('tab', { name: 'Инструменты' }).click();
  expect(await panel.getByText('Титры по битам', { exact: true }).isVisible()).toBe(true);
  await page.locator('.timeline .clip', { hasText: 'Вступление' }).click();
  await panel.getByLabel('Титр для инструмента').selectOption(['agenttitle', 'agenttitle2']);
  await panel.getByLabel('Метка инструмента').selectOption('agentbeat');
  await panel.getByRole('radio', { name: /Мягкий/ }).check();
  await panel.getByRole('button', { name: 'Проверить', exact: true }).click();
  expect(await panel.getByRole('button', { name: 'Показать вариант', exact: true }).isEnabled()).toBe(true);
  await panel.getByRole('button', { name: 'Показать вариант', exact: true }).click();
  await panel.getByText('Вариант: Мягкий').waitFor({ state: 'visible', timeout: 45000 });
  expect(await page.evaluate("window.__innerlight.doc.shots.find(s=>s.id==='a').layers.find(l=>l.id==='agenttitle').params.opacity?.keys.length ?? 0")).toBe(0);
  await page.screenshot({ path: path.join(out, 'agent-panel', 'proposal-1600.png') });
  await panel.getByRole('button', { name: 'Отклонить', exact: true }).click();
  expect(await page.evaluate("window.__innerlight.doc.shots.find(s=>s.id==='a').layers.find(l=>l.id==='agenttitle').params.opacity?.keys.length ?? 0")).toBe(0);
  await panel.getByRole('button', { name: 'Проверить', exact: true }).click();
  await page.evaluate("window.__innerlight.dispatch([{type:'set_shot',shot:'b',name:'Ручная правка'}], 'Ручная правка')");
  expect(await panel.getByRole('button', { name: 'Применить', exact: true }).isEnabled()).toBe(false);
  expect(await panel.getByText('Проект изменился: повторите проверку варианта.').isVisible()).toBe(true);
  await panel.getByRole('button', { name: 'Проверить', exact: true }).click();
  await panel.getByRole('button', { name: 'Применить', exact: true }).click();
  expect(await page.evaluate("window.__innerlight.doc.shots.find(s=>s.id==='a').layers.filter(l=>['agenttitle','agenttitle2'].includes(l.id)).map(l=>l.params.opacity.keys.length)")).toEqual([3, 3]);
  await panel.getByRole('tab', { name: 'История' }).click();
  expect(await panel.getByText('История действий', { exact: true }).isVisible()).toBe(true);
  await panel.getByRole('button', { name: 'Отменить действие агента', exact: true }).first().click();
  expect(await page.evaluate("window.__innerlight.doc.shots.find(s=>s.id==='a').layers.find(l=>l.id==='agenttitle').params.opacity?.keys.length ?? 0")).toBe(0);
  await panel.getByRole('tab', { name: 'Чат' }).click();
  await panel.getByLabel('Обновление предпросмотра').selectOption('1');
  await panel.getByLabel('Обновление предпросмотра').selectOption('manual');
  await panel.getByLabel('Открыть предпросмотр агента отдельно').click();
  await page.locator('[data-panel="agentPreview"]').waitFor({ state: 'visible', timeout: 10000 });
  await page.evaluate("window.__innerlight.dock.close('agentPreview')");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1024, 768));
  await page.waitForFunction('window.innerWidth <= 1100', null, { timeout: 15000 });
  await page.screenshot({ path: path.join(out, 'agent-panel', 'narrow-before-check.png') });
  await page.waitForFunction("document.querySelector('.agent-preview-heading button')?.getAttribute('aria-expanded') === 'false'", null, { timeout: 15000 });
  await page.screenshot({ path: path.join(out, 'agent-panel', 'early-1024.png') });
  await ws.getByRole('tab', { name: 'Монтаж' }).click();
  expect(await ws.getByRole('tab', { name: 'Монтаж' }).getAttribute('aria-selected')).toBe('true');
  expect(await page.locator('.timeline').first().isVisible()).toBe(true);
});
