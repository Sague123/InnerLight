import type { PassDesc } from './plan.js';

/** Последний читатель каждой текстуры плана, включая локальную копию исходника. */
export function lastReads(plan: readonly PassDesc[]): Map<string, number> {
  const last = new Map<string, number>();
  plan.forEach((pass, i) => Object.values(pass.inputs).forEach((id) => last.set(id, i)));
  return last;
}
