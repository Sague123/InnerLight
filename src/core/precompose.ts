/**
 * «Создать прекомпозицию»: выделенные слои сцены или клипы монтажа становятся настоящей вложенной композицией.
 *
 * Ничего не запекается: слои переезжают со своими id, ключами, эффектами и поведениями. Сначала проверяются все ограничения;
 * если картинка или звук изменились бы, команда отказывает с перечислением причин и не меняет документ. Результат — обычные
 * патчи одной записи истории, поэтому один Undo возвращает всё на место.
 */
import { clipSpan } from './audio.js';
import { cameraPose } from './camera.js';
import { CommandError, compOf, layerOf, ownerCleanup, shotOf, type CommandT, type CompileCtx, type Compiled } from './commands.js';
import { makeLayer, makeShot } from './defaults.js';
import { drawOrder, inScene, VISUAL } from './draw-order.js';
import { referenceOf } from './second-input.js';
import { evalContext, evaluate, frameShot, type LayerFrame, type ShotFrame, onTrackClock } from './evaluate.js';
import type { Patch, Path } from './patch.js';
import type { AudioClipT, InstanceT, KeyT, LayerT, LocalAudioT, LocalCompositionT, ParamT, ProjectDoc, ShotT } from './schema.js';
import { getSpec } from './registry.js';
import { resolveTime, timeContext } from './time.js';

export type PrecomposeCommandT = Extract<CommandT, { type: 'precompose' }>;

const P = (...segs: (string | number)[]): Path => segs.map(String);
const EPS = 1e-6;
const animated = (p: ParamT | undefined) => !!p && (p.keys.length > 0 || p.behaviors.length > 0 || !!p.expr);
/** Параметры на времени сцены. У эффекта с часами трека ключи стоят на треке: при сборке они остаются как есть, вместе с метками. */
const fxParams = (stack: InstanceT[]): ParamT[] => stack.filter((i) => !onTrackClock(i)).flatMap((i) => Object.values(i.params));
const paramsOf = (l: { params: Record<string, ParamT>; stack?: InstanceT[] }): ParamT[] => [...Object.values(l.params), ...fxParams(l.stack ?? [])];
const quote = (names: string[]) => names.slice(0, 4).map((x) => `«${x}»`).join(', ') + (names.length > 4 ? ` и ещё ${names.length - 4}` : '');

/* ───────────── Общее: перенос сцены во время композиции ───────────── */

/** Ноль композиции: начало сцены или самый ранний ключ, если он стоит раньше (клип подрезан слева). */
function zeroOf(doc: ProjectDoc, params: ParamT[], start: number): number {
  const tc = timeContext(doc);
  return Math.min(start, ...params.flatMap((p) => p.keys.map((k) => resolveTime(tc, k.time))));
}

/** Ключи — в секунды от нуля композиции: внутри неё нет долей и меток клипа, моменты остаются теми же. */
function rebase(doc: ProjectDoc, params: ParamT[], zero: number) {
  const tc = timeContext(doc);
  for (const p of params) for (const k of p.keys as KeyT[]) k.time = { s: Math.max(0, resolveTime(tc, k.time) - zero) };
}

/** Слои шота → слои композиции (копии): ключи, интервалы и начало медиа переведены в её время. */
function rebaseLayers(doc: ProjectDoc, layers: LayerT[], start: number, zero: number): LayerT[] {
  return layers.map((l0) => {
    const l = structuredClone(l0);
    rebase(doc, paramsOf(l), zero);
    if (l.localRange) l.localRange = { start: Math.max(0, l.localRange.start - zero), end: l.localRange.end - zero };
    const from = start - zero + (l.localOrigin ?? 0);
    if (from) l.localOrigin = from; else delete l.localOrigin;
    return l;
  });
}

/** Перенос подписей «кто менял» и привязок макросов на новые пути. copies — старый путь остаётся, добавляется новый. */
function movePaths(doc: ProjectDoc, moves: [string, string][], copies: [string, string][] = []): Patch[] {
  const to = (path: string, list: [string, string][]) => { const m = list.find(([a]) => path === a || path.startsWith(`${a}/`)); return m ? m[1] + path.slice(m[0].length) : null; };
  const patches: Patch[] = [];
  for (const rec of ['owner', 'created'] as const) for (const [k, v] of Object.entries(doc.meta[rec])) {
    const next = to(k, moves);
    if (next) patches.push({ op: 'unset', path: P('meta', rec, k) }, { op: 'set', path: P('meta', rec, next), value: v });
  }
  for (const m of doc.macros) {
    const drives = m.drives.flatMap((d) => {
      const moved = to(d.path, moves), copy = to(d.path, copies);
      return [moved ? { ...d, path: moved } : d, ...(copy ? [{ ...d, path: copy }] : [])];
    });
    if (drives.length !== m.drives.length || drives.some((d, i) => d !== m.drives[i])) patches.push({ op: 'set', path: P('macros', m.id, 'drives'), value: drives });
  }
  return patches;
}

