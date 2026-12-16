/** Подписи сочетаний клавиш. Чистый TS: пригодится и меню, и справке, и тестам. */
export type Os = 'mac' | 'win';

/** Сочетание из настроек (Mod+Shift+Z) — в принятом на системе виде: ⌘⇧Z на Mac, Ctrl+Shift+Z на Windows. */
export function prettyCombo(combo: string, os: Os): string {
  const map: Record<string, [string, string]> = {
    Mod: ['⌘', 'Ctrl'], Alt: ['⌥', 'Alt'], Shift: ['⇧', 'Shift'], Ctrl: ['⌃', 'Ctrl'],
    ArrowLeft: ['←', '←'], ArrowRight: ['→', '→'], ArrowUp: ['↑', '↑'], ArrowDown: ['↓', '↓'],
    Space: ['Пробел', 'Пробел'], Escape: ['Esc', 'Esc'], Enter: ['↩', 'Enter'], Delete: ['⌦', 'Delete'], Backspace: ['⌫', 'Backspace'],
    ЛКМ: ['клик', 'ЛКМ'], ПКМ: ['ПКМ (два пальца / ⌃+клик)', 'ПКМ'], СКМ: ['средняя кнопка', 'СКМ'],
  };
  // сама клавиша «+» (масштаб) не должна пропадать при разборе по плюсам
  const raw = combo === '+' ? ['+'] : combo.endsWith('++') ? [...combo.slice(0, -2).split('+'), '+'] : combo.split('+');
  const parts = raw.map((p) => map[p]?.[os === 'mac' ? 0 : 1] ?? p);
  return os === 'mac' ? parts.join(parts.some((p) => p.length > 1 && !/^[⌘⌥⇧⌃]$/.test(p)) ? ' ' : '') : parts.join('+');
}
