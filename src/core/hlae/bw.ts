/**
 * Пары HLAE «на чёрном / на белом» (частицы, HUD): восстановление того, что игра положила поверх кадра.
 *
 * Модель слоя поверх фона S (на канал, в пространстве, где игра смешивала): результат = S · T + E,
 *   T — пропускание (сколько фона видно сквозь слой), E — излучение (свет самого слоя, уже умноженный на покрытие).
 * Так описываются и обычная альфа (T = 1 − α, E = α · цвет), и сложение (T = 1, E = свет), и цветной дым (T разное по каналам).
 * Запись на чёрном (S = 0) даёт B = E, на белом (S = 1) — W = T + E. Отсюда точно:
 *   E = B,  T = W − B,  поверх любого фона: S · (W − B) + B.
 * Альфа и «чистый» цвет (для HUD и как данные): α = 1 − T (среднее по каналам), цвет = E / α.
 *
 * Пространство — то, где игра смешивала. Файлы записи — sRGB-кодированные; «linear» переводит их в линейный свет
 * (по умолчанию: смешение света физически так и устроено), «srgb» — считает по кодированным значениям. В файлах
 * HLAE пространство не записано: выбор виден в эффекте и в отчёте импорта, и его можно проверить по проходу normal.
 *
 * Ограничения записи, о которых честно сообщает bwStats: белый упёрся в 1 (яркое излучение на белом) — T там занижено;
 * белый темнее чёрного (шум, сжатие) — T обрезано до 0.
 * Чистый TypeScript, без DOM: им пользуются тесты, импорт и (теми же формулами в GLSL) рендерер.
 */
import type { LayerFrame } from '../evaluate.js';
import { srgbDecode, srgbEncode } from '../keying/color.js';

export type BwSpace = 'linear' | 'srgb';
export type Rgb = [number, number, number];

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const toSpace = (c: Rgb, space: BwSpace): Rgb => (space === 'linear' ? [srgbDecode(c[0]), srgbDecode(c[1]), srgbDecode(c[2])] : [c[0], c[1], c[2]]);
const fromSpace = (c: Rgb, space: BwSpace): Rgb => (space === 'linear' ? [srgbEncode(c[0]), srgbEncode(c[1]), srgbEncode(c[2])] : [c[0], c[1], c[2]]);

/** Пропускание и излучение по пикселю пары (значения файлов, sRGB-кодированные 0…1), в пространстве смешивания. */
export function bwSplit(black: Rgb, white: Rgb, space: BwSpace): { T: Rgb; E: Rgb } {
  const B = toSpace(black, space), W = toSpace(white, space);
  return { T: [clamp01(W[0] - B[0]), clamp01(W[1] - B[1]), clamp01(W[2] - B[2])], E: B };
}

/** Пара поверх фона: S · (W − B) + B. Вход и выход — sRGB-кодированные 0…1 (как в файлах и на экране). */
export function bwOver(below: Rgb, black: Rgb, white: Rgb, space: BwSpace): Rgb {
  const { T, E } = bwSplit(black, white, space);
  const S = toSpace(below, space);
  return fromSpace([S[0] * T[0] + E[0], S[1] * T[1] + E[1], S[2] * T[2] + E[2]], space).map(clamp01) as Rgb;
}

/**
 * Альфа и чистый цвет (sRGB-кодированный) — для HUD и как данные. spread — насколько пропускание разное по каналам:
 * при обычной альфе 0; больше 0 — цветной дым или сложение, одна альфа его не описывает (для сведения есть bwOver).
 */
export function bwAlpha(black: Rgb, white: Rgb, space: BwSpace): { alpha: number; color: Rgb; spread: number } {
  const { T, E } = bwSplit(black, white, space);
  const alpha = clamp01(1 - (T[0] + T[1] + T[2]) / 3);
  const spread = Math.max(T[0], T[1], T[2]) - Math.min(T[0], T[1], T[2]);
  const straight: Rgb = alpha > 1e-6 ? [clamp01(E[0] / alpha), clamp01(E[1] / alpha), clamp01(E[2] / alpha)] : [0, 0, 0];
  return { alpha, color: fromSpace(straight, space), spread };
}

