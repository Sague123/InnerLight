/**
 * Прокси для 300/500+ fps: каждый кадр источника сохраняется (нумерация и время не меняются), уменьшается размер,
 * кодек — внутрикадровый (MJPEG), чтобы прокрутка шла без декодирования GOP. Прокси пишется только в отдельную папку
 * кэша — не рядом с исходниками. FPS проекта к прокси отношения не имеет.
 */
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ProxyPlan, SourceInfo, TakePlan } from '../core/types.ts';
import { sequenceFile } from './frames.ts';
import { countFrames, run } from './ffmpeg.ts';

export interface ProxyJob {
  source: string;
  out: string;
  args: string[];
  /** Для последовательностей: список кадров для concat (пропуски — предыдущий кадр, явно). */
  concat: string | null;
  heldFrames: number[];
}

const inside = (child: string, parent: string) => {
  const r = path.relative(path.resolve(parent), path.resolve(child));
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

export function proxyJob(s: SourceInfo, p: ProxyPlan, outDir: string, takeDir: string): ProxyJob {
  if (inside(outDir, takeDir)) throw new Error('Прокси нельзя писать в папку записи: исходники не меняем. Укажите отдельную папку кэша');
  const safe = s.id.replace(/[^\p{L}\p{N}_-]+/gu, '_');
  const out = path.join(outDir, `${safe}.proxy.mov`);
  const vf = ['-vf', `scale=trunc(iw*${p.scale}/2)*2:trunc(ih*${p.scale}/2)*2:flags=bicubic,format=yuvj422p`];
  const enc = ['-c:v', 'mjpeg', '-q:v', '4', '-an'];
  if (s.kind === 'video') {
    return { source: s.id, out, concat: null, heldFrames: [], args: ['-v', 'error', '-y', '-i', s.path, '-map', '0:v:0', ...vf, '-fps_mode', 'passthrough', ...enc, `${out}.tmp.mov`] };
  }
  // последовательность: concat-список со всеми кадрами; на месте пропуска — предыдущий существующий кадр
  const missing = new Set(s.missing);
  const lines = ['ffconcat version 1.0'];
  const held: number[] = [];
  let last: number | null = null;
  for (let i = 0; i < s.frameCount!; i++) {
    if (!missing.has(i)) last = i;
    else held.push(i);
    // до первого существующего кадра — первый существующий
    const f = sequenceFile(s, s.firstNumber! + (last ?? firstPresent(s)));
    lines.push(`file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
  }
  const concat = lines.join('\n') + '\n';
  // метки по номеру кадра (N / fps): длительности в списке не округляются и кадры не дублируются
  // шкала времени 1/(fps·1000) и pts = N·1000 → ровно 1/fps на кадр, без округления до микросекунд
  const tb = Math.max(1, Math.round(s.fps! * 1000));
  // постоянная частота ровно tb/1000 совпадает с метками → ffmpeg не дублирует и не выбрасывает кадры, а у последнего
  // кадра есть длительность (с passthrough MOV обрезал последний кадр при чтении)
  const vfSeq = ['-vf', `settb=1/${tb},setpts=N*1000,${vf[1]}`];
  return { source: s.id, out, concat, heldFrames: held, args: ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', `${out}.txt`, ...vfSeq, '-fps_mode', 'cfr', '-r', `${tb}/1000`, ...enc, `${out}.tmp.mov`] };
}

function firstPresent(s: SourceInfo): number {
  const m = new Set(s.missing);
  for (let i = 0; i < (s.frameCount ?? 0); i++) if (!m.has(i)) return i;
  return 0;
}

/** Сделать прокси (атомарно: tmp + rename) и проверить, что кадров столько же. */
export async function makeProxy(job: ProxyJob, expectedFrames: number): Promise<{ out: string; frames: number | null }> {
  await mkdir(path.dirname(job.out), { recursive: true });
  const tmp = `${job.out}.tmp.mov`, list = `${job.out}.txt`;
  try {
    if (job.concat) await writeFile(list, job.concat);
    const r = await run(job.args);
    if (r.code !== 0) throw new Error(`ffmpeg: ${r.stderr.trim().split('\n').slice(-3).join(' ')}`);
    // проверяем до rename: неполный прокси не должен оказаться на месте готового
    const frames = await countFrames(tmp);
    if (frames !== expectedFrames) throw new Error(`Прокси ${path.basename(job.out)}: ${frames} кадров вместо ${expectedFrames}`);
    const manifest = JSON.stringify({ source: job.source, frames, heldFrames: job.heldFrames, note: 'кадр прокси k = кадр источника k' }, null, 2);
    await writeFile(`${job.out}.json.tmp`, manifest);
    await rename(tmp, job.out);
    await rename(`${job.out}.json.tmp`, `${job.out}.json`);
    return { out: job.out, frames };
  } finally {
    await Promise.all([tmp, list, `${job.out}.json.tmp`].map((f) => rm(f, { force: true })));
  }
}

export function proxyJobs(t: TakePlan, outDir: string): ProxyJob[] {
  return t.proxies.map((p) => proxyJob(t.sources.find((s) => s.id === p.source)!, p, outDir, t.dir));
}
