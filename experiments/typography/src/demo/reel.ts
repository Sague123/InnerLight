/**
 * Демо-проект: 12 шотов, по пресету на шот. Собран ТОЛЬКО командами движка через Store — как это сделал бы человек или Claude.
 * Метки, сетка и удары — настоящие: анализ синтетического трека считает сам движок.
 */
import { analyzeAudio } from '../../../../src/core/analysis/analyze.js';
import { createProject } from '../../../../src/core/defaults.js';
import type { ProjectDoc, ValueT } from '../../../../src/core/schema.js';
import { Store } from '../../../../src/core/store.js';
import { TEXT_PRESETS, textPresetCommands, type Cmd } from '../text/presets.js';
import { makeBeat, SR, type Beat } from './beat.js';

export const BPM = 128;
export const BEAT = 60 / BPM;
/** Долей в шоте. */
export const SHOT_BEATS = 8;

interface Look { bg: string; /** Доли внутри шота, на которых стоят метки. */ marks?: number[]; exit?: boolean; at?: number; extra?: (shot: string, layer: string) => Cmd[]; under?: (shot: string) => Cmd[] }
const plate = (shot: string, id: string, params: Record<string, ValueT>, type = 'solid'): Cmd => ({ type: 'add_layer', shot, layer: { id, type, name: 'Фон', params } });
const fx = (shot: string, layer: string, type: string, params: Record<string, ValueT> = {}, id = `${layer}_${type}`): Cmd => ({ type: 'add_stack', target: `shots/${shot}/layers/${layer}`, item: { id, type, params } });
const pulse = (target: string, source: string, amount: number, release: number, extra: Record<string, ValueT> = {}): Cmd => ({ type: 'add_behavior', target, behavior: { type: 'trigger', params: { source, amount, release, attack: 0.005, ...extra } } });

const LOOKS: Record<string, Look> = {
  'text-mask-rise-v1': { bg: '#101319', at: 0.15, exit: true, under: (s) => [plate(s, `${s}_bar`, { color: '#FFB020', size: [1200, 6], position: [0, -262, 0] })] },
  'text-word-slam-v1': { bg: '#B3202A', marks: [1, 2, 3], extra: (s, l) => [{ type: 'set_param', target: `shots/${s}/layers/${l}/params/accentColor`, value: '#FFE14D' }] },
  'text-word-flash-v1': { bg: '#0B0B0E', marks: [0, 1, 2, 3, 4, 5, 6, 7] },
  'text-kick-wave-v1': { bg: '#141026', extra: (s, l) => [fx(s, l, 'deepGlow', { intensity: 0.05 }), pulse(`shots/${s}/layers/${l}/stack/${l}_deepGlow/params/intensity`, 'kick', 0.45, 0.16)] },
  'text-hud-decode-v1': { bg: '#07110D', exit: true, under: (s) => [plate(s, `${s}_tick`, { color: '#35F29A', size: [10, 250], position: [-610, 0, 0] })] },
  'text-glitch-jolt-v1': { bg: '#0D0F14', marks: [1, 3, 4, 5, 7], extra: (s, l) => [fx(s, l, 'chromatic', { amount: 0, mode: 'horizontal' }), pulse(`shots/${s}/layers/${l}/stack/${l}_chromatic/params/amount`, 'markers', 0.9, 0.12)] },
  'text-elastic-pop-v1': { bg: '#3A2BD6', exit: true },
  'text-outline-sweep-v1': { bg: '#0E1A2B', marks: [1, 5], under: (s) => [plate(s, `${s}_sun`, { kind: 'ellipse', size: [620, 620], fillColor: '#E4572E', position: [0, 0, 0] }, 'shape')] },
  'text-cinema-tracking-v1': { bg: '#17120F', exit: true, extra: (s) => [{ type: 'add_stack', target: `shots/${s}`, item: { id: `${s}_grain`, type: 'grain', params: { amount: 0.04 } } }] },
  'text-karaoke-marks-v1': { bg: '#122033', marks: [1, 2, 4, 5, 6] },
  'text-flip-cascade-v1': { bg: '#E9E4DA', marks: [0, 2], exit: true, extra: (s, l) => [{ type: 'set_param', target: `shots/${s}/layers/${l}/params/fillColor`, value: '#15161A' }] },
  'text-scatter-assemble-v1': { bg: '#0A0B10', marks: [2], extra: (s, l) => [fx(s, l, 'deepGlow', { intensity: 0.12 }), pulse(`shots/${s}/layers/${l}/stack/${l}_deepGlow/params/intensity`, 'markers', 0.8, 0.3)] },
};

export interface Reel { doc: ProjectDoc; beat: Beat; shots: { id: string; preset: string; start: number; end: number; layer: string }[]; store: Store }

export function buildReel(o: { w?: number; h?: number; fps?: number } = {}): Reel {
  const len = SHOT_BEATS * BEAT, duration = len * TEXT_PRESETS.length;
  const store = new Store(createProject({ w: o.w ?? 1920, h: o.h ?? 1080, fps: o.fps ?? 60, duration, bpm: BPM, seed: 7 }));
  const run = (commands: Cmd[], reason: string) => { const r = store.dispatch({ author: 'user', reason, commands }); if (!r.ok) throw new Error(`${reason}: ${r.error.message}`); };
  const beat = makeBeat(BPM, duration), a = analyzeAudio(beat.samples, SR);
  run([
    { type: 'add_audio', clip: { id: 'trk', name: 'Синтетический бит', file: 'audio/beat.wav', role: 'music', dur: duration } },
    { type: 'set_analysis', clip: 'trk', analysis: a.analysis },
    { type: 'set_grid', bpm: BPM, downbeat: 0, manual: true },
  ], 'звук');
  const shots: Reel['shots'] = [];
  TEXT_PRESETS.forEach((p, i) => {
    const look = LOOKS[p.id]!, id = `s${i + 1}`, b0 = i * SHOT_BEATS;
    run([
      { type: 'add_shot', id, name: p.name, start: { beat: b0 }, end: { beat: b0 + SHOT_BEATS } },
      plate(id, `${id}_bg`, { color: look.bg }),
      ...(look.under?.(id) ?? []),
      ...(look.marks ?? []).map((m, k): Cmd => ({ type: 'add_marker', marker: { id: `m${i + 1}_${k + 1}`, time: { beat: b0 + m }, name: `${p.name} ${k + 1}` } })),
    ], `шот ${p.name}`);
    const made = textPresetCommands(store.doc, p.id, {
      scene: `shots/${id}`, markers: look.marks?.map((_, k) => `m${i + 1}_${k + 1}`), at: { beat: b0 + (look.at ?? 0) }, exit: look.exit,
    })!;
    run(made.commands, `пресет ${p.name}`);
    if (look.extra) run(look.extra(id, made.layer), `вид ${p.name}`);
    shots.push({ id, preset: p.id, start: b0 * BEAT, end: (b0 + SHOT_BEATS) * BEAT, layer: made.layer });
  });
  return { doc: store.doc, beat, shots, store };
}
