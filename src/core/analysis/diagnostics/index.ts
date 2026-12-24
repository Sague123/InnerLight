/** Проверка монтажа: diagnoseEdit(doc, request) → находки. Документ не меняется, команд не выполняет. */
import type { ProjectDoc } from '../../schema.js';
import { createRun, round, type Scope } from './context.js';
import { checkContinuity } from './continuity.js';
import { checkCurves } from './curve.js';
import { checkSync, type SyncRequest } from './sync.js';
import { DIAGNOSTICS_SCHEMA, type Check, type Diagnostics } from './types.js';

export * from './types.js';
export type { Scope } from './context.js';
export type { SyncRequest } from './sync.js';

export interface DiagnoseRequest { scope?: Scope; sync?: SyncRequest }

export function diagnoseEdit(doc: ProjectDoc, req: DiagnoseRequest = {}): Diagnostics {
  const scope = req.scope ?? {};
  const run = createRun(doc, scope);
  if (scope.shotId && !doc.shots.some((s) => s.id === scope.shotId)) {
    for (const check of ['sync', 'continuity', 'curve'] as Check[]) run.checks.set(check, { done: 0, notes: [`шота «${scope.shotId}» нет`] });
  } else {
    checkSync(run, req.sync);
    checkContinuity(run);
    checkCurves(run);
  }
  const range: [number, number] | null = scope.range ? [scope.range.from, scope.range.to] : null;
  // без времени на таймлайне находку не отбрасываем: молча потерять хуже, чем показать лишнее
  const findings = run.findings.filter((f) => {
    if (!range || (f.parentTime === null && !f.range)) return true;
    const [a, b] = f.range ?? [f.parentTime!, f.parentTime!];
    return b >= range[0] - 1e-6 && a <= range[1] + 1e-6;
  });
  findings.sort((a, b) => (a.parentTime ?? Infinity) - (b.parentTime ?? Infinity) || a.findingId.localeCompare(b.findingId));
  for (const f of findings) if (f.parentTime !== null) f.parentTime = round(f.parentTime);
  return {
    schema: DIAGNOSTICS_SCHEMA, scope: { compId: scope.compId ?? null, shotId: scope.shotId ?? null, range }, fps: run.fps, findings, readOnly: true,
    checks: (['sync', 'continuity', 'curve'] as Check[]).map((check) => {
      const s = run.checks.get(check) ?? { done: 0, notes: [] };
      return { check, status: !s.done ? 'unavailable' : s.notes.length ? 'partial' : 'done', notes: s.notes };
    }),
  };
}
