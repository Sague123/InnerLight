/**
 * Глубина HLAE: как значение пикселя превращается в расстояние и в 3D-точку.
 *
 * Храним исходные float-значения EXR и описание кодирования (DepthEncoding), а не нормализованную картинку.
 * HLAE `depthMode`/`drawZMode`:
 *   linear          — расстояние до точки по лучу (сферическая поправка) → mode 'radial';
 *   pyramidalLinear — расстояние вдоль оси взгляда (плоскость кадра)      → mode 'planar'.
 * В EXR (captureType depthF) значение — расстояние в юнитах движка, зажатое в [depthVal, depthValMax]
 * (если оба 0 — берутся near/far игры). Значение на границе диапазона значит «не ближе/не дальше» — точку по нему не ставим.
 * Нормализованная глубина (видео 10 бит через ffmpeg, `p/4096`) — value · scale, точность ниже; помечаем это.
 */
import { pixelRaySource, type SourceCamera, type Viewport } from './coords.js';
import { add, cross, len, norm, scale, sub, type Vec3 } from './math.js';

export type DepthMode = 'radial' | 'planar';

export interface DepthEncoding {
  /** exr-float — значения в юнитах; normalized — 0…1, умножить на scale. */
  kind: 'exr-float' | 'normalized';
  channel: string;
  pixelType: 'half' | 'float' | 'uint' | '8bit' | '10bit' | 'unknown';
  mode: DepthMode;
  /** Откуда известен mode: в файле его нет, поэтому 'default' (HLAE пример для EXR — linear) или 'user'. */
  modeSource: 'default' | 'user';
  /** Множитель к значению → юниты Source (для EXR — 1). */
  scale: number;
  /**
   * Откуда известен масштаб: assumed — по документации HLAE (EXR depthF в юнитах), на реальной записи не проверено;
   * unknown — нормализованная глубина без depthValMax; user — задан или подтверждён человеком.
   */
  scaleSource: 'assumed' | 'unknown' | 'user';
  /** Диапазон зажима HLAE (depthVal, depthValMax), если известен. null — не задан / near-far игры. */
  clampMin: number | null;
  clampMax: number | null;
}

export const defaultExrEncoding = (channel: string, pixelType: DepthEncoding['pixelType']): DepthEncoding =>
  ({ kind: 'exr-float', channel, pixelType, mode: 'radial', modeSource: 'default', scale: 1, scaleSource: 'assumed', clampMin: null, clampMax: null });

/** Режим и масштаб известны не из догадки: точку по глубине можно считать уверенной. */
export const encodingConfirmed = (e: DepthEncoding) => e.modeSource === 'user' && e.scaleSource === 'user';

export interface DepthFrame { width: number; height: number; data: Float32Array }

export interface DepthSample {
  /** Глубина в юнитах Source (медиана окна). */
  value: number;
  /** Сырой пиксель под курсором. */
  raw: number;
  /** Разброс в окне (max − min) относительно значения: большое — край объекта. */
  spread: number;
  clamped: boolean;
  valid: boolean;
  reason?: string;
}

/** Прочитать глубину в пикселе (px, py — координаты кадра, центр пикселя i — i + 0.5) с окном (2r+1)². */
export function sampleDepth(f: DepthFrame, enc: DepthEncoding, px: number, py: number, vp: Viewport, r = 1): DepthSample {
  // кадр глубины может быть другого размера (прокси) — переводим координаты
  const sx = f.width / vp.w, sy = f.height / vp.h;
  const cx = Math.floor(px * sx), cy = Math.floor(py * sy);
  if (cx < 0 || cy < 0 || cx >= f.width || cy >= f.height) return { value: NaN, raw: NaN, spread: 0, clamped: false, valid: false, reason: 'точка вне кадра' };
  const vals: number[] = [];
  for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
    if (x < 0 || y < 0 || x >= f.width || y >= f.height) continue;
    const v = f.data[y * f.width + x]!;
    if (Number.isFinite(v)) vals.push(v * enc.scale);
  }
  const raw = f.data[cy * f.width + cx]! * enc.scale;
  if (!Number.isFinite(raw) || raw <= 0) return { value: raw, raw, spread: 0, clamped: false, valid: false, reason: 'в пикселе нет глубины (0, NaN или бесконечность)' };
  vals.sort((a, b) => a - b);
  const med = vals[vals.length >> 1]!;
  const spread = (vals.at(-1)! - vals[0]!) / med;
  const eps = 1e-4;
  const clamped = (enc.clampMin !== null && raw <= enc.clampMin * (1 + eps)) || (enc.clampMax !== null && raw >= enc.clampMax * (1 - eps));
  if (clamped) return { value: raw, raw, spread, clamped, valid: false, reason: 'глубина на границе диапазона depthVal/depthValMax — настоящее расстояние неизвестно' };
  // в центре окна берём сам пиксель, если окно однородно; на краю — медиану не подставляем молча: решает уверенность
  return { value: raw, raw, spread, clamped, valid: true };
}

