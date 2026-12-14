/**
 * Пререндер превью в память: готовые кадры (ImageBitmap) по номеру кадра.
 * Кэш действителен, пока документ не менялся (ключ — номер записи истории);
 * размер кадра не важен — картинка растягивается на холст превью.
 */
/** Кадр в памяти (ImageBitmap; в тестах — заглушка). */
export interface Bitmap { readonly width: number; readonly height: number; close(): void }

export class PreviewCache<B extends Bitmap = Bitmap> {
  key = '';
  #frames = new Map<number, B>();
  #bytes = 0;
  constructor(public budget = 1.5 * 1024 ** 3) {}

  /** Сбросить, если ключ сменился. true — кэш был сброшен. */
  sync(key: string): boolean {
    if (key === this.key) return false;
    this.clear();
    this.key = key;
    return true;
  }
  clear() {
    for (const b of this.#frames.values()) b.close();
    this.#frames.clear();
    this.#bytes = 0;
  }
  get(i: number) { return this.#frames.get(i); }
  has(i: number) { return this.#frames.has(i); }
  get size() { return this.#frames.size; }
  get bytes() { return this.#bytes; }
  /** false — не влезает в бюджет памяти. */
  put(i: number, bmp: B): boolean {
    const b = bmp.width * bmp.height * 4;
    const old = this.#frames.get(i);
    if (old) { this.#bytes -= old.width * old.height * 4; old.close(); }
    if (this.#bytes + b > this.budget) { bmp.close(); this.#frames.delete(i); return false; }
    this.#frames.set(i, bmp);
    this.#bytes += b;
    return true;
  }
  /** Отрезки готовых кадров [from, to] (номера кадров) — для полоски на таймлайне. */
  ranges(): [number, number][] {
    const idx = [...this.#frames.keys()].sort((a, b) => a - b), out: [number, number][] = [];
    for (const i of idx) {
      const last = out[out.length - 1];
      if (last && i === last[1] + 1) last[1] = i; else out.push([i, i]);
    }
    return out;
  }
}

export type PreviewQuality = 'auto' | 'full' | 'half' | 'quarter';
export const QUALITY_SCALE: Record<Exclude<PreviewQuality, 'auto'>, number> = { full: 1, half: 0.5, quarter: 0.25 };

/**
 * Авто-качество: во время воспроизведения, если превью не успевает (ниже 80 % fps клипа),
 * снижаем на ступень (1 → ½ → ¼); поднимаем обратно, только если долго (8 с после снижения) успевает с запасом —
 * чтобы не мигать. На паузе — полное.
 */
export function autoScale(cur: number, measuredFps: number, targetFps: number, playing: boolean, sinceDownS: number): number {
  if (!playing) return 1;
  if (measuredFps > 0 && measuredFps < targetFps * 0.8) return Math.max(0.25, cur / 2);
  if (measuredFps >= targetFps * 0.97 && cur < 1 && sinceDownS > 8) return Math.min(1, cur * 2);
  return cur;
}
