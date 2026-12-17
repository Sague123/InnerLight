/**
 * Критерий этапа 8: два экспорта одного проекта на одной машине дают одинаковые кадры, а звук стоит на месте.
 * Плюс MP4 с motion blur из окна и экспорт без окна из командной строки.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out, root, webglOk } from './launch.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string, work: string;
const ffmpeg = resolveFfmpeg();
const CLICK_AT = 1.25; // щелчок в файле на 0.25 с + сдвиг дорожки 1.0 с

function onset(file: string): number {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength / 2);
  return pcm.findIndex((v) => Math.abs(v) > 8000) / 48000;
}
async function hashes(folder: string): Promise<string[]> {
  const files = (await fs.readdir(folder)).filter((f) => f.endsWith('.png')).sort();
  return Promise.all(files.map(async (f) => createHash('sha1').update(await fs.readFile(path.join(folder, f))).digest('hex')));
}
async function exportFromWindow(opts: { format: string; scale: string; mb: string }, target: string) {
  await page.getByRole('combobox', { name: 'Формат' }).selectOption(opts.format);
  await page.getByRole('combobox', { name: 'Размер' }).selectOption(opts.scale);
  await page.getByRole('combobox', { name: 'Motion blur' }).selectOption(opts.mb);
  // диалог сохранения системный — путь передаётся напрямую, остальное как по кнопке
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  const err = await page.locator('.palette.export .err').count();
  if (err) throw new Error(await page.locator('.palette.export .err').textContent() ?? 'ошибка экспорта');
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight export '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  await fs.mkdir(path.join(dir, 'media'));
  const sr = 48000, s = new Float32Array(sr);
  for (let i = 0; i < 48; i++) s[Math.round(0.25 * sr) + i] = i % 2 ? -0.9 : 0.9;
  await fs.writeFile(path.join(dir, 'media', 'click.wav'), encodeWav([s], sr));
  const st = demoStore();
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'remove_shot', shot: 'c' },
    { type: 'set_shot', shot: 'b', start: { s: 1 }, end: { s: 2 } },
    { type: 'set_shot', shot: 'a', end: { s: 1 } },
    { type: 'set_comp', duration: 2, fps: 24 },
    { type: 'add_audio', clip: { id: 'click', name: 'click.wav', file: 'media/click.wav', role: 'sfx', offset: 1 } },
  ] });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
  await page.getByRole('dialog', { name: 'Экспорт' }).waitFor();
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
});

describe('экспорт', () => {
  it('два PNG-экспорта одного проекта — одинаковые кадры; звук на месте', async () => {
    if (!gl) return;
    const a = path.join(work, 'a'), b = path.join(work, 'b');
    await exportFromWindow({ format: 'png', scale: '0.25', mb: '1' }, a);
    await exportFromWindow({ format: 'png', scale: '0.25', mb: '1' }, b);
    const [ha, hb] = [await hashes(a), await hashes(b)];
    expect(ha).toHaveLength(48);
    expect(hb).toEqual(ha);
    expect(new Set(ha).size).toBeGreaterThan(40); // кадры живые, не один и тот же
    expect(Math.abs(onset(path.join(a, 'audio.wav')) - CLICK_AT)).toBeLessThan(1 / 48000 + 1e-9);
    await fs.copyFile(path.join(a, 'frame_00012.png'), path.join(out, 'export-frame.png'));
  }, 240000);

  it('MP4 с motion blur из окна: длительность, звук, размер', async () => {
    if (!gl) return;
    const file = path.join(work, 'clip.mp4');
    await exportFromWindow({ format: 'mp4', scale: '0.25', mb: '4' }, file);
    const probe = spawnSync(ffmpeg, ['-i', file], { encoding: 'utf8' }).stderr;
    expect(probe).toMatch(/Duration: 00:00:02\.0/);
    expect(probe).toMatch(/480x270/);
    expect(probe).toMatch(/Audio: aac/);
    expect(Math.abs(onset(file) - CLICK_AT)).toBeLessThan(0.003);
    await page.screenshot({ path: path.join(out, 'export-dialog.png') });
  }, 240000);

  it('экспорт без окна из командной строки', async () => {
    if (!gl) return;
    const file = path.join(work, 'cli.mp4');
    expect(await cli(['--out', file, '--scale', '0.25'])).toBe(0);
    expect((await fs.stat(file)).size).toBeGreaterThan(10000);
    expect(Math.abs(onset(file) - CLICK_AT)).toBeLessThan(0.003);
  }, 240000);

  it('этап 14: отрезок I / O на таймлайне → экспорт только его кадров, звук сдвинут к его началу; то же из командной строки', async () => {
    if (!gl) return;
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.getByRole('dialog', { name: 'Экспорт' }).getByRole('button', { name: 'Закрыть' }).click();
    await page.getByRole('button', { name: 'Магнит' }).click(); // без снапа — границы ровно в плейхеде
    await page.keyboard.press('Home');
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight'); // 0.5 с при 24 к/с
    await page.keyboard.press('i');
    for (let i = 0; i < 24; i++) await page.keyboard.press('ArrowRight'); // 1.5 с
    await page.keyboard.press('o');
    await page.getByLabel('Вход отрезка').waitFor();
    await page.getByLabel('Выход отрезка').waitFor();
    await page.screenshot({ path: path.join(out, 'range-timeline.png') });
    await page.keyboard.press(`${mod}+E`);
    await page.getByRole('dialog', { name: 'Экспорт' }).waitFor();
    // отрезок задан, но по умолчанию экспортируется весь клип: диапазон — только по явному выбору
    expect(await page.getByRole('combobox', { name: 'Что экспортировать' }).inputValue()).toBe('all');
    await page.getByRole('combobox', { name: 'Что экспортировать' }).selectOption('range');
    const r = path.join(work, 'range');
    await exportFromWindow({ format: 'png', scale: '0.25', mb: '1' }, r);
    const full = await hashes(path.join(work, 'a'));
    expect(await hashes(r)).toEqual(full.slice(12, 36)); // те же кадры, что 13–36 полного экспорта
    expect(Math.abs(onset(path.join(r, 'audio.wav')) - (CLICK_AT - 0.5))).toBeLessThan(1 / 48000 + 1e-9);
    // весь клип по-прежнему доступен
    await page.getByRole('combobox', { name: 'Что экспортировать' }).selectOption('all');
    expect(await page.locator('.palette.export').textContent()).toContain('48 кадров');
    // командная строка: --range берёт отрезок из проекта на диске
    const file = path.join(work, 'cli-range.mp4');
    expect(await cli(['--out', file, '--scale', '0.25', '--range'])).toBe(0);
    expect(spawnSync(ffmpeg, ['-i', file], { encoding: 'utf8' }).stderr).toMatch(/Duration: 00:00:01\.0/);
    expect(Math.abs(onset(file) - (CLICK_AT - 0.5))).toBeLessThan(0.003);
    // плеер: старт снаружи отрезка — со входа, дальше по кругу внутри (клип 2 с, отрезок 0.5–1.5 с)
    await page.getByRole('dialog', { name: 'Экспорт' }).getByRole('button', { name: 'Закрыть' }).click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    const seen: number[] = [];
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(150);
      const [m, sec] = (await page.locator('.timeline .playhead-time').textContent())!.slice(0, 8).split(':').map(Number);
      seen.push(m! * 60 + sec!);
    }
    await page.keyboard.press('Space');
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(0.5);
    expect(Math.max(...seen)).toBeLessThanOrEqual(1.6);
    expect(seen.some((t, i) => i > 0 && t < seen[i - 1]!)).toBe(true); // был переход с выхода на вход
  }, 240000);
});

/** Экспорт без окна: тот же проект, другой процесс приложения. */
async function cli(extra: string[]): Promise<number> {
  const packaged = process.env.INNERLIGHT_EXE;
  const exe = packaged ?? (createRequire(import.meta.url)('electron') as unknown as string);
  const args = [...(packaged ? [] : [root]), '--export', dir, ...extra,
    ...(process.platform === 'darwin' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  return new Promise<number>((resolve) => {
    const p = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, INNERLIGHT_OPEN: '' } });
    p.stderr.on('data', (d: Buffer) => { if (/ошибка экспорта/.test(d.toString())) console.error(d.toString()); });
    p.on('close', (c) => resolve(c ?? 1));
  });
}
