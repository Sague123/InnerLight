/**
 * CLI прототипа «Импорт HLAE Take». Запуск: npm run cli -- <команда> <папка> [опции]
 *
 *   scan    <папка>  — найти take и проходы, собрать план импорта (таблица, дерево слоёв, камера, предупреждения)
 *   sample  <папка>  — что покажет прекомп: --frame k (показанный кадр ведущего прохода) | --time τ
 *   anchor  <папка>  — точка привязки: --depth --frame k --px x --py y [--verify k1,k2] [--pick … — опорная триангуляция]
 *                      [--depth-confirm] | --pick k:x:y (2+ раз). k — показанный кадр ведущего прохода
 *   proxy   <папка>  — прокси с сохранением всех кадров: --out <папка кэша> [--run]
 *   synth   <папка>  — синтетические записи для проверки
 *
 * Общие опции: --take <id> --project-fps 60 --fps N --aspect 16:9 --assign проход=роль --single-take
 *   --stream-fps проход=N --stream-offset проход=секунды|Nf --phase start|center|end --depth-confirm
 *   --depth-mode radial|planar --depth-scale N --depth-clamp min:max --fov-mode horizontal|engine4x3
 *   --meters-per-unit 0.0254 --origin x,y,z --json [файл] --html файл --verbose --no-count
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { depthAnchor, pickAnchor } from './node/anchors.ts';
import { cameraSummary, type CameraSummary } from './core/summary.ts';
import { PASS_ROLES, type ImportPlan, type PassRole } from './core/types.ts';
import { makeProxy, proxyJobs } from './node/proxy.ts';
import { findTake, openTake } from './node/runtime.ts';
import { scanRecording, type ScanOptions } from './node/scan.ts';
import { toSceneCamera } from './core/coords.ts';
import { SAMPLE_PHASES, type SamplePhase } from './core/clock.ts';
import { planHtml } from './report/html.ts';
import { makeAcceptanceSet } from './synth/make.ts';
import { issuesText, planText } from './report/text.ts';

interface Args { cmd: string; dir: string; flags: Map<string, string[]> }

export function parseArgs(argv: string[]): Args {
  const [cmd = 'help', ...rest] = argv;
  const flags = new Map<string, string[]>();
  let dir = '';
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      const next = rest[i + 1];
      const v = inline ?? (next !== undefined && !next.startsWith('--') ? (i++, next) : 'true');
      flags.set(k, [...(flags.get(k) ?? []), v]);
    } else if (!dir) dir = a;
  }
  return { cmd, dir, flags };
}

const one = (a: Args, k: string) => a.flags.get(k)?.at(-1);
const numFlag = (a: Args, k: string) => { const v = one(a, k); if (v === undefined) return undefined; const n = Number(v); if (!Number.isFinite(n)) throw new Error(`--${k}: «${v}» не число`); return n; };

export function scanOptions(a: Args): ScanOptions {
  const o: ScanOptions = {};
  const pf = numFlag(a, 'project-fps'); if (pf) o.projectFps = pf;
  const f = numFlag(a, 'fps'); if (f) o.fps = f;
  const asp = one(a, 'aspect');
  if (asp) { const m = /^(\d+(?:\.\d+)?)[:/x](\d+(?:\.\d+)?)$/.exec(asp); o.aspect = m ? Number(m[1]) / Number(m[2]) : Number(asp); if (!(o.aspect! > 0)) throw new Error('--aspect: например 16:9 или 1.7778'); }
  for (const s of a.flags.get('assign') ?? []) {
    const i = s.lastIndexOf('=');
    const role = s.slice(i + 1) as PassRole;
    if (i < 1 || !PASS_ROLES.includes(role)) throw new Error(`--assign «${s}»: нужно проход=роль, роли: ${PASS_ROLES.join(', ')}`);
    (o.assign ??= {})[s.slice(0, i)] = role;
  }
  const kv = (flag: string) => (a.flags.get(flag) ?? []).map((v) => {
    const i = v.lastIndexOf('=');
    if (i < 1) throw new Error(`--${flag} «${v}»: нужно проход=значение`);
    return [v.slice(0, i), v.slice(i + 1)] as const;
  });
  for (const [k, v] of kv('stream-fps')) {
    const n = Number(v);
    if (!(n > 0)) throw new Error(`--stream-fps ${k}=«${v}»: нужен FPS > 0`);
    ((o.streams ??= {})[k] ??= {}).fps = n;
  }
  for (const [k, v] of kv('stream-offset')) {
    const m = /^(-?\d+(?:\.\d+)?)(f?)$/.exec(v);
    if (!m) throw new Error(`--stream-offset ${k}=«${v}»: секунды (0.1) или кадры потока (3f)`);
    const st = ((o.streams ??= {})[k] ??= {});
    if (m[2]) st.offsetFrames = Number(m[1]); else st.offset = Number(m[1]);
  }
  const ph = one(a, 'phase');
  if (ph) { if (!(SAMPLE_PHASES as readonly string[]).includes(ph)) throw new Error('--phase: start, center или end'); o.phase = ph as SamplePhase; }
  if (a.flags.has('depth-confirm')) o.depthConfirm = true;
  const dm = one(a, 'depth-mode'); if (dm) { if (dm !== 'radial' && dm !== 'planar') throw new Error('--depth-mode: radial (HLAE linear) или planar (pyramidalLinear)'); o.depthMode = dm; }
  const ds = numFlag(a, 'depth-scale'); if (ds) o.depthScale = ds;
  const dc = one(a, 'depth-clamp'); if (dc) { const [mn, mx] = dc.split(':').map((x) => (x === '' ? null : Number(x))); o.depthClamp = { min: mn ?? null, max: mx ?? null }; }
  const fm = one(a, 'fov-mode'); if (fm) { if (fm !== 'horizontal' && fm !== 'engine4x3') throw new Error('--fov-mode: horizontal или engine4x3'); o.fovMode = fm; }
  const mpu = numFlag(a, 'meters-per-unit'); const org = one(a, 'origin');
  if (mpu || org) o.world = { ...(mpu ? { metersPerUnit: mpu } : {}), ...(org ? { origin: org.split(',').map(Number) as [number, number, number] } : {}) };
  if (a.flags.has('single-take')) o.singleTake = true;
  if (a.flags.has('no-count')) o.countFrames = false;
  return o;
}

async function writeAtomic(file: string, text: string) {
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, text);
  await rename(tmp, file);
}

async function summaries(plan: ImportPlan): Promise<Record<string, CameraSummary | null>> {
  const out: Record<string, CameraSummary | null> = {};
  for (const t of plan.takes) out[t.id] = t.camera ? cameraSummary((await openTake(t)).camera!, t.camera.world) : null;
  return out;
}

const HELP = `Импорт HLAE Take (прототип)
  npm run cli -- scan <папка записи> [--json plan.json] [--html preview.html] [--assign проход=роль] [--project-fps 60]
  npm run cli -- sample <папка> --frame 12 | --time 0.5 [--take take0000]     (кадр — показанный кадр ведущего прохода)
  npm run cli -- anchor <папка> --depth --frame 10 --px 960 --py 540 [--verify 0,40] [--pick k:x:y …] [--depth-confirm]
  npm run cli -- anchor <папка> --pick 0:812.5:400 --pick 60:900:410 [--pick …]
  Время потоков: --stream-fps проход=N  --stream-offset проход=0.1|3f  --phase start|center|end
  Глубина: --depth-mode radial|planar  --depth-scale N  --depth-clamp min:max  --depth-confirm
  npm run cli -- proxy <папка> --out <папка кэша> [--run]
  npm run cli -- synth <папка>   — сделать синтетические записи для проверки (300/500 fps, пропуски, битые файлы)
Роли: ${PASS_ROLES.join(', ')}`;

export async function main(argv: string[], log: (s: string) => void = (s) => process.stdout.write(s + '\n')): Promise<number> {
  const a = parseArgs(argv);
  if (a.cmd === 'help' || a.flags.has('help') || !a.dir) { log(HELP); return a.cmd === 'help' || a.flags.has('help') ? 0 : 2; }
  if (a.cmd === 'synth') {
    const p = await makeAcceptanceSet(path.resolve(a.dir));
    log(`Синтетические записи HLAE:\n${Object.entries(p).map(([k, v]) => `  ${k}: ${v}`).join('\n')}`);
    return 0;
  }
  const opts = scanOptions(a);
  // план можно взять готовым (--plan plan.json), иначе — сканировать
  const planFile = one(a, 'plan');
  const plan: ImportPlan = planFile ? JSON.parse(await readFile(planFile, 'utf8')) : await scanRecording(a.dir, opts);
  const verbose = a.flags.has('verbose');

  if (a.cmd === 'scan') {
    const cams = await summaries(plan);
    const json = one(a, 'json');
    if (json && json !== 'true') await writeAtomic(path.resolve(json), JSON.stringify(plan, null, 2));
    const html = one(a, 'html');
    if (html) await writeAtomic(path.resolve(html), planHtml(plan, cams));
    if (json === 'true') log(JSON.stringify(plan, null, 2));
    else log(planText(plan, cams, verbose));
    const errs = [...plan.issues, ...plan.takes.flatMap((t) => t.issues)].filter((i) => i.level === 'error');
    return plan.takes.length ? 0 : errs.length ? 1 : 0;
  }

  const t = findTake(plan, one(a, 'take'));
  const ot = await openTake(t);

  if (a.cmd === 'sample') {
    const frame = numFlag(a, 'frame');
    const s = frame !== undefined ? ot.sampleFrame(frame) : ot.sample(numFlag(a, 'time') ?? 0);
    const cam = s.camera ? toSceneCamera(s.camera.camera, t.camera!.aspect, t.camera!.world) : null;
    const sync = t.precomp.sync;
    log(JSON.stringify({
      tau: s.tau, display: sync.display, displayFrame: s.display?.index ?? null, interval: s.interval, phase: sync.phase, phaseSource: sync.phaseSource,
      camera: s.camera && { frame: s.camera.frame, row: s.camera.row, held: s.camera.held, gameTime: s.camera.time, source: s.camera.camera, scene: cam && { position: cam.position, quaternion: cam.quaternion, fov: cam.fov, layer: cam.layer } },
      passes: s.passes, files: s.files,
    }, null, 2));
    return 0;
  }

  if (a.cmd === 'anchor') {
    if (!t.camera || !ot.camera) throw new Error('Для точки привязки нужна камера (.cam)');
    // --frame / --pick k — показанный кадр ведущего прохода (то, что видно в превью)
    const picks = (a.flags.get('pick') ?? []).map((p) => {
      const [f, x, y] = p.split(':').map(Number);
      if (![f, x, y].every(Number.isFinite)) throw new Error(`--pick «${p}»: нужно кадр:x:y`);
      return { frame: f!, px: x!, py: y! };
    });
    let out: object, res;
    if (a.flags.has('depth')) {
      const px = numFlag(a, 'px'), py = numFlag(a, 'py');
      if (px === undefined || py === undefined) throw new Error('--px и --py — пиксель на кадре');
      // отметки той же точки на других кадрах — опорная триангуляция для проверки кодировки глубины
      const reference = picks.length >= 2 ? pickAnchor(ot, picks).anchor : null;
      const r = await depthAnchor(ot, {
        frame: numFlag(a, 'frame') ?? 0, px, py, confirmed: a.flags.has('depth-confirm'), reference,
        verify: (one(a, 'verify') ?? '').split(',').filter(Boolean).map(Number),
      });
      res = r.anchor;
      out = { ...r.anchor, resolved: r.resolved, reference: reference && { source: reference.source, uncertainty: reference.uncertainty, label: reference.label } };
    } else {
      const r = pickAnchor(ot, picks);
      res = r.anchor;
      out = { ...r.anchor, resolved: r.resolved };
    }
    log(JSON.stringify(out, null, 2));
    if (res.issues.length) log(issuesText(res.issues, true));
    return res.label === 'rejected' ? 1 : 0;
  }

  if (a.cmd === 'proxy') {
    const out = one(a, 'out');
    if (!out) throw new Error('--out <папка кэша> обязателен');
    const jobs = proxyJobs(t, path.resolve(out));
    if (!jobs.length) { log('Прокси не нужны: FPS и размер позволяют работать с оригиналом'); return 0; }
    for (const j of jobs) {
      log(`${j.source} → ${j.out}\n  ffmpeg ${j.args.join(' ')}${j.heldFrames.length ? `\n  держатся кадры на месте пропусков: ${j.heldFrames.length}` : ''}`);
      if (a.flags.has('run')) { const s = ot.source(j.source); const r = await makeProxy(j, s.frameCount!); log(`  готово: ${r.frames} кадров`); }
    }
    if (!a.flags.has('run')) log('(показаны команды; --run — выполнить)');
    return 0;
  }
  log(HELP);
  return 2;
}

const isMain = !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: Error) => { process.stderr.write(`Ошибка: ${e.message}\n`); process.exitCode = 1; });
}
