import { defaultParams, makeInstance, makeParam } from './defaults.js';
import { checkValue, getSpec, isAnimatable } from './registry.js';
import { Project, SCHEMA_VERSION, type BehaviorT, type InstanceT, type LayerT, type ParamT, type ProjectDoc, type ShotT, type ValueT } from './schema.js';
import { ProjectV1, type ProjectV1Doc } from './schema-v1.js';
import { ProjectV2, type ProjectV2Doc } from './schema-v2.js';
import { ProjectV3, type ProjectV3Doc, type ShotV3T } from './schema-v3.js';
import { ProjectV4, type ProjectV4Doc } from './schema-v4.js';
import { hexToRgb, keyerToScreen, rgbToHex } from './keying/color.js';

export class MigrationError extends Error {
  override name = 'MigrationError';
}

export interface MigrationResult<D = ProjectDoc> {
  doc: D;
  /** Что не удалось перенести без потерь — показывается человеку после открытия проекта. */
  warnings: string[];
}

type V1Shot = ProjectV1Doc['shots'][number];
type V1Layer = V1Shot['layers'][number];
type V1Prop = V1Layer['props'][string];

const toParam = (p: V1Prop): ParamT => ({
  value: p.value,
  keys: p.keys.map((k) => ({ id: k.id, time: k.time, v: k.v, ease: k.ease })),
  behaviors: [],
  expr: p.expr,
});

/** Перенести свойства v1 в параметры v2 по реестру; неизвестные возвращаются отдельно. */
function mapProps(type: string, props: Record<string, V1Prop>) {
  const spec = getSpec('layer', type)!;
  const params = defaultParams('layer', type);
  const leftovers: Record<string, V1Prop> = {};
  for (const [name, p] of Object.entries(props)) {
    const ps = spec.params[name];
    const fits = ps
      ? !checkValue(ps, p.value) && p.keys.every((k) => !checkValue(ps, k.v)) && (isAnimatable(ps) || !p.keys.length)
      : !!spec.dynamic;
    if (fits) params[name] = toParam(p);
    else leftovers[name] = p;
  }
  return { params, leftovers };
}

const LAYER_TYPE: Record<string, string> = { text3d: 'text3d', particles: 'emitter', model: 'model', code: 'code' };
const POST_MAP: Record<string, [string, string]> = { bloom: ['bloom', 'intensity'], grain: ['grain', 'amount'], flash: ['flash', 'amount'], vignette: ['vignette', 'amount'], chromatic: ['chromatic', 'amount'] };
const TRANSITIONS = new Set(['cut', 'fade', 'whip', 'zoom', 'flash', 'silhouette']);

