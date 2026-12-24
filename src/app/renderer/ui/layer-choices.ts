/**
 * Пункты «+ Слой» / «+ Объект»: типы из реестра плюс примитивы, которые рендер действительно рисует, —
 * плоские фигуры и плашка в кадре, те же фигуры плоскостью в 3D-сцене (space: 'scene').
 * Объёмных примитивов (куб, сфера) рендер не умеет, поэтому их здесь нет.
 */
import { SHAPE_KINDS, SHAPE_LABELS, type ShapeKind } from '../../../core/shape.js';
import { getSpec } from '../../../core/registry.js';
import { itemsOf, type PickItem } from './Picker.js';

export interface LayerChoice { type: string; params: Record<string, unknown>; name: string }

const GLYPH: Record<ShapeKind, string> = { rect: '▭', roundRect: '▢', ellipse: '◯', polygon: '⬠', star: '★', line: '╱' };
const SHORT: Record<ShapeKind, string> = { rect: 'Прямоуг.', roundRect: 'Скругл.', ellipse: 'Эллипс', polygon: 'Многоуг.', star: 'Звезда', line: 'Линия' };
/** Сторона новой фигуры в 3D-сцене: 150 px = 1,5 м — целиком в кадре камеры по умолчанию. */
const SCENE_SIZE = [150, 150];

const G2D = 'Фигуры 2D · в кадре', G3D = 'Фигуры в 3D-сцене (плоские)';

function shapeItems(scene: boolean): PickItem[] {
  return SHAPE_KINDS.map((kind) => ({
    // 'shape' без уточнения — прежний пункт «Фигура» (прямоугольник в кадре)
    value: scene ? `shape3d:${kind}` : kind === 'rect' ? 'shape' : `shape:${kind}`,
    label: scene ? `${SHAPE_LABELS[kind]} в 3D` : SHAPE_LABELS[kind],
    group: scene ? G3D : G2D, glyph: GLYPH[kind], short: SHORT[kind],
    words: `shape фигура примитив ${kind} ${scene ? '3d сцена плоскость' : '2d кадр'}`,
  }));
}

export function layerChoices(filter: (type: string) => boolean, scene3d: boolean): PickItem[] {
  const shapes: PickItem[] = [
    ...(filter('shape') ? shapeItems(false) : []),
    ...(filter('solid') ? [{ value: 'solid', label: 'Плашка', group: G2D, glyph: '■', short: 'Плашка', words: 'solid примитив заливка цвет фон прямоугольник 2d' }] : []),
    ...(scene3d && filter('shape') ? shapeItems(true) : []),
  ];
  return [...shapes, ...itemsOf(['layer'], (t) => t !== 'shape' && t !== 'solid' && filter(t))];
}

/** Выбранный пункт → тип слоя, его параметры и имя. */
export function parseChoice(value: string): LayerChoice {
  const [head, kind] = value.split(':') as [string, ShapeKind | undefined];
  if (head !== 'shape' && head !== 'shape3d') return { type: head, params: {}, name: getSpec('layer', head)!.label };
  const k = kind ?? 'rect', scene = head === 'shape3d';
  return {
    type: 'shape',
    name: scene ? `${SHAPE_LABELS[k]} 3D` : SHAPE_LABELS[k],
    params: { kind: k, ...(scene ? { space: 'scene', size: SCENE_SIZE } : {}), ...(k === 'line' ? { stroke: true, strokeColor: '#FFFFFF' } : {}) },
  };
}