/** Содержимое шота — новой композицией; шот после этого — её экземпляр (или уходит, если его место займёт слой). */
export function shotToComposition(doc: ProjectDoc, shot: ShotT, id: string, name: string, kind: '2d' | '3d'): { comp: LocalCompositionT; lead: number; moves: [string, string][] } {
  const tc = timeContext(doc), start = resolveTime(tc, shot.start), end = resolveTime(tc, shot.end);
  const post = structuredClone(shot.post), own = fxParams(post);
  const zero = zeroOf(doc, [...shot.layers.flatMap(paramsOf), ...own], start);
  const layers = rebaseLayers(doc, shot.layers, start, zero);
  rebase(doc, own, zero);
  return {
    comp: {
      id, name, kind, w: doc.comp.w, h: doc.comp.h, fps: doc.comp.fps, duration: end - zero, background: '#14121c', layers, post,
      origin: { path: `shots/${shot.id}`, time: zero, lead: start - zero },
    },
    lead: start - zero,
    moves: [[`shots/${shot.id}/layers`, `compositions/${id}/layers`], [`shots/${shot.id}/post`, `compositions/${id}/post`]],
  };
}

/** Есть ли в слоях 3D-сцена: по этому выбирается вид композиции. */
const hasScene = (layers: LayerT[]) => layers.some((l) => ['text3d', 'emitter', 'particleSystem', 'model', 'light', 'environment', 'null'].includes(l.type) || (VISUAL.has(l.type) && l.params.space?.value === 'scene'));

/* ───────────── Команда ───────────── */

export const isPrecompose = (cmd: { type: string }): cmd is PrecomposeCommandT => cmd.type === 'precompose';

export function compilePrecompose(doc: ProjectDoc, cmd: PrecomposeCommandT, ctx: CompileCtx): Compiled {
  const n = [cmd.shot, cmd.comp, cmd.shots].filter((x) => x !== undefined).length;
  if (n !== 1 || (cmd.shots ? !!cmd.layers : !cmd.layers) || (!cmd.shots && cmd.audio?.length))
    throw new CommandError('invalid', 'precompose: укажи слои одного шота (shot + layers), слои композиции (comp + layers) или клипы монтажа (shots + audio)');
  return cmd.shots ? clips(doc, cmd, ctx) : layers(doc, cmd, ctx);
}

const refuse = (why: string[]) => { if (why.length) throw new CommandError('conflict', `Прекомпозиция не создана — картинка или звук изменились бы: ${why.join('; ')}`); };

/* ───────────── Слои одной сцены ───────────── */

