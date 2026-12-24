import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string;
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'il-agent-bridge-'));
  const video = path.join(dir, 'sample.mp4');
  const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
  execFileSync(ffmpeg, ['-loglevel','error','-y','-f','lavfi','-i','testsrc2=size=640x360:rate=10:duration=4','-c:v','libx264','-threads','1',video]);
  const s = new Store(createProject({ duration: 8 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'video', name: 'sample.mp4', file: video, kind: 'video', w: 640, h: 360, dur: 4, fps: 10, alpha: false, audio: false } },
    { type: 'add_marker', marker: { id: 'beat', name: 'Удар', time: { s: 2 } } },
    { type: 'add_shot', id: 's', name: 'Главный клип', start: { s: 0 }, end: { s: 8 } },
    { type: 'add_layer', shot: 's', layer: { id: 'background', type: 'media', name: 'Видео', source: 'media:video' } },
    { type: 'add_layer', shot: 's', layer: { id: 'title1', type: 'text2d', name: 'Первый титр', params: { text: 'ПЕРВЫЙ', position: [0, -180, 0] } } },
    { type: 'add_layer', shot: 's', layer: { id: 'title2', type: 'text2d', name: 'Второй титр', params: { text: 'ВТОРОЙ', position: [0, 180, 0] } } },
  ] });
  if (!r.ok) throw Error(r.error.message);
  await saveProject(dir, s.doc, s.seq);
  ({ app, page } = await launch(dir));
});
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }); });
it('external MCP client uses the open editor, permissions, grouped rollback and stop', async () => {
  const config = await page.evaluate(`(async () => {
    const m = window.__innerlight;
    const bridge = m.createAgentBridge('test');
    const start = bridge.start('Титры', []);
    if (!start.ok) throw Error(start.error.message);
    window.__agentTestBridge = bridge;
    return m.openAgentConnection(bridge);
  })()`);
  const cfg = (config as { mcpServers: Record<string, { url: string; headers: { Authorization: string } }> }).mcpServers['innerlight-agent']!;
  const call = async (name: string, args: object) => {
    const response = await fetch(cfg.url, { method: 'POST', headers: { Authorization: cfg.headers.Authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const rpc = await response.json() as { result: { isError?: boolean; content: { text: string }[] } };
    return { error: !!rpc.result.isError, value: JSON.parse(rpc.result.content[0]!.text) };
  };
  const input = { settings: { kind:'beat-titles', version:1, strength:0.5, returnSeconds:0.4 }, target: { scene:'shots/s', layers:['title1'], marker:'beat' } };
  expect((await call('get_state', {})).value.project.shots.some((s: { id: string }) => s.id === 's')).toBe(true);
  expect((await call('beat_titles_dry_run', input)).value.error.code).toBe('not_granted');
  const req = await call('request_access', { path: 'shots/s/layers/title1', reason: 'Анимировать титр' });
  expect(req.value.request.status).toBe('pending');
  expect(await page.evaluate(`window.__innerlight.store.answerRequest(${JSON.stringify(req.value.request.id)}, true).ok`)).toBe(true);
  const originalPlayhead = await page.evaluate('window.__innerlight.time');
  const beforePreview = await page.evaluate('window.__innerlight.agentPreview().request(2, 320)') as { status: string; frame?: string };
  expect(beforePreview.status).toBe('ready');
  expect(await page.evaluate('window.__innerlight.time')).toBe(originalPlayhead);
  const dry = await call('beat_titles_dry_run', input); expect(dry.value.ok).toBe(true);
  const applied = await call('beat_titles_apply', { ...input, expectedSeq: dry.value.seq }); expect(applied.value.ok).toBe(true);
  const afterPreview = await page.evaluate('window.__innerlight.agentPreview().request(2, 320)') as { status: string; frame?: string };
  expect(afterPreview.status).toBe('ready');
  expect(afterPreview.frame).not.toBe(beforePreview.frame);
  expect(await page.evaluate('window.__innerlight.time')).toBe(originalPlayhead);
  await fs.mkdir(path.join(out, 'agent-bridge'), { recursive: true });
  await page.evaluate('window.__innerlight.seek(2)');
  await page.waitForTimeout(500);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900));
  await page.screenshot({ path: path.join(out, 'agent-bridge', 'applied-1600.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1024, 768));
  await page.screenshot({ path: path.join(out, 'agent-bridge', 'applied-1024.png') });
  const result = await page.evaluate(`(() => {
    const m = window.__innerlight;
    const layer = () => m.doc.shots.find(s=>s.id==='s').layers.find(l=>l.id==='title1');
    const keys = layer().params.opacity.keys.length;
    const human = m.dispatch([{type:'set_layer',shot:'s',layer:'title2',name:'Правка человека'}], 'Ручная правка');
    const reverted = m.store.revertTransaction(${JSON.stringify(applied.value.txId)});
    return {keys,human,reverted,name:m.doc.shots.find(s=>s.id==='s').layers.find(l=>l.id==='title2').name,remaining:layer().params.opacity?.keys.length ?? 0};
  })()`);
  expect(result).toMatchObject({ keys: 3, human: true, reverted: { ok: true }, name: 'Правка человека', remaining: 0 });
  await fs.mkdir(path.join(out, 'agent-bridge'), { recursive: true });
  await page.screenshot({ path: path.join(out, 'agent-bridge', 'editor-bridge-final.png') });
  await page.evaluate(`window.__innerlight.stopAgentConnection()`);
  await expect(call('get_state', {})).rejects.toThrow();
  await page.evaluate('window.__innerlight.flush()');
  await app.close();
  ({ app, page } = await launch(dir));
  expect(await page.evaluate("window.__innerlight.doc.shots.find(s=>s.id==='s').layers.find(l=>l.id==='title2').name")).toBe('Правка человека');
  expect(await page.evaluate("window.__innerlight.doc.media.some(x=>x.id==='video')")).toBe(true);
  const configAgain = await page.evaluate(`(async () => {
    const m = window.__innerlight, b = m.createAgentBridge('test');
    const started = b.start('Повтор', ['shots/s/layers/title1']);
    if (!started.ok) throw Error(started.error.message);
    return m.openAgentConnection(b);
  })()`);
  const cfgAgain = (configAgain as { mcpServers: Record<string, { url: string; headers: { Authorization: string } }> }).mcpServers['innerlight-agent']!;
  const callAgain = async (name: string, args: object) => {
    const response = await fetch(cfgAgain.url, { method: 'POST', headers: { Authorization: cfgAgain.headers.Authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const rpc = await response.json() as { result: { content: { text: string }[] } };
    return JSON.parse(rpc.result.content[0]!.text);
  };
  const dryAgain = await callAgain('beat_titles_dry_run', input); expect(dryAgain.ok).toBe(true);
  expect((await callAgain('beat_titles_apply', { ...input, expectedSeq: dryAgain.seq })).ok).toBe(true);
  await page.evaluate('window.__innerlight.close()');
  await expect(callAgain('get_state', {})).rejects.toThrow();
});
