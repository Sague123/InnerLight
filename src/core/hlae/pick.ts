/**
 * Точки привязки в редакторе: Depth Pick и Triangulation по импортированной записи → обычный слой «Опора» (null) в её
 * 3D-композиции. К опоре привязываются текст, фигура, частицы (parent) — и идут с записью при любом «Времени» экземпляра.
 *
 * Кадр — тот, что показан: камера и глубина берутся из кадра evaluate (LayerFrame.frame) — по интервалу показанного кадра
 * ведущего прохода и фазе, как и картинка. Ничего не угадывается молча:
 * - кадра глубины нет (пропуск в записи, показан соседний) — отказ, точки нет;
 * - строки камеры нет (держится соседняя поза) — отказ;
 * - режим и масштаб глубины не подтверждены человеком — точка предварительная (уверенность не выше «low»), это видно в имени;
 * - фаза не подтверждена — предупреждение.
 * Глубина — float из EXR как есть (без нормализации и тонмаппинга).
 *
 * Не реконструкция карты и не трекинг: одна неподвижная точка мира на одну опору.
 */
import type { LayerFrame } from '../evaluate.js';
import type { LayerT, LocalCompositionT, MediaT, ProjectDoc } from '../schema.js';
import { camTrackOf } from '../take.js';
import { depthPick, triangulate, type AnchorNull } from './anchor.js';
import { hfovToVfov, sourceToThree, type SourceCamera, type WorldTransform } from './coords.js';
import { encodingConfirmed, type DepthEncoding, type DepthFrame } from './depth.js';
import { issue } from './issues.js';
import type { Vec3 } from './math.js';

export interface TakeInComp {
  comp: LocalCompositionT;
  camera: { layer: LayerT; media: MediaT };
  depth: { layer: LayerT; media: MediaT } | null;
  world: WorldTransform;
  /** Кадр записи в пикселях (= размер композиции). */
  vp: { w: number; h: number };
}

/** Запись в композиции: камера с треком и (если есть) глубина. Строка — почему точку здесь не поставить. */
export function takeInComp(doc: ProjectDoc, compId: string): TakeInComp | string {
  const comp = doc.compositions.find((c) => c.id === compId);
  if (!comp) return 'Композиция не найдена';
  const media = new Map(doc.media.map((m) => [m.id, m]));
  const of = (l: LayerT) => (l.source?.startsWith('media:') ? media.get(l.source.slice(6)) : undefined);
  const camL = comp.layers.find((l) => l.type === 'camera' && l.enabled && of(l)?.kind === 'camtrack');
  const cam = camL && of(camL);
  if (!camL || !cam?.cam) return 'В композиции нет камеры с треком записи (.cam): точку привязки не поставить';
  const depL = comp.layers.find((l) => l.type === 'media' && l.params.role?.value === 'depth' && of(l)?.depth);
  const dep = depL && of(depL);
  return {
    comp, camera: { layer: camL, media: cam }, depth: depL && dep ? { layer: depL, media: dep } : null,
    world: { metersPerUnit: cam.cam.metersPerUnit, origin: cam.cam.origin }, vp: { w: comp.w, h: comp.h },
  };
}

/** Что показано в этот момент: кадр камеры (и её поза в Source), кадр глубины, кадр ведущего прохода. */
export interface PickFrame {
  display: number | null;
  camera: { index: number; held: boolean; source: SourceCamera };
  /** index — показанный (существующий) кадр; heldFrom — нужный кадр, которого нет в записи. */
  depth: { index: number; heldFrom: number | null } | null;
}

/** Кадр для точки из слоёв композиции в этот момент (evaluate). Строка — почему нельзя. */
export function pickFrame(t: TakeInComp, layers: readonly LayerFrame[]): PickFrame | string {
  const c = layers.find((l) => l.id === t.camera.layer.id);
  if (!c?.frame) return 'Камера записи в этот момент не показана (экземпляр за краем или слой выключен)';
  const tr = camTrackOf(t.camera.media);
  if (!tr) return 'Трек камеры ещё читается — подождите';
  const s = tr.at(c.frame.index);
  if (!s) return 'Нет позы камеры на этом кадре';
  const d = t.depth ? layers.find((l) => l.id === t.depth!.layer.id) : undefined;
  const lead = t.comp.sync?.display ? layers.find((l) => l.id === t.comp.sync!.display) : undefined;
  return {
    display: lead?.frame?.index ?? null,
    camera: { index: c.frame.index, held: s.held || c.frame.heldFrom !== null, source: s.camera },
    depth: d?.frame ? { index: d.frame.index, heldFrom: d.frame.heldFrom } : null,
  };
}

/** Кодировка глубины из описания медиа (в документе) — в виде, который понимает depthPick. */
export function encodingOf(m: MediaT): DepthEncoding | null {
  const d = m.depth;
  return d ? { kind: d.kind, channel: d.channel, pixelType: d.pixelType, mode: d.mode, modeSource: d.modeSource, scale: d.scale, scaleSource: d.scaleSource, clampMin: d.clampMin, clampMax: d.clampMax } : null;
}

