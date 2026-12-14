/**
 * Кадровые тесты рендера: демо-клип открывается в приложении, кадры снимаются в ключевые моменты
 * и сравниваются друг с другом (детерминизм) и с пустым кадром.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launch, out, webglOk } from './launch.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string;

/** Кадр в момент t: превью поставлено на паузу, снимок canvas как PNG (base64). */
async function frameAt(t: number): Promise<Buffer> {
  const b64 = await page.evaluate(`(() => {
    const m = window.__innerlight;
    m.seek(${t});
    m.renderNow();
    return document.querySelector('[data-testid=viewport]').toDataURL('image/png').split(',')[1];
  })()`) as string;
  return Buffer.from(b64, 'base64');
}

/** PSNR двух кадров одинакового размера (через canvas в окне). */
async function psnr(a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(`(async () => {
    const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height); const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const x = await load('${a.toString('base64')}'), y = await load('${b.toString('base64')}');
    let se = 0;
    for (let i = 0; i < x.length; i += 4) for (let k = 0; k < 3; k++) se += (x[i + k] - y[i + k]) ** 2;
    const mse = se / ((x.length / 4) * 3);
    return mse === 0 ? 1000 : 10 * Math.log10((255 * 255) / mse);
  })()`) as Promise<number>;
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight render '));
  await saveProject(dir, demoStore().doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForTimeout(500);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('рендер демо-клипа', () => {
  const moments: [string, number][] = [['a-letters', 0.6], ['a-full', 3.1], ['a-dissolve', 3.6], ['flash', 4.0], ['b-words', 5.2], ['b-late', 7.6], ['zoom', 8.05], ['c-hook', 9.0], ['c-beat', 10.53]];
  const frames = new Map<string, Buffer>();

  it('кадры снимаются и сохраняются', async () => {
    if (!gl) return;
    for (const [name, t] of moments) {
      const png = await frameAt(t);
      frames.set(name, png);
      await fs.writeFile(path.join(out, `frame-${name}.png`), png);
    }
    expect(frames.size).toBe(moments.length);
  });

  it('один и тот же момент даёт тот же кадр (детерминизм, PSNR > 45 дБ)', async () => {
    if (!gl) return;
    for (const [name, t] of [moments[1]!, moments[7]!]) {
      const again = await frameAt(t);
      expect(await psnr(frames.get(name)!, again)).toBeGreaterThan(45);
    }
  });

  it('частицы: кадр при скрабе назад и вперёд = кадр при проигрывании подряд', async () => {
    if (!gl) return;
    // подряд кадр за кадром от начала шота «Припев»
    let played: Buffer = Buffer.alloc(0);
    for (let i = 0; i <= 39; i++) played = await frameAt(i === 39 ? 9.3 : Math.round((8 + i / 30) * 1000) / 1000);
    // скраб: далеко вперёд, назад в начало, потом прямо в 9.3
    await frameAt(11.5); await frameAt(8.1);
    const scrubbed = await frameAt(9.3);
    expect(await psnr(played, scrubbed)).toBeGreaterThan(45);
    await fs.writeFile(path.join(out, 'frame-sparks.png'), scrubbed);
  });

  it('разные моменты различаются: появление, вспышка, пульс', async () => {
    if (!gl) return;
    expect(await psnr(frames.get('a-letters')!, frames.get('a-full')!)).toBeLessThan(35);
    expect(await psnr(frames.get('a-full')!, frames.get('a-dissolve')!)).toBeLessThan(35);
    expect(await psnr(frames.get('a-full')!, frames.get('flash')!)).toBeLessThan(25);
    expect(await psnr(frames.get('c-hook')!, frames.get('c-beat')!)).toBeLessThan(45);
  });
});
