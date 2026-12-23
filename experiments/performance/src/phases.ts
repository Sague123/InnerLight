/**
 * Замеры в открытом приложении. Управление — через window.__innerlight (модель окна, есть в любой сборке) и его
 * публичные методы; документ меняется только командами (отрезок I/O для пререндера и экспорта).
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveFfmpeg } from '../../../src/node/export.js';
import { memory, peakAppMemory, peakMemory, type Session } from './app.js';
import type { Segment } from './scenario.js';
import { dist, playback, seededTimes, slope, type Tick } from './stats.js';

export interface Limits { frameTimeout: number; playTimeoutFactor: number; prerenderTimeout: number }

/** Подождать, пока всё загружено: медиа, звук, первый верный кадр. Возвращает миллисекунды с начала ожидания. */
export async function ready(s: Session, timeout: number): Promise<{ mediaMs: number; frameMs: number; errors: string[] }> {
  return s.page.evaluate(async (timeout) => {
    const m = (window as any).__innerlight;
    const t0 = performance.now();
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const left = () => timeout - (performance.now() - t0);
    while (!m.doc) { if (left() < 0) throw new Error('проект не открылся'); await sleep(20); }
    const files: string[] = m.doc.audio.map((a: any) => a.file).filter(Boolean);
    m.renderNow();
    while (m.doc.media.some((x: any) => m.media.status(x) === 'loading') || files.some((f) => !m.audio.has(f))) {
      if (left() < 0) break;
      await sleep(25);
      m.renderNow();
    }
    const mediaMs = performance.now() - t0;
    do { await sleep(5); m.renderNow(); } while (m.media.stale && left() > 0);
    const errors = m.doc.media.map((x: any) => m.media.error(x)).filter(Boolean)
      .concat(files.filter((f) => !m.audio.has(f)).map((f) => `звук не загрузился: ${f}`));
    return { mediaMs: Math.round(mediaMs), frameMs: Math.round(performance.now() - t0), errors };
  }, timeout);
}

/** Одна и та же раскладка для всех замеров: только вьюпорт, превью «Полное». Возвращает размер кадра превью. */
export async function setupView(s: Session): Promise<{ w: number; h: number }> {
  return s.page.evaluate(async () => {
    const m = (window as any).__innerlight;
    m.toggleFocusLayout();
    m.setPreviewQuality('full');
    await new Promise((r) => setTimeout(r, 600));
    m.renderNow();
    const c = document.querySelector('[data-testid=viewport]') as HTMLCanvasElement;
    return { w: c.width, h: c.height };
  });
}

/** Задержка показа кадра в момент t: seek → отрисовка → видео и кадры записи на месте → GPU дочитан. */
export async function frameLatencies(s: Session, times: number[], limits: Limits) {
  const r = await s.page.evaluate(async ({ times, timeout }) => {
    const m = (window as any).__innerlight;
    const view = document.querySelector('[data-testid=viewport]') as HTMLCanvasElement;
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    m.pause();
    m.cache.clear();
    const ms: number[] = [];
    let timeouts = 0;
    for (const t of times) {
      const t0 = performance.now();
      m.seek(t, { free: true });
      m.renderNow();
      while (m.media.stale && performance.now() - t0 < timeout) {
        await new Promise((r) => setTimeout(r, 2));
      }
      if (m.media.stale) timeouts++;
      g.drawImage(view, 0, 0, 1, 1);
      g.getImageData(0, 0, 1, 1); // дождаться видеокарты
      ms.push(performance.now() - t0);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    }
    return { ms, timeouts };
  }, { times, timeout: limits.frameTimeout });
  return { ...dist(r.ms), timeouts: r.timeouts };
}

/** Дождаться, пока видеокарта разберёт очередь от прошлых замеров: иначе её хвост попадёт в следующий. */
async function drain(s: Session) {
  await s.page.evaluate(async () => {
    const view = document.querySelector('[data-testid=viewport]') as HTMLCanvasElement;
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(view, 0, 0, 1, 1);
    g.getImageData(0, 0, 1, 1);
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(() => r(null)));
  });
}

