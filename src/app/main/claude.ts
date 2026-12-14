/**
 * Claude в приложении: MCP-сервер InnerLight на 127.0.0.1 и Claude Code, запущенный в фоне.
 * Вызовы инструментов уходят в окно редактора (там живёт Store) и возвращаются ответом.
 */
import { app, ipcMain, type BrowserWindow } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { claudeArgs, findClaude, parseStreamLine, probeClaude, type ClaudeCommand, type ClaudeEvent } from '../../node/claude-cli.js';
import { McpHttpServer, type ToolResult } from '../../node/mcp-http.js';
import { INSTRUCTIONS, SERVER_NAME, TOOLS } from '../shared/claude-tools.js';

export interface ClaudeSettings { path: string | null; model: string | null }
export interface ClaudeStatus { found: boolean; version?: string; path?: string; error?: string }

let mcp: McpHttpServer | null = null;
let proc: ChildProcess | null = null;
let found: { cmd: ClaudeCommand; flags: Set<string>; version: string } | null = null;
const pending = new Map<number, (r: ToolResult) => void>();
let callSeq = 0;

const settingsFile = () => path.join(app.getPath('userData'), 'claude.json');
async function readSettings(): Promise<ClaudeSettings> {
  try { return { path: null, model: null, ...(JSON.parse(await fs.readFile(settingsFile(), 'utf8')) as Partial<ClaudeSettings>) }; } catch { return { path: null, model: null }; }
}

async function locate(force = false): Promise<ClaudeStatus> {
  if (found && !force) return { found: true, version: found.version, path: found.cmd.pre[0] ?? found.cmd.cmd };
  found = null;
  const s = await readSettings();
  const cmd = await findClaude(s.path);
  if (!cmd) return { found: false, error: 'Claude Code не найден. Установи его (claude.com/claude-code) и войди командой claude в терминале — или укажи путь к нему.' };
  try {
    const p = await probeClaude(cmd);
    found = { cmd, ...p };
    return { found: true, version: p.version, path: cmd.pre[0] ?? cmd.cmd };
  } catch (e) {
    return { found: false, error: `Claude Code найден (${cmd.cmd}), но не запускается: ${(e as Error).message}` };
  }
}

export function registerClaudeIpc(getWin: () => BrowserWindow | null) {
  const toWin = (channel: string, payload: unknown) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send(channel, payload); };

  // вызов инструмента → окно редактора → ответ
  const handler = (name: string, args: Record<string, unknown>) => new Promise<ToolResult>((resolve) => {
    const id = ++callSeq;
    pending.set(id, resolve);
    toWin('claude:tool', { id, name, args });
    // окно закрыли — не держим Claude вечно
    setTimeout(() => { if (pending.delete(id)) resolve({ content: [{ type: 'text', text: 'Редактор не ответил за 10 минут' }], isError: true }); }, 600_000);
  });
  ipcMain.handle('claude:toolResult', (_e, id: number, result: ToolResult) => { pending.get(id)?.(result); pending.delete(id); });

  ipcMain.handle('claude:status', (_e, force?: boolean) => locate(force));
  ipcMain.handle('claude:settings', async (_e, patch?: Partial<ClaudeSettings>) => {
    const cur = await readSettings();
    if (!patch) return cur;
    const next = { ...cur, ...patch };
    await fs.mkdir(path.dirname(settingsFile()), { recursive: true });
    await fs.writeFile(settingsFile(), JSON.stringify(next));
    if ('path' in patch) found = null;
    return next;
  });

  ipcMain.handle('claude:send', async (_e, req: { prompt: string; resume?: string | null }) => {
    if (proc) return { ok: false, error: 'Claude уже работает' };
    const st = await locate();
    if (!st.found || !found) return { ok: false, error: st.error };
    if (!mcp) {
      mcp = new McpHttpServer(SERVER_NAME, app.getVersion(), TOOLS, handler, INSTRUCTIONS);
      await mcp.start();
    }
    const work = path.join(app.getPath('userData'), 'claude');
    await fs.mkdir(work, { recursive: true });
    const cfg = path.join(work, 'mcp.json');
    await fs.writeFile(cfg, JSON.stringify(mcp.config(SERVER_NAME)), { mode: 0o600 });
    const s = await readSettings();
    const args = [...found.cmd.pre, ...claudeArgs({ mcpConfigFile: cfg, serverName: SERVER_NAME, resume: req.resume ?? null, model: s.model, flags: found.flags })];
    const child = spawn(found.cmd.cmd, found.cmd.shell ? args.map((a) => `"${a}"`) : args, {
      cwd: work, shell: found.cmd.shell ?? false, windowsHide: true,
      env: { ...process.env, ...found.cmd.env, MCP_TOOL_TIMEOUT: '900000', MCP_TIMEOUT: '30000' },
    });
    proc = child;
    let buf = '', err = '';
    const emit = (ev: ClaudeEvent) => toWin('claude:event', ev);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { for (const ev of parseStreamLine(buf.slice(0, i))) emit(ev); buf = buf.slice(i + 1); }
    });
    child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-4000); });
    child.stdin?.end(req.prompt);
    const code = await new Promise<number>((resolve) => {
      child.on('error', (e) => { err += e.message; resolve(-1); });
      child.on('close', (c) => resolve(c ?? -1));
    });
    for (const ev of parseStreamLine(buf)) emit(ev);
    proc = null;
    // висящие вызовы инструментов больше никто не ждёт
    for (const [id, r] of pending) { r({ content: [{ type: 'text', text: 'Claude остановлен' }], isError: true }); pending.delete(id); }
    return code === 0 ? { ok: true } : { ok: false, error: err.trim() || `Claude Code завершился с кодом ${code}` };
  });

  ipcMain.handle('claude:stop', () => { proc?.kill(); });
  app.on('before-quit', () => { proc?.kill(); void mcp?.stop(); });
}
