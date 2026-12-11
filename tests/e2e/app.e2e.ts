/**
 * Сквозной тест приложения: запуск Electron, открытие проекта, импорт трека, анализ по кнопке,
 * шот, слои, рендер кадра, undo, сохранение на диск. Запуск: npm run test:e2e (на Linux — под xvfb-run).
 */
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { createProject } from '../../src/core/defaults.js';
import { loadProject, saveProject } from '../../src/node/project-file.js';
import { synthTrack } from '../synth.js';

const root = path.join(import.meta.dirname, '..', '..');
const shots = path.join(root, 'test-results');
let app: ElectronApplication, page: Page, dir: string, wav: string;

/** Выполнить код с моделью окна (window.__innerlight). */
const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight e2e '));
  await fs.mkdir(path.join(dir, 'media'));
  await saveProject(dir, createProject(), 0);
  const { samples, sampleRate } = synthTrack({ bpm: 120, duration: 12, downbeat: 0.25, music: true });
  wav = path.join(os.tmpdir(), `innerlight-e2e-${process.pid}.wav`);
  await fs.writeFile(wav, encodeWav([samples], sampleRate));
  await fs.mkdir(shots, { recursive: true });
  // INNERLIGHT_EXE — проверить собранное приложение (release/…), иначе — dist/app через electron из node_modules
  const packaged = process.env.INNERLIGHT_EXE;
  const exe = packaged ?? (createRequire(import.meta.url)('electron') as unknown as string);
  app = await electron.launch({
    executablePath: exe,
    // без видеокарты (CI, xvfb) WebGL идёт через программный SwiftShader
    args: [...(packaged ? [] : [root]), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, INNERLIGHT_OPEN: dir },
  });
  page = await app.firstWindow();
  page.on('pageerror', (e) => console.error('[окно]', e.message));
  await page.waitForSelector('.app', { timeout: 30000 });
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(wav, { force: true }).catch(() => {});
});

describe('приложение', () => {
  it('открывает проект из INNERLIGHT_OPEN', async () => {
    expect(await page.title()).toBe('InnerLight');
    expect(await page.locator('.tabs button').allTextContents()).toEqual(['Монтаж', 'Сцена']);
  });

  it('импорт трека: копия в media, длина клипа по треку, анализ сам не запускается', async () => {
    await withModel(`await m.importAudio(${JSON.stringify([wav])});`);
    await until(`m.doc.audio.length === 1 && m.audio.has(m.doc.audio[0].file)`);
    const st = await withModel<{ file: string; role: string; analysis: unknown; dur: number }>(`const a = m.doc.audio[0]; return { file: a.file, role: a.role, analysis: a.analysis, dur: m.doc.comp.duration };`);
    expect(st.file).toMatch(/^media\//);
    expect(st.role).toBe('music');
    expect(st.analysis).toBeNull();
    expect(st.dur).toBeCloseTo(12, 1);
    await fs.access(path.join(dir, st.file));
  });

  it('анализ по кнопке даёт темп и удары под дорожкой', async () => {
    await page.locator('.clip.track').first().click({ position: { x: 5, y: 5 } });
    await page.getByRole('button', { name: 'Анализ аудио…' }).first().click();
    await until(`m.doc.audio[0].analysis`, 60000);
    const a = await withModel<{ bpm: number; kick: number }>(`const x = m.doc.audio[0].analysis; return { bpm: x.bpm, kick: x.onsets.kick.length };`);
    expect(Math.abs(a.bpm - 120)).toBeLessThan(0.5);
    expect(a.kick).toBeGreaterThan(10);
    const names = await page.locator('.timeline .names div').allTextContents();
    const ti = names.findIndex((n) => n.includes('.wav'));
    expect(names.slice(ti + 1, ti + 4)).toEqual(['Бочка', 'Снейр', 'Хэты']);
    await page.getByRole('button', { name: 'Взять сетку из анализа' }).click();
    expect(await withModel<number>(`return m.doc.grid.bpm;`)).toBeCloseTo(a.bpm, 3);
  });

  it('шот, текст, свет, пульс — и кадр рисуется', async () => {
    await withModel(`m.seek(0.3); m.select(null);`);
    await page.getByRole('button', { name: '+ Шот' }).click();
    await until(`m.doc.shots.length === 1`);
    await withModel(`m.seek(0.6);`);
    await page.locator('.tile', { hasText: '3D-текст' }).click();
    await page.locator('.tile', { hasText: 'Пульс на долю' }).click();
    await page.locator('.tile', { hasText: 'Неон-контровой' }).click();
    const layers = await withModel<string[]>(`return m.doc.shots[0].layers.map((l) => l.type);`);
    expect(layers).toEqual(['camera', 'text3d', 'light']);
    expect(await withModel<number>(`return m.doc.shots[0].layers[1].params.scale.behaviors.length;`)).toBe(1);
    await page.waitForTimeout(400);
    const png = await page.locator('[data-testid=viewport]').screenshot({ path: path.join(shots, 'viewport.png') });
    expect(png.length).toBeGreaterThan(3000); // не пустой чёрный кадр
    await page.screenshot({ path: path.join(shots, 'montage.png') });
  });

  it('инспектор: правка параметра и undo', async () => {
    await withModel(`const s = m.doc.shots[0]; m.select({ kind: 'layer', shot: s.id, id: s.layers[1].id });`);
    const size = page.getByRole('spinbutton', { name: 'Кегль' });
    await size.fill('2');
    await size.press('Enter');
    expect(await withModel<number>(`return m.doc.shots[0].layers[1].params.size.value;`)).toBe(2);
    await withModel(`m.undo();`);
    expect(await withModel<number>(`return m.doc.shots[0].layers[1].params.size.value;`)).toBe(0.4);
  });

  it('пробел запускает воспроизведение, Tab переключает режим', async () => {
    await page.locator('.viewport').click();
    await page.keyboard.press('Space');
    await page.waitForTimeout(500);
    expect(await withModel<boolean>(`return m.playing;`)).toBe(true);
    await page.keyboard.press('Space');
    expect(await withModel<boolean>(`return m.playing;`)).toBe(false);
    await page.keyboard.press('Tab');
    expect(await withModel<string>(`return m.mode;`)).toBe('scene');
    await page.screenshot({ path: path.join(shots, 'scene.png') });
  });

  it('всё сохранено на диск и открывается заново', async () => {
    await withModel(`await m.flush();`);
    const { doc } = await loadProject(dir);
    expect(doc.audio).toHaveLength(1);
    expect(doc.shots[0]?.layers.map((l) => l.type)).toEqual(['camera', 'text3d', 'light']);
    expect(doc.grid.source).toBe(doc.audio[0]?.id);
  });
});
