/**
 * Стыки веток: матте, карта, Motion и точные кадры видео внутри композиции — как в плоской сцене; часы трека при остановленном
 * экземпляре; окклюзия HLAE вместе с Track Matte; пипетка и точка привязки в вынесенном окне вьюпорта; Undo после каждой правки.
 * SwiftShader — программный рендерер, не физический GPU; запись HLAE — синтетика.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { ElectronApplication, Page } from 'playwright-core';
import { createProject } from '../../src/core/defaults.js';
import { launchMotionPreset } from '../../src/core/motion/launch.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { oldProject } from '../v4-projects.js';
import { launch, out, webglOk } from './launch.js';
import { ENC, run } from './matte-helpers.js';

const W = 320, H = 180, N = W * H;
const rgba = (png: Buffer) => new Uint8Array(spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 }).stdout);
const dist = (a: Uint8Array, b: Uint8Array, i: number) => Math.max(...[0, 1, 2].map((k) => Math.abs(a[i * 4 + k]! - b[i * 4 + k]!)));
/** Наибольшая разница канала и доля пикселей с разницей больше tol. */
const compare = (a: Uint8Array, b: Uint8Array, tol = 2) => { let max = 0, n = 0; for (let i = 0; i < N; i++) { const d = dist(a, b, i); max = Math.max(max, d); if (d > tol) n++; } return { max, far: n / N }; };

function tools(page: Page) {
  const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
  return {
    model,
    dispatch: async (...cmds: unknown[]) => expect(await model<boolean>(`return m.dispatch(${JSON.stringify(cmds)}, 'проверка')`), JSON.stringify(cmds)).toBe(true),
    undo: () => model('m.undo(); return 0'),
    frame: async (t: number, name?: string) => {
      const png = Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64');
      if (name) await fs.writeFile(path.join(out, 'full-integration', `${name}.png`), png);
      return rgba(png);
    },
  };
}
async function popViewport(app: ElectronApplication, page: Page): Promise<Page> {
  const wait = app.waitForEvent('window', { timeout: 15000 });
  await page.locator('.dv-groupview', { has: page.locator('.dv-tab', { hasText: /^Вьюпорт$/ }) }).first().getByRole('button', { name: 'Вынести панель в отдельное окно' }).click();
  const w = await wait;
  await w.waitForLoadState();
  await expect.poll(() => w.locator('.viewport canvas').count(), { timeout: 15000 }).toBeGreaterThan(0);
  await w.waitForTimeout(1000);
  return w;
}
const clickAt = async (w: Page, fx: number, fy: number) => { const r = (await w.locator('[data-testid=viewport]').boundingBox())!; await w.mouse.click(r.x + r.width * fx, r.y + r.height * fy); };

