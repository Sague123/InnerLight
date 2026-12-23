/** Отпечатки геометрии демо-ролика: по 6 моментов на пресет. Файл tests/golden/geometry.json один для всех систем. */
import { evalContext, evaluate } from '../../../../src/core/evaluate.js';
import { evalTexts } from '../text/drive.js';
import type { FontBook } from '../text/font.js';
import { geometryHash } from '../text/geometry.js';
import type { Reel } from './reel.js';

export const goldenTimes = (s: { start: number; end: number }) => [0.04, 0.12, 0.27, 0.41, 0.63, 0.96].map((k) => Math.round((s.start + (s.end - s.start) * k) * 60) / 60 + 0.001);
export function goldenGeometry(reel: Reel, book: FontBook): Record<string, string[]> {
  const ctx = evalContext(reel.doc);
  return Object.fromEntries(reel.shots.map((s) => [s.preset, goldenTimes(s).map((t) => evaluate(reel.doc, t, ctx).tracks.flatMap((x) => x.shots).flatMap((x) => evalTexts(ctx, x, t, book)).map((x) => geometryHash(x.frame)).join('+'))]));
}
