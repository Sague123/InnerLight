/**
 * P2.2 в настоящем редакторе: 3D-объект прячется за поверхностями записи по её глубине (EXR rec_layers, синтетика).
 * Плоскость между колонной и стеной (x = 900 Source), потом за стеной (x = 1400); кадры 10 и 70 (камера сдвинулась и
 * повернулась), мягкий край, кадр 47 без глубины и глубина без подтверждения — без ложной окклюзии.
 * Пиксель за пикселем против правды: глубина объекта по лучу против записанной глубины. Реальный CS2 take не проверялся.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ElectronApplication, Page } from 'playwright-core';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { readDepthFrame } from '../../src/node/hlae/seqframe.js';
import { pixelRaySource, sourceToThree } from '../../src/core/hlae/coords.js';
import { len } from '../../src/core/hlae/math.js';
import { facing } from '../../src/core/hlae/pick.js';
import { accDir } from '../hlae/acc.js';
import { takeCamera } from '../hlae/synth/make.js';
import { launch, out, runAction, webglOk } from './launch.js';

const W = 320, H = 180, N = W * H, MPU = 0.0254;
const shots = path.join(out, 'hlae-occlusion');
let app: ElectronApplication, page: Page, dir: string, take: string, gl = true;
const report: Record<string, unknown> = {};

const model = <T>(js: string) => page.evaluate(`(() => { const m = window.__innerlight; ${js} })()`) as Promise<T>;
const doc = async () => JSON.parse(await model<string>('return JSON.stringify(m.doc)')) as ProjectDoc;
const dispatch = async (cmds: unknown[], label: string) => { if (!(await model<boolean>(`return m.dispatch(${JSON.stringify(cmds)}, ${JSON.stringify(label)})`))) throw new Error(`команда не прошла: ${label}`); };
function pngRgba(png: Buffer): Uint8Array {
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', 'pipe:0', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { input: png, maxBuffer: 64 << 20 });
  return new Uint8Array(r.stdout);
}
const framePng = async (t: number) => Buffer.from(await page.evaluate(`window.__frame(${t}, ${W})`) as string, 'base64');
const exact = async (t: number) => pngRgba(await framePng(t));
const shown = (d: ProjectDoc, t: number) => {
  const shot = d.shots.find((s) => s.comp)!, comp = d.compositions[0]!;
  return frameShot(evaluate(d, t), shot.id)?.layers.find((l) => l.id === comp.sync!.display)?.frame?.index ?? null;
};
async function until<T>(f: () => Promise<T>, want: T, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await f()) === want) return; await new Promise((r) => setTimeout(r, 200)); }
  throw new Error(`не дождался ${String(want)}`);
}
const same = (a: Uint8Array, b: Uint8Array, i: number, tol = 2) => [0, 1, 2].every((c) => Math.abs(a[i * 4 + c]! - b[i * 4 + c]!) <= tol);

/** Записанная глубина кадра j (метры) и расстояние до плоскости x = X по лучу каждого пикселя (метры). */
async function truth(j: number, X: number) {
  const f = await readDepthFrame(path.join(take, 'depth'), `${String(j).padStart(5, '0')}.exr`, 'Z');
  const cam = takeCamera({ frames: 90 }, j);
  const rec = new Float64Array(N), obj = new Float64Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, d = pixelRaySource(cam, x + 0.5, y + 0.5, { w: W, h: H });
    rec[i] = f.data[i]! * MPU;
    obj[i] = d[0] > 0 ? ((X - cam.position[0]) / d[0]) * len(d) * MPU : Infinity;
  }
  return { rec, obj };
}
/** Пиксели, где 3×3 соседей глубины по разные стороны от объекта (край — частично честно). */
function straddles(rec: Float64Array, obj: Float64Array, i: number) {
  const x = i % W, y = (i / W) | 0, s = rec[i]! < obj[i]!;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const xx = Math.min(W - 1, Math.max(0, x + dx)), yy = Math.min(H - 1, Math.max(0, y + dy)), k = yy * W + xx;
    if ((rec[k]! < obj[k]!) !== s) return true;
  }
  return false;
}

let comp = '', obj = 'occ1', item = '', depthMedia = '';
const target = () => `compositions/${comp}/layers/${obj}`;

