import { describe, expect, it } from 'vitest';
import { seekVideo } from '../src/app/renderer/render/video-seek.js';

/** <video> с настоящим порядком событий: перемотка кончилась — `seeked` встаёт в очередь и приходит позже. */
class FakeVideo extends EventTarget {
  seeking = false; readyState = 4; shown = 0; #t = 0; #job = 0;
  /** lag — сколько мс после `seeked` картинка ещё прежняя; gap — кадра на этот момент в файле нет. */
  constructor(readonly o: { lag?: number; gap?: number } = {}) { super(); }
  get currentTime() { return this.#t; }
  set currentTime(t: number) {
    this.#t = t; this.seeking = true;
    const job = ++this.#job;
    setTimeout(() => {
      if (job !== this.#job) return;
      this.seeking = false;
      setTimeout(() => { this.shown = this.o.gap ?? t - 0.02; }, this.o.lag ?? 0);
      if (!this.o.lag) this.shown = this.o.gap ?? t - 0.02;
      setTimeout(() => this.dispatchEvent(new Event('seeked')), 5);
    }, 5);
  }
}
const F = 0.04;

describe('перемотка декодера', () => {
  it('чужое событие seeked от прошлой перемотки не принимается за своё', async () => {
    const v = new FakeVideo();
    v.currentTime = 2.46;
    while (v.seeking) await new Promise((r) => setTimeout(r, 0)); // встала, но событие ещё в очереди
    await seekVideo(v, 2.1, F, () => v.shown);
    expect(v.seeking).toBe(false);
    expect(v.shown).toBeCloseTo(2.08, 6);
  });
  it('картинка отстала от события — ждём её', async () => {
    const v = new FakeVideo({ lag: 40 });
    v.shown = 3;
    await seekVideo(v, 1, F, () => v.shown);
    expect(v.shown).toBeCloseTo(0.98, 6);
  });
  it('уже на месте — без перемотки; в неровном файле старый кадр принимается после срока', async () => {
    const v = new FakeVideo({ gap: 0.5 });
    await seekVideo(v, 1, F, () => v.shown, 20);
    expect(v.shown).toBe(0.5);
    v.shown = 0.98;
    let events = 0; v.addEventListener('seeked', () => events++);
    await seekVideo(v, 1, F, () => v.shown);
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toBe(0);
  });
});
