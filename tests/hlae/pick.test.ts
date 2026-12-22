/**
 * P1: Depth Pick и Triangulation по импортированной записи → редактируемая опора (null) в её 3D-композиции, к ней привязан объект.
 * Синтетическая запись rec_mixed: камера и глубина 300 fps, видео 60 fps, фаза записи — середина, пропущен кадр глубины 47.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as THREE from 'three';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accDir } from './acc.js';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot, type LayerFrame } from '../../src/core/evaluate.js';
import { cameraPose } from '../../src/core/camera.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { forgetCamTracks, loadCamTrack, sequenceFileName } from '../../src/core/take.js';
import { takeImportCommands } from '../../src/core/hlae/import.js';
import { anchorCommands, cameraScenePosition, isProvisional, pickByDepth, pickByViews, pickFrame, takeInComp, type PickFrame, type TakeInComp } from '../../src/core/hlae/pick.js';
import { projectSource, pixelRaySource } from '../../src/core/hlae/coords.js';
import type { DepthFrame } from '../../src/core/hlae/depth.js';
import { add, dist, scale } from '../../src/core/hlae/math.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { readDepthFrame } from '../../src/node/hlae/seqframe.js';
import { run as ffmpeg } from '../../src/node/hlae/ffmpeg.js';
import { takeCamera } from './synth/make.js';
import { MARKERS, markerCentroid, trace } from './synth/scene.js';

const W = 320, H = 180, vp = { w: W, h: H };
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const runCmd = (s: Store, ...commands: unknown[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));

let dir: string, camText = '', video: Uint8Array[] = [];
beforeAll(async () => {
  dir = path.join(await accDir(), 'rec_mixed', 'take0000');
  camText = await readFile(path.join(dir, 'cam_main.cam'), 'utf8');
  const r = await ffmpeg(['-v', 'error', '-i', path.join(dir, 'normal', 'video.mov'), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1']);
  const n = W * H * 4;
  video = Array.from({ length: r.stdout.length / n }, (_, j) => new Uint8Array(r.stdout.buffer, r.stdout.byteOffset + j * n, n));
}, 300000);
beforeEach(() => forgetCamTracks());

async function setup() {
  const s = new Store(createProject({ duration: 12, bpm: 120, fps: 60 }));
  const take = (await scanRecording(dir, { phase: 'center' })).takes[0]!;
  const imp = takeImportCommands(s.doc, take, { at: 1 });
  runCmd(s, ...imp.commands);
  loadCamTrack(s.doc.media.find((m) => m.kind === 'camtrack')!, camText);
  return { s, imp };
}
const tic = (s: Store, comp: string) => { const t = takeInComp(s.doc, comp); if (typeof t === 'string') throw new Error(t); return t; };
const layersAt = (doc: ProjectDoc, shot: string, t: number) => frameShot(evaluate(doc, t), shot)!.layers;
/** Показанный кадр j экземпляра (скорость 100 %, с 1 с): середина кадра. */
const tOf = (j: number) => 1 + (j + 0.5) / 60;
const frameAt = (t: TakeInComp, layers: readonly LayerFrame[]) => { const f = pickFrame(t, layers); if (typeof f === 'string') throw new Error(f); return f; };
async function depthOf(t: TakeInComp, f: PickFrame): Promise<DepthFrame> {
  const m = t.depth!.media;
  return readDepthFrame(m.file, sequenceFileName(m.seq!.pattern, m.seq!.first + f.depth!.index), m.depth!.channel);
}
/** Пиксель (центр) метки 0 на показанном кадре j (как щёлкнул бы человек) и точка стены под ним. */
const at = (j: number, mark = 0) => {
  const cam = takeCamera({ frames: 150 }, 5 * j + 2);
  const q = projectSource(cam, MARKERS[mark]!, vp)!;
  const px = Math.floor(q.x) + 0.5, py = Math.floor(q.y) + 0.5;
  const d = pixelRaySource(cam, px, py, vp);
  return { px, py, truth: add(cam.position, scale(d, trace(cam.position, d, (5 * j + 2) / 149).t)) };
};