/** Воспроизвести [a, b) и собрать, что реально попало на экран. */
export async function play(s: Session, a: number, b: number, fps: number, limits: Limits, quality: 'full' | 'auto' = 'full') {
  await s.page.evaluate(async ({ a, quality, timeout }) => {
    const m = (window as any).__innerlight;
    m.setPreviewQuality(quality);
    m.pause();
    m.seek(a, { free: true });
    const t0 = performance.now();
    do { await new Promise((r) => setTimeout(r, 5)); m.renderNow(); } while (m.media.stale && performance.now() - t0 < timeout);
  }, { a, quality, timeout: limits.frameTimeout });
  await drain(s);
  const { result: r, peak } = await peakAppMemory(s, () => s.page.evaluate(async ({ a, b, timeout }) => {
    const m = (window as any).__innerlight, P = (window as any).__perf;
    const media = m.media;
    // сколько раз окно читает кадры записи с диска (через основной процесс) и сколько это байт
    const api = media.api;
    const seq = { calls: 0, bytes: 0, ms: 0, inFlight: 0, maxInFlight: 0 };
    if (api.mediaSeqFrame) {
      // «одновременно» — картинки и глубина вместе: это общая очередь чтений записи
      const flying = () => { seq.maxInFlight = Math.max(seq.maxInFlight, ++seq.inFlight); };
      media.api = { ...api, mediaSeqFrame: async (...x: unknown[]) => {
        const t = performance.now();
        flying();
        const fr = await api.mediaSeqFrame(...x).finally(() => seq.inFlight--);
        seq.calls++; seq.ms += performance.now() - t; seq.bytes += (fr.data ?? fr.bytes).byteLength;
        return fr;
      }, hlaeDepthFrame: async (...x: unknown[]) => {
        flying();
        return api.hlaeDepthFrame(...x).finally(() => seq.inFlight--);
      } };
    }
    const before = P ? { up: P.uploadBytes, n: P.uploads, lt: P.longTaskMs } : null;
    if (P) { P.raf = []; P.rafRec = true; }
    const ticks: [number, number, number][] = [];
    const off = m.onTick((t: number) => { if (m.playing) ticks.push([performance.now(), t, media.stale ? 1 : 0]); });
    const t0 = performance.now();
    m.play();
    const playCallMs = performance.now() - t0;
    await new Promise<void>((done) => {
      const check = () => { if (!m.playing || m.time >= b || performance.now() - t0 > timeout) done(); else setTimeout(check, 4); };
      check();
    });
    const clock = m.time - a;
    m.pause();
    off();
    media.api = api;
    if (P) P.rafRec = false;
    return {
      ticks, playCallMs, clockAdvanced: clock, seq, scale: m.previewScale,
      raf: P ? (P.raf as number[]) : [],
      uploadMB: before ? (P.uploadBytes - before.up) / 2 ** 20 : 0, uploads: before ? P.uploads - before.n : 0,
      longTaskMs: before ? P.longTaskMs - before.lt : 0,
      decoders: media.videos.decoders as number, videoCacheMB: media.videos.bytes / 2 ** 20, seqCacheMB: media.seqCache.bytes / 2 ** 20,
    };
  }, { a, b, timeout: (b - a) * 1000 * limits.playTimeoutFactor + 20000 }));
  const p = playback(r.ticks as Tick[], a, b, fps);
  const round = (x: number) => Math.round(x * 10) / 10;
  return {
    ...p,
    playCallMs: round(r.playCallMs),
    cpu: dist(r.raf),
    textureUploadMBps: round(r.uploadMB / (b - a)),
    longTaskMs: round(r.longTaskMs),
    seqReads: r.seq.calls, seqReadMB: round(r.seq.bytes / 2 ** 20), seqReadAvgMs: round(r.seq.ms / (r.seq.calls || 1)),
    seqReadsPerShownFrame: round(r.seq.calls / (p.presented || 1)),
    seqMaxInFlight: r.seq.maxInFlight, peakAppMB: peak.totalMB, peakRendererMB: peak.rendererMB, peakMainMB: peak.mainMB,
    decoders: r.decoders, videoCacheMB: round(r.videoCacheMB), seqCacheMB: round(r.seqCacheMB),
    previewScale: r.scale,
  };
}

