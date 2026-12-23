/**
 * Демо-ролики: настоящий FrameRenderer → сырые кадры → FFmpeg с аргументами настоящего экспорта движка (ffmpegArgs).
 *   node experiments/typography/scripts/run.mjs demo [--view 0.6667] [--fps 60] [--pages 4] [--crf 20] [--out demo] [--only часть-id]
 * Итог: showreel.mp4 (все пресеты подряд, со звуком), по клипу на пресет и раскадровка каждого.
 */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ffmpegArgs, resolveFfmpeg } from '../../../src/node/export.js';
import { beatWav } from '../src/demo/beat.js';
import { buildReel } from '../src/demo/reel.js';
import { HERE } from '../src/node/bundle.js';
import { Studio } from '../src/node/studio.js';

const arg = (k: string, d: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1]! : d; };
const view = Number(arg('view', String(2 / 3))), fps = Number(arg('fps', '60')), crf = Number(arg('crf', '20')), out = path.resolve(arg('out', path.join(HERE, 'demo')));
const only = arg('only', '');
const reel = buildReel({ fps }), w = Math.round(1920 * view), h = Math.round(1080 * view), ff = resolveFfmpeg(), exec = promisify(execFile);
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'il-typo-demo-')), wav = path.join(tmp, 'beat.wav');
await fs.writeFile(wav, beatWav(reel.beat));
await fs.mkdir(out, { recursive: true });
const studio = await Studio.launch();
if (!studio) throw new Error('нет Chromium');
const t0 = performance.now(), shots = reel.shots.filter((s) => s.preset.includes(only)), queue = [...shots];
const fileOf = (preset: string) => path.join(out, `${preset.replace(/^text-|-v1$/g, '')}.mp4`);
let frames = 0;
try {
  await Promise.all(Array.from({ length: Number(arg('pages', '4')) }, async () => {
    const page = await studio.page();
    await page.open(reel.doc);
    for (let s = queue.shift(); s; s = queue.shift()) {
      const shot = s, n = Math.round((shot.end - shot.start) * fps), file = fileOf(shot.preset);
      const p = spawn(ff, ffmpegArgs({ format: 'mp4', out: file, width: w, height: h, fps, frames: n, crf, audio: [{ path: wav, offset: -shot.start, gain: 1 }] }), { stdio: ['pipe', 'ignore', 'inherit'] });
      const done = once(p, 'close');
      // кадр берётся в середине своего промежутка на 1/1000 с: время ровно на границе шота не должно попасть в соседний
      await page.frames(Array.from({ length: n }, (_, i) => shot.start + i / fps + 1e-4), async (_, b) => { frames++; if (!p.stdin.write(b)) await once(p.stdin, 'drain'); }, view);
      p.stdin.end();
      const [code] = (await done) as [number];
      if (code) throw new Error(`FFmpeg: код ${code} (${shot.preset})`);
      await exec(ff, ['-v', 'error', '-y', '-i', file, '-vf', `fps=16/${(n / fps).toFixed(4)}:start_time=0,scale=480:-2:in_color_matrix=bt709,tile=4x4:padding=6:color=0x202020`, '-frames:v', '1', '-q:v', '4', file.replace(/\.mp4$/, '.jpg')]);
      console.log(`${path.basename(file)} — ${n} кадров, ${((performance.now() - t0) / 1000).toFixed(0)} с от начала`);
    }
    if (page.errors.length) throw new Error(`ошибки страницы: ${page.errors.join('; ')}`);
  }));
  if (reel.shots.every((s) => existsSync(fileOf(s.preset)))) {
    // общий ролик — те же кадры без повторного сжатия видео; звук — целиком из исходного бита
    const list = path.join(tmp, 'list.txt');
    await fs.writeFile(list, reel.shots.map((s) => `file '${fileOf(s.preset).replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    await exec(ff, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', path.join(out, 'showreel.mp4')]);
  }
} finally { await studio.close(); await fs.rm(tmp, { recursive: true, force: true }); }
const sec = (performance.now() - t0) / 1000;
console.log(`${frames} кадров ${w}×${h} за ${sec.toFixed(0)} с (${((sec * 1000) / Math.max(1, frames)).toFixed(0)} мс на кадр, SwiftShader) → ${out}`);
