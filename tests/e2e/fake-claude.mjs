#!/usr/bin/env node
/**
 * Поддельный Claude Code для сквозных тестов: тот же интерфейс командной строки и поток stream-json,
 * а «думает» по сценарию — ходит в MCP-сервер InnerLight как настоящий: проект, правки, отказ, запрос доступа,
 * кадр, итог с предложением. Модели здесь нет — проверяется вся цепочка вокруг неё.
 */
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('0.0.0 (Fake Claude)'); process.exit(0); }
if (argv.includes('--help')) { console.log('Usage: claude [options]\n  --tools <tools...>\n  --permission-mode <mode>\n  --resume <id>'); process.exit(0); }

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const cfg = JSON.parse(readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.innerlight;
const resume = arg('--resume');
const session = resume ?? 'fake-session-1';
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;

let id = 0;
async function rpc(method, params, notify = false) {
  const r = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...cfg.headers }, body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(notify ? {} : { id: ++id }) }) });
  if (notify) return null;
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
let tu = 0;
async function tool(name, args) {
  const tid = `tu${++tu}`;
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: tid, name: `mcp__innerlight__${name}`, input: args }] } });
  const r = await rpc('tools/call', { name, arguments: args });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tid, is_error: !!r.isError, content: r.content.filter((c) => c.type === 'text') }] } });
  return r;
}
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const parse = (r) => JSON.parse(r.content.find((c) => c.type === 'text').text);

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
await rpc('notifications/initialized', undefined, true);
const { tools } = await rpc('tools/list');
out({ type: 'system', subtype: 'init', session_id: session, model: 'fake', tools: tools.map((t) => `mcp__innerlight__${t.name}`), mcp_servers: [{ name: 'innerlight', status: 'connected' }] });

if (prompt.includes('ТИПОГРАФИКА')) {
  // пресеты текста и шрифты: права те же, что у apply
  const p = parse(await tool('get_project', {})), mine = p.task.grants.find((g) => /^shots\/[^/]+$/.test(g)), other = p.shots.find((s) => `shots/${s.id}` !== mine);
  const presets = parse(await tool('list_text_presets', {})), fonts = parse(await tool('list_fonts', {}));
  const a = parse(await tool('apply_text_preset', { id: presets[0].id, scene: mine }));
  const font = await tool('apply', { commands: [{ type: 'set_param', target: `${mine}/layers/${a.layer}/params/font`, value: fonts[2].id }] });
  const no = await tool('apply_text_preset', { id: presets[0].id, scene: `shots/${other.id}` });
  const bad = await tool('apply', { commands: [{ type: 'remove_font', font: 'font_x' }] });
  await tool('finish_task', { summary: JSON.stringify({ presets: presets.length, fonts: fonts.length, states: fonts.map((f) => f.state), layer: a.layer, font: !font.isError, denied: !!no.isError, noRemove: !!bad.isError }) });
} else if (resume) {
  say(`Продолжаю разговор (resume=${resume}). Получил: ${prompt.split('\n')[0]}`);
  const p = parse(await tool('get_project', {}));
  await tool('finish_task', { summary: `Посмотрел: шотов ${p.shots.length}.` });
} else {
  const p = parse(await tool('get_project', {}));
  const granted = p.shots.filter((s) => p.task.grants.includes(`shots/${s.id}`));
  const closed = p.shots.find((s) => !p.task.grants.some((g) => g === `shots/${s.id}` || g.startsWith(`shots/${s.id}/`)));
  say(`План: текст по словам и наезд камеры в ${granted.length} помеченных шотах.`);
  for (const s of granted) {
    const cam = s.layers.find((l) => l.type === 'camera');
    await tool('apply', { reason: `аниматик: ${s.name}`, commands: [
      { type: 'add_layer', shot: s.id, layer: { id: `cl_${s.id}`, type: 'text3d', name: 'Текст Claude', params: { text: 'ТЕКСТ', size: 0.4 } } },
      { type: 'add_stack', target: `shots/${s.id}/layers/cl_${s.id}`, item: { type: 'reveal', params: { range: 'word' } } },
      { type: 'set_keys', target: `shots/${s.id}/layers/${cam.id}/params/position`, keys: [{ time: s.start, v: [0, 0, 6] }, { time: s.end, v: [0, 0, 4.5] }] },
    ] });
  }
  if (closed) {
    const cam = closed.layers.find((l) => l.type === 'camera');
    const path = `shots/${closed.id}/layers/${cam.id}`;
    const r = await tool('apply', { commands: [{ type: 'set_param', target: `${path}/params/fov`, value: 28 }] });
    if (r.isError) {
      say('Шот без пометки — прошу доступ к камере.');
      const a = parse(await tool('request_access', { path, reason: 'чтобы сузить кадр в финальном шоте', wait_seconds: 60 }));
      if (a.status === 'allowed') await tool('apply', { reason: 'узкий кадр', commands: [{ type: 'set_param', target: `${path}/params/fov`, value: 28 }] });
    }
  }
  const frame = await tool('render_frame', { t: 1, width: 320 });
  say(frame.content.some((c) => c.type === 'image' && c.data.length > 1000) ? 'Кадр посмотрел.' : 'Кадр пустой!');
  const first = granted[0];
  await tool('finish_task', {
    summary: 'Собрал аниматик в помеченных шотах.',
    suggestions: first ? [{ text: 'Сделать текст тёплым', paths: [`shots/${first.id}/layers/cl_${first.id}`], commands: [{ type: 'set_param', target: `shots/${first.id}/layers/cl_${first.id}/params/color`, value: '#FFB36B' }] }] : [],
  });
}
out({ type: 'result', subtype: 'success', is_error: false, result: 'Готово.', session_id: session, total_cost_usd: 0, num_turns: 5 });
