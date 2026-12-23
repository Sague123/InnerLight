/**
 * Второй вход эффекта — общий контракт Displacement Map, Track Matte, Difference Matte и сведения HLAE (пара чёрный/белый, окклюзия по глубине).
 *
 * Эффект с вторым входом читает картинку ДРУГОГО слоя той же сцены (шота или его локальной композиции):
 *  - в реестре тип помечен `fx.secondInput = { param, role }`, а параметр-ссылка — `ref: 'layer'` (инспектор рисует выбор слоя);
 *  - в документе ссылка — это id слоя в той же области (`shots/<id>` или `compositions/<id>`); путь не нужен, область общая;
 *  - картинка второго входа — то же время сцены и тот же размер кадра, что у владельца; слой читается вместе со своими эффектами;
 *  - слой-источник можно скрыть из кадра параметром `guide` («Только как источник»);
 *  - исполнитель получает вход готовой текстурой (premultiplied, rgba16f), порядок чтения фиксирован шейдером эффекта.
 * Ссылка может быть пустой, указывать на отсутствующий, выключенный, самого себя или замыкать цикл — тогда эффект тождественен,
 * а инспектору возвращается причина (`SecondInputStatus`). Файл — чистый TypeScript (без Node/DOM): им пользуются ядро, рендерер и UI.
 */
import { VISUAL } from './draw-order.js';
import { getSpec } from './registry.js';
import type { ProjectDoc } from './schema.js';

export type SecondInputRole = 'map' | 'matte';
export type SecondInputStatus = 'ok' | 'empty' | 'missing' | 'inactive' | 'self' | 'cycle';

/** Что нужно знать о слое: id, включён ли он и какие эффекты на нём стоят (с их ссылками). */
export interface ScopeLayer { id: string; enabled?: boolean; /** false — у слоя нет картинки (камера, свет, окружение): карты из него не получить. */ visual?: boolean; stack: readonly ScopeEffect[] }
/** Слои, у которых есть картинка (на них работают эффекты и их можно взять картой) — тот же набор, что рисует рендер: с плашкой, фигурой и композицией. */
export const IMAGE_LAYER_TYPES: ReadonlySet<string> = VISUAL;
export interface ScopeEffect { type: string; enabled?: boolean; ref: string }

export const secondInputOf = (type: string) => getSpec('effect', type)?.fx?.secondInput ?? null;
export const hasSecondInput = (type: string) => secondInputOf(type) !== null;

/** Для человека: почему второй вход не работает. */
export const SECOND_INPUT_STATUS_TEXT: Record<SecondInputStatus, string> = {
  ok: '',
  empty: 'Слой не выбран: эффект ничего не меняет.',
  missing: 'Выбранного слоя больше нет в этой сцене: эффект ничего не меняет. Выберите другой слой.',
  inactive: 'Выбранный слой выключен, не виден в этот момент или не имеет картинки: эффект ничего не меняет.',
  self: 'Нельзя брать картинку с того же слоя, на котором стоит эффект: эффект ничего не меняет.',
  cycle: 'Цикл: выбранный слой сам зависит от этого слоя через свои эффекты. Эффект ничего не меняет.',
};

/** Слои, на которые ссылаются эффекты слоя `id` (только включённые эффекты со вторым входом). */
const edges = (layers: readonly ScopeLayer[]) => {
  const out = new Map<string, Set<string>>();
  for (const l of layers) {
    const to = new Set<string>();
    for (const e of l.stack) if (e.enabled !== false && hasSecondInput(e.type) && e.ref) to.add(e.ref);
    out.set(l.id, to);
  }
  return out;
};

/** Достижим ли слой `to` из слоя `from` по ссылкам второго входа. */
export function reaches(layers: readonly ScopeLayer[], from: string, to: string): boolean {
  const g = edges(layers), seen = new Set<string>(), todo = [from];
  while (todo.length) {
    const x = todo.pop()!;
    if (x === to) return true;
    if (seen.has(x)) continue;
    seen.add(x);
    for (const n of g.get(x) ?? []) todo.push(n);
  }
  return false;
}

/**
 * Состояние ссылки эффекта. `owner` — слой, на котором стоит эффект (null — эффект поста шота); `active` — id слоёв, которые реально
 * есть в кадре в этот момент (включены и в своём интервале); без него считаются все слои области.
 */
