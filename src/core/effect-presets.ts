import { toFxPresets } from './glow/params.js';
import { KEYING_PRESETS } from './keying/params.js';
import { toFxPresets as toMotionPresets } from './motion/presets.js';
import { isLaunchDistortionPreset } from './distortion/launch.js';
import { toFxPresets as toDistortionPresets } from './distortion/presets.js';
/**
 * Пресеты эффектов: готовые наборы параметров. Пресет — это просто значения (без ключей),
 * один или несколько эффектов подряд. Базовые лежат здесь; пользовательские хранит приложение.
 */

export interface FxPresetItem { type: string; params: Record<string, unknown> }
export interface FxPreset {
  id: string; name: string; items: FxPresetItem[]; version?: 1;
  /** Пресет Motion FX или ударный пресет Distortion FX: сам по себе «спокоен» (возраст удара −1) и оживает запуском на ударах — `launchMotionPreset`, одна запись Undo. */
  launch?: true;
}
/** Существующие встроенные ID сохраняются; версия 1 относится к форме пресета, не проекта. */
export const FX_PRESET_VERSION = 1 as const;

const one = (id: string, name: string, type: string, params: Record<string, unknown>): FxPreset => ({ id, name, items: [{ type, params }] });

/** Базовые пресеты по типу эффекта. */
export const BASE_FX_PRESETS: Record<string, FxPreset[]> = {
  glow: [
    one('glow-gentle-v1', 'Мягкое сияние', 'glow', { intensity: 0.45, radius: 0.7, threshold: 0.5 }),
    one('glow-soft', 'Мягкое', 'glow', { intensity: 0.6, radius: 0.6, threshold: 0.4 }),
    one('glow-neon', 'Неон', 'glow', { intensity: 1.6, radius: 0.35, threshold: 0.2, color: '#FF4FA0' }),
    one('glow-halo', 'Ореол', 'glow', { intensity: 1, radius: 1.2, threshold: 0.5, blend: 'screen' }),
  ],
  blur: [
    one('blur-soft', 'Лёгкое', 'blur', { amount: 0.1 }),
    one('blur-motion', 'Смаз движения', 'blur', { amount: 0.5, directional: true, angle: 0 }),
    one('blur-tilt', 'Края (tilt-shift)', 'blur', { amount: 0.6, falloff: 1 }),
  ],
  zoomBlur: [
    one('zoom-light', 'Лёгкий рывок', 'zoomBlur', { amount: 0.15 }),
    one('zoom-hyper', 'Гиперпрыжок', 'zoomBlur', { amount: 0.8 }),
  ],
  chromatic: [
    one('chroma-lens', 'Объектив', 'chromatic', { amount: 0.15 }),
    one('chroma-split', 'RGB-сдвиг', 'chromatic', { amount: 0.8, mode: 'horizontal' }),
  ],
  goo: [
    one('goo-drops', 'Капли', 'goo', { viscosity: 0.35, threshold: 0.5 }),
    one('goo-melt', 'Плавление', 'goo', { viscosity: 0.8, threshold: 0.35 }),
  ],
  displace: [
    one('disp-heat', 'Марево', 'displace', { amount: 0.06, scale: 2, speed: 1.2 }),
    one('disp-water', 'Вода', 'displace', { amount: 0.12, scale: 0.8, speed: 0.6, noise: 'waves' }),
    one('disp-shatter', 'Рябь', 'displace', { amount: 0.25, scale: 3, speed: 2, noise: 'ridged' }),
  ],
  flash: [
    one('flash-white', 'Белая', 'flash', { amount: 0.8 }),
    one('flash-warm', 'Тёплая', 'flash', { amount: 0.6, color: '#FFB067' }),
  ],
  grade: [
    one('grade-teal', 'Teal & orange', 'grade', { contrast: 1.15, saturation: 1.1, temperature: 0.6, tint: -0.3, lift: -0.03 }),
    one('grade-bleach', 'Обесцвеченный', 'grade', { contrast: 1.3, saturation: 0.45, gain: 1.05 }),
    one('grade-night', 'Ночь', 'grade', { exposure: -0.6, temperature: -1.2, saturation: 0.8, gamma: 0.9 }),
    one('grade-pop', 'Сочный', 'grade', { contrast: 1.2, saturation: 1.4 }),
  ],
  bloom: [
    one('bloom-soft', 'Мягкий', 'bloom', { intensity: 0.5, threshold: 0.6, radius: 0.6 }),
    one('bloom-dream', 'Сон', 'bloom', { intensity: 1.2, threshold: 0.3, radius: 0.9, tint: '#FFD9F0' }),
  ],
  grain: [
    one('grain-film', '35 мм', 'grain', { amount: 0.15, size: 1.2 }),
    one('grain-vhs', 'Грубое', 'grain', { amount: 0.4, size: 2 }),
  ],
  vignette: [
    one('vig-soft', 'Мягкая', 'vignette', { amount: 0.3, softness: 0.8 }),
    one('vig-tunnel', 'Тоннель', 'vignette', { amount: 0.8, softness: 0.3 }),
  ],
  letterbox: [
    one('lb-scope', 'Кино 2.39', 'letterbox', { ratio: 2.39 }),
    one('lb-wide', 'Широкий 2:1', 'letterbox', { ratio: 2 }),
  ],
  glitch: [
    one('glitch-light', 'Сбой сигнала', 'glitch', { strength: 0.25, blockSize: 0.05, frequency: 6, rgbShift: 0.2 }),
    one('glitch-hard', 'Ломка', 'glitch', { strength: 0.8, blockSize: 0.12, frequency: 14, rgbShift: 0.8 }),
    one('glitch-data', 'Датамош', 'glitch', { strength: 0.6, blockSize: 0.02, frequency: 24, rgbShift: 0.1 }),
  ],
  echo: [
    one('echo-trail', 'Шлейф', 'echo', { copies: 6, delay: 0.03, decay: 0.7, blend: 'add' }),
    one('echo-ghost', 'Призраки', 'echo', { copies: 3, delay: 0.12, decay: 0.5, blend: 'over' }),
  ],
  mirror: [
    one('mirror-half', 'Зеркало', 'mirror', { segments: 2, angle: 90 }),
    one('mirror-kaleido', 'Калейдоскоп', 'mirror', { segments: 8 }),
  ],
  pixelate: [
    one('pix-soft', 'Крупно', 'pixelate', { size: 24 }),
    one('pix-8bit', '8-бит', 'pixelate', { size: 48 }),
  ],
};

