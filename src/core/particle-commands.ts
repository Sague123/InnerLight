/**
 * Команды системы частиц → патчи. Каждая — одна команда и одна запись истории (undo считает обратные патчи сам).
 * Доступ Claude проверяет Store по путям патчей, как у любой команды; созданное (система, эмиттеры, модули) открывается
 * Claude в его задаче через `created`.
 */
import { makeInstance, makeLayer } from './defaults.js';
import { CommandError, compOf, layerOf, ownerCleanup, shotOf, type CompileCtx, type Compiled } from './commands.js';
import type { Patch } from './patch.js';
import { getSpec } from './registry.js';
import type { InstanceT, LayerT, ParamT, ProjectDoc, ShotT } from './schema.js';
import {
  emittersOf, EMITTER_TYPE, isEmitter, isSystem, modulesByStage, PARTICLE_COMMAND_TYPES, sortByStage, stageInsertIndex, stageOf, SYSTEM_TYPE,
  type NewEmitterT, type NewModuleT, type ParticleCommandT,
} from './particle-system.js';

export const isParticleCommand = (cmd: { type: string }): cmd is ParticleCommandT => PARTICLE_COMMAND_TYPES.has(cmd.type);

type Scene = Pick<ShotT, 'id' | 'layers'>;
/** Где лежит система: шот или композиция. base — путь её слоёв, at — чьё это место для прав Claude (как у остальных команд). */
interface Place { shot: Scene; base: string[]; at: (layer: string) => Compiled['where'] }
const placeIn = (doc: ProjectDoc, root: string, id: string): Place => (root === 'compositions'
  ? { shot: compOf(doc, id), base: ['compositions', id, 'layers'], at: () => ({ global: true }) }
  : { shot: shotOf(doc, id).shot, base: ['shots', id, 'layers'], at: (layer) => ({ shot: id, layer }) });
function placeOf(doc: ProjectDoc, cmd: { shot?: string | undefined; comp?: string | undefined }): Place {
  if (!cmd.shot === !cmd.comp) throw new CommandError('invalid', 'нужен либо shot, либо comp');
  return cmd.comp ? placeIn(doc, 'compositions', cmd.comp) : placeIn(doc, 'shots', cmd.shot!);
}

function systemOf(shot: Scene, id: string): { layer: LayerT; index: number } {
  const r = layerOf(shot, id);
  if (!isSystem(r.layer)) throw new CommandError('invalid', `слой «${id}» — не система частиц`);
  return r;
}
function emitterOf(shot: Scene, id: string): { layer: LayerT; index: number } {
  const r = layerOf(shot, id);
  if (!isEmitter(r.layer)) throw new CommandError('invalid', `слой «${id}» — не эмиттер частиц`);
  return r;
}

function newModule(m: NewModuleT, ctx: CompileCtx): InstanceT {
  if (!getSpec('module', m.type)) throw new CommandError('invalid', `неизвестный модуль частиц «${m.type}»`);
  const inst = makeInstance('module', m.id ?? ctx.newId('fx'), m.type, m.params ?? {});
  if (m.enabled === false) inst.enabled = false;
  return inst;
}

function newEmitter(e: NewEmitterT, parent: string | null, ctx: CompileCtx): LayerT {
  const l = makeLayer(e.id ?? ctx.newId('l'), EMITTER_TYPE, e.name, e.params ?? {});
  l.parent = parent;
  if (e.enabled === false) l.enabled = false;
  l.stack = sortByStage((e.modules ?? []).map((m) => newModule(m, ctx)));
  return l;
}