async function setRange(s: Session, range: { a: number; b: number } | null) {
  const ok = await s.page.evaluate((range) => {
    const m = (window as any).__innerlight;
    // убирать нечего — пустую команду Store отклоняет
    if (!range && !m.doc.comp.range) return true;
    return m.dispatch([{ type: 'set_range', range: range ? { in: { s: range.a }, out: { s: range.b } } : null }], 'замер: отрезок');
  }, range);
  if (!ok) throw new Error('set_range отклонён');
}

/** Пререндер отрезка (или всего клипа): время, кадры и байты в памяти, уткнулся ли в бюджет. */
export async function prerender(s: Session, range: { a: number; b: number } | null, limits: Limits) {
  await setRange(s, range);
  return peakMemory(s, 1500, () => s.page.evaluate(async (timeout) => {
    const m = (window as any).__innerlight;
    m.pause();
    m.select(null);
    m.toasts = [];
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
    const t0 = performance.now();
    m.startPrerender();
    if (!m.prerender) return { ms: 0, wanted: 0, cached: 0, cacheMB: 0, stoppedByBudget: false, timedOut: false };
    const wanted = m.prerender.to - m.prerender.from + 1;
    let timedOut = false;
    while (m.prerender) {
      if (performance.now() - t0 > timeout) { timedOut = true; m.stopPrerender(); break; }
      await new Promise((r) => setTimeout(r, 20));
    }
    // последние createImageBitmap доезжают после конца пререндера — ждать, пока счётчик не остановится
    let size = -1;
    while (m.cache.size !== size && performance.now() - t0 < timeout) { size = m.cache.size; await new Promise((r) => setTimeout(r, 200)); }
    // пререндер кончен, когда видеокарта дорисовала, а не когда окно отдало ей команды
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(document.querySelector('[data-testid=viewport]') as HTMLCanvasElement, 0, 0, 1, 1);
    g.getImageData(0, 0, 1, 1);
    const ms = performance.now() - t0 - 200;
    return { ms, wanted, cached: m.cache.size as number, cacheMB: m.cache.bytes / 2 ** 20, stoppedByBudget: m.toasts.some((x: any) => String(x.text).includes('Пререндер остановлен')), timedOut };
  }, limits.prerenderTimeout)).then(({ result, peak }) => ({
    ...result, ms: Math.round(result.ms), cacheMB: Math.round(result.cacheMB),
    msPerFrame: Math.round((result.ms / (result.cached || 1)) * 10) / 10, peakTreeMB: peak.treeMB, peakRendererMB: peak.rendererMB,
  }));
}

export async function clearRange(s: Session) { await setRange(s, null); }

