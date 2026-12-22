/**
 * Где картинка записи лежит в кадре, который видит человек: прямоугольник изображения take в кадре сцены (пиксели кадра,
 * y вниз). Одна формула на всё — камеру записи (её пирамида видимости совпадает с этим прямоугольником), выбор точки
 * щелчком и окклюзию по глубине. Тогда кадр проекта другой формы (9:16, 4:3) не ломает ни совмещение 3D с записью, ни выбор
 * точки: пиксель кадра переводится в пиксель записи через реальный прямоугольник, а не «доли кадра».
 *
 * Прямоугольник задаёт ведущий проход (sync.display — то, что человек видит как запись): его вписывание (fit), масштаб и
 * сдвиг в кадре; обрезка (crop) не двигает картинку, а только прячет края — точка за обрезкой не ставится. Нет ведущего
 * прохода — как у импорта по умолчанию: вписать целиком по центру.
 * Виды масштаба просмотра (зум, панорама, поля вокруг кадра) переводит вьюпорт: он отдаёт доли кадра по его настоящему
 * прямоугольнику на экране (frameFraction).
 * Чистый TypeScript.
 */
import type { LayerFrame, ShotFrame } from '../evaluate.js';
import { mediaFrameSize } from '../media.js';
import type { ProjectDoc } from '../schema.js';

export interface Rect { x: number; y: number; w: number; h: number }

const v3 = (v: unknown): [number, number, number] => (Array.isArray(v) ? [Number(v[0] ?? 0), Number(v[1] ?? 0), Number(v[2] ?? 0)] : [0, 0, 0]);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Прямоугольник картинки записи (take × take px) по параметрам слоя прохода в кадре frame. Строка — почему нельзя. */
export function plateRect(frame: { w: number; h: number }, take: { w: number; h: number }, params: Record<string, unknown> | null): Rect | string {
  const p = params ?? {};
  if (p.space === 'scene') return 'Ведущий проход стоит в пространстве сцены, а не в кадре: пиксель кадра не пиксель записи';
  if (Math.abs(v3(p.rotation)[2]) > 1e-6) return 'Ведущий проход повёрнут в кадре: точку ставят без поворота';
  const size = mediaFrameSize(take, String(p.fit ?? 'fit'), frame), s = Math.max(0, num(p.scale, 1));
  const [px, py] = v3(p.position);
  const w = size.w * s, h = size.h * s;
  if (!(w > 0 && h > 0)) return 'Ведущий проход нулевого размера';
  return { x: frame.w / 2 + px - w / 2, y: frame.h / 2 - py - h / 2, w, h };
}

/** Видимая (необрезанная) часть прямоугольника. */
export function visiblePart(r: Rect, params: Record<string, unknown> | null): Rect {
  const p = params ?? {};
  const cl = Math.min(0.99, num(p.cropLeft, 0)), cr = Math.min(0.99 - cl, num(p.cropRight, 0));
  const cb = Math.min(0.99, num(p.cropBottom, 0)), ct = Math.min(0.99 - cb, num(p.cropTop, 0));
  return { x: r.x + cl * r.w, y: r.y + ct * r.h, w: r.w * (1 - cl - cr), h: r.h * (1 - ct - cb) };
}

/** Кадр сцены и ведущий проход записи в нём. */
export interface TakePlacement {
  /** Кадр сцены (пиксели). */
  frame: { w: number; h: number };
  /** Кадр записи (пиксели). */
  take: { w: number; h: number };
  /** Где картинка записи в кадре сцены. */
  rect: Rect;
  /** Её видимая часть (без обрезки). */
  visible: Rect;
}

/**
 * Где запись в кадре сцены shot (шот-экземпляр композиции записи или вложенная композиция). null — сцена не из записи
 * (нет камеры с треком); строка — запись есть, но пиксели не сопоставить.
 */
export function takePlacement(doc: ProjectDoc, shot: ShotFrame): TakePlacement | string | null {
  const comp = shot.comp ? doc.compositions.find((c) => c.id === shot.comp) : undefined;
  if (!comp) return null;
  const media = new Map(doc.media.map((m) => [m.id, m]));
  const camL = shot.layers.find((l) => l.type === 'camera' && l.source?.startsWith('media:') && media.get(l.source.slice(6))?.kind === 'camtrack');
  if (!camL) return null;
  const frame = shot.size ?? doc.comp, take = { w: comp.w, h: comp.h };
  const lead: LayerFrame | undefined = comp.sync?.display ? shot.layers.find((l) => l.id === comp.sync!.display) : undefined;
  const rect = plateRect(frame, take, lead?.params ?? null);
  if (typeof rect === 'string') return rect;
  return { frame, take, rect, visible: visiblePart(rect, lead?.params ?? null) };
}

/** Доли кадра (0…1 от левого верхнего угла) → пиксель записи. Строка — почему нельзя (вне картинки, в обрезке). */
export function frameToTake(pl: TakePlacement, fx: number, fy: number): { px: number; py: number } | string {
  const x = fx * pl.frame.w, y = fy * pl.frame.h, v = pl.visible;
  if (x < v.x || y < v.y || x > v.x + v.w || y > v.y + v.h) return 'Щелчок мимо картинки записи (поля или обрезка) — щёлкните по самой записи';
  return { px: ((x - pl.rect.x) / pl.rect.w) * pl.take.w, py: ((y - pl.rect.y) / pl.rect.h) * pl.take.h };
}

/** Пиксель записи → доли кадра (обратное frameToTake; для меток точек поверх кадра и тестов). */
export function takeToFrame(pl: TakePlacement, px: number, py: number): { fx: number; fy: number } {
  return { fx: (pl.rect.x + (px / pl.take.w) * pl.rect.w) / pl.frame.w, fy: (pl.rect.y + (py / pl.take.h) * pl.rect.h) / pl.frame.h };
}

/**
 * Щелчок → доли кадра по настоящему прямоугольнику кадра на экране (канвас с зумом и панорамой вьюпорта, поля вокруг):
 * client — координаты мыши, box — getBoundingClientRect() канваса кадра. null — мимо кадра.
 */
export function frameFraction(clientX: number, clientY: number, box: { left: number; top: number; width: number; height: number }): { fx: number; fy: number } | null {
  if (!(box.width > 0 && box.height > 0)) return null;
  const fx = (clientX - box.left) / box.width, fy = (clientY - box.top) / box.height;
  return fx < 0 || fy < 0 || fx > 1 || fy > 1 ? null : { fx, fy };
}

/**
 * Камера записи в кадре сцены: вертикальный FOV на весь кадр и сдвиг оптического центра (пиксели кадра, вправо и вниз),
 * чтобы пирамида записи (вертикальный FOV take) легла ровно в прямоугольник rect. Тот же кадр, что у записи, — без изменений.
 */
export function cameraForRect(takeVfovDeg: number, pl: TakePlacement): { vfov: number; dx: number; dy: number } {
  const DEG = Math.PI / 180;
  const vfov = (2 * Math.atan(Math.tan((takeVfovDeg * DEG) / 2) * (pl.frame.h / pl.rect.h))) / DEG;
  return { vfov, dx: pl.rect.x + pl.rect.w / 2 - pl.frame.w / 2, dy: pl.rect.y + pl.rect.h / 2 - pl.frame.h / 2 };
}
