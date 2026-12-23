/**
 * Видео превью: пул декодеров и кэш готовых кадров.
 *
 * Один файл может быть виден сразу в нескольких местах с разным временем (экземпляры композиции: разгон, реверс, стоп-кадр).
 * Поэтому картинку просит не «файл», а место показа — slot (путь экземпляра + слой), и чужой кадр ему не достаётся никогда:
 * либо точный кадр по номеру, либо последний собственный, либо ничего, пока первый кадр не готов.
 *
 * - Пауза и пререндер — только точные кадры: декодер встаёт на середину кадра, кадр снимается в кэш «файл|номер».
 * - Воспроизведение вперёд — у места свой играющий декодер; назад, стоп-кадр и всё, чему декодера не хватило, — точными кадрами по очереди.
 * - Декодеров не больше max на все файлы, память кадров ограничена budget. Кадры, нужные рисуемому кадру, из кэша не выбрасываются.
 *
 * Здесь нет DOM и three.js: декодер — это VideoPort (настоящий — в media.ts, в тестах — заглушка).
 */
export interface Captured<T> { readonly tex: T; readonly bytes: number; dispose(): void }
/** Один декодер (<video>): источник можно сменить, перемотка и снимок — асинхронные. */
export interface VideoPort<T> {
  /** Текстура, которая следует за декодером. */
  readonly tex: T;
  readonly time: number;
  /** Кадр момента time уже можно показывать. */
  readonly ready: boolean;
  open(url: string): Promise<void>;
  /** Встать на середину кадра t; готово — когда картинка в декодере именно этого кадра. frame — длина кадра, с. */
  seek(t: number, frame: number): Promise<void>;
  play(t: number, rate: number): void;
  rate(rate: number): void;
  jump(t: number): void;
  pause(): void;
  capture(): Promise<Captured<T>>;
  dispose(): void;
}
export interface VideoWant {
  /** Место показа: путь экземпляра и слой. */
  slot: string;
  /** Ключ файла и адрес его прокси. */
  file: string;
  url: string;
  fps: number;
  /** Номер кадра и момент файла, с. */
  index: number;
  time: number;
  /** Время трека — по нему скорость картинки (сколько секунд файла за секунду трека). */
  clock?: number;
  /** Выборка другого момента (эхо): при воспроизведении не перематывать, взять ближайший готовый кадр. */
  sampling?: boolean;
}
export interface VideoPoolOptions { max?: number; budget?: number; now?: () => number; timeout?: number }

export const MAX_DECODERS = 6;
export const FRAME_BUDGET = 256 * 1024 ** 2;
/** Свободный декодер закрывается, если столько не был нужен, мс. */
const IDLE_MS = 15000;
/** Место считается видимым, если его просили в одном из последних проходов (проход — один вьюпорт). */
const ALIVE = 8;

interface Dec<T> { port: VideoPort<T>; file: string; mode: 'idle' | 'busy' | 'play'; owner: Slot<T> | null; /** Владелец уже видел в нём свой кадр. */ shown: boolean; rate: number; used: number; /** Открывается, чтобы играть с этого момента. */ opening: { file: string; time: number; rate: number } | null }
interface Slot<T> { id: string; file: string; dec: Dec<T> | null; last: string | null; clock: number; time: number; rate: number; seen: number; served: number }
interface Item<T> { frame: Captured<T>; tick: number }
interface Job<T> { key: string; want: VideoWant; slot: Slot<T> }

/** Срок ожидания декодера удваивается не больше стольких раз: 8 → 16 → 32 → 64 с. */
const SLOW_STEPS = 3;
/** Декодер не ответил в срок. Это не поломка файла: на перегруженной машине кадр 1080p идёт дольше. */
class SlowDecoder extends Error { constructor(readonly step: number) { super('видео не отвечает'); } }

export class VideoPool<T> {
  playing = false;
  /** В последнем проходе чего-то не хватило: показано не то, что просили. Такой кадр нельзя класть в пререндер. */
  stale = false;
  /** Новый кадр готов — перерисовать. */
  onFrame: () => void = () => {};
  onError: (file: string, error: string) => void = () => {};
  readonly max: number;
  readonly budget: number;
  #now: () => number;
  #timeout: number;
  #tick = 0;
  #seq = 0;
  #decs: Dec<T>[] = [];
  #slots = new Map<string, Slot<T>>();
  #frames = new Map<string, Item<T>>();
  #bytes = 0;
  #wants = new Map<string, Job<T>>();
  #busy = new Set<string>();
  #fails = new Map<string, number>();
  /** Сколько раз удвоен срок ожидания декодера для файла. */
  #slow = new Map<string, number>();
  #closed = false;

