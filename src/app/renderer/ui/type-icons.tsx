import { Icon as AppIcon } from './Icons.js';
/**
 * Значки типов объектов: один рисунок для списка слоёв, библиотеки и спрайтов во вьюпорте.
 * Пути — в квадрате 24×24, линиями (stroke), чтобы читались и мелко, и на тёмном фоне сцены.
 */
export const TYPE_COLOR: Record<string, string> = {
  camera: '#E6E7EA', light: '#FFD166', text3d: '#4C8DFF', text2d: '#7DD3FC', emitter: '#FF9F43', particleSystem: '#FF9F43', environment: '#3DDC84',
  model: '#B388FF', adjustment: '#FF6B9A', code: '#8A8F98', media: '#4FD1C5', solid: '#9FB3C8', shape: '#F472B6', comp: '#C4A7FF', null: '#A3A9B3',
};
export const TYPE_NAME: Record<string, string> = {
  camera: 'Камера', light: 'Свет', text3d: '3D-текст', text2d: '2D-текст', emitter: 'Частицы', particleSystem: 'Система частиц', environment: 'Фон', model: 'Модель', adjustment: 'Корректирующий', code: 'Код', media: 'Медиа', solid: 'Плашка', shape: 'Фигура', comp: 'Композиция', null: 'Опора',
  lightArcs: 'Световые дуги',
};

/** Линии значков (d атрибута path); для света — по типу источника. */
export const ICON_PATHS: Record<string, string> = {
  camera: 'M3 7h11v10H3z M14 10l6-3v10l-6-3',
  text3d: 'M5 6h14 M12 6v13 M9 19h6',
  text2d: 'M4 4h16v16H4z M8 9h8 M12 9v7',
  emitter: 'M6 7a1 1 0 1 0 .01 0 M12 4a1 1 0 1 0 .01 0 M17 9a1 1 0 1 0 .01 0 M8 14a1 1 0 1 0 .01 0 M15 15a1 1 0 1 0 .01 0 M11 19a1 1 0 1 0 .01 0 M19 18a1 1 0 1 0 .01 0',
  particleSystem: 'M4 4h16v16H4z M8 9a1 1 0 1 0 .01 0 M12 7a1 1 0 1 0 .01 0 M16 10a1 1 0 1 0 .01 0 M9 15a1 1 0 1 0 .01 0 M15 16a1 1 0 1 0 .01 0',
  environment: 'M3 15h18 M7 15a5 5 0 0 1 10 0 M12 5v2 M5.5 8.5l1.4 1.4 M18.5 8.5l-1.4 1.4 M4 19h16',
  model: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z M12 12l8-4.5 M12 12v9 M12 12L4 7.5',
  adjustment: 'M12 4a8 8 0 1 0 .01 0 M12 4v16',
  code: 'M9 7l-5 5 5 5 M15 7l5 5-5 5',
  solid: 'M4 6h16v12H4z M4 18L16 6 M9 18L20 7',
  comp: 'M3 5h13v10H3z M8 15v4h13V9h-5',
  null: 'M12 4v16 M4 12h16 M8 8h8v8H8z',
  shape: 'M4 4h9v9H4z M15 11a5 5 0 1 0 .01 0',
  lightArcs: 'M3 16C7 7 17 7 21 16 M6 20c3-5 9-5 12 0',
  media: 'M4 5h16v14H4z M4 15l5-5 4 4 2-2 5 5 M15.5 8.5a1 1 0 1 0 .01 0',
  // свет
  point: 'M12 8a4 4 0 1 0 .01 0 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M4.9 4.9l2.1 2.1 M17 17l2.1 2.1 M4.9 19.1L7 17 M17 7l2.1-2.1',
  spot: 'M9 3h6l3 8H6z M8 14l-3 7 M12 14v7 M16 14l3 7',
  directional: 'M12 3v4 M5 13l3-3 M19 13l-3-3 M8 21l4-8 4 8 M12 13v8',
  area: 'M4 5h16v8H4z M7 16l-2 4 M12 16v4 M17 16l2 4',
  ambient: 'M12 5a7 7 0 1 0 .01 0 M8 12h8 M12 8v8',
  // кнопки слоёв
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 .01 0',
  eyeOff: 'M3 3l18 18 M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.3 4 M6.6 6.6A17 17 0 0 0 2 12s4 7 10 7a9.6 9.6 0 0 0 4.5-1.1',
  power: 'M12 3v8 M7 6.3a8 8 0 1 0 10 0',
  close: 'M6 6l12 12 M18 6L6 18',
  up: 'M6 14l6-6 6 6', down: 'M6 10l6 6 6-6',
  copy: 'M8 8h11v11H8z M5 16H4V4h12v1',
};

/** Ключ значка для слоя (у света — по типу источника). */
export function iconKey(type: string, lightKind?: unknown): string {
  if (type === 'light') return typeof lightKind === 'string' && ICON_PATHS[lightKind] ? lightKind : 'point';
  return ICON_PATHS[type] ? type : 'code';
}

export function Icon({ name, color = 'currentColor', size = 16, title }: { name: string; color?: string; size?: number; title?: string }) {
  const aliases: Record<string, string> = { text3d: 'text', text2d: 'text2d', model: 'object3d', media: 'image', eyeOff: 'eyeoff', point: 'light', spot: 'light', directional: 'light', area: 'light', ambient: 'light', environment: 'image', emitter: 'effects', lightArcs: 'light' };
  return <AppIcon name={aliases[name] ?? name} color={color} size={size} title={title} />;
}

/** SVG-строка значка — для текстур спрайтов во вьюпорте. */
export function iconSvg(name: string, color: string, px = 64): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="-4 -4 32 32"><circle cx="12" cy="12" r="15" fill="#0B0B0E" fill-opacity="0.72" stroke="${color}" stroke-width="1.2"/><path d="${ICON_PATHS[name] ?? ICON_PATHS.code}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
