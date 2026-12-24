import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { AgentBridge } from '../src/core/agent/bridge.js';

function setup() {
  const store = new Store(createProject({ duration: 8 }));
  const r = store.dispatch({ author: 'user', commands: [
    { type: 'add_marker', marker: { id: 'beat', name: 'Удар', time: { s: 2 } } },
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 8 } },
    { type: 'add_layer', shot: 's', layer: { id: 't1', type: 'text2d', name: 'Первый' } },
    { type: 'add_layer', shot: 's', layer: { id: 't2', type: 'text2d', name: 'Второй' } },
  ] });
  expect(r.ok).toBe(true);
  return store;
}
const settings = { kind: 'beat-titles', version: 1, strength: 0.5, returnSeconds: 0.4 };
const target = { scene: 'shots/s', layers: ['t1'], marker: 'beat' };
const path = 'shots/s/layers/t1';
describe('agent bridge foundation', () => {
  it('defaults to no write scope and dry run applies exactly the same validation', () => {
    const s = setup(), bridge = new AgentBridge('test', () => s);
    expect(bridge.start('Титры').ok).toBe(true);
    const before = structuredClone(s.doc);
    const denied = bridge.dryRun(settings, target);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe('not_granted');
    expect(s.doc).toEqual(before);
    const req = bridge.requestAccess(path, 'Анимировать');
    expect(req.ok).toBe(true);
    if (!req.ok) return;
    expect(s.answerRequest(req.request.id, true).ok).toBe(true);
    const dry = bridge.dryRun(settings, target);
    expect(dry.ok).toBe(true);
    if (!dry.ok) return;
    const preview = bridge.preview(settings, target, dry.seq);
    expect(preview.ok).toBe(true);
    if (preview.ok) expect(preview.doc.shots[0]!.layers.find(l => l.id === 't1')!.params.opacity!.keys).toHaveLength(3);
    expect(s.doc).toEqual(before);
    expect(s.seq).toBe(dry.seq);
    expect(bridge.apply(settings, target, dry.seq).ok).toBe(true);
    expect(s.doc.shots[0]!.layers.find(l => l.id === 't1')!.params.opacity!.keys).toHaveLength(3);
    expect(s.undo().ok).toBe(true);
    expect(s.doc.shots[0]!.layers.find(l => l.id === 't1')!.params.opacity?.keys ?? []).toHaveLength(0);
  });
  it('rejects stale plans and changing a different project', () => {
    let s = setup(); const bridge = new AgentBridge('test', () => s);
    expect(bridge.start('Титры', [path]).ok).toBe(true);
    const dry = bridge.dryRun(settings, target); expect(dry.ok).toBe(true); if (!dry.ok) return;
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_layer', shot: 's', layer: 't2', name: 'Человек' }] }).ok).toBe(true);
    expect(bridge.apply(settings, target, dry.seq)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    s = setup(); expect(bridge.state()).toMatchObject({ ok: false, error: { code: 'project_changed' } });
    bridge.stop(); expect(bridge.state()).toMatchObject({ ok: false, error: { code: 'stopped' } });
  });
  it('addressed rollback preserves later independent human changes and rejects overlapping ones', () => {
    const s = setup(), bridge = new AgentBridge('test', () => s); bridge.start('Титры', [path]);
    const dry = bridge.dryRun(settings, target); if (!dry.ok) throw Error(dry.error.message);
    const applied = bridge.apply(settings, target, dry.seq); if (!applied.ok) throw Error(applied.error.message);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_layer', shot: 's', layer: 't2', name: 'Человек' }] }).ok).toBe(true);
    expect(s.revertTransaction(applied.txId).ok).toBe(true);
    expect(s.doc.shots[0]!.layers.find(l => l.id === 't2')!.name).toBe('Человек');
    expect(s.doc.shots[0]!.layers.find(l => l.id === 't1')!.params.opacity?.keys ?? []).toHaveLength(0);
  });
  it('rejects a targeted rollback when a later human edit touches the same parameter', () => {
    const s = setup(), bridge = new AgentBridge('test', () => s); bridge.start('Титры', [path]);
    const dry = bridge.dryRun(settings, target); if (!dry.ok) throw Error(dry.error.message);
    const applied = bridge.apply(settings, target, dry.seq); if (!applied.ok) throw Error(applied.error.message);
    expect(s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: `${path}/params/opacity`, value: 0.7 }] }).ok).toBe(true);
    expect(s.revertTransaction(applied.txId)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('rejects unsupported payloads and previously animated opacity', () => {
    const s = setup(), bridge = new AgentBridge('test', () => s); bridge.start('Титры', [path]);
    expect(bridge.dryRun({ ...settings, script: 'anything' }, target).ok).toBe(false);
    expect(bridge.dryRun(settings, { ...target, layers: ['missing'] }).ok).toBe(false);
    const dry = bridge.dryRun(settings, target); if (!dry.ok) throw Error(dry.error.message);
    expect(bridge.apply(settings, target, dry.seq).ok).toBe(true);
    expect(bridge.dryRun(settings, target)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});

it('previews a real Claude suggestion without applying it, then applies as one transaction', () => {
  const s = setup();
  expect(s.startTask({ prompt: 'Предложения', marks: [] }).ok).toBe(true);
  expect(s.endTask({ suggestions: [{ text: 'Более прозрачный титр', paths: [path], commands: [{ type: 'set_param', target: `${path}/params/opacity`, value: 0.4 }] }] }).ok).toBe(true);
  const before = structuredClone(s.doc), seq = s.seq, id = s.suggestions[0]!.id;
  const preview = s.previewSuggestion(id);
  expect(preview.ok).toBe(true);
  if (preview.ok) expect(preview.doc.shots[0]!.layers.find(l => l.id === 't1')!.params.opacity!.value).toBe(0.4);
  expect(s.doc).toEqual(before); expect(s.seq).toBe(seq);
  expect(s.applySuggestion(id).ok).toBe(true);
  expect(s.undo().ok).toBe(true);
  expect(s.doc).toEqual(before);
});
