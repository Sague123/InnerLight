/** Очередь чтений кадров записи: предел одновременных, без повторов, нужные раньше заготовок, отмена устаревших. */
import { describe, expect, it } from 'vitest';
import { ByteCache } from '../src/app/renderer/render/byte-cache.js';
import { ReadQueue } from '../src/app/renderer/render/read-queue.js';

/** Задачи, которые заканчиваются по команде. */
function harness() {
  const started: string[] = [], ends = new Map<string, () => void>();
  const job = (q: ReadQueue, key: string, rank: number, pass = 1, bytes = 10) => q.request({ key, bytes, rank, pass, run: () => new Promise<void>((done) => { started.push(key); ends.set(key, done); }) });
  const end = async (key: string) => { ends.get(key)!(); await new Promise((r) => setTimeout(r, 0)); };
  return { started, job, end };
}

describe('ReadQueue', () => {
  it('не больше limit сразу; заготовки не занимают места, оставленные нужным', async () => {
    const h = harness(), q = new ReadQueue(8, 2);
    for (let i = 0; i < 20; i++) void h.job(q, `a${i}`, i + 1);
    expect(q.active).toBe(6);
    for (let i = 0; i < 5; i++) void h.job(q, `now${i}`, 0);
    expect(q.active).toBe(8);
    expect(h.started).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'now0', 'now1']);
    await h.end('a0');
    expect(h.started.at(-1)).toBe('now2'); // нужный раньше заготовок
    expect(q.active).toBe(8);
  });

  it('тот же кадр — одна задача и один ответ', async () => {
    const h = harness(), q = new ReadQueue(8, 2);
    const a = h.job(q, 'k', 3), b = h.job(q, 'k', 0);
    expect(a).toBe(b);
    expect(h.started).toEqual(['k']);
    await h.end('k');
    await a;
    expect(q.active + q.queued).toBe(0);
  });

  it('не начатое из прошлых проходов отменяется; заказанное снова — остаётся', async () => {
    const h = harness(), q = new ReadQueue(1, 0);
    void h.job(q, 'x', 0, 1);
    const stale = h.job(q, 'old', 1, 1);
    void h.job(q, 'keep', 2, 1);
    void h.job(q, 'keep', 1, 2);
    q.cancelBefore(2);
    await stale; // отменённое завершается сразу
    await h.end('x');
    expect(h.started).toEqual(['x', 'keep']);
    expect(q.queued).toBe(0);
  });

  it('заготовки читают не больше aheadBytes одновременно, но одна читается всегда', () => {
    const h = harness(), q = new ReadQueue(8, 2, 25);
    for (let i = 0; i < 5; i++) void h.job(q, `a${i}`, 1, 1, 10);
    expect(q.active).toBe(2);
    expect(q.activeBytes).toBe(20);
    const big = new ReadQueue(8, 2, 5);
    void harness().job(big, 'huge', 1, 1, 100);
    expect(big.active).toBe(1);
  });

  it('ошибка задачи не останавливает очередь', async () => {
    const q = new ReadQueue(1, 0);
    await q.request({ key: 'bad', bytes: 1, rank: 0, pass: 1, run: () => Promise.reject(new Error('нет')) });
    await q.request({ key: 'ok', bytes: 1, rank: 0, pass: 1, run: () => Promise.resolve() });
    expect(q.active).toBe(0);
  });
});

describe('ByteCache.reserved', () => {
  it('под читающиеся кадры кэш держит меньше', () => {
    const c = new ByteCache<number, number>(100, 100, () => {});
    for (let i = 0; i < 5; i++) c.set(i, i, 20);
    expect(c.bytes).toBe(100);
    c.reserved = 40;
    c.set(5, 5, 20);
    expect(c.bytes).toBe(60);
  });
});
