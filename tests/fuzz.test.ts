import { describe, expect, it } from 'vitest';
import { applyPatches } from '../src/core/patch.js';
import type { ProjectDoc } from '../src/core/schema.js';
import { Store, type JournalEntry } from '../src/core/store.js';
import { fixtureStore, rng } from './helpers.js';

type R = ReturnType<typeof rng>;

/** Правдоподобная случайная команда по текущему документу (иногда заведомо неверная). */
function randomCommand(doc: ProjectDoc, r: R): Record<string, unknown> {
  const shot = doc.shots.length ? r.pick(doc.shots) : undefined;
  const layer = shot?.layers.length ? r.pick(shot.layers) : undefined;
  const propTarget = () => {
    if (layer && r.next() < 0.6) return `shots/${shot!.id}/layers/${layer.id}/props/${r.pick(['position', 'rotation', 'scale', 'opacity', 'rate'])}`;
    return `shots/${shot?.id ?? 'nope'}/camera/props/${r.pick(['position', 'fov', 'rotation'])}`;
  };
  const value = () => (r.next() < 0.5 ? r.float(-3, 3) : [r.float(-3, 3), r.float(-3, 3), r.float(-3, 3)]);
  const time = () => (r.next() < 0.5 ? { s: r.float(0, 12) } : { beat: r.int(0, 24) });
  const anyKey = () => {
    for (const s of doc.shots) for (const p of [...Object.entries(s.camera.props), ...s.layers.flatMap((l) => Object.entries(l.props).map(([k, v]) => [k, v] as const))])
      if (p[1].keys.length && r.next() < 0.3) return { key: p[1].keys[0]!.id };
    return { key: 'k999' };
  };
  const kind = r.int(0, 19);
  switch (kind) {
    case 0: { const start = r.float(0, 11); return { type: 'add_shot', name: 'шот', start, end: Math.min(12, start + r.float(0.1, 2)) }; }
    case 1: return { type: 'remove_shot', shot: shot?.id ?? 'nope' };
    case 2: return { type: 'split_shot', shot: shot?.id ?? 'nope', at: shot ? r.float(shot.start, shot.end) : 1 };
    case 3: return { type: 'set_transition', shot: shot?.id ?? 'nope', transition: r.next() < 0.3 ? null : { type: r.pick(['whip', 'zoom', 'cut']), dur: r.float(0.05, 0.5) } };
    case 4: return { type: 'add_layer', shot: shot?.id ?? 'nope', layer: { type: r.pick(['text3d', 'particles', 'model', 'code']), name: 'слой' } };
    case 5: return { type: 'remove_layer', shot: shot?.id ?? 'nope', layer: layer?.id ?? 'nope' };
    case 6: case 7: return { type: 'set_prop', target: propTarget(), value: value() };
    case 8: case 9: return { type: 'set_key', target: propTarget(), key: { time: time(), v: value(), ease: r.pick(['linear', 'ease', 'overshoot']) } };
    case 10: return { type: 'move_key', target: propTarget(), ...anyKey(), time: time() };
    case 11: return { type: 'delete_key', target: propTarget(), ...anyKey() };
    case 12: return { type: 'set_expr', target: propTarget(), expr: r.next() < 0.5 ? null : "onBeat(2,'push')" };
    case 13: return { type: 'set_camera_rig', shot: shot?.id ?? 'nope', handheld: { amp: r.float(0, 1) }, focus: { pull: r.float(0, 1) } };
    case 14: return { type: 'add_push', shot: shot?.id ?? 'nope', push: { beat: r.int(0, 24), strength: r.float(0, 1) } };
    case 15: return { type: 'set_post', shot: shot?.id ?? 'nope', key: r.pick(['bloom', 'grain', 'flash']), value: r.next() < 0.2 ? null : r.float(0, 1) };
    case 16: return { type: 'set_words', words: Array.from({ length: r.int(0, 5) }, () => ({ t: r.float(0, 11), d: r.float(0.1, 1), text: 'слово' })) };
    case 17: return { type: 'set_macro', macro: { ...(doc.macros.length && r.next() < 0.5 ? { id: r.pick(doc.macros).id } : {}), value: r.float(0, 1) } };
    case 18: return { type: 'add_note', note: { t: r.float(0, 12), text: 'заметка' } };
    default: return { type: 'set_audio', bpm: r.int(90, 170) };
  }
}

describe('критерий приёмки этапа 2', () => {
  it('1000 случайных действий (правки, undo/redo, откаты по слою и к версии), затем отмена всех → исходный документ', () => {
    const r = rng(20261211);
    const store = new Store(fixtureStore().doc);
    const initial = structuredClone(store.doc);
    const journal: JournalEntry[] = [];
    store.subscribe((e) => { if (e.type === 'journal') journal.push(e.entry); });

    // Claude работает в задаче: помечены часть шотов, слой и параметр — остальное должно отклоняться.
    const marks = ['shots/s2', 'shots/s4', 'shots/s3/layers/txt3', 'shots/s1/camera/props/fov', 'audio'];
    expect(store.startTask({ prompt: 'случайная задача', marks }).ok).toBe(true);

    const somePath = () => {
      const recs = store.history;
      const rec = recs.length ? r.pick(recs) : undefined;
      const part = rec?.parts.length ? r.pick(rec.parts) : undefined;
      if (!rec || !part || part.path.startsWith('meta/')) return undefined;
      const segs = part.path.split('/');
      return { rec, path: segs.slice(0, r.int(1, segs.length)).join('/') };
    };

    let ok = 0, parts = 0, denied = 0;
    for (let i = 0; i < 1000; i++) {
      const roll = r.next();
      if (roll < 0.06) { store.undo(); continue; }
      if (roll < 0.09) { store.redo(); continue; }
      if (roll < 0.13) {
        const pick = somePath();
        if (pick && store.revertPart(pick.rec.id, pick.path, { cascade: r.next() < 0.7 }).ok) parts++;
        continue;
      }
      if (roll < 0.15) {
        const pick = somePath();
        if (pick && store.restoreVersion(pick.path, r.next() < 0.3 ? null : pick.rec.id).ok) parts++;
        continue;
      }
      const author = r.next() < 0.6 ? 'user' : 'claude';
      const commands = Array.from({ length: r.int(1, 3) }, () => randomCommand(store.doc, r));
      const res = store.dispatch({ author, commands });
      if (res.ok) ok++;
      else if (res.error.code === 'not_granted') denied++;
    }
    // тест должен реально менять документ, а не только отклонять
    expect(ok).toBeGreaterThan(300);
    expect(parts).toBeGreaterThan(10);
    expect(denied).toBeGreaterThan(10);

    // Журнал доигрывается с нуля до того же документа (это же — восстановление после сбоя).
    const replay = structuredClone(initial);
    for (const e of journal) applyPatches(replay, e.patches);
    expect(replay).toEqual(store.doc);

    const final = structuredClone(store.doc);
    let undos = 0;
    while (store.canUndo) { expect(store.undo().ok).toBe(true); undos++; }
    expect(store.doc).toEqual(initial);
    for (let i = 0; i < undos; i++) expect(store.redo().ok).toBe(true);
    expect(store.doc).toEqual(final);
  });
});
