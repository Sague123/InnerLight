/** Случайность прототипа: только хэш от зерна — никаких Math.random. Один и тот же вход даёт одно и то же на любой ОС. */

export function hashInt(n: number): number {
  let x = Math.imul(n | 0, 0x27d4eb2d) ^ 0x165667b1;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> 0;
}
/** Несколько чисел → одно зерно. */
export const mix = (...ns: number[]): number => ns.reduce((h, n) => hashInt((h ^ Math.imul(n | 0, 0x9e3779b1)) | 0), 0x2545f491);
/** [0, 1) */
export const rand01 = (...ns: number[]): number => mix(...ns) / 4294967296;
/** [-1, 1) */
export const randSigned = (...ns: number[]): number => rand01(...ns) * 2 - 1;

/** Перестановка 0…n−1 (Фишер — Йетс) по зерну: место i → номер в очереди. */
export function permutation(n: number, seed: number): number[] {
  const p = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand01(seed, i) * (i + 1));
    [p[i], p[j]] = [p[j]!, p[i]!];
  }
  return p;
}