it('матте + карта + удар на часах трека + затвор: композиция = плоская сцена; стоп-кадр экземпляра не держит удар; Undo', async () => {
  await fs.mkdir(path.join(out, 'full-integration'), { recursive: true });
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight стыки '));
  run('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=20:d=4', ...ENC.slice(0, -2), '-t', '4', path.join(dir, 'src.mp4'));
  run('-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=20:d=4', '-vf', "format=rgb24,geq=r='128+100*sin(2*PI*2*T)':g=128:b=128,format=yuv420p", ...ENC.slice(0, -2), '-t', '4', path.join(dir, 'map.mp4'));
  const s = new Store(createProject({ duration: 4, fps: 20, w: W, h: H, bpm: 120 }));
  const user = (...commands: unknown[]) => { const r = s.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };
  const video = (id: string) => ({ type: 'add_media', media: { id, name: id, file: `${id}.mp4`, kind: 'video', w: W, h: H, dur: 4, fps: 20, alpha: false, audio: false } });
  user(video('src'), video('map'),
    { type: 'add_marker', marker: { id: 'hit', time: { s: 2 }, name: 'удар' } },
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0.5 }, end: { s: 4 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'bg', type: 'solid', name: 'Фон', params: { color: '#203050', size: [W, H] } } },
    { type: 'add_layer', shot: 's', layer: { id: 'm', type: 'media', name: 'Карта', source: 'media:map', params: { space: 'frame', fit: 'fill', guide: true } } },
    { type: 'add_layer', shot: 's', layer: { id: 'k', type: 'shape', name: 'Матте', params: { space: 'frame', kind: 'ellipse', size: [180, 140], fillColor: '#FFFFFF', guide: true } } },
    { type: 'set_keys', target: 'shots/s/layers/k/params/position', keys: [{ time: { s: 0 }, v: [-60, 0, 0], ease: 'linear' }, { time: { s: 3 }, v: [60, 0, 0], ease: 'linear' }] },
    { type: 'add_layer', shot: 's', layer: { id: 'a', type: 'media', name: 'Картинка', source: 'media:src', params: { space: 'frame', fit: 'fill' } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'dm', type: 'displacementMap', params: { reference: 'm', amount: 24 } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'tm', type: 'trackMatte', params: { reference: 'k' } } });
  const hit = launchMotionPreset(s.doc, 'bass-impact', 'shots/s/layers/a', [{ marker: 'hit' }]);
  if (!hit.ok) throw new Error(hit.error);
  user(...hit.commands, { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'mb', type: 'motionBlur', params: { shutterAngle: 360, shutterPhase: -180, samples: 6, intensity: 1 } } });
  await saveProject(dir, s.doc, s.seq);
  const { app, page } = await launch(dir), x = tools(page), report: Record<string, unknown> = {};
  try {
    if (!(await webglOk(page))) return;
    const times = [1.05, 2.05, 2.35, 3.3];
    const flat: Uint8Array[] = [];
    for (const t of times) flat.push(await x.frame(t, `flat-${t}`));
    // эффекты действительно работают: без каждого из них кадр удара другой
    for (const id of ['dm', 'tm', hit.ids[0]!, 'mb']) {
      await x.dispatch({ type: 'set_stack', target: 'shots/s/layers/a', item: id, enabled: false });
      const c = compare(await x.frame(2.05), flat[1]!); report[`без ${id}`] = c;
      expect(c.far, `эффект ${id} виден`).toBeGreaterThan(0.01);
      await x.undo();
    }
    await x.dispatch({ type: 'precompose', id: 'c', item: 'pre', shot: 's', layers: ['m', 'k', 'a'] });
    for (const [i, t] of times.entries()) {
      const c = compare(await x.frame(t, `nested-${t}`), flat[i]!); report[`композиция ${t}`] = c;
      expect(c.far, `t=${t}: ${JSON.stringify(c)}`).toBeLessThan(0.002);
    }
    // экземпляр остановлен: картинка стоит, а удар идёт по таймлайну трека
    await x.dispatch({ type: 'set_param', target: 'shots/s/layers/pre/params/speed', value: 0 });
    const still = [await x.frame(1), await x.frame(1.5), await x.frame(2.05, 'freeze-hit')];
    report.freeze = { before: compare(still[0]!, still[1]!), hit: compare(still[1]!, still[2]!) };
    expect(compare(still[0]!, still[1]!).max).toBe(0);
    expect(compare(still[1]!, still[2]!).far).toBeGreaterThan(0.05);
    await x.undo(); await x.undo();
    for (const [i, t] of times.entries()) expect(compare(await x.frame(t), flat[i]!).max, `после Undo, t=${t}`).toBe(0);
  } finally { await fs.writeFile(path.join(out, 'full-integration', 'nested.json'), JSON.stringify(report, null, 2)); await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
}, 240000);

