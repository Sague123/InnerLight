import { z } from 'zod';
import { makeLayer, makeProp, makeShot } from './defaults.js';
import { getAt, type Patch, type Path } from './patch.js';
import {
  Ease, Id, KeyTime, LayerType, MacroDrive, NoteStatus, Transition, Value,
  type AuthorT, type KeyT, type LayerT, type ProjectDoc, type PropT, type ShotT,
} from './schema.js';
import { keySec } from './time.js';

/* ───────────── Ошибки ───────────── */

export type ErrorCode = 'invalid' | 'not_found' | 'locked' | 'owner_conflict' | 'out_of_scope' | 'conflict' | 'empty';

export class CommandError extends Error {
  constructor(readonly code: ErrorCode, message: string, public index?: number) {
    super(message);
    this.name = 'CommandError';
  }
}

/* ───────────── Схемы команд ───────────── */

/** Путь к свойству: shots/<shot>/layers/<layer>/props/<prop> или shots/<shot>/camera/props/<prop>. */
const PropTarget = z.string().regex(/^shots\/[^/]+\/(layers\/[^/]+|camera)\/props\/[^/]+$/, 'target: путь к свойству');
const NewKey = z.object({ id: Id.optional(), time: KeyTime, v: Value, ease: Ease.optional() }).strict();

export const Command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('add_shot'), id: Id.optional(), name: z.string().max(200), start: z.number().min(0), end: z.number().positive() }).strict(),
  z.object({ type: z.literal('remove_shot'), shot: Id }).strict(),
  z.object({ type: z.literal('split_shot'), shot: Id, at: z.number().positive(), newId: Id.optional() }).strict(),
  z.object({ type: z.literal('set_shot_time'), shot: Id, start: z.number().min(0).optional(), end: z.number().positive().optional() }).strict(),
  z.object({ type: z.literal('set_transition'), shot: Id, transition: Transition.nullable() }).strict(),
  z.object({
    type: z.literal('add_layer'), shot: Id,
    layer: z.object({ id: Id.optional(), type: LayerType, name: z.string().max(200), source: z.string().max(500).nullable().optional(), params: z.record(z.string(), Value).optional() }).strict(),
  }).strict(),
  z.object({ type: z.literal('remove_layer'), shot: Id, layer: Id }).strict(),
  z.object({ type: z.literal('set_prop'), target: PropTarget, value: Value }).strict(),
  z.object({ type: z.literal('set_expr'), target: PropTarget, expr: z.string().max(2000).nullable() }).strict(),
  z.object({ type: z.literal('set_key'), target: PropTarget, key: NewKey }).strict(),
  z.object({ type: z.literal('move_key'), target: PropTarget, key: Id, time: KeyTime }).strict(),
  z.object({ type: z.literal('delete_key'), target: PropTarget, key: Id }).strict(),
  z.object({ type: z.literal('set_keys'), target: PropTarget, keys: z.array(NewKey).max(1000) }).strict(),
  z.object({
    type: z.literal('set_camera_rig'), shot: Id,
    handheld: z.object({ amp: z.number().min(0), freq: z.number().min(0), drift: z.number().min(0) }).partial().strict().optional(),
    focus: z.object({ target: z.string().nullable(), pull: z.number().min(0) }).partial().strict().optional(),
  }).strict(),
  z.object({ type: z.literal('add_push'), shot: Id, push: z.object({ id: Id.optional(), beat: z.number().min(0), strength: z.number().min(0).max(2) }).strict() }).strict(),
  z.object({ type: z.literal('remove_push'), shot: Id, push: Id }).strict(),
  z.object({ type: z.literal('set_post'), shot: Id, key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/), value: Value.nullable() }).strict(),
  z.object({
    type: z.literal('set_audio'),
    file: z.string().nullable().optional(), offset: z.number().optional(), bpm: z.number().min(20).max(400).optional(),
    downbeat: z.number().min(0).optional(), onsets: z.array(z.number().min(0)).optional(),
  }).strict(),
  z.object({
    type: z.literal('set_words'),
    words: z.array(z.object({ id: Id.optional(), t: z.number().min(0), d: z.number().positive(), text: z.string().max(200), accent: z.boolean().optional() }).strict()).max(5000),
  }).strict(),
  z.object({ type: z.literal('move_word'), word: Id, t: z.number().min(0), d: z.number().positive().optional() }).strict(),
  z.object({
    type: z.literal('set_macro'),
    macro: z.object({ id: Id.optional(), name: z.string().max(100).optional(), value: z.number().min(0).max(1).optional(), drives: z.array(MacroDrive).optional() }).strict(),
  }).strict(),
  z.object({ type: z.literal('remove_macro'), macro: Id }).strict(),
  z.object({ type: z.literal('add_note'), note: z.object({ id: Id.optional(), t: z.number().min(0), text: z.string().min(1).max(2000) }).strict() }).strict(),
  z.object({ type: z.literal('resolve_note'), note: Id, status: NoteStatus }).strict(),
]);

