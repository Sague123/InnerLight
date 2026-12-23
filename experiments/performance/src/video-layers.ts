/**
 * Проверка «видеослой пропадает в превью „Полное“» (видео + Chroma Key + Echo): превью после остановки обязано совпасть с точным кадром.
 * Каждый показ — с перемоткой видео заново: моментов больше, чем помещается в кэш кадров. Если кадр не тот, стенд сам выясняет, где пропала
 * картинка: в снимке декодера, при загрузке в видеокарту или при рисовании.
 *   node experiments/performance/run.mjs --video-layers [--size 1920x1080] [--rounds 6] [--gl auto|native|swiftshader] [--label имя] [--stress]
 * Стенд ждёт так же, как приложение: оно само перерисовывает кадр, когда готова картинка. --stress перерисовывает непрерывно — нарочно
 * перегружает видеокарту, чтобы декодеры опаздывали.
 * Код выхода: 0 — все кадры верны, 1 — есть неверные (или кадр не дождались), 2 — запустить не удалось.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createProject } from '../../../src/core/defaults.js';
import { Store } from '../../../src/core/store.js';
import { resolveFfmpeg } from '../../../src/node/export.js';
import { saveProject } from '../../../src/node/project-file.js';
import { close, fitWindow, launch, machine, type Target } from './app.js';
import { ready, setupView } from './phases.js';

const FPS = 60, SECONDS = 4;
/** Средняя разница превью и точного кадра (0…255), выше которой кадр неверный: верные дают единицы, без слоя — десятки. */
export const BAD = 8;
const TIMES = [0.5, 1, 1.5, 2, 2.5, 3];

function ffmpeg(args: string[]) {
  const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-y', ...args], { maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr?.toString() ?? r.error?.message}`);
}