export function secondInputStatus(layers: readonly ScopeLayer[], owner: string | null, ref: string, active?: ReadonlySet<string>): SecondInputStatus {
  if (!ref) return 'empty';
  const target = layers.find((l) => l.id === ref);
  if (!target) return 'missing';
  if (owner !== null && ref === owner) return 'self';
  if (owner !== null && reaches(layers, ref, owner)) return 'cycle';
  if (target.enabled === false || target.visual === false || (active && !active.has(ref))) return 'inactive';
  return 'ok';
}

/** Путь слоя, на который ссылается значение `reference` в патче по пути эффекта (для проверки прав Claude), иначе null. */
export function referencedLayerPath(effectPath: string, ref: unknown): string | null {
  if (typeof ref !== 'string' || !ref) return null;
  const m = /^((?:shots|compositions)\/[^/]+)\/(?:layers\/[^/]+\/stack|post)\/[^/]+(?:\/params\/reference(?:\/value)?)?$/.exec(effectPath);
  return m ? `${m[1]}/layers/${ref}` : null;
}

/** Разбор пути эффекта: область (шот или композиция), слой-владелец (null — пост) и id эффекта. */
export function parseEffectPath(path: string): { scope: string; owner: string | null; effect: string } | null {
  const l = /^((?:shots|compositions)\/[^/]+)\/layers\/([^/]+)\/stack\/([^/]+)/.exec(path);
  if (l) return { scope: l[1]!, owner: l[2]!, effect: l[3]! };
  const p = /^((?:shots|compositions)\/[^/]+)\/post\/([^/]+)/.exec(path);
  return p ? { scope: p[1]!, owner: null, effect: p[2]! } : null;
}

/** Слои области документа (шот: его локальная композиция, если она есть, иначе его слои; композиция — её слои). */
export function scopeDocLayers(doc: ProjectDoc, scope: string): ProjectDoc['shots'][number]['layers'] {
  const [kind, id] = scope.split('/');
  if (kind === 'compositions') return doc.compositions.find((c) => c.id === id)?.layers ?? [];
  const shot = doc.shots.find((s) => s.id === id);
  if (!shot) return [];
  return (shot.comp ? doc.compositions.find((c) => c.id === shot.comp)?.layers : undefined) ?? shot.layers;
}

const refOfParam = (p: { value?: unknown } | undefined) => (typeof p?.value === 'string' ? p.value : '');

/** Ссылка эффекта на слой-источник (у эффектов со вторым входом), иначе ''. */
export const referenceOf = (i: { type: string; params: Record<string, { value?: unknown }> }): string => (hasSecondInput(i.type) ? refOfParam(i.params.reference) : '');
/** Слои скопированы под новыми id: ссылки эффектов стека перевести на копии (ссылки наружу остаются как есть). Меняет stack на месте. */
export function remapReferences(stack: { type: string; params: Record<string, { value?: unknown }> }[], ids: ReadonlyMap<string, string>): void {
  for (const i of stack) { const to = ids.get(referenceOf(i)); if (to) i.params.reference!.value = to; }
}

/** Слои области в форме контракта (по документу, без учёта времени). */
export function scopeLayersOf(doc: ProjectDoc, scope: string): ScopeLayer[] {
  return scopeDocLayers(doc, scope).map((l) => ({
    id: l.id, enabled: l.enabled, visual: IMAGE_LAYER_TYPES.has(l.type),
    stack: l.stack.map((i) => ({ type: i.type, enabled: i.enabled, ref: refOfParam(i.params.reference as { value?: unknown } | undefined) })),
  }));
}

/** Состояние второго входа эффекта по его пути в документе — для инспектора, проверок и тестов. */
export function secondInputStatusAt(doc: ProjectDoc, effectPath: string): SecondInputStatus | null {
  const at = parseEffectPath(effectPath);
  if (!at) return null;
  const layers = scopeDocLayers(doc, at.scope);
  const inst = at.owner === null
    ? (doc.shots.find((s) => `shots/${s.id}` === at.scope)?.post ?? doc.compositions.find((c) => `compositions/${c.id}` === at.scope)?.post ?? []).find((i) => i.id === at.effect)
    : layers.find((l) => l.id === at.owner)?.stack.find((i) => i.id === at.effect);
  if (!inst || !hasSecondInput(inst.type)) return null;
  return secondInputStatus(scopeLayersOf(doc, at.scope), at.owner, refOfParam(inst.params.reference as { value?: unknown } | undefined));
}

