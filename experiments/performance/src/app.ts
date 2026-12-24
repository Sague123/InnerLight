/** Запуск измеряемого приложения, сведения о машине и видеокарте, память всех процессов. */
import { execFile, execFileSync } from 'node:child_process';
import { promises as fs, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { installProbe } from './page.js';
import { isSoftwareRenderer } from './stats.js';

const exec = promisify(execFile);

export interface Target {
  /** Установленное приложение (InnerLight.exe, InnerLight.app/Contents/MacOS/InnerLight) — если задано. */
  exe: string | null;
  /** Иначе — собранный checkout (dist/app) и его electron. */
  root: string;
  gl: 'native' | 'swiftshader';
  /** Размер окна в CSS-пикселях и dpr 1: кадр превью одинаковый на всех машинах. */
  width: number;
  height: number;
}

export interface Session { app: ElectronApplication; page: Page; errors: string[]; userData: string; projectDir: string; launchMs: number; exportProbe: { reads: number; readMs: number; textures: number } | null }

export async function launch(target: Target, projectDir: string, opts: { probe?: boolean; userData?: string } = {}): Promise<Session> {
  const userData = opts.userData ?? mkdtempSync(path.join(os.tmpdir(), 'il-perf-ud-'));
  const flags = [
    // свернули окно или перекрыли другим — кадры не должны замедляться из-за этого
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    // --disable-gpu-watchdog: сторожевой таймер убивает GPU-процесс, когда программная отрисовка думает над кадром слишком долго
    ...(target.gl === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog'] : []),
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
  ];
  const require_ = createRequire(path.join(target.root, 'package.json'));
  // Без INNERLIGHT_OPEN: с ним приложение заново открывает стартовый проект при каждом «Открыть проект…» (см. REPORT.md).
  const env: Record<string, string> = { ...(process.env as Record<string, string>), INNERLIGHT_USER_DATA: userData };
  delete env.INNERLIGHT_OPEN;
  const t0 = Date.now();
  const app = await electron.launch({
    executablePath: target.exe ?? (require_('electron') as unknown as string),
    args: [...(target.exe ? [] : [target.root]), ...flags],
    env,
    timeout: 180000,
  });
  try { return await prepare(app, target, projectDir, opts, userData, t0); }
  catch (e) { await app.close().catch(() => {}); throw e; } // иначе брошенное приложение не даёт стенду завершиться
}

async function prepare(app: ElectronApplication, target: Target, projectDir: string, opts: { probe?: boolean }, userData: string, t0: number): Promise<Session> {
  const session: Session = { app, page: null as never, errors: [], userData, projectDir, launchMs: 0, exportProbe: null };
  const watch = (p: Page) => {
    p.on('pageerror', (e) => session.errors.push(`pageerror: ${e.message}`));
    p.on('crash', () => session.errors.push('окно упало (renderer crash)'));
    p.on('console', (m) => {
      const s = m.text();
      if (s.startsWith('__perf:')) session.exportProbe = JSON.parse(s.slice(7)) as Session['exportProbe'];
      else if (m.type() === 'error') session.errors.push(`console: ${s.replace(/data:[^'" ]{80,}/g, 'data:…').slice(0, 400)}`);
    });
  };
  app.on('window', watch);
  // падение GPU-процесса и других процессов Chromium — видно только из основного процесса
  await app.evaluate(({ app }) => {
    const g = globalThis as unknown as { __gone: string[] };
    g.__gone = [];
    app.on('child-process-gone', (_e, d) => g.__gone.push(`${d.type}: ${d.reason} (код ${d.exitCode})`));
  });
  const page = await mainWindow(app);
  // только когда главное окно уже есть: окно переноса настроек закрывается само и обрывало бы установку скрипта
  if (opts.probe) await app.context().addInitScript(installProbe);
  watch(page);
  session.page = page;
  await openProject(page, projectDir);
  session.launchMs = Date.now() - t0;
  // окно всегда одного размера, независимо от монитора: CDP подменяет размер макета и dpr
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: target.width, height: target.height, deviceScaleFactor: 1, mobile: false });
  if (opts.probe) {
    // скрипт инициализации действует с новой загрузки — перезагрузить окно и открыть проект снова
    await page.reload();
    await openProject(page, projectDir);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: target.width, height: target.height, deviceScaleFactor: 1, mobile: false });
    const ok = await page.evaluate(() => !!(window as unknown as { __perf?: unknown }).__perf);
    if (!ok) await page.evaluate(installProbe);
  }
  return session;
}

/** Главное окно: первым на чистых настройках бывает короткое скрытое окно их переноса — оно сразу закрывается. */
async function mainWindow(app: ElectronApplication): Promise<Page> {
  for (const end = Date.now() + 120000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const page = app.windows().find((p) => !p.isClosed() && /\/index\.html$/.test(p.url()));
    if (page) return page;
  }
  const real = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => `${w.webContents.getURL() || 'пусто'}${w.webContents.isLoading() ? ' (грузится)' : ''}`)).catch((e: Error) => [e.message]);
  throw new Error(`главное окно не открылось; стенд видит: ${app.windows().map((p) => p.url()).join(', ') || 'ничего'}; в приложении: ${real.join(', ') || 'ничего'}`);
}

