/**
 * Замеры только процессора, без окна и видеокарты: те же функции ядра, что вызывает приложение.
 * Эти цифры честны на любой машине, включая контейнер без GPU (процессор — той машины, где запущено).
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { evaluate, frameShot } from '../../../src/core/evaluate.js';
import { ParticleSim } from '../../../src/core/particles.js';
import { playClips, renderVarispeed } from '../../../src/core/varispeed.js';
import { loadProject } from '../../../src/node/project-file.js';
import { decodeTga } from '../../../src/node/hlae/seqframe.js';
import type { Scenario } from './scenario.js';
import { dist } from './stats.js';

const ms = (fn: () => void) => { const t = performance.now(); fn(); return performance.now() - t; };

export async function coreBench(sc: Scenario) {
  const { doc } = await loadProject(sc.project);
  const fps = sc.spec.fps;
  const segments: Record<string, unknown> = {};
  for (const seg of sc.segments) {
    const times: number[] = [];
    let layers = 0;
    for (let i = Math.round(seg.a * fps); i < Math.round(seg.b * fps); i++) {
      let f: ReturnType<typeof evaluate> | undefined;
      times.push(ms(() => { f = evaluate(doc, i / fps); }));
      layers = Math.max(layers, f!.tracks.flatMap((x) => x.shots).reduce((a, x) => a + x.layers.length, 0));
    }
    segments[seg.id] = { evaluate: dist(times), topLayers: layers };
  }

  // копия кадра TGA и переворот строк — то, что делается на каждый кадр записи (основной процесс + окно)
  const take = path.join(path.dirname(sc.project), 'hlae', 'big', 'normal-0.tga');
  const bytes = await fs.readFile(take);
  const decode: number[] = [], flip: number[] = [];
  for (let i = 0; i < 10; i++) {
    let fr: ReturnType<typeof decodeTga> | undefined;
    decode.push(ms(() => { fr = decodeTga(bytes); }));
    flip.push(ms(() => {
      const { data: rgba, w, h } = fr!, out = new Uint8Array(rgba.length), row = w * 4;
      for (let y = 0; y < h; y++) out.set(rgba.subarray(y * row, y * row + row), (h - 1 - y) * row);
    }));
  }

  // звук «как пластинка»: считается синхронно в главном потоке окна при первом Play
  const warped: { clip: string; seconds: number; ms: number }[] = [];
  for (const c of playClips(doc)) {
    if (!c.warp) continue;
    const rate = 48000, raw = [new Float32Array(rate * 30), new Float32Array(rate * 30)];
    let out: ArrayLike<number>[] = [];
    const t = ms(() => { out = renderVarispeed(raw, rate, c.warp!, rate); });
    warped.push({ clip: c.key, seconds: Math.round(((out[0]?.length ?? 0) / rate) * 100) / 100, ms: Math.round(t * 10) / 10 });
  }

  // симуляция эмиттеров отрезка «Частицы», кадр за кадром, как при игре
  const part = sc.segments.find((x) => x.id === 'particles')!;
  const emitterTimes: number[] = [];
  let live = 0;
  const sim = new ParticleSim();
  for (let i = Math.round(part.a * fps); i < Math.round(part.b * fps); i++) {
    const t = i / fps, shot = frameShot(evaluate(doc, t), 's-part')!;
    emitterTimes.push(ms(() => {
      let n = 0;
      for (const l of shot.layers) if (l.type === 'emitter') n += sim.frame(doc, shot.id, l.id, t)?.count ?? 0;
      live = Math.max(live, n);
    }));
  }
  return {
    segments, emitters: { sim: dist(emitterTimes), liveMax: live },
    tgaDecode: dist(decode), tgaFlip: dist(flip), tgaMB: Math.round((bytes.length / 2 ** 20) * 10) / 10, varispeed: warped,
  };
}
