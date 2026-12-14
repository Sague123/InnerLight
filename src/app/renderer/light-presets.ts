/** Пресеты света: одна лампа (применяется к выделенной или добавляется) или схема из нескольких (студия). */
export interface LightPreset { id: string; name: string; words: string; lights: { name: string; params: Record<string, unknown> }[] }

export const LIGHT_PRESETS: LightPreset[] = [
  { id: 'key', name: 'Ключевой', words: 'key основной', lights: [{ name: 'Ключевой', params: { kind: 'directional', color: '#FFFFFF', temperature: 5600, intensity: 1.2, position: [3, 4, 5], target: [0, 0, 0], castShadow: true, shadowSoftness: 0.4 } }] },
  { id: 'rim', name: 'Неон-контровой', words: 'rim neon контур розовый', lights: [{ name: 'Неон-контровой', params: { kind: 'point', color: '#FF5FA2', temperature: 6500, intensity: 2, position: [-2, 1.5, -2], range: 8, decay: 2 } }] },
  { id: 'fill', name: 'Заполняющий', words: 'fill мягкий заполнение', lights: [{ name: 'Заполняющий', params: { kind: 'area', color: '#FFFFFF', temperature: 7000, intensity: 0.5, position: [-4, 1.5, 3], target: [0, 0, 0], size: [3, 2], castShadow: false } }] },
  { id: 'sunset', name: 'Закат', words: 'sunset golden hour тёплый солнце', lights: [
    { name: 'Солнце', params: { kind: 'directional', color: '#FFFFFF', temperature: 2700, intensity: 1.6, position: [6, 1.2, -3], target: [0, 0, 0], castShadow: true, shadowSoftness: 0.6 } },
    { name: 'Небо', params: { kind: 'ambient', color: '#6B7BFF', intensity: 0.35 } },
  ] },
  { id: 'studio', name: 'Студия: 3 точки', words: 'studio three point студийный key fill rim', lights: [
    { name: 'Ключевой', params: { kind: 'spot', color: '#FFFFFF', temperature: 5600, intensity: 1.6, position: [3, 3, 4], target: [0, 0, 0], angle: 45, softness: 0.5, castShadow: true } },
    { name: 'Заполняющий', params: { kind: 'area', color: '#FFFFFF', temperature: 6500, intensity: 0.45, position: [-4, 1, 3], target: [0, 0, 0], size: [3, 2], castShadow: false } },
    { name: 'Контровой', params: { kind: 'spot', color: '#FFFFFF', temperature: 7500, intensity: 1.4, position: [0, 3, -4], target: [0, 0, 0], angle: 40, softness: 0.4, castShadow: false } },
  ] },
  { id: 'ambient', name: 'Общий (ambient)', words: 'ambient общий окружающий', lights: [{ name: 'Общий', params: { kind: 'ambient', color: '#FFFFFF', intensity: 0.3 } }] },
];