/**
 * Глубина в субпиксельной точке: билинейно по четырём центрам пикселей (для проверки точки на других кадрах — так
 * шум выборки много меньше разницы между верной и неверной кодировкой). Если кто-то из соседей без глубины — NaN.
 */
export function sampleDepthBilinear(f: DepthFrame, enc: DepthEncoding, px: number, py: number, vp: Viewport): number {
  const x = (px * f.width) / vp.w - 0.5, y = (py * f.height) / vp.h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  if (x0 < 0 || y0 < 0 || x0 + 1 >= f.width || y0 + 1 >= f.height) return NaN;
  const v = (i: number, j: number) => {
    const d = f.data[j * f.width + i]! * enc.scale;
    const eps = 1e-4;
    if (!Number.isFinite(d) || d <= 0) return NaN;
    if ((enc.clampMin !== null && d <= enc.clampMin * (1 + eps)) || (enc.clampMax !== null && d >= enc.clampMax * (1 - eps))) return NaN;
    return d;
  };
  return (v(x0, y0) * (1 - fx) + v(x0 + 1, y0) * fx) * (1 - fy) + (v(x0, y0 + 1) * (1 - fx) + v(x0 + 1, y0 + 1) * fx) * fy;
}

/**
 * Насколько пиксель похож на край объекта: вторая разность обратной плоской глубины по горизонтали и вертикали.
 * Для любой плоскости 1/z линейна по пикселям — разность ≈ 0 даже на наклонном полу; на краю объекта она скачет.
 * 1 — сосед без глубины (небо, граница диапазона, край кадра).
 */
export function edgeScore(cam: SourceCamera, f: DepthFrame, enc: DepthEncoding, px: number, py: number, vp: Viewport): number {
  const kx = vp.w / f.width, ky = vp.h / f.height;
  const inv = (dx: number, dy: number) => {
    const x = px + dx * kx, y = py + dy * ky;
    const s = sampleDepth(f, enc, x, y, vp, 0);
    if (!s.valid) return NaN;
    const planar = enc.mode === 'planar' ? s.value : s.value / len(pixelRaySource(cam, x, y, vp));
    return 1 / planar;
  };
  const c = inv(0, 0);
  const h = Math.abs(inv(-1, 0) + inv(1, 0) - 2 * c) / c, v = Math.abs(inv(0, -1) + inv(0, 1) - 2 * c) / c;
  const e = Math.max(h, v);
  return Number.isFinite(e) ? e : 1;
}

/** Точка Source по пикселю и глубине. */
export function unprojectSource(cam: SourceCamera, px: number, py: number, depth: number, mode: DepthMode, vp: Viewport): Vec3 {
  const ray = pixelRaySource(cam, px, py, vp); // dot(ray, forward) = 1
  return add(cam.position, mode === 'planar' ? scale(ray, depth) : scale(norm(ray), depth));
}

/**
 * Нормаль поверхности в пикселе по соседям в глубине (для «повернуть объект по стене»). Возвращает нормаль в Source,
 * смотрящую на камеру, или null на краю/вне кадра.
 */
export function surfaceNormal(cam: SourceCamera, f: DepthFrame, enc: DepthEncoding, px: number, py: number, vp: Viewport, step = 2): Vec3 | null {
  const at = (dx: number, dy: number) => {
    const s = sampleDepth(f, enc, px + dx, py + dy, vp, 0);
    return s.valid ? unprojectSource(cam, px + dx, py + dy, s.value, enc.mode, vp) : null;
  };
  const kx = vp.w / f.width, ky = vp.h / f.height;
  const l = at(-step * kx, 0), r = at(step * kx, 0), u = at(0, -step * ky), d = at(0, step * ky);
  if (!l || !r || !u || !d) return null;
  const n = norm(cross(sub(r, l), sub(u, d)));
  if (len(n) === 0) return null;
  // к камере
  const toCam = sub(cam.position, add(l, scale(sub(r, l), 0.5)));
  return n[0] * toCam[0] + n[1] * toCam[1] + n[2] * toCam[2] < 0 ? scale(n, -1) : n;
}