/** Экспорт отрезка в MP4 тем же путём, что кнопка «Экспорт…»; проверка, что в файле все кадры и есть звук. */
export async function exportRange(s: Session, dir: string, out: string, range: { a: number; b: number }, fps: number, mb: number) {
  await setRange(s, range);
  await drain(s);
  s.exportProbe = null;
  const { result, peak } = await peakMemory(s, 500, () => s.page.evaluate(async ({ dir, out, mb }) => {
    const w = window as any;
    await w.__innerlight.flush();
    const marks: number[] = [];
    const off = w.innerlight.onExportProgress(() => marks.push(performance.now()));
    const t0 = performance.now();
    const res = await w.innerlight.startExport({ dir, out, format: 'mp4', scale: 1, mb, shutter: 180, range: true });
    off();
    const total = performance.now() - t0;
    return { res, total, startup: marks.length ? marks[0]! - t0 : total, gaps: marks.slice(1).map((x, i) => x - marks[i]!) };
  }, { dir, out, mb }));
  if (!result.res.ok) throw new Error(`экспорт: ${result.res.error ?? 'отменён'}`);
  const expected = Math.round((range.b - range.a) * fps);
  const probe = spawnSync(resolveFfmpeg(), ['-hide_banner', '-i', out, '-map', '0:v', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 16 << 20 });
  const frames = Number([...probe.stderr.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
  const sizeMB = (await fs.stat(out)).size / 2 ** 20;
  await fs.rm(out, { force: true });
  const exp = s.exportProbe as Session['exportProbe'];
  return {
    ms: Math.round(result.total), startupMs: Math.round(result.startup), frames, expected,
    framesOk: frames === expected, hasAudio: /Audio:/.test(probe.stderr),
    fps: Math.round((frames / (result.total / 1000)) * 100) / 100,
    perFrame: dist(result.gaps),
    readPixelsMsPerRead: exp && exp.reads ? Math.round((exp.readMs / exp.reads) * 10) / 10 : null,
    exportTexturePeakMB: exp ? Math.round(exp.textures / 2 ** 20) : null,
    sizeMB: Math.round(sizeMB * 10) / 10,
    peakTreeMB: peak.treeMB, peakFfmpegMB: peak.ffmpegMB,
  };
}

/** Память и кеши сейчас. */
export async function snapshot(s: Session) {
  const page = await s.page.evaluate(() => {
    const m = (window as any).__innerlight, P = (window as any).__perf, heap = (performance as any).memory;
    const mb = (x: number) => Math.round(x / 2 ** 20);
    return {
      jsHeapMB: heap ? mb(heap.usedJSHeapSize) : null,
      textureMB: P ? mb(P.textures) : null, texturePeakMB: P ? mb(P.texturePeak) : null, textureCount: P ? (P.textureCount as number) : null,
      renderbufferMB: P ? mb(P.buffersRb) : null, renderbufferPeakMB: P ? mb(P.rbPeak) : null,
      prerenderMB: mb(m.cache.bytes), videoCacheMB: m.media ? mb(m.media.videos.bytes) : 0, seqCacheMB: m.media ? mb(m.media.seqCache.bytes) : 0,
      decoders: (m.media?.videos.decoders ?? 0) as number, contextLost: P ? (P.contextLost as number) : 0, lostLog: P ? (P.lostLog as string[]).slice(-5) : [],
    };
  });
  return { ...(await memory(s)), ...page };
}

/** Долгий прогон: клип по кругу, раз в 15 с — прыжок; память, текстуры, кеши и FPS по ходу. */
export async function soak(s: Session, duration: number, minutes: number, fps: number) {
  const samples: (Awaited<ReturnType<typeof snapshot>> & { min: number; loopFps: number; frames: number })[] = [];
  const t0 = Date.now();
  await s.page.evaluate((fps) => {
    const w = window as any, m = w.__innerlight;
    m.setPreviewQuality('auto');
    w.__soak = { loops: 0, ticks: 0, frames: new Set<number>(), seeks: 0, since: performance.now() };
    w.__soak.off = m.onTick((t: number) => { if (m.playing) { w.__soak.ticks++; w.__soak.frames.add(Math.floor(t * fps)); } });
    m.seek(0, { free: true });
    m.play();
    w.__soak.keep = setInterval(() => { if (!m.playing) { w.__soak.loops++; m.seek(0, { free: true }); m.play(); } }, 100);
  }, fps);
  const seeks = seededTimes(99, 10000, 0, duration);
  const every = Math.min(5, Math.max(1, minutes * 6));
  let k = 0, lastSeek = Date.now();
  while ((Date.now() - t0) / 60000 < minutes) {
    await new Promise((r) => setTimeout(r, every * 1000));
    if (Date.now() - lastSeek > 15000) { await s.page.evaluate((t) => (window as any).__innerlight.seek(t, { free: true }), seeks[k++]!); lastSeek = Date.now(); }
    const counters = await s.page.evaluate(() => {
      const st = (window as any).__soak, dt = (performance.now() - st.since) / 1000;
      const r = { loopFps: Math.round((st.ticks / dt) * 10) / 10, frames: Math.round((st.frames.size / dt) * 10) / 10 };
      st.ticks = 0; st.frames = new Set(); st.since = performance.now();
      return r;
    });
    samples.push({ min: Math.round(((Date.now() - t0) / 60000) * 100) / 100, ...(await snapshot(s)), ...counters });
  }
  const loops = await s.page.evaluate(() => {
    const w = window as any, m = w.__innerlight;
    clearInterval(w.__soak.keep);
    w.__soak.off();
    m.pause();
    m.setPreviewQuality('full');
    return w.__soak.loops as number;
  });
  // первая пятая часть — разогрев кешей, в рост не идёт
  const tail = samples.slice(Math.floor(samples.length / 5));
  const grow = (k: 'treeMB' | 'rendererMB' | 'gpuMB' | 'textureMB' | 'jsHeapMB') => Math.round(slope(tail.map((x) => [x.min, x[k] ?? 0])) * 10) / 10;
  const third = Math.max(1, Math.floor(samples.length / 3));
  const avg = (xs: typeof samples) => Math.round((xs.reduce((a, x) => a + x.frames, 0) / (xs.length || 1)) * 10) / 10;
  return {
    minutes, loops, seeks: k, samples,
    growthMBPerMin: { tree: grow('treeMB'), renderer: grow('rendererMB'), gpu: grow('gpuMB'), textures: grow('textureMB'), jsHeap: grow('jsHeapMB') },
    fpsFirstThird: avg(samples.slice(0, third)), fpsLastThird: avg(samples.slice(-third)),
    peakTreeMB: Math.max(0, ...samples.map((x) => x.treeMB)),
    contextLost: samples.at(-1)?.contextLost ?? 0, lostLog: samples.at(-1)?.lostLog ?? [],
  };
}

/** Отпечаток открытого проекта: документ и три кадра превью (уменьшенных). */
export async function identity(s: Session, times: number[], limits: Limits) {
  // нет кадра превью — сказать, что на экране вместо него
  const gone = await s.page.evaluate(() => (document.querySelector('[data-testid=viewport]') ? null
    : JSON.stringify({ viewports: document.querySelectorAll('.viewport').length, tabs: [...document.querySelectorAll('.dv-tab')].map((x) => x.textContent), project: !!(window as any).__innerlight.doc })));
  if (gone) throw new Error(`вьюпорта нет в окне: ${gone}`);
  const r = await s.page.evaluate(async ({ times, timeout }) => {
    const m = (window as any).__innerlight;
    m.pause();
    m.setPreviewQuality('full');
    m.cache.clear(); // готовые кадры пререндера показываются на другом холсте — нужен настоящий рендер
    const frames: number[][] = [];
    for (const t of times) {
      m.seek(t, { free: true });
      const t0 = performance.now();
      do { await new Promise((r) => setTimeout(r, 10)); m.renderNow(); } while (m.media.stale && performance.now() - t0 < timeout);
      const c = document.createElement('canvas');
      c.width = 96; c.height = 54;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(document.querySelector('[data-testid=viewport]') as HTMLCanvasElement, 0, 0, 96, 54);
      frames.push(Array.from(g.getImageData(0, 0, 96, 54).data));
    }
    return { doc: JSON.stringify(m.doc), frames };
  }, { times, timeout: limits.frameTimeout });
  // порядок ключей после патчей и после чтения с диска разный — сравнивать канонически
  const canon = (x: unknown): unknown => (Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1)).map(([k, y]) => [k, canon(y)])) : x);
  // meta (кто что менял) растёт и от замеров: отрезок I/O ставится и убирается командой — сравнивается содержимое
  const { meta: _meta, ...content } = JSON.parse(r.doc) as Record<string, unknown>;
  const plain = JSON.stringify(canon(content));
  return { doc: createHash('sha256').update(plain).digest('hex').slice(0, 16), plain, frames: r.frames };
}
/** Наибольшая средняя разница кадров (0…255) — 0 значит «те же пиксели». */
export function frameDiffs(a: number[][], b: number[][]): number[] {
  return a.map((f, i) => Math.round((f.reduce((sum, v, k) => sum + Math.abs(v - (b[i]?.[k] ?? 0)), 0) / f.length) * 100) / 100);
}
export const frameDiff = (a: number[][], b: number[][]) => Math.max(0, ...frameDiffs(a, b));

