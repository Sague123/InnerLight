/** Порядок прогона: материалы → замеры процессора → холодное открытие → основная сессия → повторные открытия → отчёт. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { close, fitWindow, launch, losses, machine, memory, type Session, type Target } from './app.js';
import { coreBench } from './corebench.js';
import {
  clearRange, contextLoss, copyProject, exportRange, frameDiff, frameDiffs, frameLatencies, identity, play, prerender, ready, reopenInSession,
  previewVsExport, sequenceReads, segmentTimes, setupView, snapshot, soak, stepTimes, type Limits,
} from './phases.js';
import { markdown } from './report.js';
import { buildScenario, SCENARIO_VERSION, type ScenarioSpec } from './scenario.js';
import { slope } from './stats.js';
import { videoLayers } from './video-layers.js';

interface Profile extends ScenarioSpec { seeks: number; steps: number; soakMin: number; reopen: number; cycles: number; exportSeconds: number }

const BASE = { w: 1920, h: 1080, fps: 60, takeFps: 300, takeDistinct: 24, particleRate: 6000 };
export const PROFILES: Record<string, Profile> = {
  // проверка самого стенда: крошечный кадр, ничего не говорит о скорости
  smoke: { ...BASE, w: 640, h: 360, segment: 1, takeFps: 120, takeDistinct: 4, particleRate: 1000, seeks: 3, steps: 4, soakMin: 0.4, reopen: 1, cycles: 2, exportSeconds: 0.25 },
  quick: { ...BASE, segment: 2, seeks: 6, steps: 10, soakMin: 1, reopen: 2, cycles: 4, exportSeconds: 1 },
  full: { ...BASE, segment: 4, seeks: 20, steps: 30, soakMin: 10, reopen: 5, cycles: 20, exportSeconds: 4 },
  '4k': { ...BASE, w: 3840, h: 2160, segment: 3, takeDistinct: 8, particleRate: 12000, seeks: 8, steps: 12, soakMin: 5, reopen: 3, cycles: 6, exportSeconds: 1 },
};
const PHASES = ['core', 'open', 'play', 'seek', 'prerender', 'export', 'soak', 'cycles', 'reopen', 'gpuloss'] as const;
type Phase = (typeof PHASES)[number];

const HELP = `node experiments/performance/run.mjs [настройки]
  --profile smoke|quick|full|4k   (quick)
  --exe <файл>         мерить установленное приложение
  --app <папка>        или собранный checkout с dist/app (по умолчанию этот репозиторий)
  --label <имя>        имя прогона в results/
  --gl auto|native|swiftshader    (auto: swiftshader только на Linux без GPU)
  --phases ${PHASES.join(',')}
  --segments video,hlae,…         только эти отрезки
  --work <папка>       где материалы и копии проектов (по умолчанию — временная папка системы)
  --segment <с> --take-fps <n> --seeks <n> --steps <n> --soak-min <мин> --reopen <n> --cycles <n> --export-seconds <с> --mb <подкадры>
  --window <ш>x<в>      макет окна, dpr 1 (по умолчанию под размер композиции)
  --video-layers [--size ШxВ --rounds N]   только проверка «видеослой пропадает в превью „Полное“» (см. README)
`;

/** Первое место, где два документа расходятся. */
const firstDiff = (a: string, b: string) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return { at: i, before: a.slice(Math.max(0, i - 120), i + 120), after: b.slice(Math.max(0, i - 120), i + 120) }; };
const git = (dir: string) => { try { return execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
const dirty = (dir: string) => { try { return execFileSync('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=no'], { stdio: ['ignore', 'pipe', 'ignore'] }).length > 0; } catch { return null; } };
/** Отпечаток кода установленного приложения: версия у разных сборок бывает одна и та же. */
async function asarHash(exe: string): Promise<string | null> {
  for (const f of [path.join(path.dirname(exe), 'resources', 'app.asar'), path.join(path.dirname(exe), '..', 'Resources', 'app.asar')]) {
    const data = await fs.readFile(f).catch(() => null);
    if (data) return createHash('sha256').update(data).digest('hex').slice(0, 16);
  }
  return null;
}
const log = (s: string) => process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${s}\n`);

export async function main(argv: string[], repo: string): Promise<number> {
  if (argv.includes('--video-layers')) return videoLayers(argv.filter((x) => x !== '--video-layers'), repo);
  const { values: a } = parseArgs({ args: argv, options: {
    profile: { type: 'string', default: 'quick' }, exe: { type: 'string' }, app: { type: 'string' }, label: { type: 'string' }, gl: { type: 'string', default: 'auto' },
    phases: { type: 'string' }, segments: { type: 'string' }, work: { type: 'string' }, window: { type: 'string' }, mb: { type: 'string', default: '1' },
    segment: { type: 'string' }, 'take-fps': { type: 'string' }, seeks: { type: 'string' }, steps: { type: 'string' }, 'soak-min': { type: 'string' }, reopen: { type: 'string' }, cycles: { type: 'string' }, 'export-seconds': { type: 'string' },
    help: { type: 'boolean', default: false },
  } });
  if (a.help) { process.stdout.write(HELP); return 0; }
  const base = PROFILES[a.profile!];
  if (!base) { process.stderr.write(`нет профиля ${a.profile}\n${HELP}`); return 2; }
  const num = (v: string | undefined, d: number) => (v === undefined ? d : Number(v));
  const p: Profile = {
    ...base, segment: num(a.segment, base.segment), takeFps: num(a['take-fps'], base.takeFps), seeks: num(a.seeks, base.seeks), steps: num(a.steps, base.steps), soakMin: num(a['soak-min'], base.soakMin),
    reopen: num(a.reopen, base.reopen), cycles: num(a.cycles, base.cycles), exportSeconds: num(a['export-seconds'], base.exportSeconds),
  };
  const phases = new Set((a.phases ? a.phases.split(',') : PHASES) as Phase[]);
  for (const x of phases) if (!PHASES.includes(x)) { process.stderr.write(`нет фазы ${x}\n`); return 2; }
  const gl: Target['gl'] = a.gl === 'auto' ? (process.platform === 'linux' && !(await fs.access('/dev/dri').then(() => true, () => false)) ? 'swiftshader' : 'native') : (a.gl as Target['gl']);
  // вьюпорт занимает не всё окно: с запасом, чтобы кадр превью «Полное» был в размере композиции
  const window = a.window ?? `${Math.max(1920, p.w + 80)}x${Math.max(1200, p.h + 240)}`;
  const [width, height] = window.split('x').map(Number) as [number, number];
  const appRoot = path.resolve(a.app ?? repo);
  const target: Target = { exe: a.exe ? path.resolve(a.exe) : null, root: a.exe ? repo : appRoot, gl, width, height };
  if (!target.exe) await fs.access(path.join(appRoot, 'dist', 'app', 'main.cjs')).catch(() => { throw new Error(`нет ${path.join(appRoot, 'dist', 'app')} — сначала npm run app:build (или --exe)`); });

  const software = gl === 'swiftshader';
  const limits: Limits = { frameTimeout: software ? 60000 : 15000, playTimeoutFactor: software ? 30 : 8, prerenderTimeout: (software ? 8 : 5) * 60000 };
  const work = path.resolve(a.work ?? path.join(os.tmpdir(), 'innerlight-perf'));
  const spec: ScenarioSpec = { w: p.w, h: p.h, fps: p.fps, segment: p.segment, takeFps: p.takeFps, takeDistinct: p.takeDistinct, particleRate: p.particleRate };
  log(`сценарий ${a.profile} в ${work}`);
  let t = Date.now();
  const sc = await buildScenario(path.join(work, `${a.profile}-${p.segment}s-${p.takeFps}`), spec, log);
  const generateMs = Date.now() - t;

  const label = a.label ?? `${a.profile}-${process.platform}-${process.arch}`;
  const outDir = path.join(repo, 'experiments', 'performance', 'results', label);
  await fs.mkdir(outDir, { recursive: true });
  const dirA = path.join(work, 'run', 'A'), dirB = path.join(work, 'run', 'B');
  const report: Record<string, any> = {
    format: 1, label, profile: a.profile, settings: p, phases: [...phases], gl, window, mb: Number(a.mb),
    scenario: { version: SCENARIO_VERSION, fingerprint: sc.fingerprint, duration: sc.duration, segments: sc.segments, generateMs },
    harness: { commit: git(repo), node: process.version },
    target: { exe: target.exe, root: target.exe ? null : appRoot, commit: target.exe ? null : git(appRoot), dirty: target.exe ? null : dirty(appRoot), asar: target.exe ? await asarHash(target.exe) : null },
    startedAt: new Date().toISOString(), failures: [] as string[], errors: [] as string[],
    segments: Object.fromEntries(sc.segments.map((s) => [s.id, {}])),
  };
  const wanted = a.segments ? sc.segments.filter((s) => a.segments!.split(',').includes(s.id)) : sc.segments;
  const save = async () => {
    await fs.writeFile(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    await fs.writeFile(path.join(outDir, 'summary.md'), markdown(report));
  };
  let session: Session | null = null;
  let windowSize = { width, height };
  /** Приложение в нужном состоянии: окно, раскладка, превью «Полное». */
  const open = async () => {
    const s = await launch(target, dirA, { probe: true });
    session = s;
    const r = await ready(s, 5 * 60000);
    await setupView(s);
    const fit = await fitWindow(s, { w: p.w, h: p.h }, windowSize);
    windowSize = { width: fit.width, height: fit.height };
    Object.assign(target, windowSize); // перезапуски сравнивают кадры — окно у них то же
    report.window = `${fit.width}x${fit.height}`;
    report.canvas = fit.canvas;
    return { s, r };
  };
  /** Приложение упало или закрылось (например, не хватило памяти) — записать и запустить заново, чтобы измерить остальное. */
  let dead = false;
  const revive = async (before: string) => {
    const s = session as Session | null;
    if (!s || !dead) return;
    dead = false;
    report.errors.push(...s.errors);
    await close(s);
    session = null;
    log(`перезапуск приложения после падения (дальше: ${before})`);
    await open().catch((e: Error) => { report.failures.push(`не удалось перезапустить приложение: ${e.message.split('\n')[0]}`); });
  };
  /** Упавший замер не отменяет остальные: записать и идти дальше. */
  const step = async (name: string, fn: () => Promise<void>, results: () => (Record<string, unknown> | undefined)[] = () => []) => {
    await revive(name);
    log(name);
    const at = Date.now();
    const before = session ? await losses(session) : 0;
    // приложение может не вернуть управление вовсе (очередь видеокарты, нехватка памяти) — у шага есть предел
    const stepMin = (software ? 10 : 20) + p.soakMin;
    let timer: NodeJS.Timeout | undefined, hung = false;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { hung = true; reject(new Error(`не уложилось в ${stepMin} мин — остановлено стендом`)); }, stepMin * 60000); });
    try { await Promise.race([fn(), deadline]); } catch (e) {
      const msg = `${name}: ${(e as Error).message.split('\n')[0]}`;
      report.failures.push(msg);
      log(`  ОШИБКА ${msg}`);
      const s = session as Session | null;
      if (s && hung) { dead = true; s.app.process().kill('SIGKILL'); }
      else if (s && !(await s.page.evaluate(() => !!(window as unknown as { __innerlight?: { doc?: unknown } }).__innerlight?.doc).catch(() => false))) {
        dead = true;
        report.failures.push(`приложение не отвечает после «${name}»: упало или закрылось`);
      }
    } finally { clearTimeout(timer); }
    // с потерянным контекстом рендер ничего не рисует и выходит «мгновенным» — такие числа нельзя принимать за замер
    if (session && (await losses(session)) > before) {
      for (const x of results()) if (x) x.invalid = true;
      const msg = `${name}: пропадал WebGL-контекст или падал процесс — числа этого замера недействительны`;
      report.failures.push(msg);
      log(`  ${msg}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
    log(`  ${((Date.now() - at) / 1000).toFixed(1)} с`);
    await save();
  };

  if (phases.has('core')) await step('процессор: evaluate, частицы, TGA, звук', async () => {
    // замеры процессора берут исходники стенда, а не измеряемой сборки — это надо видеть в отчёте
    report.core = { source: git(repo), ofTarget: !target.exe && appRoot === repo, ...(await coreBench(sc)) };
  });

  await copyProject(sc.project, dirA);
  await copyProject(sc.project, dirB);

  await step('холодное открытие (без cache/: прокси видео и звук строятся заново)', async () => {
    const s = await launch(target, dirA);
    try {
      const r = await ready(s, 10 * 60000);
      report.machine = await machine(s);
      report.open = { cold: { launchMs: s.launchMs, ...r, memory: await memory(s) } };
    } finally { await close(s); report.errors.push(...s.errors); }
  });

  await step('тёплое открытие и подготовка вида', async () => {
    const { s, r } = await open();
    report.machine ??= await machine(s);
    report.open = { ...report.open, warm: { launchMs: s.launchMs, ...r } };
    const canvas = report.canvas as { w: number; h: number };
    if (canvas.w !== p.w || canvas.h !== p.h) report.failures.push(`кадр превью ${canvas.w}×${canvas.h}, а не ${p.w}×${p.h}`);
    await ready(s, limits.frameTimeout);
    report.memoryIdle = await snapshot(s);
  });
  const s = () => session as Session;
  const identityTimes = sc.segments.filter((x) => ['video', 'fx', 'hlae'].includes(x.id)).map((x) => x.a + p.segment * 0.5);
  if (session) {
    let first: Awaited<ReturnType<typeof identity>> | null = null;
    if (phases.has('reopen') || phases.has('cycles') || phases.has('export')) await step('отпечаток проекта до замеров', async () => { first = await identity(s(), identityTimes, limits); });
    if (phases.has('export') && first) await step('превью против экспорта (по кадру)', async () => { report.previewVsExport = await previewVsExport(s(), dirA, identityTimes, first!.frames, p.fps, path.join(work, 'run')); });

    if (phases.has('play')) {
      for (const seg of wanted) await step(`воспроизведение: ${seg.id}`, async () => { report.segments[seg.id].play = await play(s(), seg.a, seg.b, p.fps, limits); }, () => [report.segments[seg.id].play]);
      await step('воспроизведение: весь клип, качество «Авто»', async () => { report.playWholeAuto = await play(s(), 0, sc.duration, p.fps, limits, 'auto'); }, () => [report.playWholeAuto]);
      await step('память после воспроизведения', async () => { report.memoryAfterPlay = await snapshot(s()); });
    }
    if (phases.has('seek')) {
      for (const [i, seg] of wanted.entries()) await step(`seek и покадрово: ${seg.id}`, async () => {
        report.segments[seg.id].seek = await frameLatencies(s(), segmentTimes(seg, p.seeks, 100 + i), limits);
        report.segments[seg.id].step = await frameLatencies(s(), stepTimes(seg, p.steps, p.fps), limits);
      }, () => [report.segments[seg.id].seek, report.segments[seg.id].step]);
      const hlae = wanted.find((x) => x.id === 'hlae');
      if (hlae) await step('чтения кадров записи при проходе подряд', async () => { report.sequenceReads = await sequenceReads(s(), hlae, Math.min(software ? 8 : 30, Math.floor(p.segment * 30)), limits); });
    }
    if (phases.has('prerender')) {
      for (const seg of wanted) await step(`пререндер: ${seg.id}`, async () => {
        report.segments[seg.id].prerender = await prerender(s(), seg, limits);
        report.segments[seg.id].playPrerendered = await play(s(), seg.a, seg.b, p.fps, limits);
      }, () => [report.segments[seg.id].prerender, report.segments[seg.id].playPrerendered]);
      await step('пререндер всего клипа (проверка бюджета памяти)', async () => { report.prerenderWhole = await prerender(s(), null, limits); }, () => [report.prerenderWhole]);
      await step('убрать отрезок', async () => { await clearRange(s()); });
    }
    if (phases.has('export')) {
      for (const seg of wanted) await step(`экспорт: ${seg.id}`, async () => {
        const range = { a: seg.a, b: seg.a + Math.min(p.segment, p.exportSeconds) };
        report.segments[seg.id].export = await exportRange(s(), dirA, path.join(work, 'run', `${seg.id}.mp4`), range, p.fps, Number(a.mb));
      }, () => [report.segments[seg.id].export]);
      await step('убрать отрезок', async () => { await clearRange(s()); });
    }
    if (phases.has('soak') && p.soakMin > 0) await step(`долгий прогон ${p.soakMin} мин`, async () => { report.soak = await soak(s(), sc.duration, p.soakMin, p.fps); }, () => [report.soak]);
    if (phases.has('cycles') && p.cycles > 0) await step(`открыть другой проект и обратно ×${p.cycles} (в одном окне)`, async () => {
      const runs: Record<string, unknown>[] = [];
      for (let i = 0; i < p.cycles; i++) {
        const r = await reopenInSession(s(), i % 2 ? dirA : dirB, 5 * 60000);
        if (r.errors.length) report.errors.push(...r.errors);
        const m = await snapshot(s());
        runs.push({ i, ms: r.ms, treeMB: m.treeMB, rendererMB: m.rendererMB, gpuMB: m.gpuMB, textureMB: m.textureMB, textureCount: m.textureCount, jsHeapMB: m.jsHeapMB });
      }
      const per = (k: string) => Math.round(slope(runs.slice(runs.length > 2 ? 1 : 0).map((x: any) => [x.i, x[k] ?? 0])) * 10) / 10;
      report.cycles = { runs, growthPerOpen: { treeMB: per('treeMB'), rendererMB: per('rendererMB'), textureMB: per('textureMB'), textureCount: per('textureCount'), jsHeapMB: per('jsHeapMB') } };
      await reopenInSession(s(), dirA, 5 * 60000);
    });
    if (first) await step('отпечаток проекта после замеров', async () => {
      report.identity = first;
      const after = await identity(s(), identityTimes, limits), was = first!;
      report.integrity = { sameDocument: after.doc === was.doc, frameDiff: frameDiff(was.frames, after.frames), perFrame: frameDiffs(was.frames, after.frames).map((d, i) => ({ t: identityTimes[i], diff: d })) };
      if (after.doc !== was.doc) report.integrity.documentDiff = firstDiff(was.plain, after.plain);
      if (frameDiff(was.frames, after.frames) > 2) await s().page.screenshot({ path: path.join(outDir, 'integrity-after.png') });
    });
    if (session) { await close(s()); report.errors.push(...s().errors); }
  }
  session = null;

  if (phases.has('reopen') && p.reopen > 0) await step(`перезапуск приложения ×${p.reopen}`, async () => {
    const runs: Record<string, unknown>[] = [];
    for (let i = 0; i < p.reopen; i++) {
      const s2 = await launch(target, dirA);
      try {
        const r = await ready(s2, 5 * 60000);
        await setupView(s2);
        const id = await identity(s2, identityTimes, limits);
        runs.push({ i, launchMs: s2.launchMs, ...r, treeMB: (await memory(s2)).treeMB, sameDocument: report.identity ? id.doc === report.identity.doc : null, frameDiff: report.identity ? frameDiff(report.identity.frames, id.frames) : null });
      } finally { await close(s2); report.errors.push(...s2.errors); }
    }
    report.reopen = runs;
  });
  if (phases.has('gpuloss')) await step('потеря WebGL-контекста: пререндер и экспорт', async () => {
    const s3 = await launch(target, dirA, { probe: true });
    try {
      await ready(s3, 5 * 60000);
      await setupView(s3);
      report.contextLoss = await contextLoss(s3, sc.segments.find((x) => x.id === 'video')!, p.fps, path.join(work, 'run', 'loss.mp4'));
    } finally { await close(s3); }
  });
  delete report.identity;
  report.errors = [...new Set(report.errors as string[])].slice(0, 100);
  report.finishedAt = new Date().toISOString();
  await save();
  await fs.rm(path.join(work, 'run'), { recursive: true, force: true }).catch(() => {});
  log(`отчёт: ${path.join(outDir, 'summary.md')}`);
  return report.failures.length ? 1 : 0;
}
