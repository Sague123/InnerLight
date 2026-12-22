/**
 * «Импорт → HLAE Take» в ядре InnerLight на синтетической записи rec_mixed (камера и глубина 300 fps, видео 60 fps,
 * старт видео в контейнере 0.1 с, игровое время камеры 2210.75 с, пропуск кадра глубины 47).
 *
 * Импорт — одна транзакция: медиа (со своими FPS), 3D-композиция, слои, синхронизация, звук и экземпляр на монтаже.
 * Кадры потоков берутся настоящим evaluate (как в превью, пререндере и экспорте) по показанному кадру видео и фазе.
 */
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { accDir } from './acc.js';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot, type LayerFrame } from '../../src/core/evaluate.js';
import { cameraPose } from '../../src/core/camera.js';
import { Project, type ProjectDoc as Doc } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { forgetCamTracks, loadCamTrack, sequenceFileName } from '../../src/core/take.js';
import { takeImportCommands, TakeImportError } from '../../src/core/hlae/import.js';
import { sourceToThree, toSceneCamera } from '../../src/core/hlae/coords.js';
import type { ImportOptions, TakePlan } from '../../src/core/hlae/types.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { loadProject, saveProject } from '../../src/node/project-file.js';
import { run as ffmpeg } from '../../src/node/hlae/ffmpeg.js';
import { takeCamera } from './synth/make.js';
import { MARKERS, markerCentroid } from './synth/scene.js';

const W = 320, H = 180;
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };
const runCmd = (s: Store, ...commands: unknown[]) => ok(s.dispatch({ author: 'user', commands: commands as never }));

let dir: string;
const plans = new Map<string, Promise<TakePlan>>();
const planOf = (opts: ImportOptions = {}) => {
  const key = JSON.stringify(opts);
  if (!plans.has(key)) plans.set(key, scanRecording(dir, opts).then((p) => p.takes[0]!));
  return plans.get(key)!;
};
let video: Uint8Array[] = [];
let camText = '';

