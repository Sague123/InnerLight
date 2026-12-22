/**
 * Разбор `.cam` (HLAE mirv_camio / `mirv_streams record cam`).
 *
 * Формат (как пишет и читает HLAE, shared/CamIO.cpp):
 *   advancedfx Cam
 *   version 2                      ← поддерживаются 1 и 2, как в самом HLAE
 *   [scaleFov none|alienSwarm]     ← только у старых файлов версии 1
 *   channels time xPosition yPosition zPosition xRotation yRotation zRotation fov
 *   DATA
 *   <time> <x> <y> <z> <xRot> <yRot> <zRot> <fov>   ← по строке на снятый кадр
 *
 * time — игровое время клиента (с), у первого кадра не ноль. Позиция — юниты Source.
 * xRotation — крен (roll), yRotation — тангаж (pitch), zRotation — рыскание (yaw), градусы.
 * fov — горизонтальный угол обзора кадра (у версии 2 HLAE уже пересчитал его под соотношение сторон записи).
 *
 * Время строк проверяется: монотонность, шаг, пропуски, дубли. Строки не интерполируются: кадр k — ровно строка кадра k.
 */
import { engine4x3ToHfov, type SourceCamera } from './coords.ts';
import { issue, ranges, type Issue } from './issues.ts';

export const CAM_MAGIC = 'advancedfx Cam';
export const CAM_CHANNELS = ['time', 'xPosition', 'yPosition', 'zPosition', 'xRotation', 'yRotation', 'zRotation', 'fov'] as const;
type Channel = (typeof CAM_CHANNELS)[number];

/** Как понимать значение fov в файле. */
export type FovMode = 'horizontal' | 'engine4x3';

export interface CamParseOptions {
  /** Явно задать смысл fov. По умолчанию — по версии и scaleFov (см. README). */
  fovMode?: FovMode;
  /** Сколько одинаковых ошибок перечислять построчно. */
  maxListed?: number;
}

export interface CamTiming {
  /** Частота кадров по меткам времени (наклон прямой t = t0 + k / fps), без округления. */
  fps: number;
  /** Ближайшее целое, если отличие < 0.05 % (запись с host_framerate), иначе null. Только подпись — расчёт идёт по fps. */
  nominalFps: number | null;
  /** Игровое время первого кадра, с. */
  t0: number;
  /** Индекс кадра записи для каждой строки (0 — первая строка). */
  frame: Int32Array;
  /** Кадров от первого до последнего включительно (с учётом пропусков). */
  frameCount: number;
  /** Пропущенные кадры (номера кадров, которых нет в файле). */
  missing: number[];
  /** Наибольшее отклонение метки от сетки 1 / fps, в долях кадра. */
  maxJitter: number;
}

export interface CamFile {
  version: number;
  scaleFov: 'none' | 'alienSwarm' | null;
  fovMode: FovMode;
  channels: string[];
  /** Колонки по строкам (Float64Array — 500 fps × минуты не раздувают память объектами). */
  time: Float64Array;
  x: Float64Array; y: Float64Array; z: Float64Array;
  roll: Float64Array; pitch: Float64Array; yaw: Float64Array;
  fov: Float64Array;
  timing: CamTiming | null;
  issues: Issue[];
}

const nice = (fps: number) => { const r = Math.round(fps); return r > 0 && Math.abs(fps - r) / r < 5e-4 ? r : null; };