beforeAll(async () => {
  take = path.join(await accDir(), 'rec_layers', 'take0000');
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight hlae occlusion '));
  await saveProject(dir, new Store(createProject({ duration: 4, fps: 60, w: W, h: H, bpm: 120 })).doc, 0);
  await fs.mkdir(shots, { recursive: true });
  ({ app, page } = await launch(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 1000));
  await app.evaluate(({ dialog }, root) => {
    (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, take);
  gl = await webglOk(page);
  await runAction(page, 'Импорт → HLAE Take…');
  const dlg = page.getByRole('dialog', { name: 'Импорт HLAE Take' });
  await dlg.getByRole('radio', { name: 'Ведущий: world' }).check();
  await until(() => model<string>('return m.hlae.busy ? "" : m.hlae.plan.takes[0].precomp.sync.display'), 'pass-world', 30000);
  await dlg.getByRole('button', { name: 'Импортировать' }).click();
  await until(() => model<number>('return m.doc.compositions.length'), 1, 60000);
  const d = await doc();
  const c = d.compositions[0]!;
  comp = c.id;
  depthMedia = d.media.find((m) => m.depth)!.id;
  const depthLayer = c.layers.find((l) => l.params.role?.value === 'depth')!;
  // проще сравнивать: частицы и HUD (пары) выключены — их сведение проверяет hlae-layers
  const pairs = c.layers.filter((l) => l.stack.some((i) => i.type === 'hlaePair'));
  await dispatch(pairs.map((l) => ({ type: 'set_local_layer', comp, layer: l.id, enabled: false })), 'без пар');
  // плоскость x = 900 Source, нормаль вдоль −X (к камере), 80 × 80 м — шире кадра
  const camMedia = d.media.find((m) => m.kind === 'camtrack')!;
  const world = { metersPerUnit: camMedia.cam!.metersPerUnit, origin: camMedia.cam!.origin as [number, number, number] };
  const p = sourceToThree([900, 0, 175], world), toward = sourceToThree([0, 0, 175], world);
  const worldIdx = c.layers.findIndex((l) => l.id === c.sync!.display);
  await dispatch([
    { type: 'add_local_layer', comp, index: worldIdx + 1, layer: { id: obj, type: 'shape', name: 'Плоскость', params: { space: 'scene', position: p, rotation: facing(p, toward), size: [8000, 8000], fillColor: '#2A8F3A', kind: 'rect' } } },
    { type: 'add_stack', target: target(), item: { type: 'hlaeOcclusion', params: { reference: depthLayer.id, softness: 0.05, bias: 0 } } },
  ], 'плоскость с окклюзией');
  item = (await doc()).compositions[0]!.layers.find((l) => l.id === obj)!.stack[0]!.id;
}, 300000);
afterAll(async () => {
  await fs.writeFile(path.join(shots, 'measurements.json'), JSON.stringify(report, null, 2)).catch(() => {});
  await app?.close();
});

const setOcc = (enabled: boolean) => dispatch([{ type: 'set_stack', target: target(), item, enabled }], enabled ? 'окклюзия вкл' : 'окклюзия выкл');
const setObj = (enabled: boolean) => dispatch([{ type: 'set_local_layer', comp, layer: obj, enabled }], enabled ? 'объект вкл' : 'объект выкл');
/** Кадр без объекта (A), с объектом без окклюзии (B), с окклюзией (C). */
async function abc(t: number) {
  await setObj(false); const A = await exact(t); await setObj(true);
  await setOcc(false); const B = await exact(t); await setOcc(true);
  const C = await exact(t);
  return { A, B, C };
}

it('без подтверждения кодировки глубины — объект не закрывается (как без эффекта), статус говорит почему', async () => {
  if (!gl) return;
  const t = 10.5 / 300;
  const { B, C } = await abc(t);
  let diff = 0;
  for (let i = 0; i < N; i++) if (!same(B, C, i, 0)) diff++;
  report.unconfirmed = { diff };
  expect(diff).toBe(0);
  // состояние в инспекторе — то же, что видит человек
  await model(`m.seek(${t}); return 0`);
  expect(await model<string>(`return m.hlaeFxNote(${JSON.stringify(`${target()}/stack/${item}`)})`)).toMatch(/не подтверждены/);
  // подтверждение — одна запись истории
  const hist = await model<number>('return m.store.history.length');
  await dispatch([{ type: 'set_media_source', media: depthMedia, depthMode: 'radial', depthScale: 1 }], 'глубина подтверждена');
  expect(await model<number>('return m.store.history.length')).toBe(hist + 1);
  expect(await model<string | null>(`return m.hlaeFxNote(${JSON.stringify(`${target()}/stack/${item}`)})`)).toBeNull();
}, 180000);

for (const j of [10, 70]) it(`кадр ${j}: перед стеной объект виден, за колонной и под полом закрыт — по пикселям против глубины`, async () => {
  if (!gl) return;
  const t = (j + 0.5) / 300;
  expect(shown(await doc(), t)).toBe(j);
  const { A, B, C } = await abc(t);
  const { rec, obj: o } = await truth(j, 900);
  const s = { drawn: 0, front: 0, frontOk: 0, hidden: 0, hiddenOk: 0, edge: 0, bad: [] as unknown[] };
  for (let i = 0; i < N; i++) {
    if (same(A, B, i)) continue; // объект здесь не виден и без окклюзии (игрок поверх и т. п.)
    s.drawn++;
    if (straddles(rec, o, i) || Math.abs(rec[i]! - o[i]!) < 0.15) { s.edge++; continue; }
    if (rec[i]! > o[i]!) { s.front++; if (same(C, B, i)) s.frontOk++; else s.bad.push({ i, x: i % W, y: (i / W) | 0, rec: rec[i], obj: o[i], c: [...C.subarray(i * 4, i * 4 + 3)], b: [...B.subarray(i * 4, i * 4 + 3)] }); }
    else { s.hidden++; if (same(C, A, i)) s.hiddenOk++; else s.bad.push({ i, rec: rec[i], obj: o[i] }); }
  }
  report[`frame${j}`] = { ...s, bad: s.bad.slice(0, 5) };
  await fs.writeFile(path.join(shots, `frame-${j}-occluded.png`), await framePng(t));
  expect(s.front).toBeGreaterThan(2000);
  expect(s.hidden).toBeGreaterThan(300);
  expect(s.frontOk, JSON.stringify(s.bad.slice(0, 3))).toBe(s.front);
  expect(s.hiddenOk, JSON.stringify(s.bad.slice(0, 3))).toBe(s.hidden);
  expect(s.edge).toBeLessThan(s.drawn * 0.1);
}, 240000);

it('плоскость за стеной (x = 1400): закрыта везде, кроме неба над стеной', async () => {
  if (!gl) return;
  const d = await doc();
  const camMedia = d.media.find((m) => m.kind === 'camtrack')!;
  const world = { metersPerUnit: camMedia.cam!.metersPerUnit, origin: camMedia.cam!.origin as [number, number, number] };
  await dispatch([{ type: 'set_param', target: `${target()}/params/position`, value: sourceToThree([1400, 0, 175], world) }], 'за стену');
  const j = 40, t = (j + 0.5) / 300;
  const { A, B, C } = await abc(t);
  const { rec, obj: o } = await truth(j, 1400);
  let hidden = 0, hiddenOk = 0, sky = 0, skyOk = 0;
  for (let i = 0; i < N; i++) {
    if (same(A, B, i) || straddles(rec, o, i)) continue;
    if (rec[i]! < o[i]! - 0.15) { hidden++; if (same(C, A, i)) hiddenOk++; }
    else if (rec[i]! > o[i]! + 0.15) { sky++; if (same(C, B, i)) skyOk++; }
  }
  report.behindWall = { hidden, hiddenOk, sky, skyOk };
  await fs.writeFile(path.join(shots, 'behind-wall.png'), await framePng(t));
  expect(hidden).toBeGreaterThan(5000);
  expect(hiddenOk).toBe(hidden);
  expect(skyOk).toBe(sky);
  await dispatch([{ type: 'set_param', target: `${target()}/params/position`, value: sourceToThree([900, 0, 175], world) }], 'обратно перед стеной');
}, 240000);

it('мягкий край: при мягкости 3 м — полоса промежуточных значений ровно там, где |глубина − объект| < 3 м', async () => {
  if (!gl) return;
  await dispatch([{ type: 'set_param', target: `${target()}/stack/${item}/params/softness`, value: 3 }], 'мягко');
  const j = 10, t = (j + 0.5) / 300;
  const { A, B, C } = await abc(t);
  const { rec, obj: o } = await truth(j, 900);
  let between = 0, betweenInBand = 0, far = 0, farHard = 0;
  for (let i = 0; i < N; i++) {
    if (same(A, B, i, 6) || straddles(rec, o, i)) continue;
    const mid = !same(C, A, i) && !same(C, B, i);
    const dd = Math.abs(rec[i]! - o[i]!);
    if (mid) { between++; if (dd < 3.05) betweenInBand++; }
    if (dd > 3.1) { far++; if (same(C, rec[i]! > o[i]! ? B : A, i)) farHard++; }
  }
  report.soft = { between, betweenInBand, far, farHard };
  expect(between).toBeGreaterThan(200);
  expect(betweenInBand).toBe(between);
  expect(farHard).toBe(far);
  await dispatch([{ type: 'set_param', target: `${target()}/stack/${item}/params/softness`, value: 0.05 }], 'жёстко');
}, 240000);

it('кадр 47 без глубины (пропуск в записи): объект не закрывается — ни соседней глубиной, ни ложно', async () => {
  if (!gl) return;
  const t = 47.5 / 300;
  expect(shown(await doc(), t)).toBe(47);
  const { B, C } = await abc(t);
  let diff = 0;
  for (let i = 0; i < N; i++) if (!same(B, C, i, 0)) diff++;
  await model(`m.seek(${t}); return 0`);
  const note = await model<string>(`return m.hlaeFxNote(${JSON.stringify(`${target()}/stack/${item}`)})`);
  report.missing47 = { diff, note };
  expect(diff).toBe(0);
  expect(note).toMatch(/пропуск/);
}, 180000);
