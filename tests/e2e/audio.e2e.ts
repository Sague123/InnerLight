/**
 * Этап 15: длина клипа и аудиоклипы мышью. Старый проект (v2) открывается и переписывается в v3,
 * длина клипа меняется полем и концом на таймлайне, аудиоклип двигается, переносится на другую дорожку,
 * обрезается, получает плавное появление и режется; экспорт ставит щелчок туда, где он теперь звучит.
 */
import { SCHEMA_VERSION } from '../../src/core/schema.js';
import { spawn, spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { PROJECT_FILE, saveProject } from '../../src/node/project-file.js';
import { launch, out, root, webglOk } from './launch.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string, work: string;
const ffmpeg = resolveFfmpeg();
const CLIP = 'Аудиоклип click.wav';

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const clip = () => withModel<{ track: string; offset: number; in: number; dur: number | null; fadeIn: number }>(`const c = m.doc.audio[0]; return { track: c.track, offset: c.offset, in: c.in, dur: c.dur, fadeIn: c.fadeIn };`);
/** Протащить мышью от точки (x, y) на (dx, dy); с Shift — без снапа к долям. */
async function drag(x: number, y: number, dx: number, dy: number) {
  await page.keyboard.down('Shift');
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(x + (dx * i) / 6, y + (dy * i) / 6);
  await page.mouse.up();
  await page.keyboard.up('Shift');
}
async function box(label: string) {
  const b = await page.getByLabel(label, { exact: true }).boundingBox();
  if (!b) throw new Error(`не видно: ${label}`);
  return b;
}
function onset(file: string): number {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength / 2);
  return pcm.findIndex((v) => Math.abs(v) > 8000) / 48000;
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight аудио '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  await fs.mkdir(path.join(dir, 'media'));
  const sr = 48000, s = new Float32Array(sr); // 1 с, щелчок на 0.25 с
  for (let i = 0; i < 48; i++) s[Math.round(0.25 * sr) + i] = i % 2 ? -0.9 : 0.9;
  await fs.writeFile(path.join(dir, 'media', 'click.wav'), encodeWav([s], sr));
  // проект в формате v2 (до этапа 15): звук — файл со сдвигом, без дорожек
  const st = new Store(createProject({ duration: 3, bpm: 120 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'set_comp', fps: 24 },
    { type: 'add_shot', id: 'a', name: 'Шот', start: { s: 0 }, end: { s: 2 } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  const { audioTracks: _t, audio: _a, version: _v, ...rest } = structuredClone(st.doc);
  const v2 = { ...rest, version: 2, audio: [{ id: 'click', name: 'click.wav', file: 'media/click.wav', role: 'sfx', offset: 0.5, gain: 1, muted: false, analysis: null }] };
  await saveProject(dir, v2 as never, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await until(`m.doc && m.audio.has('media/click.wav')`);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
});

describe('этап 15: длина клипа и аудиоклипы', () => {
  it('проект v2 открывается: файл стал клипом на A1, на диске — текущая схема и резервная копия старого', async () => {
    expect(await withModel<string[]>(`return m.doc.audioTracks.map((t) => t.name);`)).toEqual(['A1']);
    expect((await clip()).offset).toBe(0.5);
    const saved = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8'));
    expect(saved.doc.version).toBe(SCHEMA_VERSION);
    const bak = JSON.parse(await fs.readFile(path.join(dir, 'project.v2.json.bak'), 'utf8'));
    expect(bak.doc.version).toBe(2);
  });

  it('длина клипа: полем, концом на таймлайне; короче последнего шота — нельзя', async () => {
    const input = page.getByRole('spinbutton', { name: 'Длина клипа' }) // поле «Длина» теперь только в инспекторе «Главной»;
    await input.fill('5');
    await input.press('Enter');
    await until(`m.doc.comp.duration === 5`);
    const zoom = await withModel<number>(`return m.zoom;`);
    const end = await box('Конец клипа');
    await drag(end.x + end.width / 2, end.y + 30, -1.5 * zoom, 0);
    const d = await withModel<number>(`return m.doc.comp.duration;`);
    expect(Math.abs(d - 3.5)).toBeLessThan(2 / zoom + 0.01);
    await input.fill('1');
    await input.press('Enter');
    await until(`m.doc.comp.duration === 2`); // шот кончается на 2 с
    await input.fill('3');
    await input.press('Enter');
    await until(`m.doc.comp.duration === 3`);
  });

  it('аудиоклип мышью: сдвиг, на другую дорожку, обрезка, появление, undo, разрез', async () => {
    const zoom = await withModel<number>(`return m.zoom;`);
    const tol = 2 / zoom + 1e-4;
    // сдвиг на 0.5 с вправо
    let b = await box(CLIP);
    await drag(b.x + b.width / 2, b.y + 28, 0.5 * zoom, 0);
    let c = await clip();
    expect(Math.abs(c.offset - 1)).toBeLessThan(tol);
    expect(c.dur).toBe(1); // клип «до конца файла» получил явную длину
    // новая дорожка и перенос на неё
    const nb = (await page.locator('.timeline .names').boundingBox())!;
    await page.mouse.click(nb.x + 40, nb.y + nb.height - 6, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Добавить аудиодорожку' }).click();
    await until(`m.doc.audioTracks.length === 2`);
    const a2 = await withModel<string>(`return m.doc.audioTracks[1].id;`);
    b = await box(CLIP);
    const row = await box('Аудиодорожка A2');
    await drag(b.x + b.width / 2, b.y + 28, 0, row.y + row.height / 2 - (b.y + 28));
    c = await clip();
    expect(c.track).toBe(a2);
    expect(Math.abs(c.offset - 1)).toBeLessThan(tol);
    // обрезка начала на 0.1 с: щелчок (0.25 с файла) остаётся
    b = await box(`Начало клипа click.wav`);
    await drag(b.x + 3, b.y + b.height / 2, 0.1 * zoom, 0);
    c = await clip();
    expect(Math.abs(c.in - 0.1)).toBeLessThan(tol);
    expect(Math.abs(c.offset + c.in - 1.1)).toBeLessThan(tol);
    // плавное появление и отмена
    b = await box(`Появление click.wav`);
    await drag(b.x + b.width / 2, b.y + b.height / 2, 0.3 * zoom, 0);
    expect(Math.abs((await clip()).fadeIn - 0.3)).toBeLessThan(tol);
    // Ctrl/Cmd+Z ловит меню приложения (Playwright его обходит) — та же отмена кнопкой в шапке
    await page.locator('header').getByRole('button', { name: 'Отменить' }).click();
    await until(`m.doc.audio[0].fadeIn === 0`);
    await page.screenshot({ path: path.join(out, 'audio-clips.png') });
    // разрез выделенного клипа клавишей S в плейхеде
    await withModel(`m.seek(1.5);`);
    await page.keyboard.press('s');
    await until(`m.doc.audio.length === 2`);
    const parts = await withModel<number[][]>(`return m.doc.audio.map((x) => [x.offset + x.in, x.dur]);`);
    expect(parts[0]![0]! + parts[0]![1]!).toBeCloseTo(parts[1]![0]!, 4);
    await withModel(`await m.flush();`);
  });

  it('экспорт: щелчок там, где он звучит теперь (WAV, до сэмпла)', async () => {
    if (!gl) return;
    const c = await clip();
    const want = c.offset + 0.25;
    const outDir = path.join(work, 'seq');
    expect(await cli(['--format', 'png', '--out', outDir, '--scale', '0.25'])).toBe(0);
    expect(Math.abs(onset(path.join(outDir, 'audio.wav')) - want)).toBeLessThan(1 / 48000 + 1e-9);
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
