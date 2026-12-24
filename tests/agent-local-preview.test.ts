import { expect, it } from 'vitest';
import { LocalPreview } from '../src/core/agent/local-preview.js';
it('serializes rendering and drops stale output after a new request or project switch', async () => {
  let project: object = {}, finish!: (s: string) => void, active = 0, max = 0, count = 0;
  const p = new LocalPreview(() => project, async () => {
    max = Math.max(max, ++active); count++;
    const value = await new Promise<string>((resolve) => { finish = resolve; });
    active--; return value;
  });
  const first = p.request(); await Promise.resolve();
  const second = p.request(); finish('old');
  expect(await first).toEqual({ status: 'stale' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  finish('new'); expect(await second).toEqual({ status: 'ready', frame: 'new' });
  expect(max).toBe(1); expect(count).toBe(2);
  const third = p.request(); await Promise.resolve(); project = {}; finish('wrong project');
  expect(await third).toEqual({ status: 'stale' });
});
it('recovers after renderer failure and allows cancellation', async () => {
  const project = {}; let count = 0;
  const p = new LocalPreview(() => project, async () => { if (++count === 1) throw Error('renderer failed'); return 'frame'; });
  expect(await p.request()).toEqual({ status: 'error', message: 'renderer failed' });
  expect(await p.request()).toEqual({ status: 'ready', frame: 'frame' });
  const pending = p.request(); p.cancel(); expect(await pending).toEqual({ status: 'stale' });
});