export type CommandT = z.infer<typeof Command>;
export type CommandType = CommandT['type'];

/* ───────────── Компиляция ───────────── */

export interface Where {
  shot?: string;
  layer?: string;
  /** Глобальные данные: аудио, слова, макросы. */
  global?: boolean;
  /** Заметки — разрешены в любом scope. */
  note?: boolean;
}

export interface Compiled {
  patches: Patch[];
  /** Пути свойств для авторства и замков (meta.owner). Пусто — не отслеживается. */
  touched: string[];
  /** Созданные сущности (шот, слой, толчок, макрос) — записываются в meta.created. */
  created?: string[];
  /** Удаляемые сущности — проверяются по meta.created и meta.owner. */
  removed?: string[];
  where: Where;
}

export interface CompileCtx {
  author: AuthorT;
  newId(prefix: string): string;
}

const P = (...segs: (string | number)[]): Path => segs.map(String);

function shotOf(doc: ProjectDoc, id: string): { shot: ShotT; index: number } {
  const index = doc.shots.findIndex((s) => s.id === id);
  if (index < 0) throw new CommandError('not_found', `шот «${id}» не найден`);
  return { shot: doc.shots[index]!, index };
}

function layerOf(shot: ShotT, id: string): { layer: LayerT; index: number } {
  const index = shot.layers.findIndex((l) => l.id === id);
  if (index < 0) throw new CommandError('not_found', `слой «${id}» в шоте «${shot.id}» не найден`);
  return { layer: shot.layers[index]!, index };
}

interface TargetInfo { segs: Path; shot: string; layer?: string; prop?: PropT }
function target(doc: ProjectDoc, t: string): TargetInfo {
  const segs = t.split('/');
  const { shot } = shotOf(doc, segs[1]!);
  let layer: string | undefined;
  if (segs[2] === 'layers') {
    layer = segs[3]!;
    layerOf(shot, layer);
  }
  const prop = getAt(doc, segs) as PropT | undefined;
  return { segs, shot: shot.id, ...(layer ? { layer } : {}), ...(prop ? { prop } : {}) };
}

function needProp(doc: ProjectDoc, t: string): TargetInfo & { prop: PropT } {
  const info = target(doc, t);
  if (!info.prop) throw new CommandError('not_found', `свойство «${t}» не найдено`);
  return info as TargetInfo & { prop: PropT };
}

const sortedIndex = (keys: KeyT[], doc: ProjectDoc, sec: number) =>
  keys.filter((k) => keySec(doc.audio, k.time) <= sec).length;

function ownerCleanup(doc: ProjectDoc, prefix: string): Patch[] {
  const hit = (k: string) => k === prefix || k.startsWith(prefix + '/');
  return [
    ...Object.keys(doc.meta.owner).filter(hit).map((k) => ({ op: 'unset' as const, path: P('meta', 'owner', k) })),
    ...Object.keys(doc.meta.created).filter(hit).map((k) => ({ op: 'unset' as const, path: P('meta', 'created', k) })),
  ];
}

function cloneShotContent(shot: ShotT, ctx: CompileCtx) {
  const camera = structuredClone(shot.camera);
  camera.pushes = camera.pushes.map((p) => ({ ...p, id: ctx.newId('push') }));
  const layers = shot.layers.map((l) => ({ ...structuredClone(l), id: ctx.newId('l') }));
  return { camera, layers };
}

const where = (shot: string, layer?: string): Where => (layer ? { shot, layer } : { shot });