/** Новые id ключам и поведениям параметров (копия не делит id с оригиналом). */
function reParams(params: Record<string, ParamT>, ctx: CompileCtx): Record<string, ParamT> {
  return Object.fromEntries(Object.entries(params).map(([k, p]) => [k, { ...structuredClone(p), keys: p.keys.map((x) => ({ ...structuredClone(x), id: ctx.newId('k') })), behaviors: p.behaviors.map((b) => ({ ...structuredClone(b), id: ctx.newId('b') })) }]));
}
function cloneEmitter(l: LayerT, id: string, parent: string | null, name: string, ctx: CompileCtx): LayerT {
  return {
    ...structuredClone(l), id, parent, name, params: reParams(l.params, ctx),
    stack: l.stack.map((i) => ({ ...structuredClone(i), id: ctx.newId('fx'), params: reParams(i.params, ctx) })),
  };
}

/** Индекс слоя шота, после которого заканчивается система (последний её эмиттер или сама система). */
function systemEnd(shot: Scene, systemId: string): number {
  let end = shot.layers.findIndex((l) => l.id === systemId);
  shot.layers.forEach((l, i) => { if (l.parent === systemId && l.type === EMITTER_TYPE) end = Math.max(end, i); });
  return end;
}

const created = (base: string[], layers: LayerT[]) => layers.map((l) => [...base, l.id].join('/'));

function emitterTarget(doc: ProjectDoc, target: string) {
  const segs = target.split('/');
  const { shot, base, at } = placeIn(doc, segs[0]!, segs[1]!);
  const { layer } = emitterOf(shot, segs[3]!);
  return { layer, where: at(layer.id), stackPath: [...base, layer.id, 'stack'] };
}