function layers(doc: ProjectDoc, cmd: PrecomposeCommandT, ctx: CompileCtx): Compiled {
  const shot = cmd.shot ? shotOf(doc, cmd.shot).shot : null;
  if (shot?.comp) throw new CommandError('conflict', 'слои этого шота лежат в композиции — открой её и собери там');
  const host = shot ?? compOf(doc, cmd.comp!);
  const all = host.layers, base = shot ? `shots/${shot.id}` : `compositions/${host.id}`;
  const picked = new Set(cmd.layers!.map((id) => layerOf(host, id).layer.id));
  // система частиц — одно целое со своими эмиттерами
  for (const l of all) if (l.parent && picked.has(l.parent) && l.type === 'emitter') picked.add(l.id);
  const why: string[] = [];

  const helpers = all.filter((l) => l.type === 'camera' || l.type === 'light' || l.type === 'environment');
  const sel = all.filter((l) => picked.has(l.id) && !helpers.includes(l));
  if (!sel.some((l) => VISUAL.has(l.type))) throw new CommandError('empty', 'выдели хотя бы один слой с картинкой: камера, свет и окружение сами по себе не собираются');
  const adj = sel.filter((l) => l.type === 'adjustment');
  if (adj.length) why.push(`корректирующий слой ${quote(adj.map((l) => l.name))} действует на всю сцену — сними с него выделение, он останется над композицией`);

  /* связи между выделенным и остальным */
  const isIn = (id: string | null) => !!id && sel.some((l) => l.id === id);
  for (const l of sel) if (l.parent && !isIn(l.parent)) why.push(`«${l.name}» привязан к «${all.find((x) => x.id === l.parent)?.name ?? l.parent}», а он не выделен`);
  for (const l of all) if (!sel.includes(l) && isIn(l.parent)) why.push(`«${l.name}» привязан к «${all.find((x) => x.id === l.parent)!.name}», но сам не выделен`);
  for (const l of all) {
    const shape = l.type === 'emitter' ? l.stack.find((i) => i.enabled && i.type === 'shape' && i.params.kind?.value === 'text') : undefined;
    const name = shape?.params.source?.value;
    const src = typeof name === 'string' ? all.find((x) => x.id === name) ?? all.find((x) => x.name === name) : undefined;
    if (src && sel.includes(l) !== sel.includes(src)) why.push(`частицы «${l.name}» берут форму у текста «${src.name}» — выдели оба`);
    // второй вход эффекта (карта, матте, пара и глубина HLAE) — слой той же сцены: порознь они друг друга не увидят
    for (const i of l.stack) {
      const from = all.find((x) => x.id === referenceOf(i));
      if (from && from !== l && sel.includes(l) !== sel.includes(from)) why.push(`эффект «${getSpec('effect', i.type)?.label ?? i.type}» слоя «${l.name}» читает слой «${from.name}» — выдели оба`);
    }
    const tr = l.transition && all.find((x) => x.id === l.transition!.to);
    if (tr && sel.includes(l) !== sel.includes(tr)) why.push(`между «${l.name}» и «${tr.name}» переход — выдели оба`);
  }

  for (const i of host.post) { const from = sel.find((x) => x.id === referenceOf(i)); if (from) why.push(`эффект поста «${getSpec('effect', i.type)?.label ?? i.type}» читает слой «${from.name}» — выбери в нём другой слой или оставь этот снаружи`); }

  /* 3D: камера, свет, глубина */
  const val = (l: LayerT, k: string) => l.params[k]?.value;
  const is3d = (l: LayerT) => l.enabled && inScene(flat(l));
  const selScene = sel.filter(is3d), restScene = all.filter((l) => !sel.includes(l) && is3d(l));
  const cameras = helpers.filter((l) => l.type === 'camera'), lights = helpers.filter((l) => l.type === 'light'), envs = helpers.filter((l) => l.type === 'environment');
  // глубина резкости размывает кадр целиком: внутрь композиции она переедет, только если туда уходит вся картинка
  if (cameras.some((c) => c.enabled && (Number(val(c, 'aperture') ?? 0) > 0 || animated(c.params.aperture)))) {
    const left = all.filter((l) => !sel.includes(l) && l.enabled && VISUAL.has(l.type));
    if (left.length) why.push(`у камеры включена глубина резкости — выдели все слои сцены (не выделены ${quote(left.map((l) => l.name))}) или выключи её`);
    else if (!selScene.length) why.push('у камеры включена глубина резкости, а в сцене нет 3D-объектов — выключи её');
    else if (envs.some((l) => l.enabled && val(l, 'background') === true && val(l, 'hdri'))) why.push('у камеры включена глубина резкости, а фон — картинка окружения: он размывается вместе с объектами');
  }
  const deep = (stack: InstanceT[]) => stack.some((i) => i.enabled && i.type === 'blur' && i.params.byDepth?.value === true);
  if (deep(host.post) || all.some((l) => l.type === 'adjustment' && l.enabled && deep(l.stack))) why.push('размытие «По глубине» в посте сцены не увидит глубину внутри композиции — выключи его');
  let moved: LayerT[] = [], copied: LayerT[] = [];
  if (selScene.length) {
    const alone = !restScene.length;
    moved = alone ? [...cameras, ...lights] : [];
    copied = [...(alone ? [] : [...cameras, ...lights]), ...envs];
    for (const l of [...moved, ...copied]) if (l.parent && !(isIn(l.parent) || helpers.some((h) => h.id === l.parent))) why.push(`«${l.name}» привязан к другому слою`);
    if (envs.some((l) => l.enabled && val(l, 'ground') === true)) why.push('в окружении включена тень на полу — она общая для всей сцены');
    if (!alone) {
      const solid = (l: LayerT) => l.type === 'model' || val(l, 'geometry') === 'extruded' || val(l, 'lit') === true;
      if (selScene.some(solid) && restScene.some(solid) && lights.some((l) => l.enabled && val(l, 'castShadow') !== false && !['ambient', 'area'].includes(String(val(l, 'kind') ?? 'point'))))
        why.push(`объекты отбрасывают тени друг на друга — выдели все 3D-объекты (не выделены ${quote(restScene.map((l) => l.name))})`);
    }
  }
  refuse(why);

  /* композиция */
  const id = cmd.id ?? ctx.newId('comp'), item = cmd.item ?? ctx.newId('l');
  const copyIds = new Map(copied.map((l) => [l.id, ctx.newId(l.type === 'camera' ? 'cam' : 'l')]));
  const inside = all.filter((l) => sel.includes(l) || moved.includes(l) || copied.includes(l));
  const tc = timeContext(doc), parent = shot ? null : (host as LocalCompositionT);
  const start = shot ? resolveTime(tc, shot.start) : 0, end = shot ? resolveTime(tc, shot.end) : parent!.duration;
  // во вложенной композиции время то же, что у родительской, — ключи не трогаем
  const zero = shot ? zeroOf(doc, inside.flatMap(paramsOf), start) : 0;
  const o = parent?.origin;
  const salt = (l: LayerT) => l.salt ?? `${o?.path ?? base}/layers/${l.id}`;
  const body = (shot ? rebaseLayers(doc, inside, start, zero) : structuredClone(inside)).map((l, i) => {
    const src = inside[i]!, copy = copyIds.get(src.id);
    if (l.parent) l.parent = copyIds.get(l.parent) ?? l.parent;
    if (!copy) return l;
    // фон окружения остаётся у сцены-родителя, внутрь идут только отражения и свет
    if (l.type === 'environment') l.params.background = { value: false, keys: [], behaviors: [], expr: null };
    return { ...l, id: copy, salt: salt(src), stack: l.stack.map((it) => ({ ...it, id: ctx.newId('fx') })) };
  });
  const name = cmd.name ?? (sel.length === 1 ? sel[0]!.name : `Композиция ${doc.compositions.length + 1}`);
  const comp: LocalCompositionT = {
    id, name, kind: hasScene(sel) ? '3d' : '2d', w: parent?.w ?? doc.comp.w, h: parent?.h ?? doc.comp.h, fps: parent?.fps ?? doc.comp.fps,
    duration: end - zero, background: parent?.background ?? '#14121c', layers: body, post: [],
    origin: { path: o?.path ?? base, time: shot ? zero : o?.time ?? 0, lead: shot ? start - zero : o?.lead ?? 0 },
  };
  const instance: LayerT = { ...makeLayer(item, 'comp', name, { start: start - zero }), source: `comp:${id}` };

  /* место экземпляра: такое, чтобы порядок отрисовки не изменился */
  const gone = new Set([...sel, ...moved].map((l) => l.id));
  const rest = all.filter((l) => !gone.has(l.id));
  const top = all.findIndex((l) => l.id === sel.at(-1)!.id);
  const prefer = all.slice(0, top).filter((l) => !gone.has(l.id)).length;
  const index = placement(doc, host.id, !!shot, new Set(sel.map((l) => l.id)), rest, instance, prefer);
  if (index === null) {
    refuse([`${between(doc, host.id, !!shot, new Set(sel.map((l) => l.id)))} — порядок слоёв нарушился бы. Выдели и его или переставь слои рядом`]);
  }

  const path = P(...base.split('/'), 'layers');
  const patches: Patch[] = [];
  for (let i = all.length - 1; i >= 0; i--) if (gone.has(all[i]!.id)) patches.push({ op: 'remove', path, index: i });
  patches.push(
    { op: 'insert', path: P('compositions'), index: doc.compositions.length, value: comp },
    { op: 'insert', path, index: index!, value: instance },
    ...movePaths(doc, [...gone].map((x) => [`${base}/layers/${x}`, `compositions/${id}/layers/${x}`]), [...copyIds].map(([a, b]) => [`${base}/layers/${a}`, `compositions/${id}/layers/${b}`])),
  );
  return { patches, touched: [], created: [`compositions/${id}`, `${base}/layers/${item}`], where: shot ? { shot: shot.id } : { global: true } };
}

