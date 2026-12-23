/**
 * Потеря WebGL-контекста (видеокарта сбросилась): экспорт останавливается с номером кадра и не оставляет файла,
 * пререндер останавливается и выбрасывает кадры, превью после восстановления строится заново.
 * Контекст гасится принудительно (WEBGL_lose_context) — настоящий сброс видеокарты здесь не воспроизвести.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, webglOk } from './launch.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string, work: string;
const FRAMES = 48;

/**
 * В окне экспорта: на N-м чтении кадра гасим контекст — 'before' (кадр не прочитается) или 'between'
 * (кадр прочитан, потом контекст пропал и сразу вернулся: следующий кадр всё равно нельзя отдавать).
 */
const HOOK = `(() => {
  if (!location.pathname.endsWith('/export.html')) return;
  const plan = JSON.parse(localStorage.getItem('test.loseExport') || 'null');
  if (!plan) return;
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const gl = orig.apply(this, args);
    if (args[0] === 'webgl2' && gl && !gl.__hooked) {
      gl.__hooked = true;
      const read = gl.readPixels.bind(gl), ext = gl.getExtension('WEBGL_lose_context');
      if (plan.mode === 'between') this.addEventListener('webglcontextlost', () => setTimeout(() => ext.restoreContext(), 0));
      let n = 0;
      gl.readPixels = (...a) => {
        n++;
        if (n === plan.at && plan.mode === 'before') ext.loseContext();
        read(...a);
        if (n === plan.at && plan.mode === 'between') setTimeout(() => ext.loseContext(), 0); // кадр уже проверен — контекст пропадает между кадрами
      };
    }
    return gl;
  };
})()`;

const startExport = (out: string) => page.evaluate(async ({ dir, out }) => {
  const api = (window as any).innerlight;
  return api.startExport({ dir, out, format: 'mp4', scale: 0.25, mb: 1, shutter: 180 }) as Promise<{ ok: boolean; error?: string }>;
}, { dir, out });
const plan = (value: unknown) => page.evaluate((v) => (v ? localStorage.setItem('test.loseExport', v) : localStorage.removeItem('test.loseExport')), value ? JSON.stringify(value) : null);
function frameCount(file: string): number {
  const r = spawnSync(resolveFfmpeg(), ['-i', file, '-map', '0:v:0', '-f', 'null', '-'], { encoding: 'utf8' });
  return Number([...r.stderr.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
}
/** Уменьшенный кадр вьюпорта — сравнивать «до» и «после» восстановления. */
const viewport = () => page.evaluate(async () => {
  const m = (window as any).__innerlight;
  m.seek(0.5, { free: true });
  const t0 = performance.now();
  do { await new Promise((r) => setTimeout(r, 50)); m.renderNow(); } while (m.media?.stale && performance.now() - t0 < 30000);
  const c = document.createElement('canvas');
  c.width = 64; c.height = 36;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(document.querySelector('[data-testid=viewport]') as HTMLCanvasElement, 0, 0, 64, 36);
  return [...g.getImageData(0, 0, 64, 36).data];
});
/** Пререндер всего клипа и уменьшенные кадры из кеша. */
const prerenderAll = () => page.evaluate(async () => {
  const m = (window as any).__innerlight;
  m.cache.clear();
  m.startPrerender();
  const t0 = performance.now();
  while (m.prerender && performance.now() - t0 < 120000) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 500));
  const c = document.createElement('canvas');
  c.width = 16; c.height = 9;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const frames: number[][] = [];
  for (let i = 0; i < 48; i++) {
    const b = m.cache.get(i);
    if (!b) continue;
    g.drawImage(b, 0, 0, 16, 9);
    frames.push([...g.getImageData(0, 0, 16, 9).data]);
  }
  return frames;
});
const diff = (a: number[], b: number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]!), 0) / a.length;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight loss '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight loss out '));
  const st = demoStore();
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'remove_shot', shot: 'c' },
    { type: 'set_shot', shot: 'b', start: { s: 1 }, end: { s: 2 } },
    { type: 'set_shot', shot: 'a', end: { s: 1 } },
    { type: 'set_comp', duration: 2, fps: 24 },
  ] });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  ({ app, page } = await launch(dir));
  await app.context().addInitScript(HOOK);
  gl = await webglOk(page);
  await page.waitForFunction(() => !!(window as any).__innerlight?.doc);
}, 120000);

