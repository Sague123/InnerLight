/**
 * P2 в настоящем редакторе: сведение проходов HLAE (мир, игроки, частицы и HUD парами чёрный/белый) против записанного normal.
 * Синтетическая запись rec_layers (эталон в линейном свете, 300 fps, пропуск кадра 37 на белом). Реальный CS2 take не проверялся.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ElectronApplication, Page } from 'playwright-core';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { bwOver, type Rgb } from '../../src/core/hlae/bw.js';
import { srgbDecode, srgbEncode } from '../../src/core/keying/color.js';
import { pixelRaySource, sourceToThree } from '../../src/core/hlae/coords.js';
import { facing } from '../../src/core/hlae/pick.js';
import { accDir } from '../hlae/acc.js';
import { readTga } from '../hlae/synth/writers.js';
import { fxTruth } from '../hlae/synth/scene.js';
import { takeCamera } from '../hlae/synth/make.js';
import { launch, out, runAction, webglOk } from './launch.js';

const W = 320, H = 180, N = W * H;
const shots = path.join(out, 'hlae-layers');
let app: ElectronApplication, page: Page, dir: string, take: string, gl = true;
const report: Record<string, unknown> = {};

const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
const doc = async () => JSON.parse(await model<string>('return JSON.stringify(m.doc)')) as ProjectDoc;
const dispatch = async (cmds: unknown[], label: string) => expect(await model<boolean>(`return m.dispatch(${JSON.stringify(cmds)}, ${JSON.stringify(label)})`)).toBe(true);
function pngRgba(png: Buffer): Uint8Array {
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 });
  return new Uint8Array(r.stdout);
}
const exact = async (t: number) => pngRgba(Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64'));
const tga = async (pass: string, j: number) => readTga(await fs.readFile(path.join(take, pass, `${String(j).padStart(5, '0')}.tga`))).rgba;
const px = (a: Uint8Array, i: number): Rgb => [a[i * 4]! / 255, a[i * 4 + 1]! / 255, a[i * 4 + 2]! / 255];
/** Кадр ведущего прохода (мира) в момент t монтажа. */
const shown = (d: ProjectDoc, t: number) => {
  const shot = d.shots.find((s) => s.comp)!, comp = d.compositions[0]!;
  return frameShot(evaluate(d, t), shot.id)?.layers.find((l) => l.id === comp.sync!.display)?.frame?.index ?? null;
};
/** Наибольшая ошибка (0…1) кадра a против b по пикселям, где mask не стоит. */
function worst(a: Uint8Array, b: Uint8Array, skip?: (i: number) => boolean) {
  let m = 0, se = 0, n = 0;
  for (let i = 0; i < N; i++) {
    if (skip?.(i)) continue;
    for (let c = 0; c < 3; c++) { const d = Math.abs(a[i * 4 + c]! - b[i * 4 + c]!); m = Math.max(m, d); se += d * d; n++; }
  }
  return { max: m / 255, psnr: 10 * Math.log10((255 * 255) / Math.max(1e-9, se / n)) };
}
/** Мир + игроки (альфа) в линейном свете → sRGB 8 бит; затем пары, если заданы. */
async function composite(j: number, o: { particles: boolean; hud: boolean }) {
  const [world, players, hB, hW] = (await Promise.all(['world', 'players', 'hudBlack', 'hudWhite'].map((p) => tga(p, j)))) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  // кадра 37 на белом нет — без частиц файлы пары не читаются
  const [pB, pW] = o.particles ? await Promise.all([tga('particlesBlack', j), tga('particlesWhite', j)]) : [world, world];
  const outp = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const a = players[i * 4 + 3]! / 255;
    let c = px(world, i).map((w, k) => srgbEncode(srgbDecode(w) * (1 - a) + srgbDecode(px(players, i)[k]!) * a)) as Rgb;
    if (o.particles) c = bwOver(c, px(pB, i), px(pW, i), 'linear');
    if (o.hud) c = bwOver(c, px(hB, i), px(hW, i), 'linear');
    outp.set([...c.map((v) => Math.round(v * 255)), 255], i * 4);
  }
  return outp;
}