export function compile(doc: ProjectDoc, cmd: CommandT, ctx: CompileCtx): Compiled {
  switch (cmd.type) {
    case 'add_shot': {
      const id = cmd.id ?? ctx.newId('s');
      const index = doc.shots.filter((s) => s.start <= cmd.start).length;
      return { patches: [{ op: 'insert', path: P('shots'), index, value: makeShot(id, cmd.name, cmd.start, cmd.end) }], touched: [], created: [`shots/${id}`], where: where(id) };
    }
    case 'remove_shot': {
      const { index } = shotOf(doc, cmd.shot);
      return {
        patches: [{ op: 'remove', path: P('shots'), index }, ...ownerCleanup(doc, `shots/${cmd.shot}`)],
        touched: [],
        removed: [`shots/${cmd.shot}`],
        where: where(cmd.shot),
      };
    }
    case 'split_shot': {
      const { shot, index } = shotOf(doc, cmd.shot);
      if (!(cmd.at > shot.start && cmd.at < shot.end)) throw new CommandError('invalid', `точка разреза ${cmd.at} вне шота ${shot.id}`);
      const id = cmd.newId ?? ctx.newId('s');
      const second: ShotT = { ...makeShot(id, `${shot.name} (2)`, cmd.at, shot.end), transition: structuredClone(shot.transition), post: structuredClone(shot.post), ...cloneShotContent(shot, ctx) };
      return {
        patches: [
          { op: 'set', path: P('shots', shot.id, 'end'), value: cmd.at },
          { op: 'set', path: P('shots', shot.id, 'transition'), value: null },
          { op: 'insert', path: P('shots'), index: index + 1, value: second },
        ],
        touched: [`shots/${shot.id}/end`, `shots/${shot.id}/transition`],
        created: [`shots/${id}`],
        where: where(shot.id),
      };
    }
    case 'set_shot_time': {
      const { shot } = shotOf(doc, cmd.shot);
      const patches: Patch[] = [];
      const touched: string[] = [];
      if (cmd.start !== undefined) { patches.push({ op: 'set', path: P('shots', shot.id, 'start'), value: cmd.start }); touched.push(`shots/${shot.id}/start`); }
      if (cmd.end !== undefined) { patches.push({ op: 'set', path: P('shots', shot.id, 'end'), value: cmd.end }); touched.push(`shots/${shot.id}/end`); }
      if (!patches.length) throw new CommandError('empty', 'set_shot_time без start и end');
      return { patches, touched, where: where(shot.id) };
    }
    case 'set_transition': {
      shotOf(doc, cmd.shot);
      return { patches: [{ op: 'set', path: P('shots', cmd.shot, 'transition'), value: cmd.transition }], touched: [`shots/${cmd.shot}/transition`], where: where(cmd.shot) };
    }
    case 'add_layer': {
      const { shot } = shotOf(doc, cmd.shot);
      const id = cmd.layer.id ?? ctx.newId('l');
      const layer = makeLayer(id, cmd.layer.type, cmd.layer.name);
      layer.source = cmd.layer.source ?? null;
      layer.params = cmd.layer.params ?? {};
      return { patches: [{ op: 'insert', path: P('shots', shot.id, 'layers'), index: shot.layers.length, value: layer }], touched: [], created: [`shots/${shot.id}/layers/${id}`], where: where(shot.id, id) };
    }
    case 'remove_layer': {
      const { shot } = shotOf(doc, cmd.shot);
      const { index } = layerOf(shot, cmd.layer);
      const pre = `shots/${shot.id}/layers/${cmd.layer}`;
      return { patches: [{ op: 'remove', path: P('shots', shot.id, 'layers'), index }, ...ownerCleanup(doc, pre)], touched: [], removed: [pre], where: where(shot.id, cmd.layer) };
    }
    case 'set_prop': {
      const t = target(doc, cmd.target);
      const patches: Patch[] = t.prop
        ? [{ op: 'set', path: [...t.segs, 'value'], value: cmd.value }]
        : [{ op: 'set', path: t.segs, value: makeProp(cmd.value) }];
      return { patches, touched: [cmd.target], where: where(t.shot, t.layer) };
    }
    case 'set_expr': {
      const t = needProp(doc, cmd.target);
      return { patches: [{ op: 'set', path: [...t.segs, 'expr'], value: cmd.expr }], touched: [cmd.target], where: where(t.shot, t.layer) };
    }
    case 'set_key': {
      const t = target(doc, cmd.target);
      const patches: Patch[] = [];
      let keys: KeyT[] = t.prop?.keys ?? [];
      if (!t.prop) { patches.push({ op: 'set', path: t.segs, value: makeProp(cmd.key.v) }); keys = []; }
      const id = cmd.key.id ?? ctx.newId('k');
      const existing = keys.findIndex((k) => k.id === id);
      if (existing >= 0) {
        patches.push({ op: 'remove', path: [...t.segs, 'keys'], index: existing });
        keys = keys.filter((_, i) => i !== existing);
      }
      const key: KeyT = { id, time: cmd.key.time, v: cmd.key.v, ease: cmd.key.ease ?? 'ease' };
      patches.push({ op: 'insert', path: [...t.segs, 'keys'], index: sortedIndex(keys, doc, keySec(doc.audio, key.time)), value: key });
      return { patches, touched: [cmd.target], where: where(t.shot, t.layer) };
    }
    case 'move_key': {
      const t = needProp(doc, cmd.target);
      const i = t.prop.keys.findIndex((k) => k.id === cmd.key);
      if (i < 0) throw new CommandError('not_found', `ключ «${cmd.key}» не найден`);
      const rest = t.prop.keys.filter((_, j) => j !== i);
      const moved = { ...t.prop.keys[i]!, time: cmd.time };
      return {
        patches: [
          { op: 'remove', path: [...t.segs, 'keys'], index: i },
          { op: 'insert', path: [...t.segs, 'keys'], index: sortedIndex(rest, doc, keySec(doc.audio, cmd.time)), value: moved },
        ],
        touched: [cmd.target],
        where: where(t.shot, t.layer),
      };
    }
    case 'delete_key': {
      const t = needProp(doc, cmd.target);
      const i = t.prop.keys.findIndex((k) => k.id === cmd.key);
      if (i < 0) throw new CommandError('not_found', `ключ «${cmd.key}» не найден`);
      return { patches: [{ op: 'remove', path: [...t.segs, 'keys'], index: i }], touched: [cmd.target], where: where(t.shot, t.layer) };
    }
    case 'set_keys': {
      const t = target(doc, cmd.target);
      const keys: KeyT[] = cmd.keys
        .map((k) => ({ id: k.id ?? ctx.newId('k'), time: k.time, v: k.v, ease: k.ease ?? 'ease' }))
        .sort((a, b) => keySec(doc.audio, a.time) - keySec(doc.audio, b.time));
      if (new Set(keys.map((k) => k.id)).size !== keys.length) throw new CommandError('invalid', 'повторяющиеся id ключей');
      const patches: Patch[] = t.prop
        ? [{ op: 'set', path: [...t.segs, 'keys'], value: keys }]
        : [{ op: 'set', path: t.segs, value: { ...makeProp(keys[0]?.v ?? 0), keys } }];
      return { patches, touched: [cmd.target], where: where(t.shot, t.layer) };
    }
    case 'set_camera_rig': {
      const { shot } = shotOf(doc, cmd.shot);
      const patches: Patch[] = [];
      const touched: string[] = [];
      for (const [group, vals] of [['handheld', cmd.handheld], ['focus', cmd.focus]] as const) {
        if (!vals) continue;
        for (const [k, v] of Object.entries(vals)) {
          if (v === undefined) continue;
          patches.push({ op: 'set', path: P('shots', shot.id, 'camera', group, k), value: v });
          touched.push(`shots/${shot.id}/camera/${group}/${k}`);
        }
      }
      if (!patches.length) throw new CommandError('empty', 'set_camera_rig без изменений');
      return { patches, touched, where: where(shot.id) };
    }
    case 'add_push': {
      const { shot } = shotOf(doc, cmd.shot);
      const id = cmd.push.id ?? ctx.newId('push');
      const index = shot.camera.pushes.filter((p) => p.beat <= cmd.push.beat).length;
      return { patches: [{ op: 'insert', path: P('shots', shot.id, 'camera', 'pushes'), index, value: { id, beat: cmd.push.beat, strength: cmd.push.strength } }], touched: [], created: [`shots/${shot.id}/camera/pushes/${id}`], where: where(shot.id) };
    }
    case 'remove_push': {
      const { shot } = shotOf(doc, cmd.shot);
      const index = shot.camera.pushes.findIndex((p) => p.id === cmd.push);
      if (index < 0) throw new CommandError('not_found', `толчок «${cmd.push}» не найден`);
      const pre = `shots/${shot.id}/camera/pushes/${cmd.push}`;
      return { patches: [{ op: 'remove', path: P('shots', shot.id, 'camera', 'pushes'), index }, ...ownerCleanup(doc, pre)], touched: [], removed: [pre], where: where(shot.id) };
    }
    case 'set_post': {
      const { shot } = shotOf(doc, cmd.shot);
      const has = Object.prototype.hasOwnProperty.call(shot.post, cmd.key);
      let patches: Patch[];
      if (cmd.value === null) {
        if (!has) throw new CommandError('not_found', `в посте шота нет «${cmd.key}»`);
        patches = [{ op: 'unset', path: P('shots', shot.id, 'post', cmd.key) }];
      } else patches = [{ op: 'set', path: P('shots', shot.id, 'post', cmd.key), value: cmd.value }];
      return { patches, touched: [`shots/${shot.id}/post/${cmd.key}`], where: where(shot.id) };
    }
    case 'set_audio': {
      const patches: Patch[] = [];
      const touched: string[] = [];
      for (const k of ['file', 'offset', 'bpm', 'downbeat', 'onsets'] as const) {
        if (cmd[k] === undefined) continue;
        patches.push({ op: 'set', path: P('audio', k), value: cmd[k] });
        touched.push(`audio/${k}`);
      }
      if (!patches.length) throw new CommandError('empty', 'set_audio без изменений');
      return { patches, touched, where: { global: true } };
    }
    case 'set_words': {
      const words = cmd.words
        .map((w) => ({ id: w.id ?? ctx.newId('w'), t: w.t, d: w.d, text: w.text, accent: w.accent ?? false }))
        .sort((a, b) => a.t - b.t);
      return { patches: [{ op: 'set', path: P('audio', 'words'), value: words }], touched: ['audio/words'], where: { global: true } };
    }
    case 'move_word': {
      if (!doc.audio.words.some((w) => w.id === cmd.word)) throw new CommandError('not_found', `слово «${cmd.word}» не найдено`);
      const patches: Patch[] = [{ op: 'set', path: P('audio', 'words', cmd.word, 't'), value: cmd.t }];
      if (cmd.d !== undefined) patches.push({ op: 'set', path: P('audio', 'words', cmd.word, 'd'), value: cmd.d });
      return { patches, touched: [`audio/words/${cmd.word}`], where: { global: true } };
    }
    case 'set_macro': {
      const m = cmd.macro;
      const existing = m.id ? doc.macros.find((x) => x.id === m.id) : undefined;
      if (existing) {
        const patches: Patch[] = [];
        for (const k of ['name', 'value', 'drives'] as const)
          if (m[k] !== undefined) patches.push({ op: 'set', path: P('macros', existing.id, k), value: m[k] });
        if (!patches.length) throw new CommandError('empty', 'set_macro без изменений');
        return { patches, touched: [`macros/${existing.id}`], where: { global: true } };
      }
      const id = m.id ?? ctx.newId('m');
      const macro = { id, name: m.name ?? 'Макрос', value: m.value ?? 0.5, drives: m.drives ?? [] };
      return { patches: [{ op: 'insert', path: P('macros'), index: doc.macros.length, value: macro }], touched: [], created: [`macros/${id}`], where: { global: true } };
    }
    case 'remove_macro': {
      const index = doc.macros.findIndex((x) => x.id === cmd.macro);
      if (index < 0) throw new CommandError('not_found', `макрос «${cmd.macro}» не найден`);
      return { patches: [{ op: 'remove', path: P('macros'), index }, ...ownerCleanup(doc, `macros/${cmd.macro}`)], touched: [], removed: [`macros/${cmd.macro}`], where: { global: true } };
    }
    case 'add_note': {
      const id = cmd.note.id ?? ctx.newId('n');
      const note = { id, t: cmd.note.t, text: cmd.note.text, status: 'open' as const, author: ctx.author };
      return { patches: [{ op: 'insert', path: P('notes'), index: doc.notes.length, value: note }], touched: [], where: { note: true } };
    }
    case 'resolve_note': {
      if (!doc.notes.some((n) => n.id === cmd.note)) throw new CommandError('not_found', `заметка «${cmd.note}» не найдена`);
      return { patches: [{ op: 'set', path: P('notes', cmd.note, 'status'), value: cmd.status }], touched: [], where: { note: true } };
    }
  }
}
