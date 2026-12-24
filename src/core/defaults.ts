import { getSpec, type NodeKind } from './registry.js';
import { SCHEMA_VERSION, type InstanceT, type LayerT, type ParamT, type ProjectDoc, type ShotT, type TimeRefT, type ValueT } from './schema.js';

export const makeParam = (value: ValueT): ParamT => ({ value: structuredClone(value), keys: [], behaviors: [], expr: null });

/** Параметры по умолчанию из реестра + переопределения. */
export function defaultParams(kind: NodeKind, type: string, overrides: Record<string, ValueT> = {}): Record<string, ParamT> {
  const spec = getSpec(kind, type);
  if (!spec) throw new Error(`неизвестный тип ${kind}:${type}`);
  const out: Record<string, ParamT> = {};
  for (const [name, p] of Object.entries(spec.params)) if (!p.sparse) out[name] = makeParam(p.default as ValueT);
  for (const [name, v] of Object.entries(overrides)) out[name] = makeParam(v);
  return out;
}

export const makeLayer = (id: string, type: string, name: string, params: Record<string, ValueT> = {}): LayerT => ({
  id, type, name, enabled: true, parent: null, source: null, params: defaultParams('layer', type, params), stack: [],
});

export const makeInstance = (kind: 'effect' | 'module' | 'animator' | 'material', id: string, type: string, params: Record<string, ValueT> = {}, preset?: string): InstanceT => ({
  id, type, enabled: true, params: defaultParams(kind, type, params), ...(preset ? { preset } : {}),
});

export const makeShot = (id: string, name: string, start: TimeRefT, end: TimeRefT, track: string): ShotT => ({
  id, name, track, start, end, transition: null, comp: null, params: defaultParams('shot', 'shot'), layers: [], post: [],
});

/** id видеодорожки V1 в новом проекте. */
export const FIRST_VIDEO_TRACK = 'vt1';

export interface NewProjectOptions {
  w?: number;
  h?: number;
  fps?: number;
  duration?: number;
  bpm?: number;
  seed?: number;
  /** Новые файлы: ссылкой (по умолчанию) или копией в media/. */
  media?: 'link' | 'copy';
  exportFormat?: 'mp4' | 'prores' | 'png';
}

export function createProject(o: NewProjectOptions = {}): ProjectDoc {
  return {
    version: SCHEMA_VERSION,
    comp: { w: o.w ?? 1920, h: o.h ?? 1080, fps: o.fps ?? 60, duration: o.duration ?? 12, seed: o.seed ?? 42 },
    settings: { media: o.media ?? 'link', exportFormat: o.exportFormat ?? 'mp4' },
    grid: { bpm: o.bpm ?? 120, downbeat: 0, beatsPerBar: 4, source: 'manual' },
    videoTracks: [{ id: FIRST_VIDEO_TRACK, name: 'V1', hidden: false, locked: false }],
    audioTracks: [],
    audio: [],
    audioAssets: [],
    media: [],
    compositions: [],
    browser: { folders: [], nests: [] },
    markers: [],
    words: [],
    shots: [],
    macros: [],
    notes: [],
    meta: { owner: {}, created: {} },
  };
}