/** Открыть проект тем же путём, что «Открыть проект…», и дождаться редактора. */
async function openProject(page: Page, dir: string) {
  await page.waitForFunction(() => !!(window as unknown as { __innerlight?: unknown }).__innerlight, null, { timeout: 120000 });
  await page.evaluate(async (dir) => {
    const w = window as any;
    await w.__innerlight.open(await w.innerlight.openProject(dir));
  }, dir);
  await page.waitForSelector('.app', { timeout: 120000 });
}

export interface Machine {
  platform: string; arch: string; osRelease: string; cpu: string; cores: number; ramGB: number;
  gpu: string; renderer: string; features: Record<string, string>; software: boolean;
  electron: string; chrome: string; appVersion: string; displayHz: number | null; onBattery: boolean | null;
  translated: boolean;
}

function onBattery(): boolean | null {
  try {
    if (process.platform === 'darwin') return execFileSync('pmset', ['-g', 'batt']).toString().includes("'Battery Power'");
    if (process.platform === 'win32') {
      const s = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Battery).BatteryStatus']).toString().trim();
      return s === '' ? false : s === '1';
    }
  } catch { /* неизвестно */ }
  return null;
}
/** Rosetta / эмуляция: x64-сборка на ARM меряет не то. */
function translated(): boolean {
  try { return process.platform === 'darwin' && execFileSync('sysctl', ['-in', 'sysctl.proc_translated']).toString().trim() === '1'; } catch { return false; }
}

export async function machine(s: Session): Promise<Machine> {
  const renderer = await s.page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return 'WebGL2 недоступен';
    const d = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  });
  const main = await s.app.evaluate(async ({ app, screen }) => {
    const info = (await app.getGPUInfo('basic').catch(() => ({}))) as { gpuDevice?: { vendorId: number; deviceId: number; active: boolean }[] };
    return {
      features: app.getGPUFeatureStatus() as unknown as Record<string, string>,
      devices: (info.gpuDevice ?? []).map((d) => `${d.vendorId.toString(16)}:${d.deviceId.toString(16)}${d.active ? '*' : ''}`).join(', '),
      electron: process.versions.electron ?? '', chrome: process.versions.chrome ?? '', appVersion: app.getVersion(),
      displayHz: screen.getPrimaryDisplay().displayFrequency || null, arch: process.arch,
    };
  });
  return {
    platform: process.platform, arch: main.arch, osRelease: `${os.type()} ${os.release()}`, cpu: os.cpus()[0]?.model ?? '?', cores: os.cpus().length,
    ramGB: Math.round(os.totalmem() / 2 ** 30), gpu: main.devices, renderer, features: main.features,
    software: isSoftwareRenderer(renderer) || /software|disabled/.test(main.features.webgl2 ?? main.features.webgl ?? ''),
    electron: main.electron, chrome: main.chrome, appVersion: main.appVersion, displayHz: main.displayHz, onBattery: onBattery(), translated: translated(),
  };
}

export interface Memory {
  /** Сумма RSS всего дерева процессов приложения (включая FFmpeg), МБ. Общие страницы считаются в каждом процессе. */
  treeMB: number;
  rendererMB: number;
  gpuMB: number;
  mainMB: number;
  ffmpegMB: number;
  processes: number;
}

async function processTable(): Promise<{ pid: number; ppid: number; rssMB: number; name: string }[]> {
  if (process.platform === 'win32') {
    const { stdout } = await exec('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$($_.WorkingSetSize)|$($_.Name)" }'], { maxBuffer: 16 << 20 });
    return stdout.split(/\r?\n/).filter(Boolean).map((l) => { const [pid, ppid, ws, name] = l.split('|'); return { pid: +pid!, ppid: +ppid!, rssMB: +ws! / 2 ** 20, name: name ?? '' }; });
  }
  const { stdout } = await exec('ps', ['-A', '-o', 'pid=,ppid=,rss=,comm='], { maxBuffer: 16 << 20 });
  return stdout.split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => !!m).map((m) => ({ pid: +m![1]!, ppid: +m![2]!, rssMB: +m![3]! / 1024, name: m![4]! }));
}

