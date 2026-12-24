/**
 * Цвета дорожек ключей: название эффекта, его ромбы и его кривая — одного цвета. Чистая логика без DOM.
 * Это вид, а не документ: в проект цвета не пишутся. Цвет зависит только от типа эффекта, поэтому не прыгает,
 * когда эффекты добавляют, убирают или переставляют. Янтарный занят выделением и в палитру не входит.
 */
import type { ProjectDoc } from '../../core/schema.js';
import { paramRef } from './params.js';

const VIOLET = '#B59AF5', TEAL = '#5FD6BD', CORAL = '#F59A78', SKY = '#62C9EE', LIME = '#A3D977', ROSE = '#F2849E', OLIVE = '#D3D67A', STEEL = '#A9B8C9';
export const FX_PALETTE = [VIOLET, TEAL, CORAL, SKY, LIME, ROSE, OLIVE, STEEL] as const;
/** «Основные»: положение, масштаб, непрозрачность… */
export const MAIN_COLOR = '#7FB2FF';
/** «Время»: скорость и Time Remap. */
export const TIME_COLOR = '#DE84E0';
/** Выделенный ключ — поверх любого цвета. */
export const SELECTED_COLOR = '#F5B448';

/** Цвет типа слоя: список слоёв, значки во вьюпорте и строки слоёв на таймлайнах. */
export const TYPE_COLOR: Record<string, string> = {
  camera: '#E6E7EA', light: '#FFD166', text3d: '#4C8DFF', text2d: '#7DD3FC', emitter: '#FF9F43', particleSystem: '#FF9F43', environment: '#3DDC84',
  model: '#B388FF', adjustment: '#FF6B9A', code: '#8A8F98', media: '#4FD1C5', solid: '#9FB3C8', shape: '#F472B6', comp: '#C4A7FF', null: '#A3A9B3',
};
const FX: Record<string, string> = {
  deepGlow: VIOLET, bloom: ROSE, glow: SKY, flash: LIME, flashPro: LIME, lightStreaks: SKY, lightSweep: ROSE,
  shake: TEAL, zoomPunch: CORAL, directionalBlur: SKY, radialBlur: LIME, vectorMotionBlur: OLIVE, motionBlur: OLIVE, blur: SKY, zoomBlur: LIME,
  chromatic: ROSE, goo: LIME, displace: VIOLET, mirror: SKY, turbulentDisplace: LIME, waveWarp: SKY, ripple: ROSE, bulgePinch: VIOLET, twirl: OLIVE, displacementMap: STEEL,
  glitch: ROSE, pixelate: OLIVE, grade: OLIVE, grain: STEEL, vignette: STEEL, letterbox: STEEL, echo: TEAL,
  chromaKey: LIME, colorKey: ROSE, lumaKey: STEEL, despill: OLIVE, matteRefine: SKY, differenceMatte: CORAL, trackMatte: VIOLET,
  hlaePair: STEEL, hlaeOcclusion: SKY,
};

/** Цвет эффекта (и любого другого элемента стека); незнакомый тип получает постоянный цвет палитры по своему имени. */
export function fxColor(type: string): string {
  const known = FX[type];
  if (known) return known;
  let h = 0;
  for (const ch of type) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FX_PALETTE[h % FX_PALETTE.length]!;
}

const isTime = (name: string) => name === 'speed' || name === 'remap';
/** Цвет параметра по тому, чей он: элемент стека — свой, время — своё, остальное — «Основные». */
export const ownerColor = (instType: string | undefined, name: string) => (instType ? fxColor(instType) : isTime(name) ? TIME_COLOR : MAIN_COLOR);
export function pathColor(doc: ProjectDoc, path: string): string {
  const ref = paramRef(doc, path);
  return ownerColor(ref?.inst?.type, ref?.name ?? '');
}

const mix = (a: string, b: string, k: number) => '#' + [1, 3, 5].map((i) => {
  const x = parseInt(a.slice(i, i + 2), 16), y = parseInt(b.slice(i, i + 2), 16);
  return Math.round(x + (y - x) * k).toString(16).padStart(2, '0');
}).join('');
/**
 * Кривые осей одного параметра (X, Y, Z или R, G, B) остаются в цвете эффекта, но различимы: светлее, темнее
 * и другой штрих — не только оттенком.
 */
export function axisStyle(color: string, ci: number): { color: string; dash: number[] } {
  if (ci % 3 === 1) return { color: mix(color, '#FFFFFF', 0.5), dash: [7, 4] };
  if (ci % 3 === 2) return { color: mix(color, '#16171A', 0.3), dash: [2, 3] };
  return { color, dash: [] };
}
