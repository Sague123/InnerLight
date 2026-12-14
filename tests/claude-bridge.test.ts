/** Связь с Claude: MCP-сервер (JSON-RPC по HTTP, токен), аргументы Claude Code, разбор stream-json. */
import { request } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeArgs, parseStreamLine, shortTool } from '../src/node/claude-cli.js';
import { McpHttpServer } from '../src/node/mcp-http.js';
import { INSTRUCTIONS, SERVER_NAME, TOOLS } from '../src/app/shared/claude-tools.js';

const srv = new McpHttpServer(SERVER_NAME, '1.0.0', TOOLS, async (name, args) => {
  if (name === 'render_frame') throw new Error('нет окна');
  return { content: [{ type: 'text', text: JSON.stringify({ name, args }) }] };
}, INSTRUCTIONS);
const rpc = async (body: unknown, token = srv.token) => {
  const r = await fetch(srv.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: r.status, body: (r.status === 200 ? await r.json() : null) as any };
};
beforeAll(() => srv.start());
afterAll(() => srv.stop());

describe('MCP-сервер', () => {
  it('initialize: версия протокола клиента, инструкция, инструменты', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(r.body.result.protocolVersion).toBe('2025-06-18');
    expect(r.body.result.instructions).toContain('InnerLight');
    expect((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name));
  });
  it('tools/call: результат, ошибка инструмента — isError, неизвестный — ошибка JSON-RPC', async () => {
    const ok = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_layer', arguments: { shot: 'a', layer: 'b' } } });
    expect(JSON.parse(ok.body.result.content[0].text)).toEqual({ name: 'get_layer', args: { shot: 'a', layer: 'b' } });
    const bad = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'render_frame', arguments: { t: 1 } } });
    expect(bad.body.result.isError).toBe(true);
    expect((await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'rm_rf' } })).body.error.code).toBe(-32602);
  });
  it('без токена или с чужим Host — отказ', async () => {
    expect((await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/list' }, 'wrong-token')).status).toBe(401);
    // страница в браузере, которая через DNS-rebinding стучится на 127.0.0.1, придёт с чужим Host
    const u = new URL(srv.url);
    const status = await new Promise<number>((resolve) => {
      const req = request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { Host: 'evil.example', Authorization: `Bearer ${srv.token}` } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.end('{}');
    });
    expect(status).toBe(403);
  });
});

describe('Claude Code', () => {
  it('аргументы: только инструменты InnerLight, без встроенных, промпт — не в аргументах', () => {
    const a = claudeArgs({ mcpConfigFile: '/tmp/m.json', serverName: 'innerlight', resume: 'sess', model: 'opus', flags: new Set(['--tools', '--permission-mode']) });
    expect(a).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--mcp-config', '/tmp/m.json', '--strict-mcp-config', '--allowedTools', 'mcp__innerlight', '--tools', '', '--permission-mode', 'dontAsk', '--resume', 'sess', '--model', 'opus']);
    const old = claudeArgs({ mcpConfigFile: 'm', serverName: 'innerlight', flags: new Set() });
    expect(old).toContain('--disallowedTools');
    expect(old).not.toContain('--tools');
  });
  it('stream-json → события панели', () => {
    expect(parseStreamLine('{"type":"system","subtype":"init","session_id":"s1","model":"opus","mcp_servers":[{"name":"innerlight","status":"connected"}]}')).toEqual([{ kind: 'init', session: 's1', model: 'opus', mcp: [{ name: 'innerlight', status: 'connected' }] }]);
    expect(parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"Делаю"},{"type":"tool_use","id":"t1","name":"mcp__innerlight__apply","input":{"commands":[]}}]}}')).toEqual([{ kind: 'text', text: 'Делаю' }, { kind: 'tool', id: 't1', name: 'mcp__innerlight__apply', input: { commands: [] } }]);
    expect(parseStreamLine('{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":[{"type":"text","text":"нет доступа"}]}]}}')).toEqual([{ kind: 'toolResult', id: 't1', isError: true, text: 'нет доступа' }]);
    expect(parseStreamLine('{"type":"result","subtype":"success","is_error":false,"result":"Готово","session_id":"s1","total_cost_usd":0.1,"num_turns":3}')).toEqual([{ kind: 'done', ok: true, text: 'Готово', session: 's1', costUsd: 0.1, turns: 3 }]);
    expect(parseStreamLine('')).toEqual([]);
    expect(parseStreamLine('не json')[0]!.kind).toBe('error');
    expect(shortTool('mcp__innerlight__render_frame')).toBe('render_frame');
  });
});