function migrateV1(v1: ProjectV1Doc): MigrationResult<ProjectV2Doc> {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  /** Старый путь → новый (для макросов и авторства). */
  const pathMap = new Map<string, string>();
  let fx = 0;
  const fxId = () => `fxm${++fx}`;

  // Аудио: один файл v1 → дорожка «музыка»; онсеты v1 были одной полосой — кладём в «бочку».
  const audio = v1.audio.file
    ? [{
        id: 'a1', name: v1.audio.file.split(/[\\/]/).pop() || 'audio', file: v1.audio.file, role: 'music' as const,
        offset: v1.audio.offset, gain: 1, muted: false,
        analysis: v1.audio.onsets.length
          ? { bpm: v1.audio.bpm, downbeat: v1.audio.downbeat, beatsPerBar: 4, onsets: { kick: v1.audio.onsets, snare: [], hat: [] }, sections: [] }
          : null,
      }]
    : [];
  const grid = { bpm: v1.audio.bpm, downbeat: v1.audio.downbeat, beatsPerBar: 4, source: audio[0]?.analysis ? 'a1' : 'manual' };
  if (!v1.audio.file && v1.audio.onsets.length) warn('онсеты без аудиофайла не перенесены');

  const shots: ShotV3T[] = v1.shots.map((s) => {
    const base = `shots/${s.id}`;
    // Камера v1 → слой-камера.
    const camId = `cam_${s.id}`;
    const cam = mapProps('camera', s.camera.props);
    for (const name of Object.keys(cam.leftovers)) warn(`${base}/camera: свойство «${name}» не перенесено`);
    const camParams = cam.params;
    const setVal = (name: string, v: ValueT) => { camParams[name] = makeParam(v); };
    setVal('handheldAmp', s.camera.handheld.amp);
    setVal('handheldFreq', s.camera.handheld.freq);
    setVal('handheldDrift', s.camera.handheld.drift);
    setVal('focusTarget', s.camera.focus.target ?? '');
    setVal('focusPull', s.camera.focus.pull);
    // В v1 камера смотрела по повороту, а не на цель.
    setVal('useTarget', false);
    // Толчки v1 → триггеры на параметре push.
    const pushes: BehaviorT[] = s.camera.pushes.map((p) => ({
      id: p.id, type: 'trigger', enabled: true,
      params: { source: 'times', times: [v1.audio.downbeat + (p.beat * 60) / v1.audio.bpm], amount: p.strength, attack: 0.03, release: 0.3 },
    }));
    camParams.push = { ...makeParam(0), behaviors: pushes };
    for (const k of Object.keys(s.camera.props)) pathMap.set(`${base}/camera/props/${k}`, `${base}/layers/${camId}/params/${k}`);
    for (const k of ['amp', 'freq', 'drift'] as const) pathMap.set(`${base}/camera/handheld/${k}`, `${base}/layers/${camId}/params/handheld${k[0]!.toUpperCase()}${k.slice(1)}`);
    pathMap.set(`${base}/camera/focus/pull`, `${base}/layers/${camId}/params/focusPull`);
    const camera: LayerT = { id: camId, type: 'camera', name: 'Камера', enabled: true, parent: null, source: null, params: camParams, stack: [] };

    const layers: LayerT[] = [camera];
    for (const l of s.layers) {
      const type = LAYER_TYPE[l.type] ?? 'code';
      const lb = `${base}/layers/${l.id}`;
      const { params, leftovers } = mapProps(type, l.props);
      const stack: InstanceT[] = [];
      if (type === 'emitter') {
        const spawn = makeInstance('module', fxId(), 'spawnRate');
        const rate = leftovers.rate;
        if (rate && !checkValue(getSpec('module', 'spawnRate')!.params.rate!, rate.value) && rate.keys.every((k) => !checkValue(getSpec('module', 'spawnRate')!.params.rate!, k.v))) { spawn.params.rate = toParam(rate); delete leftovers.rate; }
        stack.push(spawn, makeInstance('module', fxId(), 'init'), makeInstance('module', fxId(), 'render'));
      }
      for (const name of Object.keys(leftovers)) warn(`${lb}: свойство «${name}» не перенесено — в слое «${type}» такого параметра нет`);
      if (type === 'text3d')
        for (const a of l.animators) {
          stack.push(makeInstance('animator', a.id, 'reveal', { range: a.range }));
          warn(`${lb}: аниматор «${a.preset}» перенесён как «Появление» с настройками по умолчанию`);
        }
      else if (l.animators.length) warn(`${lb}: аниматоры у слоя «${type}» не перенесены`);
      for (const k of Object.keys(l.props)) if (!(k in leftovers)) pathMap.set(`${lb}/props/${k}`, `${lb}/params/${k}`);
      pathMap.set(lb, lb);
      layers.push({ id: l.id, type, name: l.name, enabled: true, parent: null, source: l.source, params, stack });
    }

    const post: InstanceT[] = [];
    for (const [k, v] of Object.entries(s.post)) {
      const m = POST_MAP[k];
      if (m && !checkValue(getSpec('effect', m[0])!.params[m[1]]!, v)) post.push(makeInstance('effect', fxId(), m[0], { [m[1]]: v }));
      else warn(`${base}: пост «${k}» не перенесён`);
    }

    let transition: ShotT['transition'] = null;
    if (s.transition) {
      const type = TRANSITIONS.has(s.transition.type) ? s.transition.type : 'fade';
      if (type !== s.transition.type) warn(`${base}: переход «${s.transition.type}» заменён на «Растворение»`);
      transition = { type, dur: s.transition.dur, params: {} };
    }
    pathMap.set(base, base);
    for (const k of ['start', 'end', 'transition']) pathMap.set(`${base}/${k}`, `${base}/${k}`);
    return { id: s.id, name: s.name, start: { s: s.start }, end: { s: s.end }, transition, comp: null, layers, post };
  });

  const remap = (p: string) => pathMap.get(p);
  const macros = v1.macros.map((m) => ({
    ...m,
    drives: m.drives.flatMap((d) => {
      const to = remap(d.path);
      if (!to) { warn(`макрос «${m.name}»: привязка к «${d.path}» не перенесена`); return []; }
      return [{ ...d, path: to }];
    }),
  }));
  const remapMeta = (rec: Record<string, 'user' | 'claude'>) => {
    const out: Record<string, 'user' | 'claude'> = {};
    for (const [k, who] of Object.entries(rec)) { const to = remap(k); if (to) out[to] = who; }
    return out;
  };

  const doc: ProjectV2Doc = {
    version: 2,
    comp: v1.comp,
    grid,
    audio,
    markers: [],
    words: v1.audio.words.map((w) => ({ id: w.id, t: { s: w.t }, d: w.d, text: w.text, accent: w.accent })),
    shots,
    macros,
    notes: v1.notes.map((n) => ({ ...n, t: { s: n.t } })),
    meta: { owner: remapMeta(v1.meta.owner), created: remapMeta(v1.meta.created) },
  };
  return { doc, warnings };
}

