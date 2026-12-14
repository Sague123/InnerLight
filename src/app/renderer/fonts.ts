/**
 * Шрифты едут вместе с приложением: текст в превью и в экспорте одинаковый на Windows и macOS.
 * Атлас текста рисуется на canvas, поэтому шрифт должен быть загружен до первого кадра.
 */
import '@fontsource/unbounded/800.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/800.css';

export async function fontsReady(): Promise<void> {
  const sample = 'Aa Яя 09';
  await Promise.all(['800 160px "Unbounded"', '800 160px "Inter"', '400 13px "Inter"', '600 13px "Inter"'].map((f) => document.fonts.load(f, sample).catch(() => [])));
}