/** Depth Pick в показанном кадре: px, py — пиксели кадра записи (0,0 — левый верхний угол). */
export function pickByDepth(t: TakeInComp, f: PickFrame, depth: DepthFrame | null, px: number, py: number, name?: string): AnchorNull {
  const enc = t.depth && encodingOf(t.depth.media);
  if (!t.depth || !enc) return rejected(t, name ?? 'Точка (глубина)', 'depth-pick', [f.display ?? f.camera.index], 'depth.none', 'В записи нет прохода глубины — поставьте точку триангуляцией (та же точка на 2+ кадрах)');
  if (!f.depth) return rejected(t, name ?? 'Точка (глубина)', 'depth-pick', [f.display ?? f.camera.index], 'depth.hidden', 'Глубина в этот момент не показана');
  // кадра глубины нет в записи: показан соседний, а камера — этого кадра; точку по чужой глубине не ставим
  if (f.depth.heldFrom !== null) return rejected(t, name ?? 'Точка (глубина)', 'depth-pick', [f.display ?? f.camera.index], 'depth.frame.missing', `Кадра глубины ${f.depth.heldFrom} нет в записи (пропуск) — по соседнему кадру точку не ставим. Возьмите соседний кадр или триангуляцию`);
  if (f.camera.held) return rejected(t, name ?? 'Точка (глубина)', 'depth-pick', [f.display ?? f.camera.index], 'cam.frame.missing', 'Строки камеры этого кадра нет в записи (держится соседняя поза) — возьмите соседний кадр');
  if (!depth) return rejected(t, name ?? 'Точка (глубина)', 'depth-pick', [f.display ?? f.camera.index], 'depth.frame.unread', 'Кадр глубины не прочитан');
  const a = depthPick({
    name, frame: f.display ?? f.camera.index, camera: f.camera.source, px, py, depth, encoding: enc, viewport: t.vp, world: t.world,
    depthRef: { index: f.depth.index, held: false, heldFrom: null }, cameraHeld: f.camera.held,
  });
  return withPhase(t, a);
}

/** Triangulation: та же неподвижная точка, отмеченная на 2+ показанных кадрах с движением камеры. */
export function pickByViews(t: TakeInComp, views: { f: PickFrame; px: number; py: number }[], name?: string): AnchorNull {
  const held = views.find((v) => v.f.camera.held);
  if (held) return rejected(t, name ?? 'Точка (триангуляция)', 'triangulation', views.map((v) => v.f.display ?? v.f.camera.index), 'tri.camera.held', `Кадр ${held.f.display ?? held.f.camera.index}: строки камеры нет в записи (держится соседняя поза) — отметьте точку на другом кадре`);
  const a = triangulate({ name, viewport: t.vp, world: t.world, views: views.map((v) => ({ frame: v.f.display ?? v.f.camera.index, camera: v.f.camera.source, px: v.px, py: v.py })) });
  return withPhase(t, a);
}

function withPhase(t: TakeInComp, a: AnchorNull): AnchorNull {
  if (t.comp.sync?.display && t.comp.sync.phaseSource === 'default' && a.label !== 'rejected') {
    a.issues.push(issue('warning', 'sync.phase.unconfirmed', 'Фаза записи не подтверждена (взято «начало»): если точка «плывёт» по картинке на движении камеры — выберите фазу в настройках записи'));
  }
  return a;
}

function rejected(t: TakeInComp, name: string, method: AnchorNull['method'], frames: number[], code: string, msg: string): AnchorNull {
  const nan: Vec3 = [NaN, NaN, NaN];
  return {
    kind: 'hlae.anchor', name, method, source: nan, position: nan, normal: null, frames, reprojection: { rmsPx: NaN, maxPx: NaN, perView: [] },
    consistency: [], encodingCheck: null, uncertainty: Infinity, confidence: 0, label: 'rejected', issues: [issue('error', code, msg)],
    layer: { type: 'null', name, params: { position: nan, rotation: [0, 0, 0], scale: 1 } },
  };
}

/** Точка предварительная: глубина без подтверждённой кодировки (и не проверена другим способом) или низкая уверенность. */
export const isProvisional = (a: AnchorNull) => a.label === 'low' || (a.method === 'depth-pick' && a.encodingCheck?.status === 'unconfirmed');

export type AttachKind = 'text3d' | 'shape' | 'emitter';
const ATTACH_NAMES: Record<AttachKind, string> = { text3d: 'Текст', shape: 'Фигура', emitter: 'Частицы' };

/**
 * Команды: опора (null) в композицию записи — над основным кадром (за игроками), и, если надо, объект, привязанный к ней.
 * Объект смотрит в камеру кадра, где поставлена точка (поворот можно поменять). Отказ — пустой список.
 */