beforeAll(async () => {
  take = path.join(await accDir(), 'rec_layers', 'take0000');
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae layers '));
  await saveProject(dir, new Store(createProject({ duration: 4, fps: 60, w: W, h: H, bpm: 120 })).doc, 0);
  await fs.mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
  await app.evaluate(({ dialog }, root) => {
    (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, take);
  gl = await webglOk(page);
}, 300000);
afterAll(async () => {
  await fs.writeFile(path.join(shots, 'measurements.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await app?.close();
});

it('импорт: пары видны в отчёте, предупреждение о цвете смешивания; одна запись истории; исходники не тронуты', async () => {
  const before = await fs.readdir(path.join(take, 'particlesWhite'));
  await runAction(page, 'Импорт → HLAE Take…');
  const dlg = page.getByRole('dialog', { name: 'Импорт HLAE Take' });
  await dlg.getByRole('radio', { name: 'Ведущий: world' }).check();
  await expect.poll(() => model<string>('return m.hlae.busy ? "" : m.hlae.plan.takes[0].precomp.sync.display'), { timeout: 30000 }).toBe('pass-world');
  expect(await dlg.getByText('Пары чёрный/белый сводятся в линейном свете', { exact: false }).count()).toBeGreaterThan(0);
  await page.screenshot({ path: path.join(shots, '1-report.png') });
  const hist = await model<number>('return m.store.history.length');
  await dlg.getByRole('button', { name: 'Импортировать' }).click();
  await expect.poll(() => model<number>('return m.doc.compositions.length'), { timeout: 60000 }).toBe(1);
  expect(await model<number>('return m.store.history.length')).toBe(hist + 1);
  expect(await fs.readdir(path.join(take, 'particlesWhite'))).toEqual(before);
}, 120000);


it('точный кадр = записанный normal (до квантования); sRGB-смешивание и кадр без белого — честно хуже / без частиц', async () => {
  if (!gl) return;
  const d = await doc();
  const meas: Record<string, unknown> = {};
  for (const t of [0, 30, 61].map((k) => (k + 0.5) / 300)) {
    const j = shown(d, t)!;
    expect(j).not.toBeNull();
    const hot = fxTruth(W, H, j / 89).hot;
    const got = await exact(t);
    const e = worst(got, await tga('normal', j), (i) => hot[i] === 1);
    meas[`frame${j}`] = e;
    expect(e.max, `кадр ${j}`).toBeLessThanOrEqual(3 / 255);
    expect(e.psnr, `кадр ${j}`).toBeGreaterThan(42);
    if (j === 0) await fs.writeFile(path.join(shots, '2-frame-0.png'), Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64'));
  }
  // смешивание по кодированным значениям для этого эталона неверно — и это видно
  const pair = (await doc()).compositions[0]!.layers.filter((l) => l.stack.some((i) => i.type === 'hlaePair'));
  await dispatch(pair.map((l) => ({ type: 'set_param', target: `compositions/${(d.compositions[0]!).id}/layers/${l.id}/stack/${l.stack.find((i) => i.type === 'hlaePair')!.id}/params/space`, value: 'srgb' })), 'sRGB');
  const j10 = shown(d, 30.5 / 300)!;
  const hot10 = fxTruth(W, H, j10 / 89).hot;
  const srgb = worst(await exact(30.5 / 300), await tga('normal', j10), (i) => hot10[i] === 1);
  meas.srgb = srgb;
  expect(srgb.max).toBeGreaterThan(8 / 255);
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  // кадр 37: на белом его нет — частицы не сводятся (подменять нечем), HUD — да
  const t37 = (37 + 0.5) / 300;
  expect(shown(d, t37)).toBe(37);
  const g37 = await exact(t37);
  const noParticles = worst(g37, await composite(37, { particles: false, hud: true }));
  meas.missing37 = noParticles;
  expect(noParticles.max).toBeLessThanOrEqual(3 / 255);
  report.exact = meas;
}, 180000);

it('добавленный 3D-объект: над миром, под игроками; частицы и HUD ложатся поверх него по формуле пары', async () => {
  if (!gl) return;
  const d = await doc();
  const comp = d.compositions[0]!;
  const t = 40.5 / 300, j = shown(d, t)!;
  // большая плоскость перед стеной, лицом к камере кадра j: закрывает мир почти целиком
  const cam = takeCamera({ frames: 90 }, j);
  const center = pixelRaySource(cam, W / 2, H / 2, { w: W, h: H });
  const camMedia = d.media.find((m) => m.kind === 'camtrack')!;
  const world = { metersPerUnit: camMedia.cam!.metersPerUnit, origin: camMedia.cam!.origin as [number, number, number] };
  const pSrc: [number, number, number] = [cam.position[0] + center[0] * 300, cam.position[1] + center[1] * 300, cam.position[2] + center[2] * 300];
  const p = sourceToThree(pSrc, world), c = sourceToThree(cam.position, world);
  const worldLayer = comp.layers.findIndex((l) => l.name.startsWith('Мир'));
  await dispatch([{ type: 'add_local_layer', comp: comp.id, index: worldLayer + 1, layer: { id: 'wall', type: 'shape', name: 'Плоскость', params: { space: 'scene', position: p, rotation: facing(p, c), size: [4000, 4000], fillColor: '#2A8F3A', kind: 'rect' } } }], 'плоскость');
  const pairs = (await doc()).compositions[0]!.layers.filter((l) => l.stack.some((i) => i.type === 'hlaePair'));
  const onOff = (on: boolean) => pairs.map((l) => ({ type: 'set_stack', target: `compositions/${comp.id}/layers/${l.id}`, item: l.stack.find((i) => i.type === 'hlaePair')!.id, enabled: on }));
  await dispatch(onOff(false), 'без пар');
  // без пар чёрные проходы ложились бы обычной картинкой — поэтому «нижний кадр» берём с выключенными слоями пар
  await dispatch(pairs.map((l) => ({ type: 'set_local_layer', comp: comp.id, layer: l.id, enabled: false })), 'выкл');
  const under = await exact(t);
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  const got = await exact(t);
  await page.screenshot({ path: path.join(shots, '3-object-under-players-and-smoke.png') });
  const [pB, pW, hB, hW, players] = (await Promise.all(['particlesBlack', 'particlesWhite', 'hudBlack', 'hudWhite', 'players'].map((x) => tga(x, j)))) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  const want = new Uint8Array(N * 4);
  let green = 0, playerOver = 0;
  for (let i = 0; i < N; i++) {
    const c = bwOver(bwOver(px(under, i), px(pB, i), px(pW, i), 'linear'), px(hB, i), px(hW, i), 'linear');
    want.set([...c.map((v) => Math.round(v * 255)), 255], i * 4);
    if (under[i * 4 + 1]! > under[i * 4]! + 40) green++;
    if (players[i * 4 + 3] === 255) playerOver++;
  }
  const hot = fxTruth(W, H, j / 89).hot;
  const e = worst(got, want, (i) => hot[i] === 1);
  // игроки закрывают плоскость: там, где игрок, нижний кадр — цвет игрока, а не зелёный
  let playerShowsThrough = 0;
  for (let i = 0; i < N; i++) if (players[i * 4 + 3] === 255 && Math.abs(under[i * 4]! - players[i * 4]!) <= 3) playerShowsThrough++;
  report.object = { frame: j, err: e, green, playerPixels: playerOver, playerOverObject: playerShowsThrough };
  expect(green).toBeGreaterThan(N * 0.3);
  expect(playerOver).toBeGreaterThan(20);
  expect(playerShowsThrough).toBe(playerOver);
  expect(e.max).toBeLessThanOrEqual(3 / 255);
}, 180000);
