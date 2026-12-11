import { SCHEMA_VERSION, type CameraT, type LayerT, type ProjectDoc, type PropT, type ShotT, type ValueT } from './schema.js';

export const makeProp = (value: ValueT): PropT => ({ value, keys: [], expr: null });

export const makeCamera = (): CameraT => ({
  props: {
    position: makeProp([0, 0, 5]),
    rotation: makeProp([0, 0, 0]),
    fov: makeProp(35),
  },
  handheld: { amp: 0, freq: 0.8, drift: 0 },
  pushes: [],
  focus: { target: null, pull: 0.3 },
});

export const makeShot = (id: string, name: string, start: number, end: number): ShotT => ({
  id,
  name,
  start,
  end,
  transition: null,
  camera: makeCamera(),
  layers: [],
  post: {},
});

export const defaultLayerProps = (): Record<string, PropT> => ({
  position: makeProp([0, 0, 0]),
  rotation: makeProp([0, 0, 0]),
  scale: makeProp(1),
  opacity: makeProp(1),
});

export const makeLayer = (id: string, type: LayerT['type'], name: string): LayerT => ({
  id,
  type,
  name,
  source: null,
  props: defaultLayerProps(),
  animators: [],
  params: {},
});

export interface NewProjectOptions {
  w?: number;
  h?: number;
  fps?: number;
  duration?: number;
  bpm?: number;
  seed?: number;
}

export function createProject(o: NewProjectOptions = {}): ProjectDoc {
  return {
    version: SCHEMA_VERSION,
    comp: { w: o.w ?? 1920, h: o.h ?? 1080, fps: o.fps ?? 60, duration: o.duration ?? 12, seed: o.seed ?? 42 },
    audio: { file: null, offset: 0, bpm: o.bpm ?? 120, downbeat: 0, onsets: [], words: [] },
    shots: [],
    macros: [],
    notes: [],
    meta: { owner: {}, created: {} },
  };
}