/** Слой без анимации, как его видит drawOrder. */
const flat = (l: LayerT): LayerFrame => ({
  id: l.id, type: l.type, name: l.name, parent: l.parent, source: l.source, params: Object.fromEntries(Object.entries(l.params).map(([k, p]) => [k, p.value])),
  stack: l.stack.filter((i) => i.enabled).map((i) => ({ id: i.id, type: i.type, params: {} })),
});

/**
 * Куда поставить экземпляр, чтобы кадр собрался в том же порядке. Порядок — настоящий, как у рендера (drawOrder), а у
 * 3D-объектов ещё и по удалённости от камеры; проверяется во многих моментах сцены. null — такого места нет.
 */
function placement(doc: ProjectDoc, host: string, isShot: boolean, sel: Set<string>, rest: LayerT[], instance: LayerT, prefer: number): number | null {
  const frames = sceneFrames(doc, host, isShot);
  const order = [...Array(rest.length + 1).keys()].sort((a, b) => Math.abs(a - prefer) - Math.abs(b - prefer) || b - a);
  const inst = flat(instance);
  const before = frames.map((f) => painted(f, f.layers, doc.comp.seed));
  return order.find((at) => frames.every((f, i) => {
    const shown = new Map(f.layers.map((l) => [l.id, l]));
    const picked = f.layers.filter((l) => sel.has(l.id));
    if (!picked.length) return true;
    const list = [...rest.slice(0, at), null, ...rest.slice(at)].flatMap((l) => (l === null ? [inst] : shown.has(l.id) ? [shown.get(l.id)!] : []));
    const inner = painted(f, picked, doc.comp.seed);
    const after = painted(f, list, doc.comp.seed).flatMap((id) => (id === inst.id ? inner : [id]));
    return after.length === before[i]!.length && after.every((id, k) => id === before[i]![k]);
  })) ?? null;
}

