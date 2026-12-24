/** Общее для проверок: сцены выбранной области и перевод их времени в время таймлайна. */
import { childScene, evalContext, sceneRef, type EvalContext, type SceneRef } from '../../evaluate.js';
import type { ProjectDoc } from '../../schema.js';
import { inverter, type Inverter } from '../material/timemap.js';
import type { CheckStatus, Finding } from './types.js';

export interface Scope { compId?: string; shotId?: string; range?: { from: number; to: number } }

export interface Run {
  doc: ProjectDoc;
  ev: EvalContext;
  fps: number;
  scope: Scope;
  /** Сцены в области: корни шотов и вложенные композиции; shot — шот верхнего уровня. */
  scenes: { scene: SceneRef; shot: string }[];
  findings: Finding[];
  checks: Map<CheckStatus['check'], { done: number; notes: string[] }>;
  /** Время сцены → таймлайн; null — не однозначно. */
  toParent(scene: SceneRef, sceneTime: number): number | null;
}

export const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

export function createRun(doc: ProjectDoc, scope: Scope): Run {
  const ev = evalContext(doc);
  const scenes: Run['scenes'] = [];
  const walk = (scene: SceneRef, shot: string) => {
    if (!scope.compId || scene.comp?.id === scope.compId) scenes.push({ scene, shot });
    for (const l of scene.layers) if (l.type === 'comp' && l.enabled) { const kid = childScene(ev, scene, l.id); if (kid) walk(kid, shot); }
  };
  for (const s of doc.shots) {
    if (scope.shotId && s.id !== scope.shotId) continue;
    const root = sceneRef(ev, s.id);
    if (root) walk(root, s.id);
  }
  const inv = new Map<string, Inverter>();
  return {
    doc, ev, fps: doc.comp.fps, scope, scenes, findings: [], checks: new Map(),
    toParent(scene, sceneTime) {
      let i = inv.get(scene.id);
      if (!i) {
        const clock = (t: number) => (t >= scene.start && t < scene.end ? scene.clock(t) : NaN);
        inv.set(scene.id, (i = inverter({ id: scene.id, shot: null, start: scene.start, end: scene.end, fileAt: clock }, doc.comp.fps)));
      }
      const r = i.find(sceneTime);
      return 'placement' in r ? r.placement.parentTimelineTime : null;
    },
  };
}

export function status(run: Run, check: CheckStatus['check']) {
  let s = run.checks.get(check);
  if (!s) run.checks.set(check, (s = { done: 0, notes: [] }));
  return s;
}
