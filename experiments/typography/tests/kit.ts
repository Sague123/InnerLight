import { createProject } from '../../../src/core/defaults.js';
import { evalContext, evaluate } from '../../../src/core/evaluate.js';
import type { ProjectDoc, ValueT } from '../../../src/core/schema.js';
import { Store } from '../../../src/core/store.js';
import { bundledBook } from '../src/node/bundled-fonts.js';
import type { TextFrame } from '../src/text/animate.js';
import { evalText } from '../src/text/drive.js';
import type { FontBook } from '../src/text/font.js';
import { layoutText, textStyle } from '../src/text/layout.js';
import '../src/text/specs.js';

export type Cmd = { type: string } & Record<string, unknown>;
export const T = 'shots/s1/layers/t1';
export const book: FontBook = await bundledBook();
export const must = (r: ReturnType<Store['dispatch']>) => { if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`); return r; };
export const run = (s: Store, commands: Cmd[], author: 'user' | 'claude' = 'user') => must(s.dispatch({ author, commands }));

/** Проект 10 с, 120 BPM (доля — 0.5 с), шот s1 2…8 с, слой текста t1 и аниматор a1. */
export function project(params: Record<string, ValueT> = {}, animator?: { type: string; params?: Record<string, ValueT> }): Store {
  const s = new Store(createProject({ duration: 10, bpm: 120, seed: 5 }));
  run(s, [
    { type: 'add_shot', id: 's1', name: 'Шот', start: { s: 2 }, end: { s: 8 } },
    { type: 'add_layer', shot: 's1', layer: { id: 't1', type: 'text2d', name: 'Текст', params: { text: 'ОДИН ДВА', font: 'Russo One', size: 100, ...params } } },
    ...(animator ? [{ type: 'add_stack', target: T, item: { id: 'a1', type: animator.type, params: animator.params ?? {} } }] : []),
  ]);
  return s;
}
export function frame(doc: ProjectDoc, t: number, b: FontBook = book): TextFrame {
  const ctx = evalContext(doc), f = evaluate(doc, t, ctx), shot = f.tracks.flatMap((x) => x.shots)[0]!;
  return evalText(ctx, shot, shot.layers.find((l) => l.id === 't1')!, t, b);
}
export const lay = (p: Record<string, ValueT>) => layoutText(textStyle({ font: 'Russo One', size: 100, ...p }), book);
/** Место начала каждой буквы (e, f матрицы), px слоя, y вниз. */
export const at = (f: TextFrame) => f.glyphs.map((g) => [g.m[4], g.m[5]] as const);
export const wide = (p: Record<string, ValueT>) => { const L = lay(p).lines[0]!; return L.x1 - L.x0; };