/** Что мешает: первый чужой слой, который рисуется между выделенными, и из-за чего. */
function between(doc: ProjectDoc, host: string, isShot: boolean, sel: Set<string>): string {
  for (const f of sceneFrames(doc, host, isShot)) {
    const order = painted(f, f.layers, doc.comp.seed), a = order.findIndex((id) => sel.has(id)), b = order.findLastIndex((id) => sel.has(id));
    const i = order.findIndex((id, k) => k > a && k < b && !sel.has(id));
    if (i < 0) continue;
    const l = (id: string) => f.layers.find((x) => x.id === id)!, x = l(order[i]!), lo = l(order.slice(0, i).findLast((id) => sel.has(id))!), hi = l(order.slice(i).find((id) => sel.has(id))!);
    const listed = f.layers.indexOf(x) > f.layers.indexOf(lo) && f.layers.indexOf(x) < f.layers.indexOf(hi);
    const fx = [x, lo, hi].some((k) => k.stack.length > 0) && !listed;
    return `«${x.name}» рисуется между «${lo.name}» и «${hi.name}»${listed ? '' : fx ? ' (слои с эффектами ложатся поверх остальных)' : ' (по удалённости от камеры)'}`;
  }
  return 'композиция со своим сведением изменила бы порядок остальных слоёв';
}

/** Слои в порядке, в котором они закрашивают кадр: 3D-объекты без эффектов — от дальних к ближним. */
function painted(f: ShotFrame, list: LayerFrame[], seed: number): string[] {
  const { items } = drawOrder(list);
  const pose = cameraPose(f.layers.find((l) => l.type === 'camera'), f.time, seed);
  const d = pose.target.map((x, i) => x - pose.position[i]!) as number[], len = Math.hypot(...d) || 1;
  const byId = new Map(f.layers.map((l) => [l.id, l]));
  const world = (l: LayerFrame, p: number[], hop = 0): number[] => {
    const up = l.parent && hop < 32 ? byId.get(l.parent) : undefined;
    if (!up) return p;
    const pos = vec(up.params.position), rot = vec(up.params.rotation).map((x) => (x * Math.PI) / 180), k = typeof up.params.scale === 'number' ? up.params.scale : 1;
    return world(up, rotateYXZ(p.map((x) => x * k), rot).map((x, i) => x + pos[i]!), hop + 1);
  };
  const depth = (l: LayerFrame) => { const p = world(l, vec(l.params.position)); return p.reduce((a, x, i) => a + (x - pose.position[i]!) * (d[i]! / len), 0); };
  const at = items.findIndex((x) => x.pass === 'scene' && !x.solo), group = items.filter((x) => x.pass === 'scene' && !x.solo);
  const sorted = group.map((x, i) => ({ x, i, z: Math.round(depth(x.l) * 1e4) / 1e4 })).sort((a, b) => b.z - a.z || a.i - b.i).map((x) => x.x);
  const out = items.filter((x) => !(x.pass === 'scene' && !x.solo));
  if (at >= 0) out.splice(at, 0, ...sorted);
  return out.map((x) => x.l.id);
}
const vec = (v: unknown): number[] => (Array.isArray(v) && v.length === 3 ? (v as number[]) : [0, 0, 0]);
/** Поворот точки: порядок YXZ, как у объектов сцены. */
function rotateYXZ([x = 0, y = 0, z = 0]: number[], [ax = 0, ay = 0, az = 0]: number[]): number[] {
  [x, y] = [x * Math.cos(az) - y * Math.sin(az), x * Math.sin(az) + y * Math.cos(az)];
  [y, z] = [y * Math.cos(ax) - z * Math.sin(ax), y * Math.sin(ax) + z * Math.cos(ax)];
  return [x * Math.cos(ay) + z * Math.sin(ay), y, -x * Math.sin(ay) + z * Math.cos(ay)];
}

