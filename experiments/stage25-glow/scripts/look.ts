import { writeFileSync } from 'node:fs';
import { launchGpu } from '../src/gpu-runner.js';
import { planFor, ctxOf } from '../src/plan.js';
import { GLOW_PRESETS, type EffectType } from '../src/params.js';
import { makeScene, compose, toDisplay, type SceneName } from '../src/scenes.js';
import { boxDown, encodePng, hstack, vstack, type Img } from '../src/image.js';
/** node run.mjs look <scenes,через,запятую> <out.png> [тип=deepGlow] [presetId] — лист пресетов поверх фона (GPU, 640 px) */
const [names, out, type = 'deepGlow', only] = [process.argv[2] ?? 'text', process.argv[3] ?? '/tmp/look.png', process.argv[4], process.argv[5]];
const g = (await launchGpu())!;
const W = Number(process.env.LOOK_W ?? 640);   // LOOK_W=1920: считать в 1080p и показать уменьшенным в 3 раза (честная толщина лучей)
const show = (i: Img) => (W === 1920 ? boxDown(i, 3) : i);
const rows: Img[] = [];
for (const n of names.split(',') as SceneName[]) {
  const sc = makeScene(n, W);
  const tiles = [show(toDisplay(compose(sc.layer, sc.backdrop)))];
  for (const p of GLOW_PRESETS.filter((x) => x.type === type && (!only || x.id === only))) {
    const plan = planFor(type as EffectType, p.params, ctxOf(sc.layer.w, sc.layer.h)).passes;
    tiles.push(show(toDisplay(compose((await g.run(plan, { src: sc.layer })).out, sc.backdrop))));
  }
  for (let i = 0; i < tiles.length; i += 3) rows.push(hstack(tiles.slice(i, i + 3), 4));
}
writeFileSync(out, encodePng(vstack(rows, 4)));
await g.close();
