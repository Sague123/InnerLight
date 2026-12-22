/** Сканер и план импорта на синтетических записях HLAE (см. src/synth/make.ts). */
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, inject, it } from 'vitest';
import type { ImportPlan, TakePlan } from '../src/core/types.ts';
import { makeProxy, proxyJob, proxyJobs } from '../src/node/proxy.ts';
import { scanRecording } from '../src/node/scan.ts';
import { countFrames, videoTimestamps } from '../src/node/ffmpeg.ts';

const codes = (t: { issues: { code: string }[] }) => t.issues.map((i) => i.code);
const pass = (t: TakePlan, name: string) => t.passes.find((p) => p.name === name)!;
const src = (t: TakePlan, name: string) => t.sources.find((s) => s.id === pass(t, name).source)!;
const layerIds = (t: TakePlan) => t.precomp.layers.map((l) => l.id);

/** Отпечаток всех файлов: путь, размер, время изменения, хэш — чтобы убедиться, что оригиналы не тронуты. */
async function fingerprint(dir: string): Promise<string> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else { const st = await stat(p); out.push(`${path.relative(dir, p)} ${st.size} ${st.mtimeMs} ${createHash('sha1').update(await readFile(p)).digest('hex')}`); }
    }
  };
  await walk(dir);
  return out.sort().join('\n');
}

let acc: string;
let before: string;
beforeAll(async () => { acc = inject('acc'); before = await fingerprint(acc); });

describe('500 fps: видео + камера + глубина, несколько take', () => {
  let plan: ImportPlan;
  beforeAll(async () => { plan = await scanRecording(path.join(acc, 'rec_500fps'), { projectFps: 30, assign: { markers: 'matte' } }); });

  it('два take, у каждого — 3D-прекомп, FPS источника не подменён FPS проекта', () => {
    expect(plan.takes.map((t) => t.name)).toEqual(['take0000', 'take0001']);
    const t = plan.takes[0]!;
    // время take — по ведущему проходу (видео normal, метки кадров); камера той же частоты
    expect(t.clock.fpsSource).toBe('container');
    expect(t.clock.fps).toBeCloseTo(500, 6);
    expect(t.precomp.sync).toMatchObject({ display: 'pass-normal', finer: [] });
    expect(t.camera!.fps).toBeCloseTo(500, 6);
    expect(t.clock.frameCount).toBe(100);
    expect(t.clock.duration).toBeCloseTo(0.2, 9);
    expect(t.precomp).toMatchObject({ kind: '3d', w: 320, h: 180, fps: 30 });
    expect(t.precomp.sourceFps).toBeCloseTo(500, 6);
    expect(t.precomp.fullFrameSpeed).toBeCloseTo(30 / 500, 6);
    const v = src(t, 'normal');
    expect(v).toMatchObject({ kind: 'video', fps: 500, fpsSource: 'container', frameCount: 100, w: 320, h: 180, codec: 'mjpeg' });
    expect(src(t, 'depth')).toMatchObject({ kind: 'sequence', format: 'exr', frameCount: 100, firstNumber: 0, fpsSource: 'inherited-camera' });
    expect(src(t, 'depth').exr).toMatchObject({ depthChannel: 'Z', compression: 'zip', pixelType: 'float' });
    // единственное предупреждение: кодировка глубины не записана в файле (до подтверждения точки — предварительные)
    expect(t.issues.filter((i) => i.level !== 'info').map((i) => i.code)).toEqual(['depth.unconfirmed']);
  });

  it('роли и слои: normal — основа, глубина — скрытые данные, ручная маска, камера, звук', () => {
    const t = plan.takes[0]!;
    expect(pass(t, 'normal')).toMatchObject({ role: 'beauty', roleSource: 'auto' });
    expect(pass(t, 'depth').role).toBe('depth');
    expect(pass(t, 'markers')).toMatchObject({ role: 'matte', roleSource: 'manual' });
    expect(layerIds(t)).toEqual(['anchors', 'camera', 'slot-3d', 'pass-normal', 'bg', 'pass-depth', 'pass-markers', 'audio-audio']);
    const depth = t.precomp.layers.find((l) => l.id === 'pass-depth')!;
    expect(depth).toMatchObject({ visible: false, data: true, time: { clock: 'take', frameBlend: 'nearest' } });
    expect(t.depth[0]!.encoding).toMatchObject({ kind: 'exr-float', channel: 'Z', pixelType: 'float', mode: 'radial', modeSource: 'default' });
    expect(t.camera).toMatchObject({ version: 2, fovMode: 'horizontal', frameCount: 100, keys: 'hold-per-source-frame', aspect: 320 / 180 });
    expect(t.audio).toHaveLength(1);
    expect(codes(t)).toContain('aux.campath');
    expect(t.proxies.map((p) => p.source)).toContain('take0000/normal/video.mov');
    expect(t.proxies.every((p) => p.keepsEveryFrame)).toBe(true);
    expect(t.proxies.some((p) => p.source.includes('depth'))).toBe(false); // глубину не сжимаем
  });

  it('второй take: последовательность TGA, своё игровое время, ZIPS-глубина', () => {
    const t = plan.takes[1]!;
    expect(t.camera!.gameTime0).toBeCloseTo(1003.25, 6);
    expect(src(t, 'normal')).toMatchObject({ kind: 'sequence', format: 'tga', frameCount: 40 });
    expect(src(t, 'depth').exr!.compression).toBe('zips');
  });

  it('FPS, заданный вручную, не перебивает фактический; выбор папки take даёт один take', async () => {
    const p = await scanRecording(path.join(acc, 'rec_500fps'), { fps: 60 });
    expect(p.takes[0]!.clock.fps).toBeCloseTo(500, 6);
    expect(codes(p.takes[0]!)).toContain('take.fps.override-ignored');
    const one = await scanRecording(path.join(acc, 'rec_500fps', 'take0001'));
    expect(one.takes.map((t) => t.name)).toEqual(['take0001']);
  });
});