/** Сцена в 33 моментах и у каждого ключа. Композиция без экземпляра на монтаже считается сама по себе. */
function sceneFrames(doc: ProjectDoc, host: string, isShot: boolean): ShotFrame[] {
  let d = doc, id = host, a: number, b: number;
  const tc = timeContext(doc);
  if (isShot) { const s = doc.shots.find((x) => x.id === host)!; a = resolveTime(tc, s.start); b = resolveTime(tc, s.end); }
  else {
    const c = compOf(doc, host);
    id = 'precompose-probe'; a = 0; b = c.duration;
    d = { ...doc, videoTracks: [{ id: 'vt', name: 'V', hidden: false, locked: false }], shots: [{ ...makeShot(id, 'probe', { s: 0 }, { s: b }, 'vt'), comp: host }] };
  }
  // скрытая дорожка не мешает проверке
  if (isShot) d = { ...doc, videoTracks: doc.videoTracks.map((t) => ({ ...t, hidden: false })) };
  const scene = isShot ? doc.shots.find((x) => x.id === host)!.layers : compOf(doc, host).layers;
  const times = [...Array(33).keys()].map((i) => a + ((b - a) * i) / 32);
  for (const l of scene) for (const p of [l.params.position, l.params.enabled]) for (const k of p?.keys ?? []) times.push(resolveTime(tc, k.time));
  for (const l of scene) if (l.localRange) times.push(l.localRange.start, (l.localRange.start + l.localRange.end) / 2);
  const ectx = evalContext(d);
  return [...new Set(times)].filter((t) => t >= a && t < b).flatMap((t) => { const f = frameShot(evaluate(d, t, ectx), id); return f ? [f] : []; });
}

/* ───────────── Клипы монтажа ───────────── */