/** Открыть другой проект в том же окне (как «Открыть проект…») и дождаться его. */
export async function reopenInSession(s: Session, dir: string, timeout: number) {
  const t0 = Date.now();
  await s.page.evaluate(async (dir) => {
    const w = window as any;
    await w.__innerlight.open(await w.innerlight.openProject(dir));
  }, dir);
  const r = await ready(s, timeout);
  return { ms: Date.now() - t0, errors: r.errors };
}

export async function copyProject(from: string, to: string) {
  await fs.rm(to, { recursive: true, force: true });
  await fs.cp(from, to, { recursive: true, filter: (src) => !['cache'].includes(path.basename(src)) });
}

export const segmentTimes = (seg: Segment, n: number, seed: number) => seededTimes(seed, n, seg.a, seg.b);
export const stepTimes = (seg: Segment, n: number, fps: number) => Array.from({ length: n }, (_, i) => seg.a + Math.floor((seg.b - seg.a) * fps * 0.3) / fps + (i + 0.5) / fps);

/**
 * Что будет, если WebGL-контекст пропадёт (сброс драйвера, падение GPU-процесса, нехватка видеопамяти).
 * Контекст гасится принудительно (WEBGL_lose_context), поэтому проверка одинакова на любой видеокарте.
 */
export async function contextLoss(s: Session, seg: Segment, fps: number, out: string) {
  const range = { a: seg.a, b: seg.a + Math.min(1, seg.b - seg.a) };
  await setRange(s, range);
  const prerendered = await s.page.evaluate(async ({ from, to }) => {
    const m = (window as any).__innerlight, P = (window as any).__perf;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const view = document.querySelector('[data-testid=viewport]') as HTMLCanvasElement;
    const mean = (src: CanvasImageSource) => {
      const c = document.createElement('canvas');
      c.width = 32; c.height = 18;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(src, 0, 0, 32, 18);
      const d = g.getImageData(0, 0, 32, 18).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i]! + d[i + 1]! + d[i + 2]!;
      return Math.round(sum / (32 * 18 * 3));
    };
    const show = async () => {
      m.seek((from + 0.5) / m.doc.comp.fps, { free: true });
      const t0 = performance.now();
      do { await sleep(20); m.renderNow(); } while (m.media.stale && performance.now() - t0 < 60000);
      return mean(view);
    };
    m.pause();
    m.cache.clear();
    const before = await show();
    // тот же контекст, что у приложения: getContext на холсте с контекстом отдаёт его же
    const ext = view.getContext('webgl2')?.getExtension('WEBGL_lose_context');
    if (!ext) throw new Error('не нашёл WebGL-контекст вьюпорта');
    // по самим записям, а не по номеру в списке: старые сообщения за это время успевают исчезнуть
    const toastsBefore = new Set(m.toasts);
    ext.loseContext();
    await sleep(300);
    m.startPrerender();
    const t0 = performance.now();
    while (m.prerender && performance.now() - t0 < 10000) await sleep(50);
    await sleep(500);
    ext.restoreContext();
    await sleep(1500);
    let cached = 0, black = 0;
    for (let i = from; i < to; i++) {
      const bmp = m.cache.get(i);
      if (!bmp) continue;
      cached++;
      if (mean(bmp) < 2) black++;
    }
    const messages = m.toasts.filter((x: any) => !toastsBefore.has(x)).map((x: any) => String(x.text));
    m.cache.clear();
    return { wanted: to - from, cached, black, before, afterClearingCache: await show(), messages };
  }, { from: Math.round(range.a * fps), to: Math.round(range.b * fps) });

  await s.page.evaluate(() => (window as any).__innerlight.flush());
  const opened = s.app.waitForEvent('window');
  const running = s.page.evaluate(async ({ dir, out }) => {
    const w = window as any;
    w.__frame = 0;
    const off = w.innerlight.onExportProgress((p: { frame: number }) => { w.__frame = p.frame; });
    const res = await w.innerlight.startExport({ dir, out, format: 'mp4', scale: 1, mb: 1, shutter: 180, range: true });
    off();
    return res as { ok: boolean; error?: string };
  }, { dir: s.projectDir, out });
  const page = await opened;
  const total = Math.round((range.b - range.a) * fps);
  await s.page.waitForFunction((n) => (window as any).__frame >= n, Math.floor(total / 4), { timeout: 10 * 60000, polling: 20 });
  const lost = await page.evaluate(() => {
    const all = ((window as any).__perf?.contexts ?? []) as WebGL2RenderingContext[];
    const gl = all.at(-1);
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!gl;
  }).catch(() => false);
  const lostAtFrame = await s.page.evaluate(() => (window as any).__frame as number);
  const res = await running;
  let frames = 0, frozen = 0;
  if (res.ok) {
    const W = 320, H = 180, N = W * H;
    const raw = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', out, '-vf', `scale=${W}:${H}`, '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { maxBuffer: 512 << 20 }).stdout;
    frames = Math.floor(raw.length / N);
    for (let i = 1; i < frames; i++) {
      let sum = 0;
      for (let k = 0; k < N; k++) sum += Math.abs(raw[i * N + k]! - raw[(i - 1) * N + k]!);
      // синтетическое видео меняется каждый кадр: почти нулевая разница — кадр повторён
      if (sum / N < 0.2) frozen++;
    }
  }
  await fs.rm(out, { force: true });
  await clearRange(s);
  return { prerender: prerendered, export: { contextFound: lost, lostAtFrame, total, reportedOk: res.ok, error: res.error ?? null, frames, frozen } };
}