export function parseCam(text: string, file = '.cam', opts: CamParseOptions = {}): CamFile {
  const issues: Issue[] = [];
  const maxListed = opts.maxListed ?? 5;
  const lines = text.replace(/^\uFEFF/, '').split('\n').map((l) => l.replace(/\r$/, ''));
  const empty = (): CamFile => ({
    version: 0, scaleFov: null, fovMode: 'horizontal', channels: [], time: new Float64Array(), x: new Float64Array(), y: new Float64Array(),
    z: new Float64Array(), roll: new Float64Array(), pitch: new Float64Array(), yaw: new Float64Array(), fov: new Float64Array(), timing: null, issues,
  });
  if ((lines[0] ?? '').trim() !== CAM_MAGIC) {
    issues.push(issue('error', 'cam.magic', `Это не файл камеры HLAE: первая строка должна быть «${CAM_MAGIC}»`, file));
    return empty();
  }
  let version = 0, scaleFov: CamFile['scaleFov'] = null, channels: string[] | null = null, dataAt = -1;
  for (let i = 1; i < lines.length; i++) {
    const [verb, ...args] = lines[i]!.trim().split(/\s+/);
    if (!verb) continue;
    if (verb === 'DATA') { dataAt = i + 1; break; }
    if (verb === 'version') version = Number(args[0]);
    else if (verb === 'scaleFov') scaleFov = args[0] === 'alienSwarm' ? 'alienSwarm' : 'none';
    else if (verb === 'channels') channels = args;
    else issues.push(issue('info', 'cam.header.unknown', `Неизвестная строка заголовка «${lines[i]!.trim()}» пропущена`, file));
  }
  if (dataAt < 0) { issues.push(issue('error', 'cam.data', 'В файле камеры нет строки DATA — данных нет', file)); return { ...empty(), version }; }
  if (!Number.isInteger(version) || version < 1 || version > 2) {
    issues.push(issue('error', 'cam.version', `Версия файла камеры «${version || 'нет'}» не поддерживается (HLAE читает 1 и 2)`, file));
    return { ...empty(), version };
  }
  // колонки — по именам из channels (HLAE пишет их всегда в одном порядке; другой порядок тоже поймём)
  let col: Record<Channel, number>;
  if (channels) {
    const miss = CAM_CHANNELS.filter((c) => !channels!.includes(c));
    if (miss.length) { issues.push(issue('error', 'cam.channels', `В channels нет колонок: ${miss.join(', ')}`, file)); return { ...empty(), version }; }
    col = Object.fromEntries(CAM_CHANNELS.map((c) => [c, channels!.indexOf(c)])) as Record<Channel, number>;
    const extra = channels.filter((c) => !(CAM_CHANNELS as readonly string[]).includes(c));
    if (extra.length) issues.push(issue('info', 'cam.channels.extra', `Лишние колонки пропущены: ${extra.join(', ')}`, file));
  } else {
    col = Object.fromEntries(CAM_CHANNELS.map((c, i) => [c, i])) as Record<Channel, number>;
    channels = [...CAM_CHANNELS];
    issues.push(issue('info', 'cam.channels.default', 'Нет строки channels — колонки в стандартном порядке HLAE', file));
  }
  const need = Math.max(...Object.values(col)) + 1;

  // fov: v2 и v1 без scaleFov / с alienSwarm — уже горизонтальный FOV кадра; v1 с «none» — сырой FOV движка (неоднозначно)
  let fovMode: FovMode = opts.fovMode ?? 'horizontal';
  if (version === 2 && fovMode === 'engine4x3') {
    // v2 хранит уже пересчитанный горизонтальный FOV кадра: второй пересчёт 4:3 раздул бы угол (90° → 106.26° при 16:9)
    fovMode = 'horizontal';
    issues.push(issue('warning', 'cam.fov.v2-no-rescale', 'Режим FOV «engine4x3» не применён: в версии 2 HLAE уже записал горизонтальный FOV кадра — повторный пересчёт 4:3 исказил бы угол', file));
  }
  if (!opts.fovMode && version === 1 && scaleFov === 'none') {
    issues.push(issue('warning', 'cam.fov.ambiguous',
      'Файл версии 1 со «scaleFov none»: FOV записан без пересчёта. Если игра считает FOV для 4:3 (CS:GO), выберите режим FOV «engine4x3»', file));
  }

  const rows: number[][] = [];
  const bad: number[] = [];
  for (let i = dataAt; i < lines.length; i++) {
    const s = lines[i]!.trim();
    if (!s) continue;
    const parts = s.split(/\s+/);
    const vals = parts.map(Number);
    if (parts.length < need || vals.some((v) => !Number.isFinite(v))) { bad.push(i + 1); continue; }
    rows.push(vals);
  }
  if (bad.length) issues.push(issue('error', 'cam.row', `Битые строки данных (не числа или мало колонок): строки ${ranges(bad, maxListed)}`, file));
  if (!rows.length) { issues.push(issue('error', 'cam.empty', 'В файле камеры нет ни одной строки данных', file)); return { ...empty(), version, scaleFov, channels }; }

  // время: строго по возрастанию; назад — ошибка, повтор — дубль кадра (строка отбрасывается, с предупреждением)
  const keep: number[][] = [];
  const back: number[] = [], dup: number[] = [];
  for (const r of rows) {
    const t = r[col.time]!, prev = keep.at(-1)?.[col.time];
    if (prev !== undefined && t < prev) { back.push(keep.length + back.length + dup.length); continue; }
    if (prev !== undefined && t === prev) { dup.push(keep.length + back.length + dup.length); continue; }
    keep.push(r);
  }
  if (back.length) issues.push(issue('error', 'cam.time.backwards', `Время камеры идёт назад (${back.length} строк). Файл склеен из разных записей или повреждён`, file));
  if (dup.length) issues.push(issue('warning', 'cam.time.duplicate', `Повторяются метки времени (${dup.length} строк) — повторы отброшены`, file));

  const n = keep.length;
  const colOf = (c: Channel) => Float64Array.from(keep, (r) => r[col[c]]!);
  const out: CamFile = {
    version, scaleFov, fovMode, channels,
    time: colOf('time'), x: colOf('xPosition'), y: colOf('yPosition'), z: colOf('zPosition'),
    roll: colOf('xRotation'), pitch: colOf('yRotation'), yaw: colOf('zRotation'), fov: colOf('fov'),
    timing: null, issues,
  };
  if (n < 2) {
    issues.push(issue('warning', 'cam.single', 'В камере один кадр: частоту по меткам времени не определить', file));
    out.timing = { fps: 0, nominalFps: null, t0: out.time[0]!, frame: Int32Array.of(0), frameCount: 1, missing: [], maxJitter: 0 };
    return out;
  }
  out.timing = camTiming(out.time, file, issues, maxListed);
  return out;
}