/**
 * Команды опоры (и привязанного объекта). occlude — привязанный объект прячется за поверхностями записи по её глубине
 * (эффект hlaeOcclusion со ссылкой на слой глубины; работает, только когда кодировка глубины подтверждена).
 */
export function anchorCommands(doc: ProjectDoc, t: TakeInComp, a: AnchorNull, o: { id: string; attach?: { kind: AttachKind; id: string } | undefined; cameraAt?: Vec3; size?: number; occlude?: boolean }): unknown[] {
  if (a.label === 'rejected' || !a.position.every(Number.isFinite)) return [];
  // место: сразу над основным кадром (ведущий проход), т. е. под игроками — они закрывают объект
  const lead = t.comp.sync?.display ? t.comp.layers.findIndex((l) => l.id === t.comp.sync!.display) : -1;
  const index = lead >= 0 ? lead + 1 : t.comp.layers.length;
  const name = `${a.name}${isProvisional(a) ? ' · предварительная' : ''}`;
  const cmds: unknown[] = [{ type: 'add_local_layer', comp: t.comp.id, index, layer: { id: o.id, type: 'null', name, params: { position: round3(a.position) } } }];
  if (o.attach) {
    const { kind, id } = o.attach;
    const rot = o.cameraAt ? facing(a.position, o.cameraAt) : [0, 0, 0];
    const params: Record<string, unknown> = { position: [0, 0, 0] };
    const m = o.size ?? 0.5; // метры
    if (kind === 'shape') Object.assign(params, { space: 'scene', rotation: rot, kind: 'ellipse', size: [round(m * 100), round(m * 100)], fillColor: '#FF3BD4' });
    if (kind === 'text3d') Object.assign(params, { rotation: rot, size: round(m) });
    if (kind === 'emitter') Object.assign(params, { prewarm: 1.5 });
    cmds.push({ type: 'add_local_layer', comp: t.comp.id, index: index + 1, layer: { id, type: kind, name: `${ATTACH_NAMES[kind]} — ${a.name}`, parent: o.id, params } });
    // частицам без модулей нечего выпускать: небольшой фонтан в размер точки (правится как обычные модули)
    if (kind === 'emitter') for (const item of [
      { type: 'spawnRate', params: { rate: 60 } },
      { type: 'shape', params: { kind: 'sphere', size: [round(m * 0.3), round(m * 0.3), round(m * 0.3)] } },
      { type: 'init', params: { life: 1.2, lifeVar: 0.3, speed: round(m * 0.8), speedVar: 0.4, direction: [0, 1, 0], spread: 40, size: round(m * 0.08), sizeVar: 0.4, color: '#FF3BD4' } },
      { type: 'overLife', params: { sizeEnd: 0.3, fadeIn: 0.1, fadeOut: 0.5 } },
      { type: 'render', params: { mode: 'sprite', blend: 'add', softness: 0.4 } },
    ]) cmds.push({ type: 'add_stack', target: `compositions/${t.comp.id}/layers/${id}`, item });
    if (o.occlude && t.depth) cmds.push({ type: 'add_stack', target: `compositions/${t.comp.id}/layers/${id}`, item: { type: 'hlaeOcclusion', params: { reference: t.depth.layer.id } } });
  }
  void doc;
  return cmds;
}

/** Поворот (°, порядок XYZ three.js), при котором плоскость с нормалью +Z смотрит из точки p на камеру c. */
export function facing(p: Vec3, c: Vec3): Vec3 {
  const d = [c[0] - p[0], c[1] - p[1], c[2] - p[2]], n = Math.hypot(d[0]!, d[1]!, d[2]!) || 1;
  const [x, y, z] = [d[0]! / n, d[1]! / n, d[2]! / n];
  return round3([(Math.atan2(-y, z) * 180) / Math.PI, (Math.asin(Math.max(-1, Math.min(1, x))) * 180) / Math.PI, 0]);
}
const round = (x: number) => Math.round(x * 1000) / 1000;
const round3 = (v: readonly number[]): Vec3 => v.map((x) => Math.round(x * 1e6) / 1e6) as Vec3;

/** Положение камеры кадра в сцене (метры) — чтобы развернуть привязанный объект к ней. */
export const cameraScenePosition = (t: TakeInComp, f: PickFrame): Vec3 => sourceToThree(f.camera.source.position, t.world);

/** Размер привязанного объекта, метры: ~8 % высоты кадра на расстоянии точки от камеры кадра. */
export function objectSize(t: TakeInComp, f: PickFrame, p: Vec3): number {
  const c = cameraScenePosition(t, f), d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]);
  const vfov = hfovToVfov(f.camera.source.hfov, t.vp.w / t.vp.h);
  return Math.max(0.01, 2 * d * Math.tan((vfov * Math.PI) / 360) * 0.08);
}

/** Предварительная ли кодировка глубины в записи (для подсказки «подтвердите режим и масштаб»). */
export const depthUnconfirmed = (t: TakeInComp) => !!t.depth && !encodingConfirmed(encodingOf(t.depth.media)!);