describe('Depth Pick → опора', () => {
  it('точка вне центра кадра на месте; кодировка не подтверждена — предварительная, это видно в имени', async () => {
    const { s, imp } = await setup();
    const t = tic(s, imp.comp);
    const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(0)));
    expect(f).toMatchObject({ display: 0, camera: { index: 2, held: false }, depth: { index: 2, heldFrom: null } });
    const p = at(0);
    expect(Math.abs(p.px - W / 2) / (W / 2)).toBeGreaterThan(0.35);
    const a = pickByDepth(t, f, await depthOf(t, f), p.px, p.py);
    expect(dist(a.source, p.truth)).toBeLessThan(0.05);
    expect(isProvisional(a)).toBe(true);
    runCmd(s, ...anchorCommands(s.doc, t, a, { id: 'pt1' }));
    const nul = s.doc.compositions[0]!.layers.find((l) => l.id === 'pt1')!;
    expect(nul).toMatchObject({ type: 'null', name: expect.stringContaining('предварительная') });
    expect(nul.params.position!.value).toEqual(a.position.map((x) => Math.round(x * 1e6) / 1e6));
    // опора — обычный слой: её можно двигать
    runCmd(s, { type: 'set_param', target: `compositions/${imp.comp}/layers/pt1/params/position`, value: [1, 2, 3] });
  });

  it('человек подтвердил кодировку — точка уже не предварительная', async () => {
    const { s, imp } = await setup();
    runCmd(s, { type: 'set_media_source', media: s.doc.media.find((m) => m.depth)!.id, depthMode: 'radial', depthScale: 1 });
    const t = tic(s, imp.comp);
    const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(10)));
    const p = at(10);
    const a = pickByDepth(t, f, await depthOf(t, f), p.px, p.py);
    expect(a.encodingCheck!.status).toBe('user');
    expect(isProvisional(a)).toBe(false);
    expect(a.label).toBe('high');
  });

  it('«Опора + частицы»: у частиц есть что выпускать (модули), окклюзия — по желанию; одна запись истории', async () => {
    const { s, imp } = await setup();
    runCmd(s, { type: 'set_media_source', media: s.doc.media.find((m) => m.depth)!.id, depthMode: 'radial', depthScale: 1 });
    const t = tic(s, imp.comp);
    const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(10)));
    const a = pickByDepth(t, f, await depthOf(t, f), at(10).px, at(10).py);
    const hist = s.history.length;
    runCmd(s, ...anchorCommands(s.doc, t, a, { id: 'pt1', attach: { kind: 'emitter', id: 'em1' }, size: 0.5, occlude: true }));
    expect(s.history.length).toBe(hist + 1);
    const em = s.doc.compositions[0]!.layers.find((l) => l.id === 'em1')!;
    expect(em.parent).toBe('pt1');
    expect(em.stack.map((i) => i.type)).toEqual(['spawnRate', 'shape', 'init', 'overLife', 'render', 'hlaeOcclusion']);
    expect(em.stack.find((i) => i.type === 'hlaeOcclusion')!.params.reference!.value).toBe(t.depth!.layer.id);
    s.undo();
    expect(s.doc.compositions[0]!.layers.some((l) => l.id === 'pt1' || l.id === 'em1')).toBe(false);
  });

  it('кадр 9: его кадра глубины (47) нет — отказ, опора не создаётся', async () => {
    const { s, imp } = await setup();
    const t = tic(s, imp.comp);
    const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(9)));
    expect(f).toMatchObject({ camera: { index: 47 }, depth: { index: 46, heldFrom: 47 } });
    const a = pickByDepth(t, f, null, at(9).px, at(9).py);
    expect(a.label).toBe('rejected');
    expect(a.issues[0]!.code).toBe('depth.frame.missing');
    expect(anchorCommands(s.doc, t, a, { id: 'x' })).toEqual([]);
  });

  it('фаза не подтверждена — предупреждение в точке', async () => {
    const s = new Store(createProject({ duration: 12, bpm: 120, fps: 60 }));
    const take = (await scanRecording(dir, {})).takes[0]!;
    const imp = takeImportCommands(s.doc, take, { at: 1 });
    runCmd(s, ...imp.commands);
    loadCamTrack(s.doc.media.find((m) => m.kind === 'camtrack')!, camText);
    const t = tic(s, imp.comp);
    const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(0)));
    const a = pickByDepth(t, f, await depthOf(t, f), at(0).px, at(0).py);
    expect(a.issues.map((i) => i.code)).toContain('sync.phase.unconfirmed');
  });
});

