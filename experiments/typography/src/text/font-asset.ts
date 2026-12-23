/**
 * Шрифт как материал проекта — предложение для схемы (в ядро не внесено): массив `fonts` рядом с `audioAssets`, тоже необязательный.
 * Команды add_font / remove_font компилируются в обычные патчи insert / remove, поэтому Undo отдельно писать не нужно.
 */
import type { Patch } from '../../../../src/core/patch.js';
import type { FaceInfo } from './sfnt.js';

export interface FontAsset {
  /** Отпечаток содержимого: один файл — один id на любой машине. */
  id: string;
  /** Путь внутри папки проекта, через «/». */
  file: string;
  /** Как назывался файл у человека. */
  name: string;
  /** Право на встраивание словами — показать в карточке шрифта. */
  license: string;
  faces: Pick<FaceInfo, 'index' | 'family' | 'style' | 'weight' | 'italic' | 'wght' | 'cyrillic'>[];
}
export class FontCommandError extends Error {}

/** add_font: повторный импорт того же файла — не ошибка, а «ничего не изменилось». */
export function addFontPatches(doc: { fonts: readonly FontAsset[] }, asset: FontAsset): Patch[] {
  if (doc.fonts.some((f) => f.id === asset.id)) return [];
  return [{ op: 'insert', path: ['fonts'], index: doc.fonts.length, value: asset }];
}
/** remove_font: файл в папке остаётся (Undo обязан его вернуть), тексты с этой гарнитурой покажут предупреждение. */
export function removeFontPatches(doc: { fonts: readonly FontAsset[] }, id: string): Patch[] {
  const index = doc.fonts.findIndex((f) => f.id === id);
  if (index < 0) throw new FontCommandError(`в проекте нет шрифта ${id}`);
  return [{ op: 'remove', path: ['fonts'], index }];
}