afterAll(async () => {
  await plan(null).catch(() => {});
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(work, { recursive: true, force: true });
});

describe('потеря WebGL-контекста', () => {
  for (const [mode, frame] of [['before', 5], ['between', 6]] as const) {
    it(`экспорт (${mode === 'before' ? 'кадр не прочитан' : 'потерян и сразу вернулся между кадрами'}): ошибка с номером кадра, файла нет`, async () => {
      if (!gl) return;
      const out = path.join(work, `${mode}.mp4`);
      await plan({ mode, at: 5 });
      const res = await startExport(out);
      expect(res.ok).toBe(false);
      expect(res.error).toContain(`на кадре ${frame} из ${FRAMES}`);
      expect(res.error).toContain('потерян WebGL-контекст');
      expect(existsSync(out)).toBe(false);
    });
  }

  it('после остановки следующий экспорт проходит целиком', async () => {
    if (!gl) return;
    const out = path.join(work, 'ok.mp4');
    await plan(null);
    const res = await startExport(out);
    expect(res).toMatchObject({ ok: true });
    expect(frameCount(out)).toBe(FRAMES);
  });

  it('пререндер: останавливается, кадры выброшены; после восстановления превью и пререндер как были', async () => {
    if (!gl) return;
    await page.evaluate(() => { const m = (window as any).__innerlight; m.pause(); m.setPreviewQuality('quarter'); });
    const before = await viewport();
    expect(Math.max(...before)).toBeGreaterThan(40); // в кадре что-то есть
    const clean = await prerenderAll();
    expect(clean.length).toBe(48);
    await page.evaluate(() => {
      const w = window as any, m = w.__innerlight;
      const view = document.querySelector('[data-testid=viewport]') as HTMLCanvasElement;
      const ext = view.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
      w.__ext = ext;
      const orig = window.createImageBitmap.bind(window);
      let n = 0;
      window.createImageBitmap = ((...a: unknown[]) => {
        if (a[0] === view && ++n === 10) ext.loseContext();
        return (orig as any)(...a);
      }) as typeof createImageBitmap;
      w.__restoreBitmap = () => { window.createImageBitmap = orig; };
      m.cache.clear();
      m.startPrerender();
    });
    await page.waitForFunction(() => !(window as any).__innerlight.prerender, null, { timeout: 60000 });
    await page.waitForTimeout(500);
    const state = await page.evaluate(() => { const m = (window as any).__innerlight; (window as any).__restoreBitmap(); return { cached: m.cache.size, toasts: m.toasts.map((t: any) => t.text as string) }; });
    expect(state.cached).toBe(0);
    expect(state.toasts.join('\n')).toMatch(/Пререндер остановлен на кадре (10|11) из 48 .*потерян WebGL-контекст/);
    await expect.poll(() => page.locator('[data-testid=gpu-lost]').count(), { timeout: 30000 }).toBe(1);
    // пока контекста нет, новый пререндер не начинается — и об этом сказано
    const early = await page.evaluate(() => { const m = (window as any).__innerlight; m.startPrerender(); return { running: !!m.prerender, last: m.toasts.at(-1)?.text as string }; });
    expect(early.running).toBe(false);
    expect(early.last).toContain('ещё восстанавливается');

    await page.evaluate(() => (window as any).__ext.restoreContext());
    await expect.poll(() => page.locator('[data-testid=gpu-lost]').count(), { timeout: 30000 }).toBe(0);
    const after = await viewport();
    expect(diff(before, after)).toBeLessThan(1);

    // пререндер заново — те же кадры, что до сброса, ни одного чёрного вместо картинки
    const again = await prerenderAll();
    expect(again.length).toBe(48);
    expect(again.filter((f, i) => diff(f, clean[i]!) > 1)).toEqual([]);
  });
});
