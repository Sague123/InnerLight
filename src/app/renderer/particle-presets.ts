/** Готовые наборы модулей частиц: используются плитками библиотеки и редактором частиц. */
export interface ParticlePreset { id: string; name: string; needsAnalysis?: boolean; params?: Record<string, unknown>; stack: [string, Record<string, unknown>][] }

export const PARTICLE_PRESETS: ParticlePreset[] = [
  { id: 'sparks', name: 'Искры на бочку', needsAnalysis: true, stack: [
    ['spawnBurst', { count: 160, on: 'kick' }], ['shape', { kind: 'sphere', size: [0.4, 0.4, 0.4] }],
    ['init', { life: 0.9, speed: 3, speedVar: 0.6, spread: 180, size: 0.025, color: '#FFB36B' }],
    ['gravity', { strength: -3 }], ['drag', { amount: 1.2 }], ['overLife', { sizeEnd: 0.3, fadeIn: 0, fadeOut: 0.6, colorEnd: '#FF4D2E', colorShift: 0.7 }],
    ['render', { mode: 'streak', stretch: 1.2 }],
  ] },
  { id: 'dust', name: 'Пыль в воздухе', params: { prewarm: 4 }, stack: [
    ['spawnRate', { rate: 120 }], ['shape', { kind: 'box', size: [9, 5, 5] }],
    ['init', { life: 4, lifeVar: 0.4, speed: 0.05, spread: 180, size: 0.018, sizeVar: 0.6, color: '#D8E2FF' }],
    ['curl', { strength: 0.25, scale: 0.6, speed: 0.2 }], ['overLife', { sizeEnd: 1, fadeIn: 0.3, fadeOut: 0.3 }], ['render', { softness: 0.8 }],
  ] },
  { id: 'snow', name: 'Снег', params: { prewarm: 6, position: [0, 3, 0] }, stack: [
    ['spawnRate', { rate: 220 }], ['shape', { kind: 'box', size: [12, 0.2, 6] }],
    ['init', { life: 6, lifeVar: 0.3, speed: 0.1, direction: [0, -1, 0], spread: 20, size: 0.03, sizeVar: 0.6, color: '#FFFFFF' }],
    ['gravity', { strength: -0.25 }], ['curl', { strength: 0.35, scale: 0.8, speed: 0.3 }], ['drag', { amount: 0.6 }],
    ['overLife', { sizeEnd: 1, fadeIn: 0.1, fadeOut: 0.2 }], ['render', { blend: 'alpha', softness: 0.6 }],
  ] },
  { id: 'embers', name: 'Угли вверх', params: { prewarm: 3, position: [0, -2, 0] }, stack: [
    ['spawnRate', { rate: 90 }], ['shape', { kind: 'box', size: [6, 0.2, 3] }],
    ['init', { life: 3, lifeVar: 0.4, speed: 0.6, direction: [0, 1, 0], spread: 25, size: 0.02, sizeVar: 0.7, color: '#FFC46B' }],
    ['gravity', { strength: 0.4 }], ['curl', { strength: 0.6, scale: 1, speed: 0.5 }],
    ['overLife', { sizeEnd: 0.2, fadeIn: 0.05, fadeOut: 0.5, colorEnd: '#FF3B1F', colorShift: 0.8 }], ['render', { softness: 0.4 }],
  ] },
  { id: 'burst', name: 'Взрыв на долю', stack: [
    ['spawnBurst', { count: 600, on: 'beat' }], ['shape', { kind: 'point' }],
    ['init', { life: 1.2, lifeVar: 0.3, speed: 4, speedVar: 0.5, spread: 180, size: 0.03, color: '#9FD3FF' }],
    ['drag', { amount: 2.5 }], ['overLife', { sizeEnd: 0, fadeIn: 0, fadeOut: 0.7, colorEnd: '#4C8DFF', colorShift: 0.6 }], ['render', { mode: 'streak', stretch: 0.6 }],
  ] },
];

/** Команды: поставить пресет на слой частиц вместо текущих модулей (эффекты слоя остаются). */
export function presetCommands(target: string, currentModules: string[], p: ParticlePreset): unknown[] {
  const [shot, layer] = [target.split('/')[1]!, target.split('/')[3]!];
  return [
    ...currentModules.map((item) => ({ type: 'remove_stack', target, item })),
    ...Object.entries(p.params ?? {}).map(([k, v]) => ({ type: 'set_param', target: `shots/${shot}/layers/${layer}/params/${k}`, value: v })),
    ...p.stack.map(([type, params], index) => ({ type: 'add_stack', target, index, item: { type, params } })),
  ];
}