// Встроенные пресеты используют тот же реестр и путь add_stack, без поддельного второго источника.
for (const preset of KEYING_PRESETS) {
  (BASE_FX_PRESETS[preset.type] ??= []).push(one(`keying-${preset.id}`, preset.name, preset.type, preset.params));
}

for (const [type, presets] of Object.entries(toFxPresets())) (BASE_FX_PRESETS[type] ??= []).push(...presets);
for (const [type, presets] of Object.entries(toMotionPresets())) (BASE_FX_PRESETS[type] ??= []).push(...presets.map((p) => ({ ...p, launch: true as const })));
// Distortion FX: непрерывные пресеты работают сразу; ударные (Shockwave, Beat Distortion) помечены launch и запускаются на метках
for (const [type, presets] of Object.entries(toDistortionPresets())) (BASE_FX_PRESETS[type] ??= []).push(...presets.map((p) => (isLaunchDistortionPreset(p.id) ? { ...p, launch: true as const } : p)));

/** Один источник для UI и агента; операции выполняются одним Store.dispatch. */
export function listBuiltInFxPresets(): FxPreset[] {
  return Object.values(BASE_FX_PRESETS).flat().map((p) => ({ ...p, version: FX_PRESET_VERSION }));
}
export function fxPresetCommands(id: string, target: string): { type: 'add_stack'; target: string; item: FxPresetItem }[] | null {
  const preset = listBuiltInFxPresets().find((p) => p.id === id);
  return preset ? preset.items.map((item) => ({ type: 'add_stack' as const, target, item: structuredClone(item) })) : null;
}