beforeAll(async () => {
  dir = path.join(await accDir(), 'rec_mixed', 'take0000');
  camText = await readFile(path.join(dir, 'cam_main.cam'), 'utf8');
  const r = await ffmpeg(['-v', 'error', '-i', path.join(dir, 'normal', 'video.mov'), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1']);
  const n = W * H * 4;
  video = Array.from({ length: r.stdout.length / n }, (_, j) => new Uint8Array(r.stdout.buffer, r.stdout.byteOffset + j * n, n));
}, 300000);
beforeEach(() => forgetCamTracks());

/** Проект и импорт записи (одна транзакция) на 1 с монтажа. */
async function imported(opts: ImportOptions = { phase: 'center' }) {
  const s = new Store(createProject({ duration: 12, bpm: 120, fps: 60 }));
  const take = await planOf(opts);
  const imp = takeImportCommands(s.doc, take, { at: 1 });
  runCmd(s, ...imp.commands);
  return { s, take, imp };
}
const compOf = (doc: Doc, id: string) => doc.compositions.find((c) => c.id === id)!;
const camMedia = (doc: Doc) => doc.media.find((m) => m.kind === 'camtrack')!;
const loadCam = (doc: Doc) => { const cam = loadCamTrack(camMedia(doc), camText); expect(cam.issues.filter((i) => i.level === 'error')).toEqual([]); };

describe('импорт: одна транзакция', () => {
  it('3D-композиция, медиа со своими FPS, трек камеры, синхронизация и экземпляр — одной записью истории', async () => {
    const { s, imp } = await imported();
    expect(s.history).toHaveLength(1);
    const doc = s.doc;
    const comp = compOf(doc, imp.comp);
    expect(comp).toMatchObject({ kind: '3d', w: 320, h: 180, fps: 60 });
    expect(comp.duration).toBeCloseTo(0.5, 6);
    // FPS источников — свои (300 и 60), не FPS композиции
    const byName = (p: string) => doc.media.find((m) => m.name.endsWith(`· ${p}`))!;
    expect(byName('normal')).toMatchObject({ kind: 'video', fps: 60, timing: { origin: 'container-pts', fpsSource: 'container', firstStamp: expect.closeTo(0.1, 6) } });
    expect(byName('depth')).toMatchObject({ kind: 'sequence', fps: expect.closeTo(300, 4), seq: { pattern: '%05d.exr', count: 150, missing: [47], format: 'exr' }, depth: { kind: 'exr-float', modeSource: 'default' } });
    expect(byName('depth').timing!.fpsSource).toBe('inherited-camera');
    expect(camMedia(doc)).toMatchObject({ kind: 'camtrack', fps: expect.closeTo(300, 4), cam: { version: 2, fovMode: 'horizontal', frames: 150, metersPerUnit: 0.0254 }, timing: { origin: 'cam-time', firstStamp: expect.closeTo(2210.75, 6) } });
    // исходники — ссылки на месте, не копии
    expect(byName('normal').file).toBe(path.join(dir, 'normal', 'video.mov'));
    expect(byName('depth').file).toBe(path.join(dir, 'depth'));
    expect(camMedia(doc).file).toBe(path.join(dir, 'cam_main.cam'));
    // камера — трек, а не тысячи ключей
    const cam = comp.layers.find((l) => l.type === 'camera')!;
    expect(cam.source).toBe(`media:${camMedia(doc).id}`);
    expect(Object.values(cam.params).every((p) => p.keys.length === 0)).toBe(true);
    // глубина — данные, ведущий — видео, фаза — как задано
    const depth = comp.layers.find((l) => l.source === `media:${byName('depth').id}`)!;
    expect(depth.params.role!.value).toBe('depth');
    const lead = comp.layers.find((l) => l.source === `media:${byName('normal').id}`)!;
    expect(comp.sync).toEqual({ display: lead.id, phase: 'center', phaseSource: 'user' });
    // слой под всем — чёрный фон, ведущий кадр — над ним
    expect(comp.layers[0]!.type).toBe('solid');
    // экземпляр — на монтаже с 1 с, длительность записи
    const shot = doc.shots.find((x) => x.id === imp.shot)!;
    expect(shot).toMatchObject({ comp: imp.comp, start: { s: 1 } });
    expect((shot.end as { s: number }).s).toBeCloseTo(1.5, 6);
    // звук записи
    expect(comp.audio?.length).toBe(1);
  });

  it('один Undo убирает всё; Redo возвращает', async () => {
    const { s } = await imported();
    const before = createProject({ duration: 12, bpm: 120, fps: 60 });
    const after = structuredClone(s.doc);
    ok(s.undo());
    expect(s.doc).toEqual(before);
    expect(s.canUndo).toBe(false);
    ok(s.redo());
    expect(s.doc).toEqual(after);
  });

  it('фаза не задана — в документе она «по умолчанию», не подтверждена', async () => {
    const { s, imp } = await imported({});
    expect(compOf(s.doc, imp.comp).sync).toMatchObject({ phase: 'start', phaseSource: 'default' });
  });

  it('ведущий проход выбирает человек', async () => {
    const { s, imp } = await imported({ phase: 'center', display: 'playersMatte' });
    const comp = compOf(s.doc, imp.comp);
    const lead = comp.layers.find((l) => l.id === comp.sync!.display)!;
    expect(lead.name).toContain('playersMatte');
  });

  it('повторный импорт той же записи — новые id, без конфликтов', async () => {
    const { s } = await imported();
    const take = await planOf({ phase: 'center' });
    runCmd(s, ...takeImportCommands(s.doc, take, { at: 2 }).commands);
    expect(s.doc.compositions).toHaveLength(2);
    expect(new Set(s.doc.media.map((m) => m.id)).size).toBe(s.doc.media.length);
  });

  it('запись с ошибкой не импортируется', async () => {
    const take = structuredClone(await planOf());
    take.issues.push({ level: 'error', code: 'x', message: 'сломано' });
    expect(() => takeImportCommands(createProject(), take, { at: 0 })).toThrow(TakeImportError);
  });
});

describe('сохранение и повторное открытие; перенос путей', () => {
  it('проект с записью сохраняется и открывается тем же', async () => {
    const { s } = await imported();
    const p = await mkdtemp(path.join(os.tmpdir(), 'innerlight-hlae-proj-'));
    await saveProject(p, s.doc, s.seq);
    const back = await loadProject(p);
    expect(back.doc).toEqual(s.doc);
    expect(Project.safeParse(back.doc).success).toBe(true);
  });

  it('файл записи переехал: «Найти файл» меняет путь трека и папки кадров одной командой каждый', async () => {
    const { s } = await imported();
    const seq = s.doc.media.find((m) => m.kind === 'sequence')!, cam = camMedia(s.doc);
    runCmd(s, { type: 'set_media', media: seq.id, file: '/elsewhere/depth' }, { type: 'set_media', media: cam.id, file: '/elsewhere/cam_main.cam' });
    expect(s.doc.media.find((m) => m.id === seq.id)!.file).toBe('/elsewhere/depth');
    expect(s.doc.media.find((m) => m.id === cam.id)!.file).toBe('/elsewhere/cam_main.cam');
  });

  it('схема не пускает трек камеры в слой «Медиа» и обычную картинку — в камеру', async () => {
    const { s, imp } = await imported();
    const comp = compOf(s.doc, imp.comp), cam = comp.layers.find((l) => l.type === 'camera')!;
    const img = s.doc.media.find((m) => m.kind === 'video')!;
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_local_layer', comp: comp.id, layer: cam.id, source: `media:${img.id}` }] as never }).ok).toBe(false);
  });

  it('удалили ведущий слой — синхронизация выключается, а не ломает документ', async () => {
    const { s, imp } = await imported();
    const comp = compOf(s.doc, imp.comp);
    runCmd(s, { type: 'remove_local_layer', comp: comp.id, layer: comp.sync!.display });
    expect(compOf(s.doc, imp.comp).sync!.display).toBeNull();
  });

  it('FPS потока и кодировку глубины подтверждает человек; Claude — нет', async () => {
    const { s } = await imported();
    const seq = s.doc.media.find((m) => m.kind === 'sequence' && m.depth)!;
    runCmd(s, { type: 'set_media_source', media: seq.id, depthMode: 'radial', depthScale: 1 });
    expect(s.doc.media.find((m) => m.id === seq.id)!.depth).toMatchObject({ modeSource: 'user', scaleSource: 'user' });
    runCmd(s, { type: 'set_media_source', media: seq.id, fps: 299.7 });
    expect(s.doc.media.find((m) => m.id === seq.id)).toMatchObject({ fps: 299.7, dur: expect.closeTo(150 / 299.7, 9), timing: { fpsSource: 'user' } });
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_media_source', media: seq.id, fps: 300 }] as never }).ok).toBe(false);
  });

  it('имя кадра по шаблону', () => {
    expect(sequenceFileName('%05d.exr', 47)).toBe('00047.exr');
    expect(sequenceFileName('frame_%d.tga', 7)).toBe('frame_7.tga');
  });
});

/* ───────────── кадры потоков в evaluate ───────────── */

const SHOT = (imp: { shot: string }) => imp.shot;
type Scenario = [string, (s: Store, shot: string) => void];
const scenarios: Scenario[] = [
  ['замедление 5 %', (s, h) => runCmd(s, { type: 'set_param', target: `shots/${h}/params/speed`, value: 5 })],
  ['ramp 2 % → 20 % → 1 %', (s, h) => runCmd(s, { type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 1 }, v: 2, ease: 'linear' }, { time: { s: 3 }, v: 20, ease: 'ease' }, { time: { s: 6 }, v: 1, ease: 'linear' }] })],
  ['реверс', (s, h) => {
    runCmd(s, { type: 'set_time_mode', target: `shots/${h}`, mode: 'remap' });
    runCmd(s, { type: 'set_keys', target: `shots/${h}/params/remap`, keys: [{ time: { s: 1 }, v: 0.499, ease: 'linear' }, { time: { s: 9 }, v: 0, ease: 'linear' }] });
  }],
  ['стоп-кадр посередине', (s, h) => runCmd(s, { type: 'set_keys', target: `shots/${h}/params/speed`, keys: [{ time: { s: 1 }, v: 6, ease: 'hold' }, { time: { s: 3 }, v: 0, ease: 'hold' }, { time: { s: 5 }, v: 6, ease: 'hold' }] })],
];