/** Все id документа (любой объект с полем id) — чтобы новые id миграции ни с чем не совпали. */
function allIds(x: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(x)) for (const el of x) allIds(el, out);
  else if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if (typeof o.id === 'string') out.add(o.id);
    for (const v of Object.values(o)) allIds(v, out);
  }
  return out;
}

/**
 * v2 → v3: каждая прежняя «аудиодорожка» (файл со сдвигом) становится клипом на своей дорожке A1, A2…
 * id клипа — прежний id (на него ссылаются сетка, поведения, пометки и авторство), звучит весь файл, без fade.
 */
export function migrateV2(v2: ProjectV2Doc): MigrationResult<ProjectV3Doc> {
  const ids = allIds(v2);
  let n = 0;
  const trackId = () => { let id: string; do id = `at${++n}`; while (ids.has(id)); return id; };
  const audioTracks = v2.audio.map((_, i) => ({ id: trackId(), name: `A${i + 1}`, gain: 1, muted: false }));
  const audio = v2.audio.map((a, i) => ({ ...a, track: audioTracks[i]!.id, in: 0, dur: null, fadeIn: 0, fadeOut: 0 }));
  const { version: _v, audio: _a, ...rest } = v2;
  return { doc: { ...rest, version: 3, audioTracks, audio }, warnings: [] };
}

/**
 * v3 → v4: все шоты встают на одну видеодорожку V1 с непрозрачностью 100 % и обычным наложением — кадр тот же;
 * файлов медиа нет, аудиоклипы ни с чем не связаны.
 * Настройки проекта: файлы в старых проектах уже лежат в media/, поэтому новые тоже копируются (поменять — в настройках проекта).
 */
export function migrateV3(v3: ProjectV3Doc): MigrationResult<ProjectV4Doc> {
  const ids = allIds(v3);
  let n = 0;
  let track: string;
  do track = `vt${++n}`; while (ids.has(track));
  const shots = v3.shots.map((sh) => ({ ...sh, track, params: defaultParams('shot', 'shot') }));
  const { version: _v, shots: _s, audio: _a, ...rest } = v3;
  const audio = v3.audio.map((c) => ({ ...c, link: null }));
  return {
    doc: { ...rest, version: 4 as const, settings: { media: 'copy', exportFormat: 'mp4' }, videoTracks: [{ id: track, name: 'V1', hidden: false, locked: false }], shots, audio, media: [], audioAssets: [], compositions: [], browser: { folders: [], nests: [] } },
    warnings: [],
  };
}

const KEY_COLOR_TYPES = new Set(['chromaKey', 'colorKey', 'despill']);

