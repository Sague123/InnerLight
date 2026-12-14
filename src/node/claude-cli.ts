/**
 * Claude Code в фоне: поиск установленного `claude`, аргументы запуска и разбор потока stream-json.
 * Промпт идёт в stdin, MCP-конфиг — файлом: на Windows так не нужно экранировать текст для cmd.exe.
 * Встроенные инструменты Claude Code (файлы, терминал) выключены — только инструменты InnerLight.
 */
import { execFile } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ClaudeCommand { cmd: string; pre: string[]; env?: Record<string, string>; shell?: boolean }

const isWin = process.platform === 'win32';

/** Кандидаты, где обычно лежит `claude` (у приложений macOS нет PATH из терминала). */
function candidates(): string[] {
  const home = os.homedir();
  const names = isWin ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
    ...(isWin ? [path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'npm'), path.join(home, 'AppData', 'Local', 'Programs', 'claude')] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']),
  ].filter(Boolean);
  return [...new Set(dirs.flatMap((d) => names.map((n) => path.join(d, n))))];
}

function run(cmd: string, args: string[], opts: { shell?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
  return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 15000, windowsHide: true, shell: opts.shell ?? false, env: opts.env ?? process.env }, (e, out) => (e ? reject(e) : resolve(String(out)))));
}

/**
 * npm-установка на Windows — это claude.cmd, который запускает node cli.js.
 * Чтобы не идти через cmd.exe, запускаем тот же cli.js через Node (в Electron — сам Electron как Node).
 */
async function unwrapCmd(file: string, nodeExe: string): Promise<ClaudeCommand> {
  try {
    const text = await fs.readFile(file, 'utf8');
    const m = /"%dp0%\\([^"]+\.js)"/i.exec(text) ?? /%~dp0\\([^"\s]+\.js)/i.exec(text);
    if (m) {
      const js = path.join(path.dirname(file), m[1]!);
      if (existsSync(js)) return { cmd: nodeExe, pre: [js], env: nodeExe === process.execPath && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} };
    }
  } catch { /* как есть */ }
  return { cmd: file, pre: [], shell: true };
}

/** Найти Claude Code: INNERLIGHT_CLAUDE_CMD (JSON-массив, для тестов) → путь из настроек → PATH и обычные места → login shell. */
export async function findClaude(customPath?: string | null): Promise<ClaudeCommand | null> {
  const env = process.env.INNERLIGHT_CLAUDE_CMD;
  if (env) {
    const [cmd, ...pre] = JSON.parse(env) as string[];
    return { cmd: cmd!, pre };
  }
  const nodeExe = process.execPath;
  const wrap = (f: string) => (isWin && /\.(cmd|bat)$/i.test(f) ? unwrapCmd(f, nodeExe) : Promise.resolve({ cmd: f, pre: [] }));
  if (customPath && existsSync(customPath)) return wrap(customPath);
  for (const c of candidates()) if (existsSync(c)) return wrap(c);
  if (!isWin) {
    // macOS/Linux: PATH из профиля оболочки (nvm, fnm, кастомные пути)
    try {
      const shell = process.env.SHELL || '/bin/zsh';
      const out = (await run(shell, ['-ilc', 'command -v claude'])).trim().split('\n').pop() ?? '';
      if (out && existsSync(out)) return { cmd: out, pre: [] };
    } catch { /* нет */ }
  }
  return null;
}

/** Версия и поддерживаемые флаги установленного Claude Code. */
export async function probeClaude(c: ClaudeCommand): Promise<{ version: string; flags: Set<string> }> {
  const env = { ...process.env, ...c.env };
  const version = (await run(c.cmd, [...c.pre, '--version'], { shell: c.shell, env })).trim();
  let help = '';
  try { help = await run(c.cmd, [...c.pre, '--help'], { shell: c.shell, env }); } catch { /* старые версии */ }
  const flags = new Set([...help.matchAll(/(--[a-z][a-z-]+)/g)].map((m) => m[1]!));
  return { version, flags };
}

export interface RunArgs { mcpConfigFile: string; serverName: string; resume?: string | null; model?: string | null; flags: Set<string> }

/** Аргументы фонового запуска. Промпт — в stdin. */
export function claudeArgs(a: RunArgs): string[] {
  const out = ['-p', '--output-format', 'stream-json', '--verbose', '--mcp-config', a.mcpConfigFile, '--strict-mcp-config', '--allowedTools', `mcp__${a.serverName}`];
  // встроенные инструменты выключены: Claude видит и меняет проект только через InnerLight
  if (a.flags.has('--tools')) out.push('--tools', '');
  else out.push('--disallowedTools', 'Bash', 'Edit', 'Write', 'MultiEdit', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'NotebookEdit', 'Task');
  if (a.flags.has('--permission-mode')) out.push('--permission-mode', 'dontAsk');
  if (a.resume) out.push('--resume', a.resume);
  if (a.model) out.push('--model', a.model);
  return out;
}

/* ───────────── Поток stream-json → события панели ───────────── */

export type ClaudeEvent =
  | { kind: 'init'; session: string; model: string; mcp: { name: string; status: string }[] }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown }
  | { kind: 'toolResult'; id: string; isError: boolean; text: string }
  | { kind: 'done'; ok: boolean; text: string; session: string; costUsd?: number; turns?: number }
  | { kind: 'error'; text: string };

/** Разобрать одну строку stream-json. Неизвестное — пропускается. */
export function parseStreamLine(line: string): ClaudeEvent[] {
  const s = line.trim();
  if (!s) return [];
  let m: Record<string, unknown>;
  try { m = JSON.parse(s) as Record<string, unknown>; } catch { return [{ kind: 'error', text: s.slice(0, 500) }]; }
  const msg = m.message as { content?: unknown } | undefined;
  const content = Array.isArray(msg?.content) ? (msg!.content as Record<string, unknown>[]) : [];
  switch (m.type) {
    case 'system':
      if (m.subtype !== 'init') return [];
      return [{ kind: 'init', session: String(m.session_id ?? ''), model: String(m.model ?? ''), mcp: Array.isArray(m.mcp_servers) ? (m.mcp_servers as { name: string; status: string }[]) : [] }];
    case 'assistant':
      return content.flatMap((c): ClaudeEvent[] => {
        if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) return [{ kind: 'text', text: c.text }];
        if (c.type === 'tool_use') return [{ kind: 'tool', id: String(c.id ?? ''), name: String(c.name ?? ''), input: c.input }];
        return [];
      });
    case 'user':
      return content.filter((c) => c.type === 'tool_result').map((c) => ({
        kind: 'toolResult', id: String(c.tool_use_id ?? ''), isError: c.is_error === true,
        text: typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? (c.content as { type: string; text?: string }[]).filter((x) => x.type === 'text').map((x) => x.text).join('\n') : '',
      }));
    case 'result':
      return [{
        kind: 'done', ok: m.is_error !== true && m.subtype === 'success', text: String(m.result ?? (Array.isArray(m.errors) ? (m.errors as string[]).join('\n') : m.subtype ?? '')),
        session: String(m.session_id ?? ''), ...(typeof m.total_cost_usd === 'number' ? { costUsd: m.total_cost_usd } : {}), ...(typeof m.num_turns === 'number' ? { turns: m.num_turns } : {}),
      }];
    default:
      return [];
  }
}

/** Короткое имя инструмента для панели: mcp__innerlight__apply → apply. */
export const shortTool = (name: string) => name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '');