async function project(dir: string, w: number, h: number) {
  const media = path.join(dir, 'media');
  await fs.mkdir(media, { recursive: true });
  const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-g', String(FPS), '-pix_fmt', 'yuv420p'];
  ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${FPS}:duration=${SECONDS}`, ...x264, path.join(media, 'back.mp4')]);
  ffmpeg(['-f', 'lavfi', '-i', `color=c=0x00B140:size=${w}x${h}:rate=${FPS}:duration=${SECONDS}`, '-f', 'lavfi', '-i', `color=c=0xE03060:size=${Math.round(w / 6) * 2}x${Math.round(h / 4) * 2}:rate=${FPS}:duration=${SECONDS}`,
    '-filter_complex', "[0:v][1:v]overlay=x='(W-w)/2+(W-w)/3*sin(t*2)':y=(H-h)/2", ...x264, path.join(media, 'key.mp4')]);
  const st = new Store(createProject({ w, h, fps: FPS, duration: SECONDS }));
  const video = (id: string, file: string) => ({ type: 'add_media', media: { id, name: file, file: `media/${file}`, kind: 'video', w, h, dur: SECONDS, fps: FPS, alpha: false, audio: false } });
  const layer = (id: string, m: string) => ({ type: 'add_layer', shot: 's', layer: { id, type: 'media', name: id, source: `media:${m}`, params: { space: 'frame', fit: 'fill' } } });
  const r = st.dispatch({ author: 'user', commands: [
    video('mb', 'back.mp4'), video('mk', 'key.mp4'),
    { type: 'add_shot', id: 's', name: 'Ключ и эхо', start: { s: 0 }, end: { s: SECONDS }, camera: false }, layer('back', 'mb'), layer('key', 'mk'),
    { type: 'add_stack', target: 'shots/s/layers/key', item: { type: 'chromaKey' } }, { type: 'add_stack', target: 'shots/s/layers/key', item: { type: 'echo', params: { copies: 4, delay: 0.08 } } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
}

export async function videoLayers(argv: string[], repo: string): Promise<number> {
  const { values: a } = parseArgs({ args: argv, options: { size: { type: 'string', default: '1920x1080' }, rounds: { type: 'string', default: '6' }, gl: { type: 'string', default: 'auto' }, exe: { type: 'string' }, app: { type: 'string' }, label: { type: 'string' }, stress: { type: 'boolean', default: false } } });
  const [w, h] = a.size!.split('x').map(Number) as [number, number], rounds = Number(a.rounds);
  if (!(w > 0 && h > 0 && rounds > 0)) { process.stderr.write('--size ШxВ и --rounds N\n'); return 2; }
  const gl: Target['gl'] = a.gl === 'auto' ? (process.platform === 'linux' && !(await fs.access('/dev/dri').then(() => true, () => false)) ? 'swiftshader' : 'native') : (a.gl as Target['gl']);
  const target: Target = { exe: a.exe ? path.resolve(a.exe) : null, root: path.resolve(a.app ?? repo), gl, width: Math.max(1920, w + 80), height: Math.max(1200, h + 240) };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-layers-'));
  const outDir = path.join(repo, 'experiments', 'performance', 'results', a.label ?? `video-layers-${process.platform}-${process.arch}`);
  await project(dir, w, h);
  await fs.mkdir(outDir, { recursive: true });
  const s = await launch(target, dir);
  try {
    const info = await machine(s), limit = gl === 'swiftshader' ? 240000 : 30000, stress = a.stress!;
    const { errors } = await ready(s, 5 * 60000);
    if (errors.length) throw new Error(errors.join('; '));
    await setupView(s);
    const { canvas } = await fitWindow(s, { w, h }, target);
    const shows: Record<string, unknown>[] = [];
    let bad = 0;
    for (let round = 0; round < rounds; round++) for (const t of TIMES) {
      const r = await s.page.evaluate(async ({ t, limit, BAD, FPS, stress }) => {
        const win = window as any, m = win.__innerlight, view = document.querySelector('[data-testid=viewport]') as HTMLCanvasElement;
        const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
        const small = (src: CanvasImageSource) => {
          const c = document.createElement('canvas'); c.width = 96; c.height = 54;
          const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(src, 0, 0, 96, 54);
          return g.getImageData(0, 0, 96, 54).data;
        };
        const diff = (x: Uint8ClampedArray, y: Uint8ClampedArray) => { let n = 0; for (let i = 0; i < x.length; i += 4) for (let c = 0; c < 3; c++) n += Math.abs(x[i + c]! - y[i + c]!); return Math.round((n / (x.length * 0.75)) * 100) / 100; };
        const refs = (win.__refs ??= new Map<number, Uint8ClampedArray>());
        if (!refs.has(t)) {
          const b64 = await win.__frame(t, 1280) as string;
          refs.set(t, small(await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }))));
        }
        const ref = refs.get(t)!, pool = m.media.videos, t0 = performance.now();
        const settle = async () => { m.renderNow(); do { await sleep(stress ? 4 : 50); if (stress) m.renderNow(); } while ((m.media.stale || pool.pending) && performance.now() - t0 < limit); m.renderNow(); };
        m.pause(); m.seek(t, { free: true });
        await settle();
        const out: Record<string, unknown> = { t, ms: Math.round(performance.now() - t0), stale: m.media.stale, decoders: pool.decoders, frames: pool.frames, mediaErrors: m.doc.media.map((x: any) => m.media.error(x)).filter(Boolean), diff: diff(small(view), ref) };
        if ((out.diff as number) <= BAD && !out.stale && !(out.mediaErrors as string[]).length) return out;
        // где пропала картинка: снимок кадра в памяти окна пуст? после повторной загрузки в видеокарту появилась?
        const key = (id: string) => { const x = m.doc.media.find((y: any) => y.id === id); return `${x.id}|${x.file}`; };
        const at = (d: number) => Math.floor((t - d) * FPS + 1e-6);
        const need = [['mb', at(0)], ...[0, 1, 2, 3, 4].map((k) => ['mk', at(k * 0.08)])] as [string, number][];
        const texs = need.map(([id, i]) => ({ id, i, tex: pool.peek(key(id), i) }));
        out.snapshots = texs.map(({ id, i, tex }) => {
          if (!tex) return `${id}#${i}: нет в кэше`;
          const p = small(tex.image); let lit = 0; for (let k = 0; k < p.length; k += 4) if (p[k]! + p[k + 1]! + p[k + 2]! > 60) lit++;
          return `${id}#${i}: ${lit ? 'картинка есть' : 'ПУСТОЙ снимок'} (${Math.round((lit / (p.length / 4)) * 100)}%)`;
        });
        m.renderNow(); out.redraw = diff(small(view), ref);
        for (const { tex } of texs) if (tex) tex.needsUpdate = true;
        m.renderNow(); out.reupload = diff(small(view), ref);
        out.verdict = (out.mediaErrors as string[]).length ? `файл видео объявлен сломанным: ${(out.mediaErrors as string[]).join('; ')}` : out.stale ? 'кадр не дождались' : (out.snapshots as string[]).some((x) => x.includes('ПУСТОЙ')) ? 'пустой снимок декодера' : (out.redraw as number) <= BAD ? 'исправилось простой перерисовкой'
          : (out.reupload as number) <= BAD ? 'исправилось повторной загрузкой текстур в видеокарту' : 'картинки целы, а кадр неверный — рисование или порядок кадров';
        return out;
      }, { t, limit, BAD, FPS, stress });
      const wrong = (r.diff as number) > BAD || !!r.stale || (r.mediaErrors as string[]).length > 0;
      if (wrong) { bad++; await s.page.locator('[data-testid=viewport]').screenshot({ path: path.join(outDir, `bad-${round}-${t}.png`), timeout: 60000 }).catch(() => {}); }
      shows.push({ round, ...r });
      process.stdout.write(`${wrong ? 'НЕВЕРНО' : 'верно  '} круг ${round + 1} t=${t} разница ${r.diff} за ${r.ms} мс${r.verdict ? ` — ${r.verdict}; ${(r.snapshots as string[]).join(', ')}` : ''}\n`);
      await fs.writeFile(path.join(outDir, 'report.json'), JSON.stringify({ canvas, wanted: { w, h }, stress, machine: info, threshold: BAD, bad, shows, errors: s.errors }, null, 2));
    }
    process.stdout.write(`${info.software ? 'ПРОГРАММНАЯ ОТРИСОВКА — о видеокартах ничего не говорит. ' : ''}${info.renderer}; кадр превью ${canvas.w}×${canvas.h}; неверных ${bad} из ${shows.length}\n`);
    return bad ? 1 : 0;
  } finally { await close(s); await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