/**
 * v4 → v5: `keyColor` ключей был в значениях цепочки эффектов (там медиа лежит под обратной тональной кривой), стал цветом
 * «как на экране» — так его задаёт пипетка. Старое значение пересчитывается прямой кривой, чтобы ключ выглядел как раньше
 * (цвет хранится 8-битным #RRGGBB, поэтому пересчёт точен до округления; за пределами 0…1 значение прижимается).
 * Обходит любые экземпляры эффектов в документе (шоты, слои, дорожки, композиции), а не только известные пути.
 */
export function migrateV4(v4: ProjectV4Doc): MigrationResult {
  const doc = structuredClone(v4) as unknown as Record<string, unknown>;
  let n = 0;
  const convert = (hex: string) => rgbToHex(keyerToScreen(hexToRgb(hex, [0, 0.69, 0.25])));
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) { for (const el of x) walk(el); return; }
    if (!x || typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    if (typeof o.type === 'string' && KEY_COLOR_TYPES.has(o.type) && o.params && typeof o.params === 'object') {
      const params = o.params as Record<string, unknown>;
      const k = params.keyColor;
      if (typeof k === 'string') { params.keyColor = convert(k); n++; }
      else if (k && typeof k === 'object' && typeof (k as { value?: unknown }).value === 'string') { (k as { value: string }).value = convert((k as { value: string }).value); n++; }
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(doc);
  doc.version = SCHEMA_VERSION;
  return { doc: doc as unknown as ProjectDoc, warnings: n > 0 ? [`цвет ключа (${n}) пересчитан в «как на экране»: вид кадра сохранён, значение в инспекторе могло слегка измениться`] : [] };
}

/** Привести проект любой поддерживаемой версии к текущей. */
export function migrateWithReport(raw: unknown): MigrationResult {
  if (!raw || typeof raw !== 'object') throw new MigrationError('проект не является объектом');
  const version = (raw as { version?: unknown }).version;
  if (typeof version !== 'number') throw new MigrationError('в проекте нет version');
  if (version > SCHEMA_VERSION) throw new MigrationError(`проект создан более новой версией (${version}), обнови приложение`);
  let result: MigrationResult;
  if (version >= 1 && version <= 3) {
    // цепочка: v1 → v2 → v3 → v4 → v5; предупреждения копятся
    let warnings: string[] = [];
    let v3: ProjectV3Doc;
    if (version === 3) {
      const p = ProjectV3.safeParse(raw);
      if (!p.success) throw new MigrationError(`проект v3 повреждён: ${p.error.issues[0]?.message ?? ''}`);
      v3 = structuredClone(raw) as ProjectV3Doc;
    } else {
      let v2: ProjectV2Doc;
      if (version === 1) {
        const v1 = ProjectV1.safeParse(raw);
        if (!v1.success) throw new MigrationError(`проект v1 повреждён: ${v1.error.issues[0]?.message ?? ''}`);
        ({ doc: v2, warnings } = migrateV1(v1.data as ProjectV1Doc));
      } else {
        const p = ProjectV2.safeParse(raw);
        if (!p.success) throw new MigrationError(`проект v2 повреждён: ${p.error.issues[0]?.message ?? ''}`);
        v2 = structuredClone(raw) as ProjectV2Doc;
      }
      const r3 = migrateV2(v2);
      v3 = r3.doc;
      warnings = [...warnings, ...r3.warnings];
    }
    const r4 = migrateV3(v3);
    const r5 = migrateV4(r4.doc);
    result = { doc: r5.doc, warnings: [...warnings, ...r4.warnings, ...r5.warnings] };
  } else if (version === 4) {
    const p = ProjectV4.safeParse(raw);
    if (!p.success) throw new MigrationError(`проект v4 повреждён: ${p.error.issues[0]?.message ?? ''}`);
    result = migrateV4(raw as ProjectV4Doc);
  } else if (version === SCHEMA_VERSION) {
    result = { doc: raw as ProjectDoc, warnings: [] };
  } else throw new MigrationError(`нет миграции из версии ${version}`);
  const check = Project.safeParse(result.doc);
  if (!check.success) throw new MigrationError(`после миграции проект некорректен: ${check.error.issues.map((i) => i.message).join('; ')}`);
  return { doc: check.data as ProjectDoc, warnings: result.warnings };
}

export const migrate = (raw: unknown): ProjectDoc => migrateWithReport(raw).doc;
