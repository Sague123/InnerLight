/**
 * Очередь чтений кадров записи: не больше limit одновременно, одна задача на кадр, нужные сейчас — раньше заготовок,
 * ещё не начатые и больше не нужные — отменяются. Чистый TypeScript (без DOM): проверяется тестом.
 */
export interface ReadRequest {
  key: string;
  /** Сколько байт займёт прочитанный кадр. */
  bytes: number;
  /** 0 — кадр нужен сейчас, k — понадобится через k показов. */
  rank: number;
  /** Проход рисования, в котором кадр заказан: по нему отменяются старые заказы. */
  pass: number;
  /** Прочитать. Ошибки ловит сама. */
  run: () => Promise<void>;
}
interface Job extends ReadRequest { promise: Promise<void>; done: () => void }

export class ReadQueue {
  #waiting = new Map<string, Job>();
  #running = new Map<string, Job>();
  /**
   * @param limit одновременных чтений всего;
   * @param spare сколько из них оставлено только нужным сейчас (заготовки их не занимают);
   * @param aheadBytes сколько байт могут читать заготовки одновременно (одна читается всегда).
   */
  constructor(readonly limit = 8, readonly spare = 2, public aheadBytes = Infinity) {}

  get active() { return this.#running.size; }
  get queued() { return this.#waiting.size; }
  /** Байты кадров, которые читаются прямо сейчас: кэш держит под них место. */
  get activeBytes() { let n = 0; for (const j of this.#running.values()) n += j.bytes; return n; }

  /** Заказать чтение. Тот же кадр второй раз — та же задача (нужность и проход обновляются). */
  request(q: ReadRequest): Promise<void> {
    const running = this.#running.get(q.key);
    if (running) return running.promise;
    let job = this.#waiting.get(q.key);
    if (job) {
      job.rank = job.pass === q.pass ? Math.min(job.rank, q.rank) : q.rank;
      job.pass = q.pass;
    } else {
      let done!: () => void;
      const promise = new Promise<void>((resolve) => { done = resolve; });
      job = { ...q, promise, done };
      this.#waiting.set(q.key, job);
    }
    const { promise } = job;
    this.#pump();
    return promise;
  }

  /** Отменить не начатое, что не заказывали с прохода pass (seek, другая сторона проигрывания). */
  cancelBefore(pass: number) {
    for (const [key, job] of this.#waiting) if (job.pass < pass) { this.#waiting.delete(key); job.done(); }
  }
  clear() { this.cancelBefore(Infinity); }

  #pump() {
    while (this.#running.size < this.limit && this.#waiting.size) {
      let next: Job | null = null;
      for (const job of this.#waiting.values()) if (!next || job.rank < next.rank) next = job;
      const job = next!;
      if (job.rank > 0) {
        let ahead = 0, bytes = 0;
        for (const j of this.#running.values()) if (j.rank > 0) { ahead++; bytes += j.bytes; }
        if (ahead && (ahead >= this.limit - this.spare || bytes + job.bytes > this.aheadBytes)) break;
      }
      this.#waiting.delete(job.key);
      this.#running.set(job.key, job);
      void job.run().catch(() => {}).finally(() => { this.#running.delete(job.key); job.done(); this.#pump(); });
    }
  }
}