  constructor(readonly make: () => VideoPort<T>, o: VideoPoolOptions = {}) {
    this.max = Math.max(1, o.max ?? MAX_DECODERS);
    this.budget = o.budget ?? FRAME_BUDGET;
    this.#now = o.now ?? (() => performance.now());
    this.#timeout = o.timeout ?? 8000;
  }

  get decoders() { return this.#decs.length; }
  get bytes() { return this.#bytes; }
  get frames() { return this.#frames.size; }
  /** Сколько кадров ещё ждут или декодируются. */
  get pending() { return this.#wants.size + this.#busy.size; }

  /** Начало прохода рисования: прошлые просьбы больше не важны. */
  begin(playing: boolean) {
    this.#tick++;
    this.stale = false;
    this.#wants.clear();
    if (this.playing && !playing) for (const d of this.#decs) if (d.mode === 'play') this.#stop(d);
    this.playing = playing;
    const now = this.#now();
    for (const [id, s] of this.#slots) if (s.seen < this.#tick - ALIVE) { this.#release(s); this.#slots.delete(id); }
    for (const d of [...this.#decs]) if (d.mode === 'idle' && this.#decs.length > 1 && now - d.used > IDLE_MS) this.#drop(d);
  }

  /** Картинка места: точный кадр, играющее видео или последний собственный кадр. null — показывать ещё нечего. */
  get(w: VideoWant): T | null {
    const s = this.#slot(w), key = `${w.file}|${w.index}`;
    if (this.playing && w.sampling) return this.#near(w, s);
    if (this.playing) {
      const rate = this.#rate(s, w);
      if (rate >= 1 / 16 && rate <= 16) {
        const d = this.#player(s, w, rate);
        if (d) {
          if (d.port.ready && Math.abs(d.port.time - w.time) <= this.#slack(rate)) { if (d.owner === s) { d.shown = true; s.last = null; } return d.port.tex; }
          this.stale = true;
          return this.#own(s) ?? (this.#frames.has(key) ? this.#take(key, s) : null);
        }
      } else if (s.dec?.mode === 'play') this.#stop(s.dec);
    } else { s.clock = w.clock ?? s.clock; s.time = w.time; }
    const hit = this.#take(key, s);
    if (hit) return hit;
    this.stale = true;
    this.#ask(key, w, s);
    return this.#own(s);
  }

  /** Попросить кадр заранее; true — он уже готов. */
  ensure(w: VideoWant): boolean {
    const s = this.#slot(w), key = `${w.file}|${w.index}`;
    const it = this.#frames.get(key);
    if (it) { it.tick = this.#tick; return true; }
    this.#ask(key, w, s);
    return false;
  }
  /** Выборка затвора: точный кадр, если он уже есть, иначе то, что место показывает сейчас. Ничего не просит и не перематывает. */
  near(w: VideoWant): T | null {
    const tex = this.#near(w, this.#slot(w));
    if (!tex) this.stale = true;
    return tex;
  }
  /** Готовый кадр по номеру (для смешивания соседних), без просьбы. */
  peek(file: string, index: number): T | null {
    const it = this.#frames.get(`${file}|${index}`);
    if (it) it.tick = this.#tick;
    return it?.frame.tex ?? null;
  }

  dispose() {
    this.#closed = true;
    for (const d of [...this.#decs]) this.#drop(d);
    for (const it of this.#frames.values()) it.frame.dispose();
    this.#frames.clear(); this.#slots.clear(); this.#wants.clear(); this.#bytes = 0;
  }

  /* ─── места ─── */

  #slot(w: VideoWant): Slot<T> {
    let s = this.#slots.get(w.slot);
    if (s && s.file !== w.file) { this.#release(s); s = undefined; }
    if (!s) { s = { id: w.slot, file: w.file, dec: null, last: null, clock: NaN, time: w.time, rate: 1, seen: 0, served: 0 }; this.#slots.set(w.slot, s); }
    s.seen = this.#tick;
    return s;
  }

  /** Скорость картинки места по двум последним просьбам. Скачок назад у зацикленного файла — не реверс. */
  #rate(s: Slot<T>, w: VideoWant): number {
    const c = w.clock;
    if (c === undefined) return s.rate;
    const dc = c - s.clock, dt = w.time - s.time;
    if (dc > 0 && dc < 2) { if (!(s.rate > 0 && dt < 0 && s.dec && -dt > 4 * s.rate * dc + 0.5)) s.rate = dt / dc; }
    if (dc !== 0) { s.clock = c; s.time = w.time; }
    return s.rate;
  }

  /** Последний собственный кадр места: снимок или свой, никем больше не занятый декодер. */
  #own(s: Slot<T>): T | null {
    if (s.last) { const it = this.#frames.get(s.last); if (it) { it.tick = this.#tick; return it.frame.tex; } s.last = null; }
    return s.dec?.owner === s && s.dec.shown ? s.dec.port.tex : null;
  }
  #take(key: string, s: Slot<T>): T | null {
    const it = this.#frames.get(key);
    if (!it) return null;
    it.tick = this.#tick;
    s.last = key;
    return it.frame.tex;
  }
  /** Для выборок эха при воспроизведении: точный кадр, если он есть, иначе то, что место показывает сейчас. */
  #near(w: VideoWant, s: Slot<T>): T | null {
    return this.peek(w.file, w.index) ?? this.#own(s);
  }

  /* ─── играющие декодеры ─── */

  #slack(rate: number) { return Math.max(0.12, 0.12 * rate); }

  #player(s: Slot<T>, w: VideoWant, rate: number): Dec<T> | null {
    let d = s.dec && s.dec.owner === s && s.dec.mode !== 'busy' ? s.dec : null;
    if (d?.mode === 'play') { this.#follow(d, w.time, rate); return d; }
    if (!d) {
      // то же видео уже играет в тот же момент и с той же скоростью (копии одного экземпляра) — второй декодер не нужен
      const same = this.#decs.find((x) => x.mode === 'play' && x.file === w.file && Math.abs(x.rate - rate) < 0.02 && Math.abs(x.port.time - w.time) < 0.6 / (w.fps || 30));
      if (same) {
        if (same.owner && same.owner.seen < this.#tick - 1) { this.#claim(same, s); this.#follow(same, w.time, rate); }
        same.used = this.#now();
        return same;
      }
      if (this.#decs.some((x) => x.opening?.file === w.file && x.owner !== s && Math.abs(x.opening.rate - rate) < 0.02 && Math.abs(x.opening.time - w.time) < 0.6 / (w.fps || 30))) return null;
      // один декодер всегда остаётся для кадров «по одному»: реверс, стоп-кадр и те, кому своего не досталось
      const plays = this.#decs.filter((x) => x.mode === 'play').length;
      if (plays >= Math.max(1, this.max - 1)) return null;
      d = this.#free(w, s);
      if (!d) return null;
      if (d.file !== w.file) { this.#open(d, w, s, rate); return null; }
    }
    this.#claim(d, s);
    d.mode = 'play';
    d.rate = rate;
    d.used = this.#now();
    d.port.play(w.time, rate);
    return d;
  }

  /** Держать декодер у нужного момента: мелкое отставание — скоростью, большое — перемоткой. */
  #follow(d: Dec<T>, t: number, rate: number) {
    d.used = this.#now();
    const drift = t - d.port.time;
    if (Math.abs(drift) > 2 * this.#slack(rate)) { if (d.port.ready) d.port.jump(t); return; }
    const r = Math.min(16, Math.max(1 / 16, rate * (1 + Math.min(0.25, Math.max(-0.25, drift * 2)))));
    if (Math.abs(r - d.rate) > 0.01) { d.rate = r; d.port.rate(r); }
  }
  #stop(d: Dec<T>) { d.port.pause(); d.mode = 'idle'; d.used = this.#now(); }

  /* ─── декодеры ─── */

  #claim(d: Dec<T>, s: Slot<T>) {
    if (d.owner !== s) { if (d.owner) d.owner.dec = null; d.shown = false; }
    if (s.dec && s.dec !== d) { const old = s.dec; old.owner = null; if (old.mode === 'play') this.#stop(old); }
    d.owner = s; s.dec = d;
  }
  #release(s: Slot<T>) {
    const d = s.dec;
    if (!d) return;
    s.dec = null; d.owner = null;
    if (d.mode === 'play') this.#stop(d);
  }

  /** Свободный декодер для файла: свой, такой же файл, новый, чужой файл. Декодер, чью картинку сейчас показывает другое место, — в последнюю очередь. */
  #free(w: VideoWant, s: Slot<T>): Dec<T> | null {
    if (s.dec?.mode === 'idle' && s.dec.file === w.file) return s.dec;
    const inUse = (d: Dec<T>) => !!d.owner && d.owner !== s && d.shown && !d.owner.last && d.owner.seen >= this.#tick - ALIVE;
    const idle = this.#decs.filter((d) => d.mode === 'idle');
    const near = (a: Dec<T>, b: Dec<T>) => Math.abs(a.port.time - w.time) - Math.abs(b.port.time - w.time);
    const mine = idle.filter((d) => d.file === w.file && !inUse(d)).sort(near)[0];
    if (mine) return mine;
    if (this.#decs.length < this.max) return this.#add();
    return idle.filter((d) => !inUse(d)).sort((a, b) => a.used - b.used)[0] ?? idle.sort((a, b) => a.used - b.used)[0] ?? null;
  }
  #add(): Dec<T> {
    const d: Dec<T> = { port: this.make(), file: '', mode: 'idle', owner: null, shown: false, rate: 1, used: this.#now(), opening: null };
    this.#decs.push(d);
    return d;
  }
  #drop(d: Dec<T>) {
    if (d.owner) d.owner.dec = null;
    d.owner = null;
    this.#decs = this.#decs.filter((x) => x !== d);
    d.port.dispose();
  }

  /** Открыть в декодере другой файл (для игры). */
  #open(d: Dec<T>, w: VideoWant, s: Slot<T>, rate: number) {
    this.#claim(d, s);
    d.opening = { file: w.file, time: w.time, rate };
    d.mode = 'busy';
    void this.#guard(w.file, d.port.open(w.url)).then(
      () => { if (this.#closed || !this.#decs.includes(d)) return; d.file = w.file; d.opening = null; d.mode = 'idle'; d.used = this.#now(); this.#pump(); },
      (e: Error) => this.#fail(d, w.file, e),
    );
  }

  /* ─── кадры по одному ─── */

  #ask(key: string, w: VideoWant, s: Slot<T>) {
    if (this.#busy.has(key) || (this.#fails.get(w.file) ?? 0) >= 3) return;
    this.#wants.set(key, { key, want: w, slot: s });
    this.#pump();
  }

  #pump() {
    if (this.#closed) return;
    // первым — место, которому дольше всех не доставался кадр: при нехватке декодеров обновляются все по кругу
    const queue = [...this.#wants.values()].filter((j) => !this.#busy.has(j.key)).sort((a, b) => a.slot.served - b.slot.served);
    for (const job of queue) {
      const d = this.#free(job.want, job.slot);
      if (!d) return;
      this.#wants.delete(job.key);
      void this.#run(d, job);
    }
  }

  async #run(d: Dec<T>, job: Job<T>) {
    const { want: w, slot: s, key } = job;
    this.#busy.add(key);
    this.#claim(d, s);
    d.mode = 'busy';
    s.served = ++this.#seq;
    try {
      if (d.file !== w.file) { d.file = ''; await this.#guard(w.file, d.port.open(w.url)); d.file = w.file; }
      await this.#guard(w.file, d.port.seek((w.index + 0.5) / (w.fps || 30), 1 / (w.fps || 30)));
      if (d.owner === s) d.shown = true;
      const frame = await this.#guard(w.file, d.port.capture());
      if (this.#closed) { frame.dispose(); return; }
      this.#fails.delete(w.file);
      this.#put(key, frame);
      // место с тех пор могло попросить другой кадр, но этот — всё равно его собственный
      if (this.#slots.get(s.id) === s) s.last = key;
    } catch (e) {
      this.#busy.delete(key);
      if (!this.#closed) this.#fail(d, w.file, e as Error);
      return;
    }
    this.#busy.delete(key);
    if (d.mode === 'busy') d.mode = 'idle';
    d.used = this.#now();
    this.#pump();
    this.onFrame();
  }

  /**
   * Файл не читается: декодер — выбросить, после трёх раз подряд файл считается сломанным. Не ответил в срок — другое дело: следующему
   * дать больше времени. Иначе несколько кадров эха, опоздавших разом, «ломали» целый файл, и слой молча пропадал из готового кадра.
   */
  #fail(d: Dec<T>, file: string, e: Error) {
    if (this.#decs.includes(d)) this.#drop(d);
    if (e instanceof SlowDecoder) {
      // опоздавшие вместе — одно и то же опоздание, а не несколько
      if ((this.#slow.get(file) ?? 0) === e.step) this.#slow.set(file, Math.min(SLOW_STEPS, e.step + 1));
      this.onFrame();
      return;
    }
    const n = (this.#fails.get(file) ?? 0) + 1;
    this.#fails.set(file, n);
    if (n === 3) this.onError(file, e.message);
    this.onFrame();
  }
  #guard<R>(file: string, p: Promise<R>): Promise<R> {
    const step = this.#slow.get(file) ?? 0;
    return new Promise((res, rej) => {
      const h = setTimeout(() => rej(new SlowDecoder(step)), this.#timeout * 2 ** step);
      p.then((x) => { clearTimeout(h); res(x); }, (e: Error) => { clearTimeout(h); rej(e); });
    });
  }

  #put(key: string, frame: Captured<T>) {
    const old = this.#frames.get(key);
    if (old) { this.#bytes -= old.frame.bytes; old.frame.dispose(); this.#frames.delete(key); }
    this.#frames.set(key, { frame, tick: this.#tick });
    this.#bytes += frame.bytes;
    if (this.#bytes <= this.budget) return;
    const held = new Set([...this.#slots.values()].map((s) => s.last));
    for (const [k, it] of [...this.#frames].sort((a, b) => a[1].tick - b[1].tick)) {
      if (this.#bytes <= this.budget) break;
      if (k === key || held.has(k) || it.tick >= this.#tick - 1) continue;
      this.#frames.delete(k);
      this.#bytes -= it.frame.bytes;
      it.frame.dispose();
    }
  }
}
