/**
 * Окклюзия добавленных 3D-объектов по записанной глубине HLAE (EXR, float как есть).
 *
 * Объект с эффектом hlaeOcclusion («Окклюзия по глубине (HLAE)») сравнивает свою глубину с глубиной записи в тех же
 * координатах и единицах, что Depth Pick: глубина записи = значение × масштаб (юниты Source) × метров на юнит; по лучу
 * (radial, HLAE «linear») или вдоль оси взгляда (planar, «pyramidalLinear»). Камера — трек записи, поэтому пиксель кадра
 * композиции — пиксель записи.
 *
 * Мягкий край: видимость пикселя — билинейная смесь четырёх соседних пикселей глубины (как PCF у теней): ступенька
 * между стеной и объектом сглаживается на один пиксель записи; плюс «мягкость» по глубине (метры) — плавный переход,
 * когда объект почти касается поверхности.
 *
 * Ложной окклюзии нет: если кодировка глубины не подтверждена человеком, кадра глубины или позы камеры нет в записи
 * (показан соседний), глубина не той формы, что кадр, или пиксель без глубины (0, NaN, граница диапазона) — объект в этом
 * месте не закрывается, а статус говорит почему.
 * Чистый TypeScript: те же формулы — в GLSL (OCCLUSION_GLSL) для рендерера.
 */
import type { LayerFrame } from '../evaluate.js';
import type { MediaT, ProjectDoc } from '../schema.js';
import { encodingOf } from './pick.js';
import { encodingConfirmed, type DepthEncoding } from './depth.js';

export type OcclusionStatus = 'ok' | 'empty' | 'missing' | 'not-depth' | 'unconfirmed' | 'held' | 'mismatch' | 'no-camera' | 'free-view';
export const OCCLUSION_STATUS_TEXT: Record<OcclusionStatus, string> = {
  ok: '',
  empty: 'Карта глубины не выбрана: объект не закрывается.',
  missing: 'Слоя глубины нет в кадре (удалён, выключен или вне интервала): объект не закрывается.',
  'not-depth': 'Выбранный слой — не глубина записи EXR: окклюзии нет.',
  unconfirmed: 'Режим и масштаб глубины не подтверждены человеком: без них сравнение было бы догадкой — объект не закрывается. Подтвердите кодировку глубины.',
  held: 'Кадра глубины или позы камеры этого момента нет в записи (пропуск): в этом кадре объект не закрывается.',
  mismatch: 'Кадр глубины другой формы, чем кадр записи: пиксели не совпадают — окклюзии нет.',
  'no-camera': 'В композиции нет камеры с треком записи: глубину не с чем сравнивать.',
  'free-view': 'Свободный вид (не из камеры записи): окклюзия только в виде из камеры.',
};

export interface OcclusionFrame {
  status: OcclusionStatus;
  depth: { media: MediaT; index: number; encoding: DepthEncoding; metersPerUnit: number } | null;
}

/** Окклюзия слоя l в этот момент: слои кадра evaluate той же сцены; take — кадр записи (размер композиции записи). */
export function occlusionFrameStatus(doc: ProjectDoc, layers: readonly LayerFrame[], l: LayerFrame, take: { w: number; h: number }): OcclusionFrame {
  const fx = l.stack.find((i) => i.type === 'hlaeOcclusion');
  const ref = String(fx?.params.reference ?? '');
  if (!ref) return { status: 'empty', depth: null };
  const d = layers.find((x) => x.id === ref);
  if (!d) return { status: 'missing', depth: null };
  const m = d.source?.startsWith('media:') ? doc.media.find((x) => x.id === d.source!.slice(6)) : undefined;
  if (!m || m.kind !== 'sequence' || !m.depth || m.depth.kind !== 'exr-float' || m.seq?.format !== 'exr') return { status: 'not-depth', depth: null };
  const cam = layers.find((x) => x.type === 'camera' && x.source?.startsWith('media:'));
  const cm = cam ? doc.media.find((x) => x.id === cam.source!.slice(6)) : undefined;
  if (!cam || !cm?.cam) return { status: 'no-camera', depth: null };
  const enc = encodingOf(m)!;
  if (!encodingConfirmed(enc)) return { status: 'unconfirmed', depth: null };
  if (Math.abs(m.w / m.h - take.w / take.h) > 1e-3) return { status: 'mismatch', depth: null };
  if (!d.frame || d.frame.heldFrom != null || cam.frame?.heldFrom != null || cam.pending) return { status: 'held', depth: null };
  return { status: 'ok', depth: { media: m, index: d.frame.index, encoding: enc, metersPerUnit: cm.cam.metersPerUnit } };
}