/**
 * Сколько кадров записи читается с диска на один показанный: идём по кадрам клипа подряд с пустым кешем.
 * Это число не зависит от скорости машины и видеокарты.
 */
export async function sequenceReads(s: Session, seg: Segment, n: number, limits: Limits) {
  return s.page.evaluate(async ({ from, n, timeout }) => {
    const m = (window as any).__innerlight, media = m.media, api = media.api;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    m.pause();
    m.cache.clear();
    const names: string[] = [];
    let bytes = 0;
    const step = async (i: number) => {
      m.seek((from + i + 0.5) / m.doc.comp.fps, { free: true });
      const t0 = performance.now();
      do { m.renderNow(); await sleep(10); } while (media.stale && performance.now() - t0 < timeout);
    };
    await step(-1);
    await sleep(500);
    const budget = media.seqCache.budget;
    media.setSeqBudget(0);
    media.setSeqBudget(budget);
    // первый кадр после очистки читает и весь запас вперёд — считать установившийся режим со второго
    await step(0);
    await sleep(1500);
    if (api.mediaSeqFrame) {
      media.api = { ...api, mediaSeqFrame: async (...x: unknown[]) => {
        const fr = await api.mediaSeqFrame(...x);
        names.push(`${x[1]}/${x[2]}`); bytes += (fr.data ?? fr.bytes).byteLength;
        return fr;
      } };
    }
    for (let i = 1; i <= n; i++) await step(i);
    await sleep(1500);
    media.api = api;
    return { shown: n, reads: names.length, perShownFrame: Math.round((names.length / n) * 10) / 10, readMB: Math.round(bytes / 2 ** 20), files: new Set(names).size };
  }, { from: Math.round(seg.a * 60) + 6, n, timeout: limits.frameTimeout });
}