export async function memory(s: Session): Promise<Memory> {
  const root = s.app.process().pid!;
  const [table, metrics] = await Promise.all([
    processTable(),
    s.app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type }))).catch(() => [] as { pid: number; type: string }[]),
  ]);
  const kids = new Map<number, number[]>();
  for (const p of table) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p.pid]);
  const tree = new Set<number>([root]);
  for (const pid of tree) for (const k of kids.get(pid) ?? []) tree.add(k);
  const type = new Map(metrics.map((m) => [m.pid, m.type]));
  const out: Memory = { treeMB: 0, rendererMB: 0, gpuMB: 0, mainMB: 0, ffmpegMB: 0, processes: 0 };
  for (const p of table) {
    if (!tree.has(p.pid)) continue;
    out.processes++;
    out.treeMB += p.rssMB;
    const t = type.get(p.pid);
    if (t === 'Tab') out.rendererMB += p.rssMB;
    else if (t === 'GPU') out.gpuMB += p.rssMB;
    else if (t === 'Browser') out.mainMB += p.rssMB;
    else if (/ffmpeg/i.test(p.name)) out.ffmpegMB += p.rssMB;
  }
  for (const k of ['treeMB', 'rendererMB', 'gpuMB', 'mainMB', 'ffmpegMB'] as const) out[k] = Math.round(out[k]);
  return out;
}

/** Пик памяти по счётчикам самого Electron — дёшево, годится во время воспроизведения (без FFmpeg). */
export async function peakAppMemory<T>(s: Session, job: () => Promise<T>): Promise<{ result: T; peak: { totalMB: number; rendererMB: number; mainMB: number } }> {
  const peak = { totalMB: 0, rendererMB: 0, mainMB: 0 };
  let done = false;
  const sample = async () => {
    while (!done) {
      try {
        const m = await s.app.evaluate(({ app }) => app.getAppMetrics().map((x) => ({ type: x.type as string, mb: x.memory.workingSetSize / 1024 })));
        const sum = (type?: string) => Math.round(m.reduce((a, x) => a + (!type || x.type === type ? x.mb : 0), 0));
        peak.totalMB = Math.max(peak.totalMB, sum()); peak.rendererMB = Math.max(peak.rendererMB, sum('Tab')); peak.mainMB = Math.max(peak.mainMB, sum('Browser'));
      } catch { return; }
      await new Promise((r) => setTimeout(r, 400));
    }
  };
  const loop = sample();
  try { return { result: await job(), peak }; } catch (e) {
    // упало (например, кончилась память) — пик до падения и есть главное доказательство
    throw new Error(`${(e as Error).message.split('\n')[0]} (пик памяти до этого: всё ${peak.totalMB} МБ, окно ${peak.rendererMB} МБ, main ${peak.mainMB} МБ)`);
  } finally { done = true; await loop; }
}

/** Подогнать окно, чтобы кадр превью «Полное» был ровно в размере композиции: панели занимают разную долю окна. */
export async function fitWindow(s: Session, comp: { w: number; h: number }, size: { width: number; height: number }) {
  const cdp = await s.page.context().newCDPSession(s.page);
  let canvas = { w: 0, h: 0 }, { width, height } = size;
  for (let i = 0; i < 6; i++) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    canvas = await s.page.evaluate(async () => {
      await new Promise((r) => setTimeout(r, 700));
      (window as any).__innerlight.renderNow();
      const c = document.querySelector('[data-testid=viewport]') as HTMLCanvasElement;
      return { w: c.width, h: c.height };
    });
    if (canvas.w >= comp.w && canvas.h >= comp.h) break;
    width += Math.max(0, comp.w - canvas.w) + 16;
    height += Math.max(0, comp.h - canvas.h) + 16;
  }
  return { canvas, width, height };
}

/** Следить за памятью, пока идёт что-то долгое; вернуть пики. */
export async function peakMemory<T>(s: Session, everyMs: number, job: () => Promise<T>): Promise<{ result: T; peak: Memory }> {
  const peak: Memory = { treeMB: 0, rendererMB: 0, gpuMB: 0, mainMB: 0, ffmpegMB: 0, processes: 0 };
  let done = false;
  const sample = async () => {
    while (!done) {
      try { const m = await memory(s); for (const k of Object.keys(peak) as (keyof Memory)[]) peak[k] = Math.max(peak[k], m[k]); } catch { /* процесс уходит */ }
      await new Promise((r) => setTimeout(r, everyMs));
    }
  };
  const loop = sample();
  try { return { result: await job(), peak }; } finally { done = true; await loop; }
}

export async function close(s: Session) {
  const gone = await s.app.evaluate(() => (globalThis as unknown as { __gone?: string[] }).__gone ?? []).catch(() => []);
  s.errors.push(...gone.map((g) => `упал процесс ${g}`));
  await s.app.close().catch(() => {});
  await fs.rm(s.userData, { recursive: true, force: true }).catch(() => {});
}

/** Сколько раз в этой сессии пропадал WebGL-контекст или падал процесс Chromium. */
export async function losses(s: Session): Promise<number> {
  const gone = await s.app.evaluate(() => (globalThis as unknown as { __gone?: string[] }).__gone?.length ?? 0).catch(() => 0);
  const lost = await s.page.evaluate(() => (window as any).__perf?.contextLost ?? 0).catch(() => 0);
  return gone + (lost as number);
}
