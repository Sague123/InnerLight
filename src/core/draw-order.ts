/**
 * Порядок отрисовки слоёв сцены — одно правило для рендера и для проверки «можно ли собрать слои в композицию».
 *
 * Плоские слои «в кадре» до 3D-объектов в списке — фон (back), после — поверх (front); 3D-объекты (scene) спорят глубиной.
 * Слой с эффектами рисуется отдельно и кладётся поверх остальных (так было всегда, старые проекты не меняются).
 * Но если в сцене есть композиция со своим сведением (режим наложения или «Как дорожка»), слои сводятся строго по порядку:
 * иначе всё, что лежит над ней, оказалось бы под ней.
 */
import type { LayerFrame } from './evaluate.js';

/** Плоские слои: в кадре — пиксели, привязаны к камере; в сцене — плоскость в 3D. */
export const PLANES: ReadonlySet<string> = new Set(['media', 'solid', 'shape', 'text2d', 'comp', 'lightArcs']);
/** Слои, у которых есть картинка — на них работают эффекты. */
export const VISUAL: ReadonlySet<string> = new Set(['text3d', 'emitter', 'model', 'code', ...PLANES]);
/** Эффекты, ради которых слой рисуется отдельно (те же, что умеет цепочка рендера, — сверяет тест). */
export const LAYER_CHAIN_FX: ReadonlySet<string> = new Set(['glow', 'bloom', 'blur', 'zoomBlur', 'chromatic', 'goo', 'displace', 'flash', 'grade', 'grain', 'vignette', 'letterbox', 'glitch', 'mirror', 'pixelate', 'echo', 'chromaKey', 'colorKey', 'lumaKey', 'despill', 'matteRefine', 'deepGlow', 'lightStreaks', 'lightSweep', 'flashPro',
  'differenceMatte', 'trackMatte', 'shake', 'zoomPunch', 'directionalBlur', 'radialBlur', 'vectorMotionBlur', 'motionBlur', 'turbulentDisplace', 'waveWarp', 'ripple', 'bulgePinch', 'twirl', 'displacementMap']);
/** Эффекты, которые плоский 3D-текст рисует сам, по буквам. */
export const TEXT_NATIVE_FX: ReadonlySet<string> = new Set(['glow', 'blur', 'flash']);

type L = Pick<LayerFrame, 'id' | 'type' | 'params' | 'stack' | 'scene'>;

export const inFrame = (l: L) => PLANES.has(l.type) && l.params.space !== 'scene';
/** Объект 3D-сцены: плоские слои до него в списке — фон, после — поверх. */
export const inScene = (l: L) => l.type === 'text3d' || l.type === 'emitter' || l.type === 'model' || (PLANES.has(l.type) && l.params.space === 'scene');
/** Данные, а не картинка: глубина и маска потока лежат в композиции рядом с видео, но сами не рисуются. */
export const isData = (l: L) => l.type === 'media' && l.params.role !== undefined && l.params.role !== 'image';
/**
 * Слои-данные, которые читает эффект другого слоя или поста как картинку (карта, матте): маска записи нужна именно для этого.
 * Они рисуются отдельно, как «только источник». Окклюзия читает глубину сама — числами, а не картинкой.
 */