/**
 * Тот же момент в превью и в экспорте (PNG): главное правило проекта — кадр зависит только от документа и t.
 * preview — уменьшенные кадры из identity() в те же моменты.
 */
export async function previewVsExport(s: Session, dir: string, times: number[], preview: number[][], fps: number, work: string) {
  const out: { t: number; diff: number }[] = [];
  for (const [i, t] of times.entries()) {
    const a = Math.round(t * fps) / fps, folder = path.join(work, `frame-${i}`);
    await fs.rm(folder, { recursive: true, force: true });
    await setRange(s, { a, b: a + 1 / fps });
    await drain(s);
    const res = await s.page.evaluate(async ({ dir, folder }) => {
      const w = window as any;
      await w.__innerlight.flush();
      return w.innerlight.startExport({ dir, out: folder, format: 'png', scale: 1, mb: 1, shutter: 180, range: true }) as Promise<{ ok: boolean; error?: string }>;
    }, { dir, folder });
    if (!res.ok) throw new Error(`экспорт кадра: ${res.error}`);
    const png = (await fs.readdir(folder, { recursive: true })).map(String).find((f) => f.endsWith('.png'));
    if (!png) throw new Error('экспорт PNG не дал файла');
    const raw = spawnSync(resolveFfmpeg(), ['-v', 'error', '-i', path.join(folder, png), '-vf', 'scale=96:54', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { maxBuffer: 16 << 20 }).stdout;
    out.push({ t: a, diff: frameDiffs([preview[i]!], [[...raw]])[0]! });
    await fs.rm(folder, { recursive: true, force: true });
  }
  await clearRange(s);
  return out;
}
