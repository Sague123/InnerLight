import { app, ipcMain, type BrowserWindow } from 'electron';
import { AgentMcpSession, type AgentEndpoint } from '../../node/agent/mcp-session.js';

/** A single explicitly started loopback session, routed only to the main editor window. */
export function registerAgentIpc(getWindow: () => BrowserWindow | null) {
  let session: AgentMcpSession | null = null;
  let removeDestroyed: (() => void) | null = null;
  let starting = false, seq = 0;
  const pending = new Map<number, (value: unknown) => void>();
  const allowed = (sender: Electron.WebContents) => { const win = getWindow(); return !!win && !win.isDestroyed() && win.webContents === sender; };
  const call = (method: string, args: unknown[]) => new Promise<unknown>((resolve) => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return resolve({ ok: false, error: { code: 'stopped', message: 'Окно редактора закрыто' } });
    const id = ++seq;
    pending.set(id, resolve);
    win.webContents.send('agent:call', { id, method, args });
    setTimeout(() => { if (pending.delete(id)) resolve({ ok: false, error: { code: 'timeout', message: 'Редактор не ответил' } }); }, 30000).unref();
  });
  const stop = async () => {
    const old = session; session = null;
    removeDestroyed?.(); removeDestroyed = null;
    // Resolve in-flight requests before closing the listener; late replies are discarded.
    for (const [id, resolve] of pending) { pending.delete(id); resolve({ ok: false, error: { code: 'stopped', message: 'Сессия остановлена' } }); }
    if (old) await old.stop();
  };
  ipcMain.handle('agent:start', async (e) => {
    if (!allowed(e.sender)) throw Error('Только главное окно может открыть сессию');
    if (session || starting) throw Error('Сессия уже открыта');
    starting = true;
    try {
      const endpoint: AgentEndpoint = {
        state: () => call('state', []) as ReturnType<AgentEndpoint['state']>,
        catalog: () => call('catalog', []) as ReturnType<AgentEndpoint['catalog']>,
        commandsDryRun: (...args) => call('commandsDryRun', args) as ReturnType<AgentEndpoint['commandsDryRun']>,
        commandsApply: (...args) => call('commandsApply', args) as ReturnType<AgentEndpoint['commandsApply']>,
        renderFrame: (...args) => call('renderFrame', args) as ReturnType<NonNullable<AgentEndpoint['renderFrame']>>,
        requestAccess: (...args) => call('requestAccess', args) as ReturnType<AgentEndpoint['requestAccess']>,
        dryRun: (...args) => call('dryRun', args) as ReturnType<AgentEndpoint['dryRun']>,
        apply: (...args) => call('apply', args) as ReturnType<AgentEndpoint['apply']>,
        // The renderer controller stops its bridge before asking main to close the server.
        stop: () => {},
      };
      const next = new AgentMcpSession(endpoint); session = next;
      try {
        await next.start();
        if (session !== next || e.sender.isDestroyed()) { await next.stop(); throw Error('Окно или сессия закрыты'); }
        const onDestroyed = () => { void stop(); };
        e.sender.once('destroyed', onDestroyed);
        removeDestroyed = () => { e.sender.removeListener('destroyed', onDestroyed); };
        return next.config();
      } catch (err) { if (session === next) session = null; await next.stop(); throw err; }
    } finally { starting = false; }
  });
  ipcMain.handle('agent:result', (e, id: number, value: unknown) => {
    if (!allowed(e.sender)) return;
    const resolve = pending.get(id); if (resolve) { pending.delete(id); resolve(value); }
  });
  ipcMain.handle('agent:stop', async (e) => { if (!allowed(e.sender)) throw Error('Только главное окно может закрыть сессию'); await stop(); });
  app.on('before-quit', () => { void stop(); });
}