/** Сетка кадров по меткам времени: шаг — медиана, затем наклон прямой по всем кадрам (метки пишутся с 6 знаками). */
function camTiming(time: Float64Array, file: string, issues: Issue[], maxListed: number): CamTiming {
  const n = time.length, t0 = time[0]!;
  const deltas = Array.from({ length: n - 1 }, (_, i) => time[i + 1]! - time[i]!).sort((a, b) => a - b);
  let step = deltas[Math.floor(deltas.length / 2)]!;
  const frame = new Int32Array(n);
  for (let pass = 0; pass < 2; pass++) {
    let sk = 0, skk = 0;
    for (let i = 0; i < n; i++) {
      const k = Math.round((time[i]! - t0) / step);
      frame[i] = k; sk += k * (time[i]! - t0); skk += k * k;
    }
    if (skk > 0) step = sk / skk;
  }
  const fps = 1 / step;
  let maxJitter = 0;
  const missing: number[] = [], same: number[] = [];
  for (let i = 0; i < n; i++) {
    maxJitter = Math.max(maxJitter, Math.abs((time[i]! - t0) / step - frame[i]!));
    if (i && frame[i] === frame[i - 1]) same.push(i);
    if (i) for (let k = frame[i - 1]! + 1; k < frame[i]!; k++) missing.push(k);
  }
  if (same.length) issues.push(issue('error', 'cam.time.irregular', `Метки времени не ложатся на сетку ${fps.toFixed(3)} fps: ${same.length} строк попадают в один кадр. Запись без постоянного host_framerate?`, file));
  else if (maxJitter > 0.25) issues.push(issue('warning', 'cam.time.jitter', `Метки времени гуляют до ${(maxJitter * 100).toFixed(0)} % кадра — проверьте, что запись шла с постоянным FPS`, file));
  if (missing.length) issues.push(issue('warning', 'cam.frame.missing', `В камере пропущены кадры ${ranges(missing, maxListed)} (${missing.length} шт.): на них будет держаться предыдущая поза`, file));
  return { fps, nominalFps: nice(fps), t0, frame, frameCount: frame[n - 1]! + 1, missing, maxJitter };
}

/* ───────────── Доступ по кадрам ───────────── */

/** Трек камеры: поза ровно на кадр записи. Пропущенный кадр — предыдущая поза с пометкой held (без интерполяции). */
export interface CamSample { camera: SourceCamera; row: number; frame: number; held: boolean; time: number }

export class CamTrack {
  /** Строка для каждого кадра записи 0…frameCount−1 (−1 — нет строки, берём предыдущую). */
  readonly #rowOf: Int32Array;
  readonly cam: CamFile;
  readonly aspect: number;
  constructor(cam: CamFile, aspect: number) {
    this.cam = cam; this.aspect = aspect;
    const t = cam.timing;
    this.#rowOf = new Int32Array(t?.frameCount ?? 0).fill(-1);
    if (t) t.frame.forEach((k, i) => { this.#rowOf[k] = i; });
  }
  get frameCount() { return this.#rowOf.length; }
  get fps() { return this.cam.timing?.fps ?? 0; }

  /** Горизонтальный FOV кадра для строки (с учётом режима fov). */
  hfov(row: number): number {
    const f = this.cam.fov[row]!;
    return this.cam.fovMode === 'engine4x3' ? engine4x3ToHfov(f, this.aspect) : f;
  }

  row(row: number): SourceCamera {
    const c = this.cam;
    return { position: [c.x[row]!, c.y[row]!, c.z[row]!], pitch: c.pitch[row]!, yaw: c.yaw[row]!, roll: c.roll[row]!, hfov: this.hfov(row) };
  }

  /** Поза на кадр записи k. null — кадр вне записи. */
  at(k: number): CamSample | null {
    if (!Number.isInteger(k) || k < 0 || k >= this.#rowOf.length) return null;
    let j = k;
    while (j >= 0 && this.#rowOf[j]! < 0) j--;
    if (j < 0) return null;
    const row = this.#rowOf[j]!;
    return { camera: this.row(row), row, frame: k, held: j !== k, time: this.cam.time[row]! };
  }
}
