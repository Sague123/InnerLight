/**
 * Встроенные шрифты приложения (лицензия SIL OFL, тексты лицензий — рядом с файлами). id вечный: он записан в проектах.
 * Порядок — порядок запасных: если знака или гарнитуры нет, берётся первый подходящий отсюда, одинаково на любой машине.
 */
export interface BundledFont { id: string; family: string; /** Имя файла в приложении (src/app/renderer/font-files). */ file: string; /** Отпечаток содержимого: обновление файла не пройдёт незамеченным. */ hash: string; note: string }

export const BUNDLED_FONTS: readonly BundledFont[] = [
  { id: 'bundled:unbounded', family: 'Unbounded', file: 'Unbounded-wght.ttf', hash: '47ee02970c71ea0b', note: 'Широкий гротеск, 200–900' },
  { id: 'bundled:oswald', family: 'Oswald', file: 'Oswald-wght.ttf', hash: 'd329625b9b32e569', note: 'Узкий плакатный, 200–700' },
  { id: 'bundled:russo-one', family: 'Russo One', file: 'RussoOne-Regular.ttf', hash: '0032a636fdfe2ba5', note: 'Тяжёлый спортивный, одно начертание' },
  { id: 'bundled:jetbrains-mono', family: 'JetBrains Mono', file: 'JetBrainsMono-wght.ttf', hash: '0c71ee5084922ff0', note: 'Моноширинный, 100–800' },
  { id: 'bundled:playfair-display', family: 'Playfair Display', file: 'PlayfairDisplay-Italic-wght.ttf', hash: '48b43bdeac96226a', note: 'Антиква-курсив, 400–900' },
];
export const DEFAULT_FONT = 'bundled:unbounded';
const byId = new Map(BUNDLED_FONTS.map((f) => [f.id, f]));
export const bundledFont = (id: string): BundledFont | undefined => byId.get(id);