describe('300 fps: раздельные проходы CS2, нестандартные имена, пропуски', () => {
  let t: TakePlan;
  beforeAll(async () => { t = (await scanRecording(path.join(acc, 'Мой клип 300fps'))).takes[0]!; });

  it('имена папок любые (кириллица, пробелы): роли угаданы, неизвестное — unknown', () => {
    expect(t.name).toBe('дубль A');
    expect(t.clock.fps).toBeCloseTo(300, 3);
    const roles = Object.fromEntries(t.passes.map((p) => [p.name, p.role]));
    expect(roles).toMatchObject({
      мир: 'world', playersMatte: 'players', particlesBlack: 'particlesBlack', particlesWhite: 'particlesWhite',
      hudBlack: 'hudBlack', hudWhite: 'hudWhite', dNoEnts: 'depth', 'normal (afxClassic)': 'beauty', zzz_custom: 'unknown',
    });
    expect(codes(t)).toContain('pass.unknown');
  });

  it('порядок сведения по схеме HLAE и нужные FX', () => {
    const ids = layerIds(t);
    expect(ids.indexOf('fx-hud')).toBeLessThan(ids.indexOf('fx-particles'));
    expect(ids.indexOf('fx-particles')).toBeLessThan(ids.indexOf('pass-playersMatte'));
    expect(ids.indexOf('pass-playersMatte')).toBeLessThan(ids.indexOf('slot-3d'));
    expect(ids.indexOf('slot-3d')).toBeLessThan(ids.indexOf('pass-мир'));
    expect(t.precomp.layers.find((l) => l.role === 'beauty')!.visible).toBe(false); // есть мир → normal скрыт для сверки
    expect(t.precomp.requiresFx.sort()).toEqual(['hlae.hudBW', 'hlae.particlesBW']);
    expect(t.precomp.layers.find((l) => l.id === 'fx-particles')!.inputs).toEqual(['pass-particlesBlack', 'pass-particlesWhite']);
    expect(t.precomp.formula).toMatch(/× \(particlesWhite − particlesBlack\) \+ particlesBlack/);
  });

  it('пропуски кадров в проходе и в камере найдены, глубина half, multi-поток — основной TGA, запасной mp4', () => {
    expect(src(t, 'мир').missing).toEqual([10, 11, 12]);
    expect(codes(t)).toContain('seq.gap');
    expect(t.camera!.missing).toEqual([30, 31]);
    expect(t.camera!.frameCount).toBe(60);
    expect(src(t, 'dNoEnts').exr!.pixelType).toBe('half');
    const n = src(t, 'normal (afxClassic)');
    expect(n.alternates).toHaveLength(1);
    expect(t.sources.find((s) => s.id === n.alternates[0])!.format).toBe('mp4');
    expect(t.passes.some((p) => p.name.includes('afxFfmpeg'))).toBe(false);
  });

  it('ручное назначение: по имени прохода и по take/проход; режим глубины от человека', async () => {
    const p = await scanRecording(path.join(acc, 'Мой клип 300fps'), { assign: { 'дубль A/zzz_custom': 'matte', мир: 'world' }, depthMode: 'planar' });
    const t2 = p.takes[0]!;
    expect(pass(t2, 'zzz_custom')).toMatchObject({ role: 'matte', roleSource: 'manual' });
    expect(codes(t2)).not.toContain('pass.unknown');
    expect(t2.depth[0]!.encoding).toMatchObject({ mode: 'planar', modeSource: 'user' });
  });
});

