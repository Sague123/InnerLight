import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { sceneCommands } from '../fixtures/agent-3d-scene.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string;
beforeAll(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'il-agent-commands-')); await saveProject(dir, createProject({ duration: 8 }), 0); ({ app, page } = await launch(dir)); });
afterAll(async () => { await app?.close(); await fs.rm(dir, { recursive: true, force: true }); });
it('external client builds a real editable 3D composition in one scoped transaction', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 900));
  const cfgAll = await page.evaluate(`(async () => { const m=window.__innerlight, b=m.createAgentBridge('test'); const r=b.start('3D сцена',[]); if(!r.ok) throw Error(r.error.message); return m.openAgentConnection(b); })()`);
  const cfg = (cfgAll as {mcpServers: Record<string,{url:string;headers:{Authorization:string}}>}).mcpServers['innerlight-agent']!;
  const call = async (name: string, args: object) => {
    const response = await fetch(cfg.url, { method:'POST', headers:{Authorization:cfg.headers.Authorization, 'Content-Type':'application/json'}, body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}) });
    const rpc = await response.json() as {result:{content:{text:string}[]}}; return JSON.parse(rpc.result.content[0]!.text);
  };
  const catalog = await call('command_catalog', {});
  expect(catalog.catalog.schema).toBe('innerlight.agent-commands/1');
  expect((await call('commands_dry_run', { commands: sceneCommands })).error.code).toBe('not_granted');
  // The trusted UI makes the explicit approval; the client cannot approve its own request.
  for (const target of ['compositions', 'shots']) {
    const req = await call('request_access', {path:target,reason:'Создать демонстрационную сцену'});
    expect(req.request.status).toBe('pending');
    expect(await page.evaluate(`window.__innerlight.store.answerRequest(${JSON.stringify(req.request.id)}, true).ok`)).toBe(true);
  }
  const dry = await call('commands_dry_run', {commands:sceneCommands}); expect(dry.ok).toBe(true);
  const applied = await call('commands_apply', {commands:sceneCommands,expectedSeq:dry.seq}); expect(applied.ok).toBe(true);
  const state = await call('get_state', {});
  const comp = state.project.compositions.find((x: {id:string}) => x.id === 'stage');
  expect(comp.layers.map((x: {id:string}) => x.id)).toEqual(expect.arrayContaining(['cam','lamp','title']));
  expect(comp.layers.find((x: {id:string}) => x.id === 'title').params.rotation.keys).toHaveLength(2);
  expect(comp.layers.find((x: {id:string}) => x.id === 'lamp').params.castShadow.value).toBe(true);
  const frameAt = async (time: number) => {
    const response = await fetch(cfg.url, { method:'POST', headers:{Authorization:cfg.headers.Authorization, 'Content-Type':'application/json'}, body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'render_frame',arguments:{time,width:320}}}) });
    const rpc = await response.json() as {result:{content:{type:string;data?:string}[]}};
    return rpc.result.content.find((c) => c.type === 'image')?.data;
  };
  const beforeTime = await page.evaluate('window.__innerlight.time');
  const a = await frameAt(0), b = await frameAt(1);
  expect(a).toBeTruthy(); expect(b).toBeTruthy(); expect(a).not.toBe(b);
  expect(Buffer.from(a!, 'base64').subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));
  expect(await page.evaluate('window.__innerlight.time')).toBe(beforeTime);
  await page.getByRole('button', { name: 'Открыть композицию Сцена' }).click();
  await fs.mkdir(path.join(out,'agent-commands'),{recursive:true});
  await page.screenshot({path:path.join(out,'agent-commands','scene-1600.png')});
  await page.getByRole('button', { name:'Отменить', exact:true }).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions.some(c=>c.id==='stage')")).toBe(false);
  await page.getByRole('button', { name:'Повторить', exact:true }).click();
  expect(await page.evaluate("window.__innerlight.doc.compositions.some(c=>c.id==='stage')")).toBe(true);
  await page.evaluate('window.__innerlight.stopAgentConnection()');
});
