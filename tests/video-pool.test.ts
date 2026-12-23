/** Пул декодеров превью: свой кадр каждому месту, предел декодеров и памяти, сбои. Декодер — заглушка с «кадром» = номер файла и время. */
import { describe, expect, it } from 'vitest';
import { VideoPool, type VideoPort, type VideoWant } from '../src/app/renderer/render/video-pool.js';

const FPS = 25;
interface Tex { live?: Fake; shot?: string }
let log: { made: number; open: number; seeks: number; disposed: number };
class Fake implements VideoPort<Tex> {
  url = ''; at = 0; speed = 0; busy = false; dead = false;
  readonly tex: Tex = { live: this };
  constructor(readonly delay: number, readonly broken: () => boolean) { log.made++; }
  get time() { return this.at; }
  get ready() { return !!this.url && !this.busy; }
  shows() { return `${this.url}#${Math.floor(this.at * FPS + 1e-6)}`; }
  async open(url: string) { log.open++; this.busy = true; await wait(this.delay); if (this.broken()) throw new Error('битый'); this.url = url; this.at = 0; this.busy = false; }
  async seek(t: number) { log.seeks++; if (this.busy) throw new Error('перемотка во время перемотки'); this.speed = 0; this.busy = true; await wait(this.delay); this.at = t; this.busy = false; }
  play(t: number, r: number) { this.at = t; this.speed = r; }
  rate(r: number) { this.speed = r; }
  jump(t: number) { this.at = t; }
  pause() { this.speed = 0; }
  async capture() { const shot = this.shows(); await wait(0); if (this.shows() !== shot) throw new Error('кадр ушёл во время снимка'); const f = { tex: { shot }, bytes: 100, dispose: () => { log.disposed++; } }; return f; }
  dispose() { this.dead = true; }
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const shown = (x: Tex | null) => (x ? x.shot ?? x.live!.shows() : null);

/** Пул и «проход» — просьбы нескольких мест в один момент. */
function make(o: { max?: number; budget?: number; delay?: number; timeout?: number; broken?: () => boolean } = {}) {
  log = { made: 0, open: 0, seeks: 0, disposed: 0 };
  const ports: Fake[] = [];
  const pool = new VideoPool<Tex>(() => { const p = new Fake(o.delay ?? 1, o.broken ?? (() => false)); ports.push(p); return p; }, { max: o.max, budget: o.budget, timeout: o.timeout });
  const want = (slot: string, t: number, clock = 0, file = 'a'): VideoWant => ({ slot, file, url: file, fps: FPS, index: Math.floor(t * FPS + 1e-6), time: t, clock });
  return { pool, ports, want };
}
const settle = async (p: ReturnType<typeof make>, wants: VideoWant[]) => {
  for (let k = 0; k < 400; k++) {
    p.pool.begin(false);
    const got = wants.map((w) => shown(p.pool.get(w)));
    if (!p.pool.stale) return got;
    await wait(1);
  }
  throw new Error('не дождался');
};

describe('пауза и пререндер', () => {
  it('один файл в 12 местах с разным временем при двух декодерах: у всех точные кадры', async () => {
    const p = make({ max: 2 });
    const wants = Array.from({ length: 12 }, (_, i) => p.want(`s${i}`, (i * 7 % 12) * 0.31));
    expect(await settle(p, wants)).toEqual(wants.map((w) => `a#${w.index}`));
    expect(p.pool.decoders).toBeLessThanOrEqual(2);
    expect(log.made).toBeLessThanOrEqual(2);
  });
  it('пока свой кадр не готов — прежний свой или ничего, но не чужой', async () => {
    const p = make({ max: 1, delay: 3 });
    await settle(p, [p.want('x', 1), p.want('y', 10)]);
    for (let k = 0; k < 30; k++) {
      p.pool.begin(false);
      const x = shown(p.pool.get(p.want('x', 1 + k / FPS))), y = shown(p.pool.get(p.want('y', 10 + k / FPS))), z = shown(p.pool.get(p.want('z', 3)));
      expect(Number(x!.slice(2))).toBeLessThanOrEqual(25 + k); expect(Number(x!.slice(2))).toBeGreaterThanOrEqual(25);
      expect(Number(y!.slice(2))).toBeGreaterThanOrEqual(250);
      if (z !== null) expect(z).toBe('a#75');
      await wait(1);
    }
  });
  it('разные файлы делят тот же предел', async () => {
    const p = make({ max: 2 });
    const wants = ['a', 'b', 'c', 'd', 'e'].map((f, i) => p.want(`s${i}`, i * 0.2, 0, f));
    expect(await settle(p, wants)).toEqual(wants.map((w) => `${w.file}#${w.index}`));
    expect(p.pool.decoders).toBeLessThanOrEqual(2);
  });
  it('один и тот же кадр в двух местах декодируется один раз', async () => {
    const p = make();
    await settle(p, [p.want('x', 1), p.want('y', 1)]);
    expect(log.seeks).toBe(1);
  });
  it('память кадров ограничена; кадры нынешнего прохода не выбрасываются, даже если их больше предела', async () => {
    const p = make({ max: 2, budget: 500 });
    for (let k = 0; k < 40; k++) await settle(p, [p.want('x', k / FPS), p.want('y', 3 - k / FPS)]);
    expect(p.pool.bytes).toBeLessThanOrEqual(500);
    expect(log.disposed).toBeGreaterThan(60);
    const wants = Array.from({ length: 9 }, (_, i) => p.want(`m${i}`, i * 0.4));
    expect(await settle(p, wants)).toEqual(wants.map((w) => `a#${w.index}`));
  });
  it('битый файл: три попытки, ошибка сообщена один раз, бесконечных попыток нет', async () => {
    const p = make({ broken: () => true });
    const errors: string[] = [];
    p.pool.onError = (f) => errors.push(f);
    for (let k = 0; k < 60; k++) { p.pool.begin(false); p.pool.get(p.want('x', 1)); await wait(1); }
    expect(errors).toEqual(['a']);
    expect(log.open).toBe(3);
  });
  it('медленная машина: не уложились в срок сразу несколько кадров эха — файл не сломан, кадр помечен неготовым и потом приходит верный', async () => {
    // декодер живой, но каждому шагу нужно втрое больше первого срока
    const p = make({ delay: 60, timeout: 20 });
    const errors: string[] = [];
    p.pool.onError = (f) => errors.push(f);
    const wants = [0, 1, 2, 3, 4].map((k) => p.want(`key~${k}`, 1 - k * 0.08));
    for (const t0 = performance.now(); performance.now() - t0 < 5000; await wait(5)) {
      p.pool.begin(false);
      const got = wants.map((w) => shown(p.pool.get(w)));
      if (!p.pool.stale) { expect(got).toEqual(wants.map((w) => `a#${w.index}`)); break; }
    }
    expect(errors).toEqual([]);
    expect(p.pool.stale).toBe(false);
  });
  it('декодер молчит совсем: кадр так и остаётся неготовым (а не «готов без слоя»), попытки редеют', async () => {
    const p = make({ delay: 1e6, timeout: 5 });
    const errors: string[] = [];
    p.pool.onError = (f) => errors.push(f);
    for (const t0 = performance.now(); performance.now() - t0 < 400; await wait(5)) { p.pool.begin(false); expect(p.pool.get(p.want('x', 1))).toBe(null); expect(p.pool.stale).toBe(true); }
    expect(errors).toEqual([]);
    expect(log.open).toBeGreaterThan(3); expect(log.open).toBeLessThan(16);
  });
  it('закрытие освобождает всё', async () => {
    const p = make();
    await settle(p, [p.want('x', 1), p.want('y', 2)]);
    p.pool.dispose();
    expect(p.ports.every((x) => x.dead)).toBe(true);
    expect(p.pool.frames).toBe(0);
    expect(p.pool.bytes).toBe(0);
  });
});

describe('воспроизведение', () => {
  /** Проиграть n проходов по dt: заглушки идут со своей скоростью. at(id, clock) — момент файла места. */
  async function play(p: ReturnType<typeof make>, ids: string[], at: (id: string, c: number) => number, n = 40, dt = 0.04) {
    const seen: Record<string, (number | null)[]> = {};
    await settle(p, ids.map((id) => p.want(id, at(id, 0))));
    for (let k = 1; k <= n; k++) {
      for (const x of p.ports) if (!x.busy) x.at += x.speed * dt;
      p.pool.begin(true);
      for (const id of ids) { const g = shown(p.pool.get(p.want(id, at(id, k * dt), k * dt))); (seen[id] ??= []).push(g === null ? null : Number(g.slice(2)) / FPS - at(id, k * dt)); }
      expect(p.pool.decoders).toBeLessThanOrEqual(p.pool.max);
      await wait(2);
    }
    return seen;
  }
  it('вперёд, быстрее, назад и стоп-кадр одного файла: каждое место у своего времени', async () => {
    const p = make();
    const at = (id: string, c: number) => ({ fwd: 1 + c, fast: 3 + 2 * c + c * c, back: 20 - c, still: 30 })[id]!;
    const seen = await play(p, ['fwd', 'fast', 'back', 'still'], at);
    for (const [id, d] of Object.entries(seen)) {
      const tail = d.slice(8);
      expect(tail.every((x) => x !== null), id).toBe(true);
      expect(Math.max(...tail.map((x) => Math.abs(x!))), id).toBeLessThan(id === 'fast' ? 0.5 : 0.25);
    }
  });
  it('мест больше, чем декодеров: остальные обновляются по очереди своими кадрами', async () => {
    const p = make({ max: 3 });
    const ids = Array.from({ length: 8 }, (_, i) => `p${i}`);
    const seen = await play(p, ids, (id, c) => Number(id.slice(1)) * 10 + c, 60);
    for (const [id, d] of Object.entries(seen)) for (const x of d.slice(20)) expect(Math.abs(x ?? 0), id).toBeLessThan(2);
    for (const [id, d] of Object.entries(seen)) expect(d[d.length - 1], id).not.toBeNull();
  });
  it('копии с одинаковым временем и скоростью играют одним декодером', async () => {
    const p = make();
    const seen = await play(p, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'], (_id, c) => 1 + c);
    for (const d of Object.values(seen)) expect(Math.max(...d.slice(8).map((x) => Math.abs(x ?? 9)))).toBeLessThan(0.15);
    expect(p.ports.filter((x) => x.speed > 0).length).toBeLessThanOrEqual(2);
  });
  it('пауза останавливает все декодеры и даёт точные кадры', async () => {
    const p = make();
    await play(p, ['x', 'y'], (id, c) => (id === 'x' ? 1 : 9) + c, 10);
    expect(await settle(p, [p.want('x', 1.4), p.want('y', 9.4)])).toEqual(['a#35', 'a#235']);
    expect(p.ports.every((x) => x.speed === 0)).toBe(true);
  });
});
