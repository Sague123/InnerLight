import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { AgentBridge } from '../src/core/agent/bridge.js';
import { commandCatalog } from '../src/core/agent/command-catalog.js';

import { sceneCommands as scene } from './fixtures/agent-3d-scene.js';

describe('typed agent command batch', () => {
  it('catalog derives schemas and parameter metadata from real registry', () => {
    const c = commandCatalog();
    expect(c.schema).toBe('innerlight.agent-commands/1');
    expect(c.commands.some((x) => x.type === 'add_composition')).toBe(true);
    expect(c.commands.some((x) => x.type === 'set_expr')).toBe(false);
    expect(c.nodeTypes.find((x) => x.kind === 'layer' && x.type === 'light')?.params.castShadow?.type).toBe('bool');
  });
  it('dry run is scoped and atomic; 3D scene is one undo and redo', () => {
    const s = new Store(createProject({ duration: 8 })), b = new AgentBridge('test', () => s), before = structuredClone(s.doc);
    expect(b.start('Сцена').ok).toBe(true);
    expect(b.commandsDryRun(scene)).toMatchObject({ ok: false, error: { code: 'not_granted' } });
    const r1 = b.requestAccess('compositions', 'Сцена'); if (!r1.ok) throw Error(r1.error.message); s.answerRequest(r1.request.id, true);
    const r2 = b.requestAccess('shots', 'Монтаж'); if (!r2.ok) throw Error(r2.error.message); s.answerRequest(r2.request.id, true);
    const dry = b.commandsDryRun(scene); if (!dry.ok) throw Error(dry.error.message);
    expect(s.doc).toEqual(before); expect(dry.commandCount).toBe(scene.length);
    const apply = b.commandsApply(scene, dry.seq); if (!apply.ok) throw Error(apply.error.message);
    expect(s.doc.compositions.find((c) => c.id === 'stage')?.layers.map((l) => l.id)).toEqual(expect.arrayContaining(['cam', 'lamp', 'title']));
    expect(s.undo().ok).toBe(true); expect(s.doc).toEqual(before);
    expect(s.redo().ok).toBe(true); expect(s.doc.shots.some((x) => x.id === 'shot3d')).toBe(true);
  });
  it('rejects filesystem, expressions, unknown commands and stale plans', () => {
    const s = new Store(createProject()), b = new AgentBridge('test', () => s); b.start('test', ['shots']);
    for (const bad of [
      { type: 'set_expr', target: 'shots/x/params/speed', expr: '1' },
      { type: 'add_layer', shot: 's', layer: { name: 'X', type: 'media', source: '/tmp/input.mp4' } },
      { type: 'shell', command: 'ls' },
      { type: 'add_stack', target: 'shots/s', item: { type: 'material', params: { map: '/tmp/a' } } },
    ]) expect(b.commandsDryRun([bad])).toMatchObject({ ok: false, error: { code: 'invalid' } });
    const plan = b.commandsDryRun([{ type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 1 } }]);
    if (!plan.ok) throw Error(plan.error.message);
    expect(b.commandsApply([{ type: 'add_shot', id: 'b', name: 'B', start: { s: 0 }, end: { s: 1 } }], plan.seq)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    s.dispatch({ author: 'user', commands: [{ type: 'add_marker', marker: { name: 'M', time: { s: 0 } } }] });
    expect(b.commandsApply([{ type: 'add_shot', id: 'a', name: 'A', start: { s: 0 }, end: { s: 1 } }], plan.seq)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});
