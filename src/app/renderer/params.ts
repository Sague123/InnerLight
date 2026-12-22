import { getSpec, type NodeKind, type ParamSpec } from '../../core/registry.js';
import type { InstanceT, LayerT, ParamT, ProjectDoc, ShotT, ValueT } from '../../core/schema.js';
import { makeShot } from '../../core/defaults.js';

/** Путь параметра → описание: где он, его спец из реестра и текущее состояние (если задан). */
export interface ParamRef { path: string; shot: ShotT; layer?: LayerT; inst?: InstanceT; kind: NodeKind; type: string; name: string; spec?: ParamSpec; param?: ParamT }

export function paramRef(doc: ProjectDoc, path: string): ParamRef | null {
  const s = path.split('/');
  const composition = s[0] === 'compositions' ? doc.compositions.find((c) => c.id === s[1]) : undefined;
  const instance = composition ? doc.shots.find((x) => x.comp === composition.id) : undefined;
  const shot = composition
    ? { ...(instance ?? makeShot(composition.id, composition.name, { s: 0 }, { s: composition.duration }, doc.videoTracks[0]?.id ?? 'vt1')), start: { s: 0 }, end: { s: composition.duration }, layers: composition.layers, post: composition.post }
    : s[0] === 'shots' ? doc.shots.find((x) => x.id === s[1]) : undefined;
  if (!shot || s.at(-2) !== 'params') return null;
  const name = s.at(-1)!;
  let kind: NodeKind, type: string, layer: LayerT | undefined, inst: InstanceT | undefined, params: Record<string, ParamT>;
  if (s[2] === 'params' && s.length === 4) {
    kind = 'shot'; type = 'shot'; params = shot.params;
  } else if (s[2] === 'post') {
    inst = shot.post.find((i) => i.id === s[3]);
    if (!inst) return null;
    kind = 'effect'; type = inst.type; params = inst.params;
  } else {
    layer = shot.layers.find((l) => l.id === s[3]);
    if (!layer) return null;
    if (s[4] === 'stack') {
      inst = layer.stack.find((i) => i.id === s[5]);
      if (!inst) return null;
      const ls = getSpec('layer', layer.type);
      kind = (ls?.stack ?? []).find((k) => getSpec(k, inst!.type)) ?? 'effect';
      type = inst.type; params = inst.params;
    } else { kind = 'layer'; type = layer.type; params = layer.params; }
  }
  const spec = getSpec(kind, type)?.params[name];
  return { path, shot, ...(layer ? { layer } : {}), ...(inst ? { inst } : {}), kind, type, name, ...(spec ? { spec } : {}), ...(params[name] ? { param: params[name] } : {}) };
}

/**
 * Документ для предпросмотра перетаскивания (гизмо, графы): копия только по пути к параметру,
 * значение подставлено, ключи на время перетаскивания убраны. В Store ничего не пишется.
 */
export function previewDoc(doc: ProjectDoc, path: string, value: ValueT): ProjectDoc {
  const s = path.split('/');
  const out = { ...doc, shots: doc.shots.map((sh) => (s[0] === 'shots' && sh.id === s[1] ? structuredClone(sh) : sh)), compositions: doc.compositions.map((c) => (s[0] === 'compositions' && c.id === s[1] ? structuredClone(c) : c)) };
  const shot = s[0] === 'compositions' ? out.compositions.find((c) => c.id === s[1]) : out.shots.find((x) => x.id === s[1]);
  if (!shot) return doc;
  const name = s.at(-1)!;
  let params: Record<string, ParamT> | undefined;
  if (s[2] === 'post') params = shot.post.find((i) => i.id === s[3])?.params;
  else {
    const layer = shot.layers.find((l) => l.id === s[3]);
    params = s[4] === 'stack' ? layer?.stack.find((i) => i.id === s[5])?.params : layer?.params;
  }
  if (!params) return doc;
  const cur = params[name];
  params[name] = { value, keys: [], behaviors: cur?.behaviors ?? [], expr: cur?.expr ?? null };
  return out;
}

/** Какие слои можно создать прямо в композиции: свет и камера есть только у 3D. */
export const LOCAL_TYPES: Record<'2d' | '3d', readonly string[]> = { '2d': ['text3d', 'solid', 'shape'], '3d': ['text3d', 'solid', 'shape', 'light', 'camera'] };

/** Стартовые значения нового слоя из интерфейса (по умолчанию реестра текст в кадре слишком крупный). */
export function starterParams(type: string, comp?: { w: number; h: number }): Record<string, ValueT> {
  if (type === 'solid') return { color: '#2B3040', size: [comp?.w ?? 1920, comp?.h ?? 1080] };
  if (type === 'shape') { const s = Math.round((comp?.h ?? 1080) * 0.37); return { size: [s, s] }; }
  if (type === 'text3d') return { size: 0.4 };
  if (type === 'light') return { position: [2, 2, 4] };
  return {};
}

/** Свободный id слоя на основе base (детерминированно, без случайности). */
export function uniqueLayerId(doc: ProjectDoc, base: string): string {
  const taken = new Set([...doc.shots, ...doc.compositions].flatMap((s) => s.layers.map((l) => l.id)));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}${i}`)) i++;
  return `${base}${i}`;
}

/** Команды «добавить слой из интерфейса»: стартовые значения и, у частиц, рабочий набор модулей. */
export function addLayerCommands(doc: ProjectDoc, shot: string, type: string, name: string, index?: number): { id: string; commands: unknown[] } {
  const id = uniqueLayerId(doc, type === 'emitter' ? 'particles' : type === 'text3d' ? 'text' : type);
  const commands: unknown[] = [{ type: 'add_layer', shot, ...(index !== undefined ? { index } : {}), layer: { id, type, name, params: starterParams(type, doc.comp) } }];
  if (type === 'emitter') {
    const stack: [string, Record<string, ValueT>][] = [
      ['spawnRate', { rate: 300 }], ['shape', { kind: 'sphere', size: [0.5, 0.5, 0.5] }],
      ['init', { life: 1.5, speed: 0.8, spread: 180, size: 0.02 }], ['curl', { strength: 0.6 }], ['overLife', { sizeEnd: 0.3 }],
    ];
    for (const [t, params] of stack) commands.push({ type: 'add_stack', target: `shots/${shot}/layers/${id}`, item: { type: t, params } });
  }
  return { id, commands };
}
