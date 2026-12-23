/**
 * Старые проекты v4 в нынешнем редакторе: кадры — как их рисовал прежний код (эталоны сняты сборкой 6e00729, tests/fixtures/v4/make-v4.ts.txt),
 * второе открытие ничего не меняет, правка отменяется. Эталоны — SwiftShader; на другой видеокарте допускается малое расхождение.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { resolveFfmpeg } from '../../src/node/export.js';
import { fixtures, oldProject } from '../v4-projects.js';
import { launch, out, webglOk } from './launch.js';

const W = 320;
const rgba = (png: Buffer) => new Uint8Array(spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 }).stdout);
const frame = async (page: Page, t: number) => Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64');
function compare(a: Uint8Array, b: Uint8Array) {
  let sum = 0, max = 0, far = 0;
  for (let i = 0; i < a.length; i += 4) { let m = 0; for (let k = 0; k < 3; k++) { const d = Math.abs(a[i + k]! - b[i + k]!); sum += d; m = Math.max(m, d); } max = Math.max(max, m); if (m > 8) far++; }
  return { mean: sum / (a.length * 0.75), max, far: far / (a.length / 4) };
}
const model = <T>(page: Page, js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;

for (const name of ['hlae', 'keyed'] as const) it(`«${name}»: кадры как в прежней версии; второе открытие — те же; правка и Undo`, async () => {
  const dir = await oldProject(name), dest = path.join(out, 'v4-projects');
  await fs.mkdir(dest, { recursive: true });
  const times = (await fs.readdir(path.join(fixtures, name))).filter((f) => f.endsWith('.png')).sort();
  const report: Record<string, unknown> = {};
  let first: Buffer[] = [], text = '';
  for (const pass of [1, 2]) {
    const { app, page } = await launch(dir);
    try {
      if (!(await webglOk(page))) return;
      expect(await model<number>(page, 'return m.doc.version')).toBe(5);
      const now: Buffer[] = [];
      for (const f of times) {
        const png = await frame(page, Number(f.slice(0, -4)));
        now.push(png);
        if (pass === 1) {
          await fs.writeFile(path.join(dest, `${name}-${f}`), png);
          const c = compare(rgba(png), rgba(await fs.readFile(path.join(fixtures, name, f))));
          report[f] = c;
          expect(c.mean, `${f}: ${JSON.stringify(c)}`).toBeLessThan(1);
          expect(c.far, `${f}: ${JSON.stringify(c)}`).toBeLessThan(0.005);
        }
      }
      const doc = await model<string>(page, 'return JSON.stringify(m.doc)');
      if (pass === 1) {
        first = now; text = doc;
        // правка ключа и отмена возвращают тот же кадр и тот же документ
        const key = name === 'hlae' ? `compositions/${JSON.parse(doc).compositions[0].id}/layers/plate/stack/ck` : 'compositions/inner/layers/nv/stack/nck';
        const at = Number(times.at(-1)!.slice(0, -4));
        expect(await model<boolean>(page, `return m.dispatch([{ type: 'set_param', target: '${key}/params/keyColor', value: '#FF00FF' }], 'ключ')`)).toBe(true);
        expect(compare(rgba(await frame(page, at)), rgba(now.at(-1)!)).max).toBeGreaterThan(20);
        await model(page, 'm.undo(); return 0');
        expect(compare(rgba(await frame(page, at)), rgba(now.at(-1)!)).max).toBe(0);
        expect(JSON.parse(await model<string>(page, 'return JSON.stringify(m.doc)')).compositions).toEqual(JSON.parse(doc).compositions);
      } else {
        expect(JSON.parse(doc).compositions).toEqual(JSON.parse(text).compositions);
        now.forEach((png, i) => expect(compare(rgba(png), rgba(first[i]!)).max, times[i]).toBe(0));
      }
    } finally { await app.close(); }
  }
  await fs.writeFile(path.join(dest, `${name}.json`), JSON.stringify(report, null, 2));
  expect((await fs.readdir(dir)).filter((f) => f.endsWith('.bak'))).toEqual(['project.v4.json.bak']);
  await fs.rm(dir, { recursive: true, force: true });
}, 240000);
