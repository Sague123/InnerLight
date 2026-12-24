/**
 * Критерий этапа 9: Claude по брифу собирает аниматик в помеченных шотах, а человек откатывает его правки по слою.
 * Claude Code здесь поддельный (tests/e2e/fake-claude.mjs) — проверяется вся цепочка: запуск в фоне, MCP,
 * права по пометкам, запрос доступа с ответом в окне, кадр, предложение, откат по слою, продолжение разговора.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const until = async (expr: string, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await M<boolean>(`return !!(${expr});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${expr}`);
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight claude '));
  await saveProject(dir, demoStore().doc, 0);
  process.env.INNERLIGHT_CLAUDE_CMD = JSON.stringify([process.execPath, path.join(import.meta.dirname, 'fake-claude.mjs')]);
  ({ app, page } = await launch(dir));
});
afterAll(async () => {
  await app?.close();
  delete process.env.INNERLIGHT_CLAUDE_CMD;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('Claude в приложении', () => {
  it('панель находит Claude Code', async () => {
    await page.locator('.dv-tab').filter({ hasText: 'AI Агент' }).first().click();
    await until(`m.claude.status && m.claude.status.found`);
    await page.locator('.agent-access summary').click();
    expect(await M<string>(`return m.claude.status.version;`)).toContain('Fake Claude');
  });

  it('помечаю два шота и отправляю бриф', async () => {
    for (const name of ['Вступление', 'Куплет']) {
      await page.locator('.timeline .clip', { hasText: name }).click();
      await page.getByRole('button', { name: /Пометить выделенное/ }).click();
    }
    expect(await M<string[]>(`return m.claude.marks;`)).toEqual(['shots/a', 'shots/b']);
    await page.getByRole('textbox', { name: 'Задача для Claude' }).fill('Собери аниматик: текст по словам и наезд камеры');
    await page.getByRole('button', { name: 'Отправить' }).click();
  });

  it('на непомеченный шот — запрос доступа в окне; разрешаю', async () => {
    await page.getByRole('alert').getByText('Claude просит доступ').waitFor({ timeout: 30000 });
    await page.screenshot({ path: path.join(out, 'claude-request.png') });
    await page.getByRole('button', { name: 'Разрешить' }).click();
    await until(`!m.claude.running`);
    const fov = await M<number>(`const c = m.doc.shots.find((s) => s.id === 'c').layers.find((l) => l.type === 'camera'); return c.params.fov.value;`);
    expect(fov).toBe(28);
  });

  it('аниматик собран в помеченных шотах; итог и предложение в панели', async () => {
    const created = await M<string[]>(`return m.doc.shots.flatMap((s) => s.layers.filter((l) => l.id.startsWith('cl_')).map((l) => s.id + '/' + l.id));`);
    expect(created).toEqual(['a/cl_a', 'b/cl_b']);
    const msgs = await page.locator('.chat .msg').allTextContents();
    expect(msgs.join('\n')).toMatch(/Кадр посмотрел/);
    expect(msgs.join('\n')).toMatch(/Собрал аниматик/);
    expect(await M<number>(`return m.store.task ? 1 : 0;`)).toBe(0);
    // созданные Claude слои остаются помеченными для продолжения
    expect(await M<string[]>(`return m.claude.marks;`)).toEqual(expect.arrayContaining(['shots/a/layers/cl_a', 'shots/b/layers/cl_b']));
    const beforePreview = await M<string>(`return JSON.stringify(m.doc);`);
    await page.getByRole('button', { name: 'Показать', exact: true }).last().click();
    await until('m.agentProposalFrame !== null', 45000);
    expect(await M<string>(`return JSON.stringify(m.doc);`)).toBe(beforePreview);
    await page.getByRole('button', { name: 'Применить' }).click();
    expect(await M<string>(`return m.doc.shots[0].layers.find((l) => l.id === 'cl_a').params.color.value;`)).toBe('#FFB36B');
    await page.screenshot({ path: path.join(out, 'claude-panel.png') });
  });

  it('откат правок Claude по слою: камера шота 1 вернулась, остальное на месте', async () => {
    await M(`m.seek(1); m.setMode('scene');`);
    const cam = await M<string>(`return m.doc.shots[0].layers.find((l) => l.type === 'camera').id;`);
    await page.locator('.layers .item', { hasText: 'Камера' }).click();
    await page.locator('.layers .item', { hasText: 'Камера' }).getByRole('button', { name: 'Откатить правки Claude в слое' }).click();
    const keys = await M<unknown[]>(`return m.doc.shots[0].layers.find((l) => l.id === '${cam}').params.position.keys;`);
    expect(keys.map((k) => (k as { v: number[] }).v[2])).toEqual([7, 4.5]); // ключи из демо, а не 6 → 4.5 от Claude
    expect(await M<number>(`return m.doc.shots[1].layers.find((l) => l.type === 'camera').params.position.keys.length;`)).toBe(2);
    expect(await M<boolean>(`return !!m.doc.shots[0].layers.find((l) => l.id === 'cl_a');`)).toBe(true);
    await M(`m.setMode('montage');`);
  });

  it('следующее сообщение продолжает тот же разговор', async () => {
    await page.locator('.dv-tab').filter({ hasText: 'AI Агент' }).first().click();
    await page.getByRole('textbox', { name: 'Задача для Claude' }).fill('Что получилось?');
    await page.getByRole('textbox', { name: 'Задача для Claude' }).press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
    await until(`!m.claude.running && m.claude.messages.some((x) => x.text.includes('resume=fake-session-1'))`);
  });

  it('пресет 2D-текста и шрифт — через MCP, в пределах пометок; одна запись истории', async () => {
    await M(`m.claude.marks.splice(0, m.claude.marks.length, 'shots/a'); m.changed();`);
    await page.getByRole('textbox', { name: 'Задача для Claude' }).fill('ТИПОГРАФИКА');
    await page.getByRole('button', { name: 'Отправить' }).click();
    await until(`!m.claude.running && m.claude.messages.some((x) => x.text.includes('"presets"'))`);
    const r = JSON.parse((await M<string>(`return m.claude.messages.find((x) => x.text.includes('"presets"')).text;`))) as Record<string, unknown>;
    expect(r).toMatchObject({ presets: 12, fonts: 5, states: ['ok', 'ok', 'ok', 'ok', 'ok'], font: true, denied: true, noRemove: true });
    const l = await M<{ type: string; font: string; stack: number; mine: boolean }>(`const l = m.doc.shots.find((s) => s.id === 'a').layers.find((x) => x.id === '${String(r.layer)}'); return { type: l.type, font: l.params.font.value, stack: l.stack.length, mine: m.store.touchedBy('claude').has('shots/a/layers/' + l.id) };`);
    expect(l).toMatchObject({ type: 'text2d', font: 'bundled:russo-one', mine: true }); expect(l.stack).toBeGreaterThan(0);
  });
});