export interface BwStats {
  /** Доля пикселей, где слой есть (T < 1 или E > 0). */
  coverage: number;
  /** Доля пикселей, где белый темнее чёрного больше, чем на шум (T обрезано до 0). */
  inverted: number;
  /** Доля пикселей, где белый упёрся в 1, а на чёрном слой светится: пропускание там занижено. */
  clipped: number;
  /** Наибольшая разница пропускания между каналами (0 — обычная альфа). */
  maxSpread: number;
}

/** Сводка по кадру пары (RGBA по 4 байта, sRGB): что восстанавливается точно, а что — нет. */
export function bwStats(black: Uint8Array, white: Uint8Array, space: BwSpace, noise = 2 / 255): BwStats {
  const n = Math.min(black.length, white.length) / 4;
  let cov = 0, inv = 0, clip = 0, spread = 0;
  for (let i = 0; i < n; i++) {
    const b: Rgb = [black[i * 4]! / 255, black[i * 4 + 1]! / 255, black[i * 4 + 2]! / 255];
    const w: Rgb = [white[i * 4]! / 255, white[i * 4 + 1]! / 255, white[i * 4 + 2]! / 255];
    const { T, E } = bwSplit(b, w, space);
    if (T.some((t) => t < 1 - noise) || E.some((e) => e > noise)) cov++;
    if (w.some((x, c) => x < b[c]! - noise)) inv++;
    if (w.some((x, c) => x >= 1 - 0.5 / 255 && b[c]! > noise)) clip++;
    spread = Math.max(spread, Math.max(...T) - Math.min(...T));
  }
  return { coverage: cov / n, inverted: inv / n, clipped: clip / n, maxSpread: spread };
}

/** GLSL для рендерера: те же формулы (входы — sRGB-кодированные). space: 0 — linear, 1 — srgb. */
export const BW_GLSL = /* glsl */ `
vec3 ilBwToSpace(vec3 c, float space) { return space < 0.5 ? sRGBTransferEOTF(vec4(c, 1.0)).rgb : c; }
vec3 ilBwFromSpace(vec3 c, float space) { return space < 0.5 ? sRGBTransferOETF(vec4(c, 1.0)).rgb : c; }
vec3 ilBwOver(vec3 below, vec3 black, vec3 white, float space) {
  vec3 B = ilBwToSpace(black, space), W = ilBwToSpace(white, space), S = ilBwToSpace(below, space);
  return clamp(ilBwFromSpace(S * clamp(W - B, 0.0, 1.0) + B, space), 0.0, 1.0);
}`;

/**
 * Можно ли свести пару слоя l в этот момент (слои кадра evaluate): ok — да; иначе слой «на чёрном» не рисуется
 * (подменять нечем): empty — ссылки нет; missing — слоя «на белом» нет в кадре (удалён, выключен, вне интервала);
 * self — ссылка на сам слой; held — кадра одного из проходов нет в записи (показан соседний: чёрный и белый разных моментов дали бы ложную альфу).
 */
export type PairFrameStatus = 'ok' | 'empty' | 'missing' | 'self' | 'held';
export function pairFrameStatus(layers: readonly LayerFrame[], l: LayerFrame): { status: PairFrameStatus; partner: LayerFrame | null } {
  const ref = String(l.stack.find((i) => i.type === 'hlaePair')?.params.reference ?? '');
  if (!ref) return { status: 'empty', partner: null };
  if (ref === l.id) return { status: 'self', partner: null };
  const partner = layers.find((x) => x.id === ref) ?? null;
  if (!partner) return { status: 'missing', partner: null };
  if (l.frame?.heldFrom != null || partner.frame?.heldFrom != null) return { status: 'held', partner };
  return { status: 'ok', partner };
}
export const PAIR_STATUS_TEXT: Record<PairFrameStatus, string> = {
  ok: '',
  empty: 'Проход на белом не выбран: слой не рисуется (без пары альфы нет).',
  missing: 'Прохода на белом нет в кадре (удалён, выключен или вне интервала): слой не рисуется.',
  self: 'Проход на белом не может быть самим этим слоем.',
  held: 'Кадра одного из проходов нет в записи (пропуск): в этом кадре пара не сводится.',
};
