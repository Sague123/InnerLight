/** Материалы, объёмный текст с фаской, HDRI и тени. */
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
const errors: string[] = [];
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const frame = (t: number) => M<string>(`m.seek(${t}); m.renderNow(); return document.querySelector('[data-testid=viewport]').toDataURL('image/png');`);
const vp = (name: string) => page.locator('[data-testid=viewport]').screenshot({ path: path.join(out, `${name}.png`) });
const settle = async () => { for (let i = 0; i < 6; i++) { await page.waitForTimeout(300); await M(`m.renderNow();`); } };
const stack = () => M<{ type: string; slot?: string }[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.map((i) => ({ type: i.type, slot: i.params.slot?.value }));`);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight mat '));
  const s = demoStore();
  await saveProject(dir, s.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  gl = await webglOk(page);
  // без свечения и рассыпания — чтобы было видно сам материал
  await M(`m.setMode('scene'); m.seek(2.6);
    const t = m.doc.shots[0].layers.find((l) => l.id === 'title');
    const glow = t.stack.find((i) => i.type === 'glow');
    m.dispatch([{ type: 'remove_stack', target: 'shots/a/layers/title', item: glow.id }, { type: 'set_param', target: 'shots/a/layers/title/params/size', value: 0.32 }]);
    m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
});
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); });

describe('материалы', () => {
  it('хром на лицо включает объём; золото на фаску — отдельно', async () => {
    const flat = await frame(2.6);
    await page.getByRole('button', { name: /^▸ Материал/ }).click(); // у плоского текста раздел свёрнут
    await page.getByRole('combobox', { name: 'Пресет материала: Лицевая сторона' }).selectOption('chrome');
    expect(await M<string>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.geometry.value;`)).toBe('extruded');
    await page.getByRole('combobox', { name: 'Пресет материала: Фаска и борта' }).selectOption('gold');
    expect((await stack()).filter((i) => i.type === 'material')).toEqual([{ type: 'material', slot: 'face' }, { type: 'material', slot: 'bevel' }]);
    await M(`m.dispatch([{ type: 'set_param', target: 'shots/a/layers/title/params/rotation', value: [-12, 28, 0] }, { type: 'set_param', target: 'shots/a/layers/title/params/extrude', value: 0.18 }, { type: 'set_param', target: 'shots/a/layers/title/params/bevel', value: 0.02 }]);`);
    await settle();
    if (gl) expect(await frame(2.6)).not.toBe(flat);
    await vp('mat-chrome-gold');
  });

  it('HDRI заката фоном, пол с тенями', async () => {
    await M(`m.dispatch([
      { type: 'set_param', target: 'shots/a/layers/bg/params/hdri', value: 'builtin:sunset' },
      { type: 'set_param', target: 'shots/a/layers/bg/params/ground', value: true },
      { type: 'set_param', target: 'shots/a/layers/bg/params/backgroundBlur', value: 0.3 },
      { type: 'set_param', target: 'shots/a/layers/key/params/kind', value: 'directional' },
      { type: 'set_param', target: 'shots/a/layers/key/params/position', value: [2, 5, 3] },
    ]);`);
    await settle();
    await vp('mat-hdri-shadow');
  });

  it('стекло, неон, перламутр, тун — разные кадры', async () => {
    const id = await M<string>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.find((i) => i.params.slot?.value === 'face').id;`);
    const shots: string[] = [];
    for (const p of ['glass', 'neon', 'pearl', 'toon']) {
      await page.getByRole('combobox', { name: 'Пресет материала: Лицевая сторона' }).selectOption(p);
      expect(await M<string>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.find((i) => i.id === '${id}').params.model.value;`)).toBe(p === 'toon' ? 'toon' : 'pbr');
      await settle();
      shots.push(await frame(2.6));
      await vp(`mat-${p}`);
    }
    if (gl) expect(new Set(shots).size).toBe(4);
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  });
});