function clips(doc: ProjectDoc, cmd: PrecomposeCommandT, ctx: CompileCtx): Compiled {
  const tc = timeContext(doc), why: string[] = [];
  const ids = new Set(cmd.shots!);
  const rank = new Map(doc.videoTracks.map((t, i) => [t.id, i]));
  const spanned = doc.shots.map((shot) => ({ shot, a: resolveTime(tc, shot.start), b: resolveTime(tc, shot.end), track: rank.get(shot.track)! }));
  const sel = [...ids].map((id) => { shotOf(doc, id); return spanned.find((x) => x.shot.id === id)!; }).sort((x, y) => x.track - y.track || x.a - y.a);
  const rest = spanned.filter((x) => !ids.has(x.shot.id));
  const hidden = (x: { track: number }) => doc.videoTracks[x.track]!.hidden;

  const extra = (cmd.audio ?? []).map((id) => { const c = doc.audio.find((a) => a.id === id); if (!c) throw new CommandError('not_found', `аудиоклип «${id}» не найден`); return c; });
  const linked = doc.audio.filter((a) => a.link !== null && ids.has(a.link));

  // один клип: он сам становится экземпляром — дорожка, место, переходы и связанный звук не трогаются
  if (sel.length === 1 && extra.every((a) => linked.includes(a))) {
    const { shot } = sel[0]!;
    if (shot.comp) throw new CommandError('conflict', 'этот клип уже композиция — двойной клик откроет её');
    return convertShot(doc, shot, cmd.id ?? ctx.newId('comp'), cmd.name ?? shot.name, hasScene(shot.layers) ? '3d' : '2d');
  }

  const start = Math.min(...sel.map((x) => x.a)), end = Math.max(...sel.map((x) => x.b));
  if (sel.some(hidden) && !sel.every(hidden)) why.push('часть клипов лежит на скрытой дорожке');
  for (const { shot } of sel) if (Object.values(shot.params).some((p) => p.expr)) why.push(`у клипа «${shot.name}» выражение на времени или прозрачности`);

  /* переходы: сосед встык на той же дорожке */
  const nextOf = (x: (typeof spanned)[number]) => spanned.find((y) => y !== x && y.track === x.track && Math.abs(y.a - x.b) <= EPS);
  for (const x of spanned) {
    const tr = x.shot.transition, next = tr && tr.type !== 'cut' ? nextOf(x) : undefined;
    if (next && ids.has(x.shot.id) !== ids.has(next.shot.id)) why.push(`между «${x.shot.name}» и «${next.shot.name}» переход — выдели оба клипа или убери его`);
  }

  /* место на дорожках: другие клипы должны остаться так же ниже или выше */
  const overlap = (x: { a: number; b: number }, y: { a: number; b: number }) => x.a < y.b - EPS && y.a < x.b - EPS;
  for (const s of sel) if ((s.shot.params.blend?.value ?? 'normal') !== 'normal' || animated(s.shot.params.blend)) {
    const under = rest.filter((u) => u.track < s.track && overlap(u, s) && !hidden(u));
    if (under.length) why.push(`«${s.shot.name}» смешивается с ${quote(under.map((u) => u.shot.name))} на дорожке ниже — выдели и его`);
  }
  const fits = (k: number) => !doc.videoTracks[k]!.locked && doc.videoTracks[k]!.hidden === hidden(sel[0]!)
    && !rest.some((u) => u.track === k && overlap(u, { a: start, b: end }))
    && rest.every((u) => hidden(u) || sel.every((s) => !overlap(u, s) || (u.track > s.track) === (u.track > k)));
  const own = [...new Set(sel.map((x) => x.track))].sort((a, b) => b - a);
  const track = [...own, ...doc.videoTracks.map((_, i) => i).filter((i) => !own.includes(i))].find(fits);
  if (track === undefined) {
    const between = rest.filter((u) => overlap(u, { a: start, b: end }) && own.some((k) => k === u.track) || (u.track > Math.min(...own) && u.track < Math.max(...own) && sel.some((s) => overlap(u, s))));
    why.push(`клипы стоят не подряд: ${between.length ? `между ними ${quote(between.map((u) => u.shot.name))}` : 'на дорожках нет места для общего клипа'} — выдели и их или перенеси на другую дорожку`);
  }

  /* звук */
  const sounds = [...new Set([...linked, ...extra])];
  const stay: AudioClipT[] = [], take: { c: AudioClipT; dur: number | null }[] = [];
  for (const c of sounds) {
    if (c.analysis || doc.grid.source === c.id) {
      // удары и сетка всего клипа строятся из этого файла: он нужен таймлайну
      if (extra.includes(c)) why.push(`«${c.name}» — трек с анализом: по нему идут сетка и реакции на удары, он должен остаться на таймлайне`);
      else stay.push(c);
      continue;
    }
    const m = doc.media.find((x) => x.file === c.file), len = c.dur ?? (cmd.audioDur?.[c.id] ?? m?.dur ?? NaN) - (c.dur === null ? c.in : 0);
    const { a, b } = clipSpan({ ...c, dur: Number.isNaN(len) ? null : len });
    if (Number.isNaN(len) && c.file) why.push(`длина звука «${c.name}» неизвестна — подрежь его справа, чтобы у клипа был конец`);
    else if (c.file && (a < start - 1e-3 || b > end + 1e-3)) why.push(`звук «${c.name}» выходит за выделенные клипы — подрежь его или выдели больше`);
    take.push({ c, dur: Number.isNaN(len) ? c.dur : len });
  }
  refuse(why);

  /* новые композиции: у каждого клипа своя, все вместе — в общей */
  const id = cmd.id ?? ctx.newId('comp'), item = cmd.item ?? ctx.newId('s');
  const zero = zeroOf(doc, sel.flatMap((x) => Object.values(x.shot.params)), start), lead = start - zero;
  const patches: Patch[] = [], comps: LocalCompositionT[] = [], moves: [string, string][] = [];
  const itemOf = new Map(sel.map((x) => [x.shot.id, ctx.newId('l')]));
  const body = sel.map(({ shot, a, b }): LayerT => {
    const lid = itemOf.get(shot.id)!;
    let source = shot.comp, pre = 0;
    if (!source) {
      const made = shotToComposition(doc, shot, ctx.newId('comp'), shot.name, hasScene(shot.layers) ? '3d' : '2d');
      comps.push(made.comp); moves.push(...made.moves);
      source = made.comp.id; pre = made.lead;
    }
    const params = structuredClone(shot.params), off = Number(params.timeOffset?.value ?? 0);
    delete params.timeOffset;
    rebase(doc, Object.values(params), zero);
    const l = makeLayer(lid, 'comp', shot.name, { mix: 'track', start: off + pre });
    Object.assign(l.params, params);
    const next = shot.transition && shot.transition.type !== 'cut' ? nextOf(spanned.find((x) => x.shot === shot)!) : undefined;
    moves.push([`shots/${shot.id}/params`, `compositions/${id}/layers/${lid}/params`]);
    return {
      ...l, source: `comp:${source}`, localRange: { start: a - zero, end: b - zero }, localOrigin: a - zero, salt: `shots/${shot.id}`,
      ...(next ? { transition: { to: itemOf.get(next.shot.id)!, ...structuredClone(shot.transition!) } } : {}),
    };
  });
  const audio = take.map(({ c, dur }): LocalAudioT => {
    const tr = doc.audioTracks.find((t) => t.id === c.track)!;
    return {
      id: c.id, name: c.name, file: c.file, role: c.role, offset: c.offset - zero, in: c.in, dur, fadeIn: c.fadeIn, fadeOut: c.fadeOut,
      gain: Math.min(4, c.gain * tr.gain), muted: c.muted || tr.muted, link: c.link && itemOf.has(c.link) ? itemOf.get(c.link)! : null,
    };
  });
  const name = cmd.name ?? `Композиция ${doc.compositions.length + 1}`;
  comps.push({
    id, name, kind: '2d', w: doc.comp.w, h: doc.comp.h, fps: doc.comp.fps, duration: end - zero, background: '#14121c', layers: body, post: [],
    ...(audio.length ? { audio } : {}), origin: { path: `compositions/${id}`, time: zero, lead },
  });
  const first = sel.reduce((x, y) => (y.a < x.a ? y : x)).shot, last = sel.reduce((x, y) => (y.b > x.b ? y : x)).shot;
  const instance: ShotT = { ...makeShot(item, name, structuredClone(first.start), structuredClone(last.end), doc.videoTracks[track!]!.id), comp: id };
  if (lead) instance.params.timeOffset = { value: lead, keys: [], behaviors: [], expr: null };

  comps.forEach((value, i) => patches.push({ op: 'insert', path: P('compositions'), index: doc.compositions.length + i, value }));
  for (let i = doc.shots.length - 1; i >= 0; i--) if (ids.has(doc.shots[i]!.id)) patches.push({ op: 'remove', path: P('shots'), index: i });
  patches.push({ op: 'insert', path: P('shots'), index: rest.filter((x) => x.a <= start).length, value: instance });
  for (const c of stay) patches.push({ op: 'set', path: P('audio', c.id, 'link'), value: item });
  for (let i = doc.audio.length - 1; i >= 0; i--) if (take.some((x) => x.c.id === doc.audio[i]!.id)) patches.push({ op: 'remove', path: P('audio'), index: i });
  patches.push(...movePaths(doc, moves));
  const movedKeys = (k: string) => moves.some(([a]) => k === a || k.startsWith(`${a}/`));
  for (const root of [...ids].map((x) => `shots/${x}`).concat(take.map((x) => `audio/${x.c.id}`)))
    patches.push(...ownerCleanup(doc, root).filter((p) => !movedKeys(p.path[2]!)));
  // папки и вложения браузера: на месте прежних клипов — новый
  for (const f of doc.browser.folders) if (f.items.some((x) => ids.has(x.replace(/^shot:/, '')) && x.startsWith('shot:')))
    patches.push({ op: 'set', path: P('browser', 'folders', f.id, 'items'), value: f.items.filter((x) => !(x.startsWith('shot:') && ids.has(x.slice(5)))) });
  for (let i = doc.browser.nests.length - 1; i >= 0; i--) { const n = doc.browser.nests[i]!; if (ids.has(n.parent) || ids.has(n.child)) patches.push({ op: 'remove', path: P('browser', 'nests'), index: i }); }
  return { patches, touched: [], created: [...comps.map((c) => `compositions/${c.id}`), `shots/${item}`], where: { global: true } };
}

/** Шот → экземпляр новой композиции на том же месте. */
export function convertShot(doc: ProjectDoc, shot: ShotT, id: string, name: string, kind: '2d' | '3d'): Compiled {
  const { comp, lead, moves } = shotToComposition(doc, shot, id, name, kind);
  const patches: Patch[] = [
    { op: 'set', path: P('shots', shot.id, 'layers'), value: [] },
    { op: 'set', path: P('shots', shot.id, 'post'), value: [] },
    { op: 'insert', path: P('compositions'), index: doc.compositions.length, value: comp },
    { op: 'set', path: P('shots', shot.id, 'comp'), value: id },
  ];
  if (lead) patches.push({ op: 'set', path: P('shots', shot.id, 'params', 'timeOffset'), value: { value: Number(shot.params.timeOffset?.value ?? 0) + lead, keys: [], behaviors: [], expr: null } });
  patches.push(...movePaths(doc, moves));
  return { patches, touched: [`shots/${shot.id}`], created: [`compositions/${id}`], where: { shot: shot.id } };
}