/** Доли кадра сцены (u, v вниз) → доли картинки записи по её прямоугольнику в кадре. */
export function frameUvToTake(rect: { x: number; y: number; w: number; h: number }, frame: { w: number; h: number }, u: number, v: number): [number, number] {
  return [(u * frame.w - rect.x) / rect.w, (v * frame.h - rect.y) / rect.h];
}

/** Глубина записи в метрах (как в Depth Pick); NaN — в пикселе глубины нет или она на границе диапазона. */
export function recordedMeters(raw: number, enc: DepthEncoding, metersPerUnit: number): number {
  const d = raw * enc.scale;
  if (!Number.isFinite(d) || d <= 0) return NaN;
  const eps = 1e-4;
  if ((enc.clampMin !== null && d <= enc.clampMin * (1 + eps)) || (enc.clampMax !== null && d >= enc.clampMax * (1 - eps))) return NaN;
  return d * metersPerUnit;
}

/** Расстояние до точки объекта (координаты вида камеры, метры) в режиме глубины записи. */
export const objectDistance = (view: readonly [number, number, number], mode: DepthEncoding['mode']) =>
  mode === 'planar' ? -view[2] : Math.hypot(view[0], view[1], view[2]);

/**
 * Видимость по одному пикселю глубины: 1 — объект перед поверхностью, 0 — за ней; без глубины — 1 (не закрываем).
 * bias — запас: объект на поверхности или чуть глубже (до bias) считается перед ней.
 */
export function visibilityAt(recorded: number, object: number, soft: number, bias = 0): number {
  if (!Number.isFinite(recorded)) return 1;
  const s = Math.max(soft, 1e-4), x = Math.min(1, Math.max(0, ((recorded + bias - object) + s) / (2 * s)));
  return x * x * (3 - 2 * x);
}

/**
 * Мягкая видимость в точке (u, v) кадра (0…1, v вниз): билинейно по четырём пикселям глубины вокруг.
 * depthAt(x, y) — метры записи в пикселе (x, y) или NaN.
 */
export function pcfVisibility(depthAt: (x: number, y: number) => number, w: number, h: number, u: number, v: number, object: number, soft: number, bias = 0): number {
  const x = u * w - 0.5, y = v * h - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (i: number, j: number) => visibilityAt(depthAt(Math.min(w - 1, Math.max(0, i)), Math.min(h - 1, Math.max(0, j))), object, soft, bias);
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
}

/**
 * GLSL — те же формулы. rec — текстура глубины (R, float, строки снизу вверх как в WebGL), recSize — её размер;
 * scale, mpu, cmin, cmax (≤ 0 — нет границы), planar, soft — как выше. uv — координаты картинки записи (v вверх):
 * кадр сцены → запись через её прямоугольник в кадре (frame-rect.ts); вне картинки записи глубины нет — не закрываем.
 */
export const OCCLUSION_GLSL = /* glsl */ `
uniform sampler2D rec; uniform vec2 recSize; uniform float recScale, recMpu, recMin, recMax, recPlanar, recSoft, recBias;
float ilRecMeters(vec2 px) {
  float d = texture2D(rec, (clamp(px, vec2(0.0), recSize - 1.0) + 0.5) / recSize).r * recScale;
  if (!(d > 0.0) || d > 3.0e38) return -1.0;
  if ((recMin > 0.0 && d <= recMin * (1.0 + 1e-4)) || (recMax > 0.0 && d >= recMax * (1.0 - 1e-4))) return -1.0;
  return d * recMpu;
}
float ilVisAt(vec2 px, float obj) {
  float r = ilRecMeters(px);
  if (r < 0.0) return 1.0;
  return smoothstep(-max(recSoft, 1e-4), max(recSoft, 1e-4), r + recBias - obj);
}
float ilOcclusion(vec2 uv, float obj) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  vec2 p = uv * recSize - 0.5, p0 = floor(p), f = p - p0;
  return mix(mix(ilVisAt(p0, obj), ilVisAt(p0 + vec2(1.0, 0.0), obj), f.x), mix(ilVisAt(p0 + vec2(0.0, 1.0), obj), ilVisAt(p0 + vec2(1.0, 1.0), obj), f.x), f.y);
}`;
