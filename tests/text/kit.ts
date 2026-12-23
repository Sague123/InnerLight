import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProject } from '../../src/core/defaults.js';
import { evalContext, evaluate, type LayerFrame, type ShotFrame } from '../../src/core/evaluate.js';
import type { ProjectDoc, ValueT } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { textFrame, type TextFrame } from '../../src/core/text/animate.js';
import { BUNDLED_FONTS } from '../../src/core/text/bundled.js';
import { facesOf, FontBook } from '../../src/core/text/font.js';
import { layoutText, textStyle } from '../../src/core/text/layout.js';

export type Cmd = { type: string } & Record<string, unknown>;
export const T = 'shots/s1/layers/t1';
export const fontFile = (name: string) => path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'app', 'renderer', 'font-files', name);
export const readFont = async (name: string) => new Uint8Array(await fs.readFile(fontFile(name)));
export const bundledBook = async () => new FontBook(await Promise.all(BUNDLED_FONTS.map(async (f) => ({ id: f.id, family: f.family, faces: facesOf(await readFont(f.file)) }))));
export const book: FontBook = await bundledBook();
export const must = (r: ReturnType<Store['dispatch']>) => { if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`); return r; };
export const run = (s: Store, commands: Cmd[], author: 'user' | 'claude' = 'user') => must(s.dispatch({ author, commands }));

/** Проект 10 с, 120 BPM (доля — 0.5 с), шот s1 2…8 с, слой текста t1 и аниматор a1. */
export function project(params: Record<string, ValueT> = {}, animator?: { type: string; params?: Record<string, ValueT> }): Store {
  const s = new Store(createProject({ duration: 10, bpm: 120, seed: 5 }));
  run(s, [
    { type: 'add_shot', id: 's1', name: 'Шот', start: { s: 2 }, end: { s: 8 } },
    { type: 'add_layer', shot: 's1', layer: { id: 't1', type: 'text2d', name: 'Текст', params: { text: 'ОДИН ДВА', font: 'bundled:russo-one', size: 100, ...params } } },
    ...(animator ? [{ type: 'add_stack', target: T, item: { id: 'a1', type: animator.type, params: animator.params ?? {} } }] : []),
  ]);
  return s;
}
/** Слой кадра по id — на любой глубине вложенных композиций. */
export function layerAt(doc: ProjectDoc, t: number, id = 't1', ctx = evalContext(doc)): LayerFrame | null {
  const find = (s: ShotFrame): LayerFrame | null => { for (const l of s.layers) { if (l.id === id) return l; const x = l.scene ? find(l.scene) : null; if (x) return x; } return null; };
  for (const tr of evaluate(doc, t, ctx).tracks) for (const s of tr.shots) { const l = find(s); if (l) return l; }
  return null;
}
export const frameOf = (l: LayerFrame, b: FontBook = book): TextFrame => textFrame(l.params, l.stack, l.text!, b);
export const frame = (doc: ProjectDoc, t: number, id = 't1'): TextFrame => frameOf(layerAt(doc, t, id)!);
export const lay = (p: Record<string, ValueT>) => layoutText(textStyle({ font: 'bundled:russo-one', size: 100, ...p }), book);
/** Место начала каждой буквы (e, f матрицы), px слоя, y вниз. */
export const at = (f: TextFrame) => f.glyphs.map((g) => [g.m[4], g.m[5]] as const);
export const wide = (p: Record<string, ValueT>) => { const L = lay(p).lines[0]!; return L.x1 - L.x0; };
