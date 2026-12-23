/**
 * Раскадровки пресетов настоящим FrameRenderer: --shot часть-id[,часть-id…] (нет — все) --n кадров --view 0.25 --out папка.
 * Шоты делятся между несколькими страницами одного браузера.
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildReel } from '../src/demo/reel.js';
import { HERE } from '../src/node/bundle.js';
import { writePng } from '../src/node/png.js';
import { Studio } from '../src/node/studio.js';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const reel = buildReel(), view = Number(arg('view', '0.25')), n = Number(arg('n', '15')), cols = Number(arg('cols', '5')), out = arg('out', path.join(HERE, 'out', 'stills'));
const from = Number(arg('from', '0')), to = Number(arg('to', '1'));
const want = arg('shot', '').split(','), queue = reel.shots.filter((s) => want.some((x) => s.preset.includes(x)));
const w = Math.round(1920 * view), h = Math.round(1080 * view);
const st = await Studio.launch();
if (!st) throw new Error('нет Chromium');
await fs.mkdir(out, { recursive: true });
const t0 = performance.now();
await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
  const page = await st.page();
  await page.open(reel.doc);
  for (let s = queue.shift(); s; s = queue.shift()) {
    const shot = s, dir = path.join(out, shot.preset), len = shot.end - shot.start;
    await fs.mkdir(dir, { recursive: true });
    await page.frames(Array.from({ length: n }, (_, i) => shot.start + (from + ((i + 0.5) / n) * (to - from)) * len), (i, b) => writePng(path.join(dir, `${String(i).padStart(3, '0')}.png`), b, w, h, true), view);
    await promisify(execFile)('ffmpeg', ['-v', 'error', '-y', '-i', path.join(dir, '%03d.png'), '-vf', `tile=${cols}x${Math.ceil(n / cols)}:padding=4:color=0x808080`, '-frames:v', '1', path.join(out, `${shot.preset}.png`)]);
    await fs.rm(dir, { recursive: true });
  }
  if (page.errors.length) console.log('ошибки страницы:', page.errors);
}));
console.log(`раскадровки → ${out}, ${((performance.now() - t0) / 1000).toFixed(1)} с`);
await st.close();