describe('Triangulation → опора', () => {
  it('та же точка на трёх показанных кадрах', async () => {
    const { s, imp } = await setup();
    const t = tic(s, imp.comp);
    const truth = at(0).truth;
    const views = [0, 14, 28].map((j) => {
      const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(j)));
      const q = projectSource(takeCamera({ frames: 150 }, 5 * j + 2), truth, vp)!;
      return { f, px: q.x, py: q.y };
    });
    const a = pickByViews(t, views);
    expect(a.method).toBe('triangulation');
    expect(dist(a.source, truth)).toBeLessThan(1);
    expect(a.label).not.toBe('rejected');
    runCmd(s, ...anchorCommands(s.doc, t, a, { id: 'tri' }));
    expect(s.doc.compositions[0]!.layers.some((l) => l.id === 'tri' && l.type === 'null')).toBe(true);
  });

  it('одного кадра мало — отказ', async () => {
    const { s, imp } = await setup();
    const t = tic(s, imp.comp);
    const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(3)));
    expect(pickByViews(t, [{ f, px: 100, py: 50 }]).label).toBe('rejected');
  });
});

/* ───────────── привязанный объект при любом «Времени» экземпляра ───────────── */

type Scenario = [string, (s: Store, h: string) => void];
const scenarios: Scenario[] = [
  ['ramp 2 % → 20 % → 1 %', (s, h) => runCmd(s, { type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 1 }, v: 2, ease: 'linear' }, { time: { s: 3 }, v: 20, ease: 'ease' }, { time: { s: 6 }, v: 1, ease: 'linear' }] })],
  ['реверс', (s, h) => {
    runCmd(s, { type: 'set_time_mode', target: `shots/${h}`, mode: 'remap' });
    runCmd(s, { type: 'set_keys', target: `shots/${h}/params/remap`, keys: [{ time: { s: 1 }, v: 0.499, ease: 'linear' }, { time: { s: 9 }, v: 0, ease: 'linear' }] });
  }],
  ['стоп-кадр посередине', (s, h) => runCmd(s, { type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 1 }, v: 6, ease: 'hold' }, { time: { s: 3 }, v: 0, ease: 'hold' }, { time: { s: 5 }, v: 6, ease: 'hold' }] })],
];

/** Проекция точки сцены камерой слоя — как рендерер строит камеру. */
function project(cam: LayerFrame, p: readonly number[]) {
  const pose = cameraPose(cam as never, 0, 0);
  const c3 = new THREE.PerspectiveCamera(pose.fov, W / H, 0.01, 1e5);
  c3.position.set(...pose.position); c3.up.set(0, 1, 0); c3.lookAt(...pose.target); c3.rotateZ((pose.roll * Math.PI) / 180);
  c3.updateProjectionMatrix(); c3.updateMatrixWorld();
  const v = new THREE.Vector3(p[0], p[1], p[2]).project(c3);
  return v.z > 1 ? null : { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
}

describe('объект на опоре держится на метке показанного кадра (точка вне центра)', () => {
  for (const [name, time] of scenarios) {
    it(name, async () => {
      const { s, imp } = await setup();
      runCmd(s, { type: 'set_media_source', media: s.doc.media.find((m) => m.depth)!.id, depthMode: 'radial', depthScale: 1 });
      const t = tic(s, imp.comp);
      const f = frameAt(t, layersAt(s.doc, imp.shot, tOf(0)));
      const p = at(0);
      const a = pickByDepth(t, f, await depthOf(t, f), p.px, p.py);
      runCmd(s, ...anchorCommands(s.doc, t, a, { id: 'pt', attach: { kind: 'shape', id: 'mark' }, cameraAt: cameraScenePosition(t, f) }));
      expect(s.doc.compositions[0]!.layers.find((l) => l.id === 'mark')).toMatchObject({ type: 'shape', parent: 'pt' });
      runCmd(s, { type: 'set_shot', shot: imp.shot, end: { s: 9 } });
      time(s, imp.shot);
      let checked = 0, worst = 0, offCenter = 0;
      for (let i = 0; i < 8 * 60; i += 3) {
        const sf = frameShot(evaluate(s.doc, 1 + i / 60), imp.shot);
        if (!sf) continue;
        const cam = sf.layers.find((l) => l.type === 'camera')!, nul = sf.layers.find((l) => l.id === 'pt')!;
        const lead = sf.layers.find((l) => l.id === s.doc.compositions[0]!.sync!.display)!;
        const j = lead.frame!.index;
        const q = project(cam, nul.params.position as number[]);
        const c = markerCentroid(video[j]!, W, H, 0);
        if (!q || !c) continue;
        worst = Math.max(worst, Math.hypot(q.x - c.x, q.y - c.y));
        offCenter = Math.max(offCenter, Math.abs(q.x - W / 2) / (W / 2));
        checked++;
      }
      expect(checked).toBeGreaterThan(40);
      expect(worst).toBeLessThan(0.75); // точка — в центре пикселя клика, метка — центроид пятна
      expect(offCenter).toBeGreaterThan(0.35);
    });
  }
});
