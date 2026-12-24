/**
 * Кадры для Claude (`window.__frame` — тот же путь, что render_frame) читают файлы проекта: свой HDRI фоном не чёрный,
 * а после смены проекта одноимённый файл берётся из новой папки.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, gl = true;
let red: string, green: string;
const warnings: string[] = [];

/** Однотонный Radiance HDR 32×16 без сжатия. */
function solidHdr(r: number, g: number, b: number): Buffer {
  const head = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 16 +X 32\n', 'ascii');
  return Buffer.concat([head, Buffer.alloc(32 * 16 * 4, Buffer.from([r, g, b, 128]))]);
}

async function project(name: string, hdr: Buffer): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `innerlight ${name} `));
  const s = new Store(createProject({ duration: 4 }));
  const res = s.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'a', name: 'Шот', start: { s: 0 }, end: { s: 4 } },
    { type: 'add_layer', shot: 'a', layer: { id: 'bg', type: 'environment', name: 'Фон', params: { background: true, hdri: 'media/neon.hdr' } } },
  ] });
  if (!res.ok) throw new Error(res.error.message);
  await saveProject(dir, s.doc, 0);
  await fs.mkdir(path.join(dir, 'media'), { recursive: true });
  await fs.writeFile(path.join(dir, 'media', 'neon.hdr'), hdr);
  return dir;
}

/** Снять кадры через __frame одновременно и вернуть ширину и средний цвет каждого. */
const frames = (...widths: number[]) => page.evaluate(async (ws) => {
  const shoot = (window as unknown as { __frame: (t: number, w: number) => Promise<string> }).__frame;
  return Promise.all(ws.map(async (w) => {
    const img = new Image();
    img.src = `data:image/png;base64,${await shoot(1, w)}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 3; k++) sum[k]! += px[i + k]!;
    const [r, gr, b] = sum.map((x) => x / (px.length / 4));
    return { width: img.width, r: r!, g: gr!, b: b! };
  }));
}, widths);

beforeAll(async () => {
  red = await project('hdr red', solidHdr(160, 8, 8));
  green = await project('hdr green', solidHdr(8, 160, 8));
  ({ app, page } = await launch(red));
  page.on('console', (m) => { if (m.text().includes('не загрузился файл')) warnings.push(m.text()); });
  gl = await webglOk(page);
});
afterAll(async () => {
  await app?.close();
  for (const d of [red, green]) if (d) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

describe('файлы проекта в кадрах для Claude', () => {
  it('свой HDRI фоном — кадр не чёрный', async () => {
    if (!gl) return;
    const [f] = await frames(160);
    expect(f!.r).toBeGreaterThan(60);
    expect(f!.r).toBeGreaterThan(f!.g * 2);
  });

  it('параллельные снимки не меняют друг другу размер', async () => {
    if (!gl) return;
    expect((await frames(160, 320)).map((f) => f.width)).toEqual([160, 320]);
  });

  it('другой проект с тем же именем файла — своя текстура', async () => {
    if (!gl) return;
    await page.evaluate(`(async () => window.__innerlight.open(await window.innerlight.openProject(${JSON.stringify(green)})))()`);
    const [f] = await frames(160);
    expect(f!.g).toBeGreaterThan(60);
    expect(f!.g).toBeGreaterThan(f!.r * 1.5); // ACES подмешивает красный в чистый зелёный
    expect(warnings).toEqual([]);
  });
});
