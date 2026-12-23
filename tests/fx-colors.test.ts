import { describe, expect, it } from 'vitest';
import { listSpecs } from '../src/core/registry.js';
import { axisStyle, FX_PALETTE, fxColor, MAIN_COLOR, ownerColor, SELECTED_COLOR, TIME_COLOR } from '../src/app/renderer/fx-colors.js';

/** Относительная яркость цвета (WCAG). */
const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
const PANEL = '#1E2024';

describe('цвета дорожек ключей', () => {
  it('Deep Glow, Shake и Zoom Punch — свои и разные; цвет зависит только от типа', () => {
    const three = ['deepGlow', 'shake', 'zoomPunch'].map(fxColor);
    expect(new Set(three).size).toBe(3);
    expect(['deepGlow', 'shake', 'zoomPunch'].map(fxColor)).toEqual(three);
  });
  it('у любого эффекта реестра цвет из палитры и читается на тёмной панели; незнакомый тип тоже получает постоянный', () => {
    for (const s of listSpecs('effect')) {
      expect(FX_PALETTE as readonly string[], s.type).toContain(fxColor(s.type));
      expect(contrast(fxColor(s.type), PANEL), s.type).toBeGreaterThan(4.5);
    }
    expect(FX_PALETTE as readonly string[]).toContain(fxColor('что-то-новое'));
    expect(fxColor('что-то-новое')).toBe(fxColor('что-то-новое'));
  });
  it('цвет выделения ни с одним цветом дорожки не совпадает', () => {
    expect([...FX_PALETTE, MAIN_COLOR, TIME_COLOR]).not.toContain(SELECTED_COLOR);
  });
  it('владелец параметра: эффект — свой цвет, скорость и Time Remap — «Время», остальное — «Основные»', () => {
    expect(ownerColor('shake', 'speed')).toBe(fxColor('shake'));
    expect(ownerColor(undefined, 'speed')).toBe(TIME_COLOR);
    expect(ownerColor(undefined, 'remap')).toBe(TIME_COLOR);
    expect(ownerColor(undefined, 'position')).toBe(MAIN_COLOR);
  });
  it('оси X, Y, Z различаются не только оттенком, но и штрихом', () => {
    const axes = [0, 1, 2].map((i) => axisStyle(MAIN_COLOR, i));
    expect(new Set(axes.map((a) => a.color)).size).toBe(3);
    expect(new Set(axes.map((a) => JSON.stringify(a.dash))).size).toBe(3);
    expect(axes[0]!.color).toBe(MAIN_COLOR);
  });
});
