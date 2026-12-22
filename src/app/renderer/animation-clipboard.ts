import { checkValue, getSpec, isAnimatable } from '../../core/registry.js';
import type { InstanceT, ParamT, ProjectDoc, ValueT } from '../../core/schema.js';
import { resolveTime, timeContext } from '../../core/time.js';
import { paramRef } from './params.js';
import { retime } from './timeline-math.js';

interface ParameterCopy {
  name: string;
  type: string;
  state: ParamT;
}

export type AnimationClipboard =
  | { kind: 'value'; type: string; value: ValueT }
  | { kind: 'parameters'; entries: ParameterCopy[]; includeValue: boolean; start: number }
  | { kind: 'stack'; items: InstanceT[]; start: number };

export function copyParameters(doc: ProjectDoc, paths: string[], includeValue: boolean): AnimationClipboard | null {
  const entries = paths.flatMap((path) => {
    const ref = paramRef(doc, path);
    if (!ref?.spec) return [];
    const state = ref.param ?? { value: ref.spec.default, keys: [], behaviors: [], expr: null };
    if (!includeValue && !state.keys.length && !state.behaviors.length && !state.expr) return [];
    return [{ name: ref.name, type: ref.spec.type, state }];
  });
  if (!entries.length) return null;
  const shot = paramRef(doc, paths[0]!)!.shot;
  return structuredClone({ kind: 'parameters', entries, includeValue, start: resolveTime(timeContext(doc), shot.start) });
}

function applyParameter(doc: ProjectDoc, path: string, src: ParamT, current: ParamT | undefined, includeValue: boolean, shift: number) {
  const tc = timeContext(doc);
  const commands: Record<string, unknown>[] = [];
  if (includeValue) commands.push({ type: 'set_param', target: path, value: src.value });
  if (src.keys.length || current?.keys.length) commands.push({
    type: 'set_keys', target: path,
    keys: src.keys.map(({ id: _id, time, ...key }) => ({
      ...key, time: shift ? retime(doc, time, resolveTime(tc, time) + shift) : time,
    })),
  });
  for (const behavior of current?.behaviors ?? []) commands.push({ type: 'remove_behavior', target: path, behavior: behavior.id });
  for (const { enabled, ...behavior } of src.behaviors) {
    commands.push({ type: 'add_behavior', target: path, behavior });
    if (!enabled) commands.push({ type: 'set_behavior', target: path, behavior: behavior.id, enabled });
  }
  if (src.expr || current?.expr) commands.push({ type: 'set_expr', target: path, expr: src.expr });
  return commands;
}

export function pasteParameters(doc: ProjectDoc, clip: AnimationClipboard, targets: string[], explicitPath?: string) {
  if (clip.kind !== 'parameters') return [];
  const explicit = explicitPath ? paramRef(doc, explicitPath) : null;
  if (explicitPath && (!explicit?.spec || clip.entries.length !== 1)) return [];
  return targets.flatMap((target) => clip.entries.flatMap((entry) => {
    const path = explicitPath ?? `${target}/params/${entry.name}`;
    const dest = explicit ?? paramRef(doc, path);
    if (!dest?.spec || dest.spec.type !== entry.type) return [];
    const spec = dest.spec;
    if ((clip.includeValue && checkValue(spec, entry.state.value)) || entry.state.keys.some((key) => checkValue(spec, key.v))) return [];
    if (!isAnimatable(dest.spec) && (entry.state.keys.length || entry.state.expr || entry.state.behaviors.length)) return [];
    const shift = resolveTime(timeContext(doc), dest.shot.start) - clip.start;
    return applyParameter(doc, path, entry.state, dest.param, clip.includeValue, shift);
  }));
}

export function pasteStack(doc: ProjectDoc, clip: AnimationClipboard, target: string) {
  if (clip.kind !== 'stack') return [];
  const [root, shotId, , layerId] = target.split('/');
  const comp = root === 'compositions' ? doc.compositions.find((c) => c.id === shotId) : undefined;
  const shot = comp ? { ...comp, start: { s: 0 } } : doc.shots.find((s) => s.id === shotId);
  const layer = layerId ? shot?.layers.find((l) => l.id === layerId) : undefined;
  if (!shot || (layerId && !layer)) return [];
  const kinds = layer ? getSpec('layer', layer.type)?.stack ?? [] : ['effect'] as const;
  const used = new Set((layer?.stack ?? shot.post).map((i) => i.id));
  const shift = resolveTime(timeContext(doc), shot.start) - clip.start;
  let serial = 0;
  return clip.items.flatMap((item) => {
    const kind = kinds.find((k) => getSpec(k, item.type));
    if (!kind) return [];
    let id: string;
    do { id = `pasteFx${++serial}`; } while (used.has(id));
    used.add(id);
    const commands: Record<string, unknown>[] = [{ type: 'add_stack', target, item: { type: item.type, id } }];
    if (!item.enabled) commands.push({ type: 'set_stack', target, item: id, enabled: false });
    for (const [name, state] of Object.entries(item.params)) {
      commands.push(...applyParameter(doc, `${target}/${layer ? 'stack' : 'post'}/${id}/params/${name}`, state, undefined, true, shift));
    }
    return commands;
  });
}
