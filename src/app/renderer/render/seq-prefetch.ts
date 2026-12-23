/**
 * Заготовка кадров записи для превью: какие моменты клипа покажутся дальше и какие кадры проходов (и глубины)
 * им нужны — через то же evaluate и то же отображение времени, что и сам кадр (ramp, реверс, стоп-кадр, композиции, эхо).
 */
import { evaluate } from '../../../core/evaluate.js';
import { rangeOf } from '../../../core/range.js';
import type { ProjectDoc } from '../../../core/schema.js';
import { echoSamples } from './frame-renderer.js';
import type { MediaTextures, SeqWant } from './media.js';

/** Сколько показов вперёд заготавливать при воспроизведении и на паузе (шаг стрелкой). */
const PLAYING = 8, PAUSED = 2;

export class SequencePrefetch {
  #key: string | null = null;
  /** Нужные кадры по номеру кадра клипа — evaluate будущих кадров не повторяется на каждый показ. */
  #wants = new Map<number, SeqWant[]>();
  #prev: number | null = null;
  /** На сколько кадров клипа уходит время между показами (медленная машина показывает не каждый). */
  #step = 1;

  /**
   * t — показанный момент; key — версия документа (null — документ меняется прямо сейчас, ничего не запоминать).
   */
  run(media: MediaTextures, doc: ProjectDoc, key: string | null, t: number, playing: boolean) {
    const fps = doc.comp.fps;
    // догрузился файл (трек камеры) — нужные кадры глубины могли стать известны только теперь
    const version = key === null ? null : `${key}|${media.loadedCount}`;
    if (version === null || version !== this.#key) { this.#key = version; this.#wants.clear(); }
    const n = Math.floor(t * fps + 1e-6);
    if (playing) {
      const d = this.#prev === null ? 0 : n - this.#prev;
      if (d > 0 && d < fps) this.#step = this.#step * 0.6 + d * 0.4;
      this.#prev = n;
    } else { this.#prev = null; this.#step = 1; }
    const range = playing ? rangeOf(doc) : null, last = Math.max(0, Math.ceil(doc.comp.duration * fps - 1e-6) - 1);
    const times: number[] = [];
    if (playing) {
      for (let k = 1; k <= PLAYING; k++) {
        let f = n + Math.round(k * (this.#step < 1.5 ? 1 : this.#step));
        // воспроизведение по кругу: за выходом отрезка — снова со входа
        if (range && n / fps < range.b) { const b = Math.ceil(range.b * fps - 1e-6), a = Math.floor(range.a * fps + 1e-6); if (f >= b && b > a) f = a + ((f - b) % (b - a)); }
        if (f <= last) times.push(f / fps);
      }
    } else {
      // на паузе следующий показ — шаг стрелкой: ровно на кадр клипа от нынешнего момента
      for (let k = 1; k <= PAUSED; k++) if (t + k / fps <= doc.comp.duration) times.push(t + k / fps);
    }
    media.prefetch(times.map((at) => this.#at(media, doc, at, playing)));
    if (this.#wants.size > 600) this.#wants.clear();
  }

  #at(media: MediaTextures, doc: ProjectDoc, at: number, grid: boolean): SeqWant[] {
    const n = Math.round(at * doc.comp.fps);
    const had = grid ? this.#wants.get(n) : undefined;
    if (had) return had;
    const frame = evaluate(doc, at);
    const wants = media.sequenceWants(doc, [...frame.tracks.flatMap((x) => x.shots), ...echoSamples(doc, frame)]);
    if (grid) this.#wants.set(n, wants);
    return wants;
  }
}