export function dataSources(layers: readonly L[], post: LayerFrame['stack'] = []): Set<string> {
  const refs = new Set([...layers.flatMap((l) => l.stack), ...post].filter((i) => i.type !== 'hlaeOcclusion').map((i) => i.params.reference));
  return new Set(layers.filter((l) => isData(l) && refs.has(l.id)).map((l) => l.id));
}
/** «Только как источник»: слой в кадр не кладётся, но рисуется отдельно — его читают эффекты других слоёв (второй вход). */
export const isGuide = (l: L) => l.params.guide === true;
/** Пара HLAE чёрный/белый на слое (запись на чёрном): включённый эффект hlaePair. */
export const pairOf = (l: L) => l.stack.find((i) => i.type === 'hlaePair') ?? null;
/** Окклюзия HLAE по записанной глубине на объекте: включённый эффект hlaeOcclusion. */
export const occlusionOf = (l: L) => l.stack.find((i) => i.type === 'hlaeOcclusion') ?? null;
/** Слою нужна цепочка эффектов (рисуется отдельно). */
export function needsChain(l: L): boolean {
  if (!VISUAL.has(l.type)) return false;
  if (isGuide(l)) return true; // «Только как источник»: рисуется отдельно, все эффекты — цепочкой
  const fx = l.stack.filter((i) => LAYER_CHAIN_FX.has(i.type));
  return fx.length > 0 && (l.type !== 'text3d' || l.params.geometry === 'extruded' || fx.some((i) => !TEXT_NATIVE_FX.has(i.type)));
}
const asTrack = (l: L) => l.type === 'comp' && inFrame(l) && l.params.mix === 'track';
/** Композиция со своим сведением: считается на экране, как видеодорожки, а не в свете сцены. */
export const ownBlend = (l: L) => l.type === 'comp' && ((l.params.blend ?? 'normal') !== 'normal' || asTrack(l));

export type DrawPass = 'back' | 'scene' | 'front';
export interface DrawItem<T extends L = LayerFrame> {
  l: T; pass: DrawPass; /** Рисуется отдельно и кладётся поверх предыдущих. */ solo: boolean; /** Сводится по экранным формулам дорожек (режим наложения, прозрачность). */ blend: boolean;
  /** Только источник: свой канал есть (его читают другие слои), в кадр не кладётся. */ guide?: boolean;
}

/** Слои с картинкой в порядке, в котором они ложатся в кадр: первый — самый нижний. */
export function drawOrder<T extends L>(layers: readonly T[], post: LayerFrame['stack'] = []): { items: DrawItem<T>[]; ordered: boolean; /** Нижний клип монтажа: он непрозрачен, как нижняя видеодорожка. */ bottom: T | null } {
  const back: DrawItem<T>[] = [], scene: DrawItem<T>[] = [], front: DrawItem<T>[] = [];
  // проход «на белом» пары рисуется отдельно (его читают), даже если сам он ещё и показан в кадре
  const partners = new Set(layers.map((l) => pairOf(l)?.params.reference).filter((r): r is string => typeof r === 'string' && !!r));
  const read = dataSources(layers, post);
  for (const l of layers) {
    if (!VISUAL.has(l.type) || (isData(l) && !read.has(l.id)) || l.scene === null) continue;
    const pass: DrawPass = !inFrame(l) ? 'scene' : scene.length ? 'front' : 'back';
    if (isGuide(l) || isData(l)) { ({ back, scene, front })[pass].push({ l, pass, solo: true, blend: false, guide: true }); continue; }
    // пара B/W и окклюзия по глубине сводятся с тем, что под ними — строго по порядку слоёв
    const own = ownBlend(l) || !!pairOf(l) || !!occlusionOf(l);
    ({ back, scene, front })[pass].push({ l, pass, solo: needsChain(l) || own || partners.has(l.id), blend: own });
  }
  const all = [...back, ...scene, ...front];
  // самый нижний клип без прозрачности и наложения сводить не с чем — он рисуется прямо в сцену (как нижняя дорожка монтажа)
  const low = all.find((x) => !x.guide), bottom = low && asTrack(low.l) ? low.l : null;
  if (low && bottom && (bottom.params.blend ?? 'normal') === 'normal' && Number(bottom.params.opacity ?? 1) >= 0.999) { low.blend = false; low.solo = needsChain(bottom); }
  const ordered = all.some((x) => x.blend);
  if (ordered) return { items: all, ordered, bottom };
  const index = new Map(layers.map((l, i) => [l.id, i]));
  return { items: [...all.filter((x) => !x.solo), ...all.filter((x) => x.solo).sort((a, b) => index.get(a.l.id)! - index.get(b.l.id)!)], ordered, bottom };
}
