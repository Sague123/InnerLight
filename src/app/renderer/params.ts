import { getSpec, type NodeKind, type ParamSpec } from '../../core/registry.js';
import type { InstanceT, LayerT, ParamT, ProjectDoc, ShotT, ValueT } from '../../core/schema.js';

/** Путь параметра → описание: где он, его спец из реестра и текущее состояние (если задан). */
export interface ParamRef { path: string; shot: ShotT; layer?: LayerT; inst?: InstanceT; kind: NodeKind; type: string; name: string; spec?: ParamSpec; param?: ParamT }

export function paramRef(doc: ProjectDoc, path: string): ParamRef | null {
  const s = path.split('/');
  const shot = doc.shots.find((x) => x.id === s[1]);
  if (!shot || s.at(-2) !== 'params') return null;
  const name = s.at(-1)!;
  let kind: NodeKind, type: string, layer: LayerT | undefined, inst: InstanceT | undefined, params: Record<string, ParamT>;
  if (s[2] === 'post') {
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
  const out = { ...doc, shots: doc.shots.map((sh) => (sh.id === s[1] ? structuredClone(sh) : sh)) };
  const shot = out.shots.find((x) => x.id === s[1]);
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

/** Стартовые значения нового слоя из интерфейса (по умолчанию реестра текст в кадре слишком крупный). */
export function starterParams(type: string): Record<string, ValueT> {
  if (type === 'text3d') return { size: 0.4 };
  if (type === 'light') return { position: [2, 2, 4] };
  return {};
}
