import { expect, it } from 'vitest';
import { Store } from '../src/core/store.js';
import { createProject } from '../src/core/defaults.js';
import { AgentBridge } from '../src/core/agent/bridge.js';
import { AgentMcpSession } from '../src/node/agent/mcp-session.js';

it('local fake client uses MCP with scoped access, validates input and is revoked on stop', async () => {
  const store = new Store(createProject({ duration: 8 }));
  expect(store.dispatch({ author: 'user', commands: [
    { type: 'add_marker', marker: { id: 'beat', time: { s: 2 }, name: 'Удар' } },
    { type: 'add_shot', id: 's', name: 'Шот', start: { s: 0 }, end: { s: 8 } },
    { type: 'add_layer', shot: 's', layer: { id: 't', type: 'text2d', name: 'Титр' } },
  ] }).ok).toBe(true);
  const bridge = new AgentBridge('test', () => store);
  expect(bridge.start('Титры').ok).toBe(true);
  const session = new AgentMcpSession(bridge); await session.start();
  const cfg = session.config().mcpServers['innerlight-agent']!;
  const request = async (method: string, params: object = {}, auth = cfg.headers.Authorization) => {
    const response = await fetch(cfg.url, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return { status: response.status, body: await response.json() as any };
  };
  const tool = async (name: string, args: object) => (await request('tools/call', { name, arguments: args })).body.result;
  try {
    expect((await request('tools/list', {}, 'Bearer wrong')).status).toBe(401);
    const list = await request('tools/list');
    expect(list.body.result.tools.map((x: { name: string }) => x.name)).toEqual(['get_state', 'command_catalog', 'commands_dry_run', 'commands_apply', 'render_frame', 'request_access', 'beat_titles_dry_run', 'beat_titles_apply']);
    expect((await request('tools/call', { name: 'shell', arguments: {} })).body.error.code).toBe(-32602);
    const state = JSON.parse((await tool('get_state', {})).content[0].text);
    expect(state.project.shots[0].layers.find((x: { id: string }) => x.id === 't').type).toBe('text2d');
    const input = { settings: { kind: 'beat-titles', version: 1, strength: 0.5, returnSeconds: 0.4 }, target: { scene: 'shots/s', layers: ['t'], marker: 'beat' } };
    expect((await tool('beat_titles_dry_run', input)).isError).toBe(true);
    expect((await tool('beat_titles_dry_run', { ...input, script: 'x' })).isError).toBe(true);
    const access = JSON.parse((await tool('request_access', { path: 'shots/s/layers/t', reason: 'Анимировать' })).content[0].text);
    expect(access.request.status).toBe('pending');
    expect(store.answerRequest(access.request.id, true).ok).toBe(true);
    const dry = JSON.parse((await tool('beat_titles_dry_run', input)).content[0].text);
    expect(dry.ok).toBe(true);
    const applied = JSON.parse((await tool('beat_titles_apply', { ...input, expectedSeq: dry.seq })).content[0].text);
    expect(applied.ok).toBe(true);
    expect(store.doc.shots[0]!.layers.find(l => l.id === 't')!.params.opacity!.keys).toHaveLength(3);
  } finally { await session.stop(); }
  expect(store.task).toBeNull();
  await expect(request('tools/list')).rejects.toThrow();
  expect(() => session.config()).toThrow();
});