it('окклюзия HLAE вместе с Track Matte: видно только то, что пропустили оба; маска только записи глубины матте не становится', async () => {
  const dir = await oldProject('hlae'), { app, page } = await launch(dir), x = tools(page);
  await fs.mkdir(path.join(out, 'full-integration'), { recursive: true });
  try {
    if (!(await webglOk(page))) return;
    const comp = await x.model<string>('return m.doc.compositions[0].id'), t = 70.5 / 300, wall = `compositions/${comp}/layers/wall`;
    const plain = await x.frame(t);
    await x.dispatch({ type: 'add_local_layer', comp, layer: { id: 'mask', type: 'shape', name: 'Матте', params: { space: 'frame', kind: 'rect', size: [70, 60], position: [20, 40, 0], fillColor: '#FFFFFF', guide: true } } },
      { type: 'add_stack', target: wall, item: { id: 'tm', type: 'trackMatte', params: { reference: 'mask' } } });
    const set = (item: string, enabled: boolean) => x.dispatch({ type: 'set_stack', target: wall, item, enabled });
    const both = await x.frame(t, 'occ-matte');
    await set('occ', false); const matte = await x.frame(t); await set('tm', false); const bare = await x.frame(t);
    await set('occ', true); const occ = await x.frame(t);
    expect(compare(occ, plain).max).toBe(0); // слой-матте сам в кадр не попал
    await x.dispatch({ type: 'set_local_layer', comp, layer: 'wall', enabled: false }); const none = await x.frame(t);
    let kept = 0, cutByOcc = 0, cutByMatte = 0;
    for (let i = 0; i < N; i++) {
      if (dist(bare, none, i) <= 12) continue; // стены здесь нет
      const o = dist(occ, none, i), m = dist(matte, none, i);
      if (o === 0 || m === 0) { expect(dist(both, none, i), `пиксель ${i}`).toBeLessThanOrEqual(1); if (o === 0) cutByOcc++; else cutByMatte++; }
      else if (dist(occ, bare, i) === 0 && dist(matte, bare, i) === 0) { expect(dist(both, bare, i), `пиксель ${i}`).toBeLessThanOrEqual(1); kept++; }
    }
    await fs.writeFile(path.join(out, 'full-integration', 'occ-matte.json'), JSON.stringify({ kept, cutByOcc, cutByMatte }));
    expect(kept).toBeGreaterThan(50); expect(cutByOcc).toBeGreaterThan(50); expect(cutByMatte).toBeGreaterThan(50);
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
}, 240000);

it('вынесенный вьюпорт: пипетка берёт цвет слоя внутри открытой композиции, Esc отменяет, Undo возвращает', async () => {
  const dir = await oldProject('keyed'), { app, page } = await launch(dir), x = tools(page);
  try {
    if (!(await webglOk(page))) return;
    const key = 'compositions/inner/layers/nv/stack/nck/params/keyColor';
    const value = () => x.model<string>(`return m.doc.compositions.find((c) => c.id === 'inner').layers.find((l) => l.id === 'nv').stack.find((i) => i.id === 'nck').params.keyColor.value`);
    await x.model(`m.switchComposition('inner'); m.pause(); m.seek(0.5); m.setPreviewQuality('full'); return 0`);
    const w = await popViewport(app, page), was = await value(), hist = await x.model<number>('return m.store.history.length');
    await x.model(`m.toggleEyedropper('${key}', 'Цвет фона'); return 0`);
    await w.keyboard.press('Escape');
    await expect.poll(() => x.model('return m.eyedropper')).toBeNull();
    // оранжевый квадрат: непрозрачен, цвет #FF8800
    await x.model(`m.toggleEyedropper('${key}', 'Цвет фона'); return 0`);
    await clickAt(w, 150 / W, 90 / H);
    await expect.poll(value).not.toBe(was);
    const got = await value();
    [0xFF, 0x88, 0x00].forEach((c, i) => expect(Math.abs(parseInt(got.slice(1 + 2 * i, 3 + 2 * i), 16) - c), got).toBeLessThanOrEqual(8));
    expect(await x.model<number>('return m.store.history.length')).toBe(hist + 1);
    await x.undo();
    expect(await value()).toBe(was);
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
}, 180000);

it('вынесенный вьюпорт: щелчок точки привязки HLAE даёт ту же точку, что в главном окне', async () => {
  const dir = await oldProject('hlae'), { app, page } = await launch(dir), x = tools(page);
  try {
    if (!(await webglOk(page))) return;
    const pick = async (w: Page) => {
      await x.model(`m.startHlaePick('depth'); return 0`);
      await clickAt(w, 0.3, 0.75);
      await expect.poll(() => x.model('return m.hlaePick && !m.hlaePick.busy && !!m.hlaePick.result'), { timeout: 20000 }).toBe(true);
      const p = await x.model<number[]>('return m.hlaePick.result.position');
      await x.model('m.cancelHlaePick(); return 0');
      return p;
    };
    await x.model(`m.pause(); m.seek(${20.5 / 300}, { free: true }); return 0`);
    await page.waitForTimeout(1000);
    const main = await pick(page), popped = await pick(await popViewport(app, page));
    main.forEach((v, i) => expect(Math.abs(popped[i]! - v)).toBeLessThan(0.05)); // метры: пиксель щелчка округляется к размеру окна
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
}, 180000);

it('плашка, фигура, композиция и маска записи как матте вырезают одинаково; владельцем может быть плашка, фигура и композиция', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight матте '));
  run('-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:d=1`, '-vf', 'drawbox=x=100:y=60:w=120:h=60:color=white:t=fill', '-frames:v', '1', path.join(dir, 'mask.png'));
  const s = new Store(createProject({ duration: 2, fps: 20, w: W, h: H, bpm: 120 }));
  const user = (...commands: unknown[]) => { const r = s.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };
  // одна и та же белая плашка 120×60 в центре — четырьмя способами
  const rect = { size: [120, 60], position: [0, 0, 0] };
  user({ type: 'add_media', media: { id: 'mask', name: 'mask', file: 'mask.png', kind: 'image', w: W, h: H, dur: 5, fps: 1, alpha: false, audio: false } },
    { type: 'add_composition', id: 'cm', name: 'Матте', kind: '2d', duration: 2, w: W, h: H }, { type: 'add_local_layer', comp: 'cm', layer: { id: 'r', type: 'shape', name: 'r', params: { space: 'frame', kind: 'rect', fillColor: '#FFFFFF', ...rect } } },
    { type: 'add_composition', id: 'co', name: 'Владелец', kind: '2d', duration: 2, w: W, h: H }, { type: 'add_local_layer', comp: 'co', layer: { id: 'o', type: 'solid', name: 'o', params: { space: 'frame', color: '#C04020' } } },
    { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 2 }, camera: false },
    ...[{ id: 'shape', type: 'shape', params: { kind: 'rect', fillColor: '#FFFFFF', ...rect } }, { id: 'solid', type: 'solid', params: { color: '#FFFFFF', ...rect } }, { id: 'comp', type: 'comp', source: 'comp:cm', params: {} }, { id: 'pass', type: 'media', source: 'media:mask', params: { fit: 'fill', role: 'matte' } }]
      .map((l) => ({ type: 'add_layer', shot: 's', layer: { name: l.id, ...l, params: { space: 'frame', ...l.params, ...(l.id === 'pass' ? {} : { guide: true }) } } })),
    ...[{ id: 'own-solid', type: 'solid', params: { color: '#C04020' } }, { id: 'own-shape', type: 'shape', params: { kind: 'rect', size: [W + 40, H + 40], fillColor: '#C04020' } }, { id: 'own-comp', type: 'comp', source: 'comp:co', params: {} }]
      .flatMap((l) => [{ type: 'add_layer', shot: 's', layer: { name: l.id, ...l, params: { space: 'frame', ...l.params } } }, { type: 'set_layer', shot: 's', layer: l.id, enabled: false }, { type: 'add_stack', target: `shots/s/layers/${l.id}`, item: { id: `tm-${l.id}`, type: 'trackMatte', params: {} } }]));
  await saveProject(dir, s.doc, s.seq);
  const { app, page } = await launch(dir), x = tools(page);
  await fs.mkdir(path.join(out, 'full-integration'), { recursive: true });
  try {
    if (!(await webglOk(page))) return;
    const none = await x.frame(1); // пустой кадр: сами матте в него не попали
    expect(none.every((v, i) => i % 4 === 3 || v < 8)).toBe(true);
    for (const own of ['own-solid', 'own-shape', 'own-comp']) {
      await x.dispatch({ type: 'set_layer', shot: 's', layer: own, enabled: true });
      let first: Uint8Array | null = null;
      for (const ref of ['shape', 'solid', 'comp', 'pass']) {
        await x.dispatch({ type: 'set_param', target: `shots/s/layers/${own}/stack/tm-${own}/params/reference`, value: ref }, { type: 'set_param', target: `shots/s/layers/${own}/stack/tm-${own}/params/mode`, value: ref === 'pass' ? 'luma' : 'alpha' });
        const f = await x.frame(1, `matte-${own}-${ref}`), at = (px: number, py: number) => f[(py * W + px) * 4]!;
        expect(at(160, 90), `${own} ← ${ref}: внутри`).toBeGreaterThan(120);
        expect([[90, 90], [230, 90], [160, 50], [160, 130]].map(([px, py]) => dist(f, none, py! * W + px!)), `${own} ← ${ref}: снаружи`).toEqual([0, 0, 0, 0]);
        if (first) expect(compare(f, first, 8).far, `${own} ← ${ref}`).toBeLessThan(0.007); // край — не больше полосы в пиксель
        first ??= f;
      }
      await x.dispatch({ type: 'set_layer', shot: 's', layer: own, enabled: false });
    }
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
}, 180000);
