import { describe, expect, it } from 'vitest';
import { applyPatches } from '../src/core/patch.js';
import { evaluate } from '../src/core/evaluate.js';
import type { ProjectDoc } from '../src/core/schema.js';
import { Store, type JournalEntry } from '../src/core/store.js';
import { fixtureStore, rng } from './helpers.js';

type R = ReturnType<typeof rng>;

/** Правдоподобная случайная команда v2 по текущему документу (иногда заведомо неверная). */
function randomCommand(doc: ProjectDoc, r: R): Record<string, unknown> {
  const shot = doc.shots.length ? r.pick(doc.shots) : undefined;
  const sid = shot?.id ?? 'nope';
  const layer = shot?.layers.length ? r.pick(shot.layers) : undefined;
  const lid = layer?.id ?? 'nope';
  const inst = layer?.stack.length ? r.pick(layer.stack) : undefined;
  const post = shot?.post.length ? r.pick(shot.post) : undefined;
  const marker = doc.markers.length ? r.pick(doc.markers) : undefined;
  /** Реальный параметр слоя, стека или поста (иногда — заведомо несуществующий). */
  const pick = (): { path: string; cur: unknown } => {
    const roll = r.next();
    if (roll < 0.05) return { path: `shots/${sid}/layers/${lid}/params/nope`, cur: 0 };
    const from = (base: string, params: Record<string, { value: unknown }> | undefined) => {
      const names = Object.keys(params ?? {});
      const n = names.length ? r.pick(names) : 'nope';
      return { path: `${base}/params/${n}`, cur: params?.[n]?.value ?? 0 };
    };
    if (inst && roll < 0.3) return from(`shots/${sid}/layers/${lid}/stack/${inst.id}`, inst.params);
    if (post && roll < 0.4) return from(`shots/${sid}/post/${post.id}`, post.params);
    return from(`shots/${sid}/layers/${lid}`, layer?.params);
  };
  const target = () => pick().path;
  /** Значение того же вида, что и текущее (иногда — заведомо не того). */
  const valueLike = (cur: unknown): unknown => {
    if (r.next() < 0.05) return 'не то';
    if (typeof cur === 'number') return r.float(0, 1);
    if (Array.isArray(cur)) return cur.map(() => r.float(-3, 3));
    if (typeof cur === 'string' && /^#[0-9a-f]{6}$/i.test(cur)) return r.pick(['#FF9F43', '#4C8DFF', '#FFFFFF']);
    return cur;
  };
  const value = () => r.pick<unknown>([r.float(0, 1), [r.float(-3, 3), r.float(-3, 3), r.float(-3, 3)], '#FF9F43']);
  const time = () => {
    const x = r.next();
    if (x < 0.4) return { s: r.float(0, 12) };
    if (x < 0.7 || !marker) return { beat: r.int(0, 24) };
    return { marker: marker.id, offset: r.float(-0.5, 0.5) };
  };
  const anyKey = () => {
    for (const s of doc.shots) for (const l of s.layers) for (const p of Object.values(l.params)) if (p.keys.length && r.next() < 0.3) return p.keys[0]!.id;
    return 'k999';
  };
  const anyBehavior = () => {
    for (const s of doc.shots) for (const l of s.layers) for (const p of Object.values(l.params)) if (p.behaviors.length && r.next() < 0.3) return p.behaviors[0]!.id;
    return 'b999';
  };
  const vt = () => (doc.videoTracks.length && r.next() < 0.9 ? r.pick(doc.videoTracks).id : 'nope');
  switch (r.int(0, 39)) {
    case 0: { const start = r.float(0, 11); return { type: 'add_shot', name: 'шот', start: { s: start }, end: { s: Math.min(12, start + r.float(0.1, 2)) } }; }
    case 1: return { type: 'remove_shot', shot: sid };
    case 2: return { type: 'split_shot', shot: sid, at: r.float(0.1, 11.9) };
    case 3: return { type: 'set_transition', shot: sid, transition: r.next() < 0.3 ? null : { type: r.pick(['whip', 'zoom', 'cut', 'fade', 'hologram']), dur: r.float(0.05, 0.5) } };
    case 4: return { type: 'add_layer', shot: sid, layer: { type: r.pick(['text3d', 'emitter', 'light', 'adjustment', 'environment']), name: 'слой', parent: r.next() < 0.2 ? lid : null } };
    case 5: return { type: 'remove_layer', shot: sid, layer: lid };
    case 6: return { type: 'add_stack', target: r.next() < 0.7 ? `shots/${sid}/layers/${lid}` : `shots/${sid}`, item: { type: r.pick(['glow', 'blur', 'reveal', 'spawnRate', 'curl', 'bloom', 'grain', 'render']) } };
    case 7: return { type: 'remove_stack', target: `shots/${sid}/layers/${lid}`, item: inst?.id ?? 'nope' };
    case 8: return { type: 'move_stack', target: `shots/${sid}/layers/${lid}`, item: inst?.id ?? 'nope', index: r.int(0, 3) };
    case 9: case 10: { const t = pick(); return { type: 'set_param', target: t.path, value: valueLike(t.cur) }; }
    case 11: case 12: { const t = pick(); return { type: 'set_key', target: t.path, key: { time: time(), v: valueLike(t.cur), ease: r.pick(['linear', 'ease', 'overshoot', 'hold']) } }; }
    case 13: return { type: 'move_key', target: target(), key: anyKey(), time: time() };
    case 14: return { type: 'delete_key', target: target(), key: anyKey() };
    case 15: return { type: 'add_behavior', target: target(), behavior: r.next() < 0.5 ? { type: 'wiggle', params: { amount: r.float(0, 0.5) } } : { type: 'trigger', params: { source: r.pick(['beat', 'kick', 'markers']), amount: r.float(0, 1) } } };
    case 16: return { type: 'set_behavior', target: target(), behavior: anyBehavior(), enabled: r.next() < 0.5 };
    case 17: return { type: 'add_marker', marker: { time: r.next() < 0.5 ? { s: r.float(0, 12) } : { beat: r.int(0, 24) }, name: 'метка' } };
    case 18: return { type: 'set_marker', marker: marker?.id ?? 'nope', time: { s: r.float(0, 12) } };
    case 19: return { type: 'remove_marker', marker: marker?.id ?? 'nope', detach: r.next() < 0.7 };
    case 20: return { type: 'set_words', words: Array.from({ length: r.int(0, 4) }, () => ({ t: time(), d: r.float(0.1, 1), text: 'слово' })) };
    case 21: return { type: 'set_grid', bpm: r.int(90, 170) };
    case 22: return { type: 'set_layer', shot: sid, layer: lid, enabled: r.next() < 0.5, name: 'x' };
    case 23: return { type: 'add_note', note: { t: time(), text: 'заметка' } };
    case 24: return { type: 'set_range', range: r.next() < 0.2 ? null : { in: time(), out: time() } };
    case 25: return { type: 'add_audio_track' };
    case 26: case 27: {
      const tr = doc.audioTracks.length && r.next() < 0.7 ? { track: r.pick(doc.audioTracks).id } : {};
      return { type: 'add_audio', clip: { ...tr, name: 'звук', file: 'media/a.wav', role: r.pick(['music', 'sfx', 'voice']), offset: r.float(-1, 11), ...(r.next() < 0.8 ? { dur: r.float(0.1, 4) } : {}) } };
    }
    case 28: {
      const c = doc.audio.length ? r.pick(doc.audio).id : 'nope';
      return r.pick<Record<string, unknown>>([
        { type: 'set_audio', clip: c, offset: r.float(-1, 11) },
        { type: 'set_audio', clip: c, in: r.float(0, 2), dur: r.float(0.1, 3), fadeIn: r.float(0, 0.5) },
        { type: 'set_audio', clip: c, track: doc.audioTracks.length ? r.pick(doc.audioTracks).id : 'nope', fadeOut: r.float(0, 0.5) },
        { type: 'set_audio_track', track: doc.audioTracks.length ? r.pick(doc.audioTracks).id : 'nope', gain: r.float(0, 2), muted: r.next() < 0.3 },
      ]);
    }
    case 29: return { type: 'split_audio', clip: doc.audio.length ? r.pick(doc.audio).id : 'nope', at: r.float(0, 12) };
    case 30: return r.next() < 0.5
      ? { type: 'remove_audio', clip: doc.audio.length ? r.pick(doc.audio).id : 'nope' }
      : { type: 'remove_audio_track', track: doc.audioTracks.length ? r.pick(doc.audioTracks).id : 'nope', withClips: r.next() < 0.7 };
    case 31: return { type: 'move_audio_track', track: doc.audioTracks.length ? r.pick(doc.audioTracks).id : 'nope', index: r.int(0, 3) };
    case 32: return { type: 'add_video_track', ...(r.next() < 0.3 ? { index: r.int(0, 2) } : {}) };
    case 33: return { type: 'set_video_track', track: vt(), ...(r.next() < 0.5 ? { hidden: r.next() < 0.5 } : { locked: r.next() < 0.3 }) };
    case 34: return { type: 'move_video_track', track: vt(), index: r.int(0, 2) };
    case 35: return { type: 'remove_video_track', track: vt(), withShots: r.next() < 0.5 };
    case 36: { const start = r.float(0, 11); return { type: 'add_shot', name: 'верх', track: vt(), start: { s: start }, end: { s: Math.min(12, start + r.float(0.1, 2)) } }; }
    case 37: { const start = r.float(0, 11); return { type: 'move_shot', shot: sid, track: vt(), start: { s: start }, end: { s: start + r.float(0.1, 2) }, withKeys: r.next() < 0.5 }; }
    case 38: return r.next() < 0.5
      ? { type: 'set_param', target: `shots/${sid}/params/${r.pick(['opacity', 'blend'])}`, value: r.next() < 0.5 ? r.float(0, 1) : r.pick(['add', 'screen', 'normal']) }
      : { type: 'set_key', target: `shots/${sid}/params/opacity`, key: { time: time(), v: r.float(0, 1) } };
    case 39: return { type: 'set_settings', media: r.pick(['link', 'copy']), exportFormat: r.pick(['mp4', 'prores', 'png']) };
    default: return { type: 'set_macro', macro: { ...(doc.macros.length && r.next() < 0.5 ? { id: r.pick(doc.macros).id } : {}), value: r.float(0, 1) } };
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
    const marks = ['shots/s2', 'shots/s4', 'shots/s3/layers/txt3', 'shots/s1/layers/cam1/params/fov', 'markers', 'grid'];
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
    expect(ok).toBeGreaterThan(200);
    expect(parts).toBeGreaterThan(10);
    expect(denied).toBeGreaterThan(10);

    // Журнал доигрывается с нуля до того же документа (это же — восстановление после сбоя).
    const replay = structuredClone(initial);
    for (const e of journal) applyPatches(replay, e.patches);
    expect(replay).toEqual(store.doc);

    // Любой документ, до которого дошли, считается: evaluate не падает и детерминирован.
    for (const t of [0, 2.5, 5.81, 11.99]) expect(evaluate(store.doc, t)).toEqual(evaluate(structuredClone(store.doc), t));

    const final = structuredClone(store.doc);
    let undos = 0;
    while (store.canUndo) { expect(store.undo().ok).toBe(true); undos++; }
    expect(store.doc).toEqual(initial);
    for (let i = 0; i < undos; i++) expect(store.redo().ok).toBe(true);
    expect(store.doc).toEqual(final);
  });
});
