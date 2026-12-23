/**
 * Кривые аниматоров текста: все пресеты движка (src/core/curves.ts) + резкие кривые, без которых кинетика вялая.
 * У ключей по-прежнему свои кривые и ручки Безье; эти работают внутри аниматора — на пути каждого фрагмента.
 */
import { EASES as CORE } from '../../../../src/core/curves.js';

export const TEXT_EASES = ['linear', 'ease', 'ease-in', 'ease-out', 'anticipate', 'overshoot', 'quint-out', 'expo-out', 'expo-in', 'expo-in-out', 'back-out', 'elastic', 'bounce', 'steps4'] as const;
export type TextEase = (typeof TEXT_EASES)[number];
export const TEXT_EASE_LABELS: Record<TextEase, string> = {
  linear: 'Линейно', ease: 'Плавно', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'Замах', overshoot: 'Перелёт',
  'quint-out': 'Резкое торможение', 'expo-out': 'Экспонента: торможение', 'expo-in': 'Экспонента: разгон', 'expo-in-out': 'Экспонента: обе стороны',
  'back-out': 'Сильный перелёт', elastic: 'Пружина', bounce: 'Отскок', steps4: 'Ступени (4)',
};

const expoOut = (x: number) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x));
const expoIn = (x: number) => (x <= 0 ? 0 : 2 ** (10 * x - 10));
function bounce(x: number): number {
  const n = 7.5625, d = 2.75;
  if (x < 1 / d) return n * x * x;
  if (x < 2 / d) return n * (x - 1.5 / d) ** 2 + 0.75;
  if (x < 2.5 / d) return n * (x - 2.25 / d) ** 2 + 0.9375;
  return n * (x - 2.625 / d) ** 2 + 0.984375;
}
const own: Record<string, (x: number) => number> = {
  'quint-out': (x) => 1 - (1 - x) ** 5,
  'expo-out': expoOut,
  'expo-in': expoIn,
  'expo-in-out': (x) => (x < 0.5 ? expoIn(2 * x) / 2 : 0.5 + expoOut(2 * x - 1) / 2),
  'back-out': (x) => { const c = 2.9; return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2; },
  elastic: (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 2 ** (-9 * x) * Math.sin(((x * 9 - 0.75) * 2 * Math.PI) / 3) + 1),
  bounce,
  steps4: (x) => Math.min(1, Math.floor(x * 4 + 1e-9) / 4),
};
/** Доля пути при доле времени x (x вне 0…1 прижимается к краям). Концы — ровно 0 и 1. */
export function textEase(name: unknown, x: number): number {
  const u = Math.max(0, Math.min(1, x));
  if (u === 0) return 0;
  if (u === 1) return 1;
  const f = own[name as string] ?? CORE[name as keyof typeof CORE] ?? CORE.linear;
  return f(u);
}
