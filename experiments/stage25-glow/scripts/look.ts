import { writeFileSync } from 'node:fs';
import { launchGpu } from '../src/gpu-runner.js';
import { planDeepGlow, ctxOf } from '../src/plan.js';
import { GLOW_PRESETS } from '../src/params.js';
import { makeScene, compose, toDisplay, type SceneName } from '../src/scenes.js';
import { encodePng, hstack, vstack } from '../src/image.js';
const [names, out, only] = [process.argv[2] ?? 'text', process.argv[3] ?? '/tmp/look.png', process.argv[4]];
const g = (await launchGpu())!;
const W = 640;
const rows = [];
for (const n of names.split(',') as SceneName[]) {
  const sc = makeScene(n, W);
  const tiles = [toDisplay(compose(sc.layer, sc.backdrop))];
  for (const p of GLOW_PRESETS.filter((x) => !only || x.id === only)) {
    const plan = planDeepGlow(p.params, ctxOf(sc.layer.w, sc.layer.h)).passes;
    tiles.push(toDisplay(compose((await g.run(plan, { src: sc.layer })).out, sc.backdrop)));
  }
  rows.push(hstack(tiles.slice(0, 3), 4), hstack(tiles.slice(3), 4));
}
writeFileSync(out, encodePng(vstack(rows, 4)));
await g.close();