/** Проекция точки камерой слоя — так же, как рендерер строит камеру (cameraPose → three.js). */
function projectLayer(cam: LayerFrame, world: { metersPerUnit: number; origin: [number, number, number] }, p: [number, number, number]) {
  const pose = cameraPose(cam as never, 0, 0);
  const c3 = new THREE.PerspectiveCamera(pose.fov, W / H, 0.01, 1e5);
  c3.position.set(...pose.position); c3.up.set(0, 1, 0); c3.lookAt(...pose.target); c3.rotateZ((pose.roll * Math.PI) / 180);
  c3.updateProjectionMatrix(); c3.updateMatrixWorld();
  const v = new THREE.Vector3(...sourceToThree(p, world)).project(c3);
  return v.z > 1 ? null : { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
}

describe('evaluate: камера и глубина — под показанный кадр видео (фаза «середина»)', () => {
  for (const [name, setup] of scenarios) {
    it(name, async () => {
      const { s, imp } = await imported();
      // экземпляр растянут на 8 с, чтобы замедление было видно
      runCmd(s, { type: 'set_shot', shot: imp.shot, end: { s: 9 } });
      setup(s, SHOT(imp));
      loadCam(s.doc);
      const doc = s.doc, comp = compOf(doc, imp.comp);
      const lead = comp.layers.find((l) => l.id === comp.sync!.display)!;
      const camL = comp.layers.find((l) => l.type === 'camera')!;
      const depthL = comp.layers.find((l) => l.params.role?.value === 'depth')!;
      const world = { metersPerUnit: camMedia(doc).cam!.metersPerUnit, origin: camMedia(doc).cam!.origin };
      let checked = 0, worst = 0, offCenter = 0;
      const poseOf = new Map<number, number>();
      for (let i = 0; i < 8 * 60; i++) {
        const sf = frameShot(evaluate(doc, 1 + i / 60), imp.shot);
        if (!sf) continue;
        const L = (id: string) => sf.layers.find((l) => l.id === id)!;
        const v = L(lead.id), c = L(camL.id), d = L(depthL.id);
        const j = v.frame!.index;
        expect(v.time).toBeCloseTo((j + 0.5) / 60, 9); // момент файла — середина кадра: декодер возьмёт ровно его
        expect(c.frame!.index, `t=${1 + i / 60}`).toBe(5 * j + 2);
        expect(c.pending).toBeUndefined();
        if (c.frame!.index === 47) expect(d.frame).toMatchObject({ index: 46, heldFrom: 47 });
        else expect(d.frame!.index).toBe(5 * j + 2);
        if (poseOf.has(j)) expect(poseOf.get(j)).toBe(c.frame!.index);
        poseOf.set(j, c.frame!.index);
        if (i % 6) continue;
        // метки, спроецированные камерой слоя, — на своих местах на показанном кадре видео, и вдали от центра тоже
        for (const [ch, m] of MARKERS.entries()) {
          const p = projectLayer(c, world, m);
          if (!p || p.x < 5 || p.y < 5 || p.x > W - 5 || p.y > H - 5) continue;
          const at = markerCentroid(video[j]!, W, H, ch);
          if (!at) continue;
          worst = Math.max(worst, Math.hypot(at.x - p.x, at.y - p.y));
          offCenter = Math.max(offCenter, Math.abs(p.x - W / 2) / (W / 2));
          checked++;
        }
      }
      expect(poseOf.size).toBeGreaterThan(5);
      expect(checked).toBeGreaterThan(30);
      expect(worst).toBeLessThan(0.1);
      expect(offCenter).toBeGreaterThan(0.35);
    });
  }

  it('трек не прочитан — камера помечена «не готова», а не стоит молча на старой позе', async () => {
    const { s, imp } = await imported();
    const comp = compOf(s.doc, imp.comp), camL = comp.layers.find((l) => l.type === 'camera')!;
    const c = frameShot(evaluate(s.doc, 1.1), imp.shot)!.layers.find((l) => l.id === camL.id)!;
    expect(c.pending).toBe(true);
  });

  it('сдвиг потока (секунды take) двигает его кадр: глубина на кадр позже', async () => {
    const { s, imp } = await imported();
    const comp = compOf(s.doc, imp.comp), depthL = comp.layers.find((l) => l.params.role?.value === 'depth')!;
    runCmd(s, { type: 'set_local_layer', comp: comp.id, layer: depthL.id, origin: 1 / 300 });
    const sf = frameShot(evaluate(s.doc, 1 + 3 / 60 + 0.001), imp.shot)!;
    expect(sf.layers.find((l) => l.id === depthL.id)!.frame!.index).toBe(16); // 5·3+2 по времени take, поток начат на кадр позже
  });

  it('без синхронизации поток берёт кадр, идущий в τ (а не под показанный кадр)', async () => {
    const { s, imp } = await imported();
    runCmd(s, { type: 'set_comp_sync', comp: imp.comp, sync: null });
    loadCam(s.doc);
    const camL = compOf(s.doc, imp.comp).layers.find((l) => l.type === 'camera')!;
    const sf = frameShot(evaluate(s.doc, 1 + 0.1234), imp.shot)!;
    expect(sf.layers.find((l) => l.id === camL.id)!.frame!.index).toBe(Math.floor(0.1234 * 300));
  });

  it('поза трека = поза записи (toSceneCamera) на том же кадре', async () => {
    const { s, imp } = await imported();
    loadCam(s.doc);
    const camL = compOf(s.doc, imp.comp).layers.find((l) => l.type === 'camera')!;
    const c = frameShot(evaluate(s.doc, 1 + 4.2 / 60), imp.shot)!.layers.find((l) => l.id === camL.id)!;
    const k = c.frame!.index;
    const m = camMedia(s.doc);
    const truth = toSceneCamera(takeCamera({ frames: 150 }, k), m.cam!.aspect, { metersPerUnit: m.cam!.metersPerUnit, origin: m.cam!.origin });
    const p = c.params as Record<string, unknown>;
    (p.position as number[]).forEach((x, i) => expect(x).toBeCloseTo(truth.layer.position[i]!, 4));
    expect(p.fov as number).toBeCloseTo(truth.layer.fov, 4);
  });
});