describe('плоская раскладка и мусор', () => {
  it('take0000.cam / take0000_normal.mov / take0001_depth/ — два take, лишний файл без take', async () => {
    const p = await scanRecording(path.join(acc, 'rec_flat'));
    expect(p.takes.map((t) => [t.name, t.layout])).toEqual([['take0000', 'flat-prefix'], ['take0001', 'flat-prefix']]);
    expect(p.unassigned).toEqual(['notes.txt']);
    const t1 = p.takes[1]!;
    expect(t1.passes.map((x) => [x.name, x.role]).sort()).toEqual([['depth', 'depth'], ['normal', 'beauty']]);
    expect(t1.camera!.frameCount).toBe(20);
    expect(src(t1, 'normal').frameCount).toBe(20);
  });

  it('неверные форматы: версия .cam, время назад, битое видео, битые кадры, чужой файл; FPS вручную', async () => {
    const p = await scanRecording(path.join(acc, 'rec_bad'));
    const [a, b] = p.takes;
    expect(codes(a!)).toEqual(expect.arrayContaining(['cam.version', 'take.camera.unusable', 'video.invalid', 'seq.broken-frame', 'seq.gap', 'file.unknown', 'take.fps.unknown']));
    expect(a!.camera).toBeNull();
    expect(src(a!, 'normal').missing).toEqual([3, 7]);
    expect(src(a!, 'depth').missing).toEqual([0, 5]);
    expect(codes(b!)).toContain('cam.time.backwards');
    const withFps = await scanRecording(path.join(acc, 'rec_bad'), { fps: 300 });
    expect(codes(withFps.takes[0]!)).not.toContain('take.fps.unknown');
    expect(src(withFps.takes[0]!, 'normal')).toMatchObject({ fps: 300, fpsSource: 'user' });
  });

  it('нет папки, пустая папка', async () => {
    expect(codes(await scanRecording(path.join(acc, 'нет такой')))).toContain('scan.missing');
    const empty = await mkdtemp(path.join(os.tmpdir(), 'empty-'));
    expect(codes(await scanRecording(empty))).toContain('scan.empty');
  });
});

describe('прокси 500 fps', () => {
  it('видео и последовательность с пропусками: все кадры на месте, кэш — не в папке записи', async () => {
    const plan = await scanRecording(path.join(acc, 'rec_500fps', 'take0000'));
    const t = plan.takes[0]!;
    const cache = await mkdtemp(path.join(os.tmpdir(), 'proxy-'));
    const job = proxyJobs(t, cache).find((j) => j.source.endsWith('video.mov'))!;
    const r = await makeProxy(job, 100);
    expect(r.frames).toBe(100);
    expect(() => proxyJob(src(t, 'normal'), t.proxies[0]!, path.join(t.dir, 'cache'), t.dir)).toThrow(/исходники не меняем/);
    const split = (await scanRecording(path.join(acc, 'Мой клип 300fps'))).takes[0]!;
    const world = src(split, 'мир');
    const wj = proxyJob(world, { source: world.id, reason: 'тест', scale: 1, keepsEveryFrame: true }, cache, split.dir);
    expect(wj.heldFrames).toEqual([10, 11, 12]);
    const wr = await makeProxy(wj, 60);
    expect(await countFrames(wr.out)).toBe(60);
    // последовательность 500 fps без пропусков: последний кадр не теряется (MOV + passthrough терял его)
    const mj = proxyJobs(t, cache).find((j) => j.source.includes('markers'))!;
    expect((await makeProxy(mj, 100)).frames).toBe(100);
    const ts = (await videoTimestamps(mj.out))!;
    expect(ts.frameCount).toBe(100);
    expect(ts.fps).toBeCloseTo(500, 3);
    // неудачный прокси не остаётся на месте готового и не оставляет временных файлов
    const badDir = path.join(cache, 'bad');
    const ms = t.sources.find((x) => x.id === mj.source)!;
    await expect(makeProxy(proxyJob(ms, t.proxies.find((p) => p.source === ms.id)!, badDir, t.dir), 101)).rejects.toThrow(/100 кадров вместо 101/);
    expect(await readdir(badDir)).toEqual([]);
  });
});

describe('оригиналы', () => {
  it('после сканирования, привязок и прокси файлы записи не изменены', async () => {
    // этот файл идёт после остальных проверок в нём; другие тест-файлы тоже только читают
    expect(await fingerprint(acc)).toBe(before);
  });
});
