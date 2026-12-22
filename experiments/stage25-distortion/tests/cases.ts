import type { EffectType, ParamValues } from '../src/params.js';

/** Набор параметров для проверки паритета CPU↔GLSL (используют tests/gpu.test.ts и scripts/parity.ts). */
export const CASES: [string, EffectType, Partial<ParamValues>][] = [
  ['turbulent', 'turbulentDisplace', { amount: 60, scale: 120, complexity: 3.4, seed: 5, evolution: 1.3, speed: 0.5, time: 2.2, balance: 0.3, offset: [200, -90] }],
  ['turbulent 8 октав', 'turbulentDisplace', { amount: 30, scale: 40, complexity: 8, roughness: 0.65, seed: 777, evolution: -3.7 }],
  ['wave sine', 'waveWarp', { amplitude: 40, wavelength: 260, direction: 33, phase: 40, speed: 0.8, time: 1.3, origin: [0.3, 0.6] }],
  ['wave triangle продольная', 'waveWarp', { amplitude: 30, wavelength: 180, direction: -120, shape: 'triangle', displacement: 'longitudinal', time: 0.37 }],
  ['ripple', 'ripple', { radius: 650, amplitude: 36, frequency: 16, decay: 1.2, width: 80, center: [0.35, 0.55] }],
  ['ripple скорость фронта', 'ripple', { radius: 100, frontSpeed: 900, time: 0.6, amplitude: 50, decay: 0 }],
  ['bulge', 'bulgePinch', { radius: 520, strength: 0.8, center: [0.4, 0.5] }],
  ['pinch', 'bulgePinch', { radius: 700, strength: -1, center: [0.6, 0.4] }],
  ['twirl', 'twirl', { radius: 600, angle: 270, center: [0.45, 0.55] }],
  ['twirl сильный', 'twirl', { radius: 800, angle: -1200 }],
  ['map red/green', 'displacementMap', { amount: 70 }],
  ['map luma/alpha tile', 'displacementMap', { amount: -45, channelX: 'luma', channelY: 'alpha', mapFit: 'tile', mid: 0.4 }],
  ['map center blue', 'displacementMap', { amount: 55, channelX: 'blue', channelY: 'none', mapFit: 'center', balance: -0.4 }],
];