export function compileParticle(doc: ProjectDoc, cmd: ParticleCommandT, ctx: CompileCtx): Compiled {
  switch (cmd.type) {
    case 'add_particle_system': {
      const { shot, base, at: where } = placeOf(doc, cmd);
      if (cmd.comp && compOf(doc, cmd.comp).kind !== '3d') throw new CommandError('invalid', 'частицы можно добавить только в 3D-композицию');
      const system = makeLayer(cmd.system.id ?? ctx.newId('l'), SYSTEM_TYPE, cmd.system.name, cmd.system.params ?? {});
      const emitters = cmd.emitters.map((e) => newEmitter(e, system.id, ctx));
      const at = Math.min(cmd.index ?? shot.layers.length, shot.layers.length);
      const patches: Patch[] = [system, ...emitters].map((value, i) => ({ op: 'insert', path: base, index: at + i, value }));
      return { patches, touched: [], created: created(base, [system, ...emitters]), where: where(system.id) };
    }
    case 'duplicate_particle_system': {
      const { shot, base, at: where } = placeOf(doc, cmd);
      const { layer } = systemOf(shot, cmd.system);
      const id = cmd.id ?? ctx.newId('l');
      const sys = cloneEmitter(layer, id, layer.parent, `${layer.name} копия`, ctx);
      const ems = emittersOf(shot, layer.id).map((e) => cloneEmitter(e, ctx.newId('l'), id, e.name, ctx));
      const at = systemEnd(shot, layer.id) + 1;
      const patches: Patch[] = [sys, ...ems].map((value, i) => ({ op: 'insert', path: base, index: at + i, value }));
      return { patches, touched: [], created: created(base, [sys, ...ems]), where: where(id) };
    }
    case 'remove_particle_system': {
      const { shot, base, at: where } = placeOf(doc, cmd);
      systemOf(shot, cmd.system);
      const gone = new Set([cmd.system, ...emittersOf(shot, cmd.system).map((e) => e.id)]);
      const patches: Patch[] = [];
      // чужие дети (не эмиттеры) отвязываются, как при remove_layer
      for (const l of shot.layers) if (l.parent && gone.has(l.parent) && !gone.has(l.id)) patches.push({ op: 'set', path: [...base, l.id, 'parent'], value: null });
      for (let i = shot.layers.length - 1; i >= 0; i--) if (gone.has(shot.layers[i]!.id)) patches.push({ op: 'remove', path: base, index: i });
      for (const id of gone) patches.push(...ownerCleanup(doc, [...base, id].join('/')));
      return { patches, touched: [], where: where(cmd.system) };
    }
    case 'add_emitter': {
      const { shot, base, at: where } = placeOf(doc, cmd);
      systemOf(shot, cmd.system);
      const em = newEmitter(cmd.emitter, cmd.system, ctx);
      const siblings = emittersOf(shot, cmd.system);
      const at = cmd.index !== undefined && cmd.index < siblings.length ? shot.layers.indexOf(siblings[cmd.index]!) : systemEnd(shot, cmd.system) + 1;
      return { patches: [{ op: 'insert', path: base, index: at, value: em }], touched: [], created: created(base, [em]), where: where(em.id) };
    }
    case 'duplicate_emitter': {
      const { shot, base, at: where } = placeOf(doc, cmd);
      const { layer, index } = emitterOf(shot, cmd.emitter);
      const copy = cloneEmitter(layer, cmd.id ?? ctx.newId('l'), layer.parent, `${layer.name} копия`, ctx);
      return { patches: [{ op: 'insert', path: base, index: index + 1, value: copy }], touched: [], created: created(base, [copy]), where: where(copy.id) };
    }
    case 'move_emitter': {
      const { shot, base, at: where } = placeOf(doc, cmd);
      const { layer, index: from } = emitterOf(shot, cmd.emitter);
      if (!layer.parent || !isSystem(shot.layers.find((l) => l.id === layer.parent))) throw new CommandError('invalid', 'эмиттер не в системе частиц — переставь слой командой move_layer');
      const siblings = emittersOf(shot, layer.parent);
      const to = Math.min(cmd.index, siblings.length - 1);
      if (siblings[to]!.id === layer.id) throw new CommandError('empty', 'эмиттер уже на этом месте');
      // место в слоях шота: на место соседа (после удаления исходного индексы правее сдвигаются на один)
      const target = shot.layers.indexOf(siblings[to]!);
      return { patches: [{ op: 'remove', path: base, index: from }, { op: 'insert', path: base, index: target, value: layer }], touched: [], where: where(layer.id) };
    }
    case 'add_module': {
      const { layer, where, stackPath } = emitterTarget(doc, cmd.target);
      const inst = newModule(cmd.module, ctx);
      const index = stageInsertIndex(layer.stack, inst.type, cmd.index);
      return { patches: [{ op: 'insert', path: stackPath, index, value: inst }], touched: [], created: [`${stackPath.join('/')}/${inst.id}`], where };
    }
    case 'duplicate_module': {
      const { layer, where, stackPath } = emitterTarget(doc, cmd.target);
      const index = layer.stack.findIndex((i) => i.id === cmd.item);
      if (index < 0) throw new CommandError('not_found', `модуль «${cmd.item}» не найден`);
      const src = layer.stack[index]!;
      if (!stageOf(src.type)) throw new CommandError('invalid', `«${src.type}» — не модуль частиц`);
      const copy: InstanceT = { ...structuredClone(src), id: ctx.newId('fx'), params: reParams(src.params, ctx) };
      return { patches: [{ op: 'insert', path: stackPath, index: index + 1, value: copy }], touched: [], created: [`${stackPath.join('/')}/${copy.id}`], where };
    }
    case 'move_module': {
      const { layer, where, stackPath } = emitterTarget(doc, cmd.target);
      const from = layer.stack.findIndex((i) => i.id === cmd.item);
      if (from < 0) throw new CommandError('not_found', `модуль «${cmd.item}» не найден`);
      const item = layer.stack[from]!;
      const stage = stageOf(item.type);
      if (!stage) throw new CommandError('invalid', `«${item.type}» — не модуль частиц`);
      const group = modulesByStage(layer.stack)[stage];
      const to = Math.min(cmd.index, group.length - 1);
      if (group[to]!.id === item.id) throw new CommandError('empty', 'модуль уже на этом месте');
      const target = layer.stack.indexOf(group[to]!);
      return { patches: [{ op: 'remove', path: stackPath, index: from }, { op: 'insert', path: stackPath, index: target, value: item }], touched: [], where };
    }
  }
}