/**
 * Предупреждения о ВЫБРАННОМ источнике (слой найден и работает, но результат может оказаться не тем, чего ждут). Ничего не подменяют и не
 * отключают — инспектор показывает текст рядом с выбором слоя.
 *  • у слоя-источника включены Motion Blur или Echo — в роли источника они не применяются (картинка берётся без размытия по времени и без эха);
 *  • у слоя-владельца есть Echo — слой-источник читается в текущий момент (эхо собирается из прошлых кадров самого слоя, не источника);
 *  • у слоя-владельца есть Motion Blur — до него источник читается в момент каждой выборки затвора, после него — в текущий момент;
 *  • Difference Matte: тот же файл, другой формат кадра, другое вписывание, прозрачность эталона.
 * Совпадает ли сама картинка эталона с плёнкой («чистый фон» против совсем другой сцены), документ не знает: это видно в режиме Alpha Matte.
 */
export interface SourceNote { level: 'warn' | 'info'; text: string }
export function secondInputNotesAt(doc: ProjectDoc, effectPath: string): SourceNote[] {
  const at = parseEffectPath(effectPath);
  if (!at || at.owner === null) return [];
  const layers = scopeDocLayers(doc, at.scope);
  const owner = layers.find((l) => l.id === at.owner);
  const inst = owner?.stack.find((i) => i.id === at.effect);
  if (!owner || !inst || !hasSecondInput(inst.type) || secondInputStatusAt(doc, effectPath) !== 'ok') return [];
  const ref = layers.find((l) => l.id === refOfParam(inst.params.reference as { value?: unknown } | undefined));
  if (!ref) return [];
  const notes: SourceNote[] = [];
  const warn = (text: string) => notes.push({ level: 'warn', text }), info = (text: string) => notes.push({ level: 'info', text });
  const on = (l: typeof owner, type: string) => l.stack.some((i) => i.type === type && i.enabled);
  if (on(ref, 'motionBlur') || on(ref, 'echo')) warn('У слоя-источника включены Motion Blur или Echo: в роли источника они не применяются — картинка берётся без размытия по времени и без эха.');
  if (on(owner, 'echo')) info('У слоя есть Echo: слой-источник читается в текущий момент, а не в моменты копий эха (эхо собирается из прошлых кадров самого слоя).');
  const mb = owner.stack.findIndex((i) => i.type === 'motionBlur' && i.enabled), me = owner.stack.findIndex((i) => i.id === at.effect);
  if (mb >= 0) info(me < mb ? 'Эффект стоит до Motion Blur: слой-источник читается в момент каждой выборки затвора.' : 'Эффект стоит после Motion Blur: слой-источник читается в текущий момент, по уже размытому кадру.');
  const mediaOf = (l: { type: string; source?: string | null }) => (l.type === 'media' && l.source?.startsWith('media:') ? doc.media.find((m) => m.id === l.source!.slice(6)) : undefined);
  const om = mediaOf(owner), rm = mediaOf(ref);
  // глубина записи читается числами — это умеет только окклюзия; для карты и матте картинки у такого слоя нет
  if (rm?.seq?.format === 'exr' && inst.type !== 'hlaeOcclusion') warn('Глубина EXR — это числа, а не картинка: как карта или матте она не читается, эффект ничего не меняет. Для неё есть «Окклюзия по глубине (HLAE)».');
  if (inst.type !== 'differenceMatte') return notes;
  if (om && rm) {
    if (om.id === rm.id) warn('Эталон — тот же файл, что и слой: разницы нет, слой станет прозрачным. Выберите слой с чистым фоном.');
    else if (Math.abs(om.w / om.h - rm.w / rm.h) > 0.02) warn(`Эталон другого формата (${rm.w}×${rm.h} против ${om.w}×${om.h}): картинки сравниваются в одних и тех же координатах кадра и не совпадут по границам.`);
    if (rm.alpha) warn('У эталона есть прозрачность: прозрачные места сравниваются как чёрные.');
  }
  const fit = (l: typeof owner) => String((l.params.fit as { value?: unknown } | undefined)?.value ?? '');
  if (om && rm && fit(owner) !== fit(ref)) warn('Режим вписывания у эталона отличается от слоя: объекты не совпадут по координатам.');
  return notes;
}
