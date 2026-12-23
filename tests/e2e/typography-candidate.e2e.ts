/**
 * Типографика поверх старых проектов v4 в настоящем редакторе: 2D-текст со своим шрифтом рисуется рядом с хромакеем, записью HLAE и
 * 3D-текстом и не меняет ни одного пикселя вне себя; Undo возвращает прежний кадр, второе открытие — тот же кадр с текстом.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { resolveFfmpeg } from '../../src/node/export.js';
import { importFont } from '../../src/node/fonts.js';
import { fontFile } from '../text/kit.js';
import { oldProject } from '../v4-projects.js';
import { launch, out, webglOk } from './launch.js';

const W = 480;
const frame = async (page: Page, t: number) => {
  const png = Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64');
  return { png, px: new Uint8Array(spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 }).stdout) };
};
/** Где кадры отличаются: число пикселей и рамка. */
function diff(a: Uint8Array, b: Uint8Array) {
  let n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
    const p = i / 4, x = p % W, y = (p - x) / W;
    n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return { n, x0, y0, x1, y1 };
}
const model = <T>(page: Page, js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;

for (const name of ['keyed', 'hlae'] as const) it(`«${name}»: 2D-текст меняет только своё место; Undo; второе открытие`, async () => {
  const dir = await oldProject(name), [font] = await importFont(dir, fontFile('Oswald-wght.ttf')), dest = path.join(out, 'typography-candidate');
  await fs.mkdir(dest, { recursive: true });
  const at = name === 'keyed' ? 0.5 : 0.1583, scene = name === 'keyed' ? 'shots/s' : 'compositions/hlae-take0000';
  let titled: Uint8Array | null = null;
  for (const pass of [1, 2]) {
    const { app, page } = await launch(dir);
    try {
      if (!(await webglOk(page))) return;
      if (pass === 2) { expect(diff((await frame(page, at)).px, titled!).n).toBe(0); continue; }
      // в шоте с хромакеем рядом стоит и старый 3D-текст
      if (name === 'keyed') expect(await model<boolean>(page, `return m.dispatch([{ type: 'add_layer', shot: 's', layer: { id: 'old3d', type: 'text3d', name: '3D', params: { text: 'СТАРЫЙ' } } }], '3D')`)).toBe(true);
      const before = await frame(page, at);
      const [cw, ch] = await model<[number, number]>(page, 'return [m.doc.comp.w, m.doc.comp.h]'), H = before.px.length / 4 / W;
      const add = scene.startsWith('shots') ? `type: 'add_layer', shot: 's'` : `type: 'add_local_layer', comp: 'hlae-take0000'`;
      expect(await model<boolean>(page, `return m.dispatch([{ type: 'add_font', font: ${JSON.stringify(font)} }, { ${add}, layer: { id: 'title', type: 'text2d', name: 'Титр', params: { text: 'Щёлк', font: '${font!.id}', size: ${ch * 0.14}, position: [${cw * 0.3}, ${ch * 0.36}, 0], fillColor: '#FF2060' } } }], 'титр')`)).toBe(true);
      const after = await frame(page, at), d = diff(before.px, after.px);
      await fs.writeFile(path.join(dest, `${name}.png`), after.png);
      expect(d.n, JSON.stringify(d)).toBeGreaterThan(300);
      // титр — справа вверху (центр 0,8 × 0,14 кадра); вне этой рамки кадр прежний до единицы
      expect([d.x0 > W * 0.62, d.x1 < W * 0.98, d.y0 >= 0, d.y1 < H * 0.28], JSON.stringify(d)).toEqual([true, true, true, true]);
      titled = after.px;
      await model(page, 'm.undo(); return 0');
      expect(diff((await frame(page, at)).px, before.px).n).toBe(0);
      await model(page, 'm.redo(); return 0');
      expect(diff((await frame(page, at)).px, titled).n).toBe(0);
    } finally { await app.close(); }
  }
  await fs.rm(dir, { recursive: true, force: true });
}, 200000);
