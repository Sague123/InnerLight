/**
 * Кэш кадров на видеокарте с пределом в БАЙТАХ (и, вторым пределом, в штуках): кадр 4K весит в сто раз больше кадра 320×180,
 * поэтому «держать 96 кадров» без учёта размера на больших записях съедает гигабайты. Вытесняются самые давно нужные,
 * кроме тех, что сейчас показаны (keep) — без мигания. Чистый TypeScript (без DOM, без three.js): проверяется тестом.
 */
export class ByteCache<K, V> {
  #m = new Map<K, { v: V; bytes: number }>();
  #total = 0;
  constructor(public budget: number, public maxItems: number, readonly free: (v: V) => void) {}

  /** Сколько из предела занято тем, что ещё читается (в кэш не положено): кэш держится на столько меньше. */
  reserved = 0;
  get bytes() { return this.#total; }
  get size() { return this.#m.size; }
  has(k: K) { return this.#m.has(k); }
  keys(): K[] { return [...this.#m.keys()]; }
  /** Взять и отметить как нужный сейчас (в конец очереди вытеснения). */
  get(k: K): V | undefined {
    const e = this.#m.get(k);
    if (!e) return undefined;
    this.#m.delete(k); this.#m.set(k, e);
    return e.v;
  }
  /** Положить; лишнее — вытеснить (кроме keep и только что положенного). */
  set(k: K, v: V, bytes: number, keep: ReadonlySet<V> = new Set()) {
    const had = this.#m.get(k);
    if (had) { this.#total -= had.bytes; if (had.v !== v) this.free(had.v); this.#m.delete(k); }
    this.#m.set(k, { v, bytes });
    this.#total += bytes;
    this.trim(keep, k);
  }
  /** Вытеснить до предела. */
  trim(keep: ReadonlySet<V> = new Set(), fresh?: K) {
    for (const [k, e] of this.#m) {
      if (this.#total <= this.budget - this.reserved && this.#m.size <= this.maxItems) break;
      if (k === fresh || keep.has(e.v)) continue;
      this.#m.delete(k); this.#total -= e.bytes; this.free(e.v);
    }
  }
  delete(k: K) { const e = this.#m.get(k); if (e) { this.#m.delete(k); this.#total -= e.bytes; this.free(e.v); } }
  /** Удалить все ключи, для которых test истинно. */
  deleteWhere(test: (k: K) => boolean) { for (const k of [...this.#m.keys()]) if (test(k)) this.delete(k); }
  clear() { for (const e of this.#m.values()) this.free(e.v); this.#m.clear(); this.#total = 0; }
}
