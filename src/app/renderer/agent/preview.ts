import { LocalPreview } from '../../../core/agent/local-preview.js';
import { evaluate } from '../../../core/evaluate.js';
import { ContextWatch } from '../render/context-guard.js';
import { FrameRenderer, prepareSamples } from '../render/frame-renderer.js';
import { MediaTextures } from '../render/media.js';
import { textFonts } from '../render/text-fonts.js';
import type { AppModel } from '../model.js';
import type { ProjectDoc } from '../../../core/schema.js';

/** Local renderer, independent of the user's viewport and playhead; never uploads frames. */
export class AgentPreview {
  #renderer: FrameRenderer | null = null;
  #canvas: HTMLCanvasElement | null = null;
  #watch: ContextWatch | null = null;
  #media: MediaTextures | null = null;
  #request: { time: number; width: number; doc?: ProjectDoc } = { time: 0, width: 480 };
  #busy = false;
  #disposed = false;
  #lastRender = 0;
  #queue: LocalPreview<string>;
  constructor(private readonly model: AppModel) {
    this.#queue = new LocalPreview(() => model.store, (signal) => this.#render(signal));
  }
  request(time: number, width = 480, proposedDoc?: ProjectDoc) {
    if (this.#disposed) throw new Error('Предпросмотр закрыт');
    if (!Number.isFinite(time) || !Number.isFinite(width)) throw new Error('Неверные параметры кадра');
    this.#request = { time, width: Math.max(160, Math.min(768, Math.round(width / 2) * 2)), ...(proposedDoc ? { doc: proposedDoc } : {}) };
    return this.#queue.request();
  }
  cancel() { this.#queue.cancel(); }
  dispose() { this.#disposed = true; this.#queue.cancel(); if (!this.#busy) this.#reset(); }
  #reset() {
    this.#renderer?.dispose(); this.#media?.dispose();
    this.#renderer = null; this.#canvas = null; this.#watch = null; this.#media = null;
  }
  async #render(signal: AbortSignal): Promise<string> {
    const doc = this.#request.doc ?? this.model.doc, dir = this.model.project?.dir;
    if (!doc || !dir) throw new Error('Проект не открыт');
    const { time, width } = this.#request;
    const height = Math.max(2, Math.round((width * doc.comp.h / doc.comp.w) / 2) * 2);
    this.#busy = true;
    try {
      // No more than one preview render per second, including manual requests.
      const wait = Math.max(0, 1000 - (performance.now() - this.#lastRender));
      if (wait) await new Promise<void>((resolve) => {
        const timer = setTimeout(done, wait);
        function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
        signal.addEventListener('abort', done, { once: true });
        if (signal.aborted) done();
      });
      if (signal.aborted || this.#disposed) return '';
      this.#lastRender = performance.now();
      if (this.#watch?.lost) this.#reset();
      if (!this.#renderer) {
        this.#canvas = document.createElement('canvas');
        this.#renderer = new FrameRenderer(this.#canvas);
        this.#watch = new ContextWatch(this.#canvas, this.#renderer.renderer.getContext());
      }
      const renderer = this.#renderer;
      renderer.setSize(width, height, 1);
      if (this.#media?.dir !== dir) { this.#media?.dispose(); this.#media = new MediaTextures(window.innerlight, dir, true); }
      renderer.media = this.#media;
      const frame = evaluate(doc, Math.max(0, Math.min(doc.comp.duration, time)));
      await textFonts.prepare(doc);
      if (signal.aborted || this.#disposed) return '';
      await this.#media.prepare(doc);
      if (signal.aborted || this.#disposed) return '';
      await prepareSamples(renderer, this.#media, doc, frame);
      if (signal.aborted || this.#disposed) return '';
      renderer.render(frame, doc);
      if (this.#watch?.lost) { this.#reset(); throw new Error('Потерян контекст предпросмотра'); }
      return this.#canvas!.toDataURL('image/png');
    } catch (error) {
      this.#reset();
      throw error;
    } finally {
      this.#busy = false;
      if (this.#disposed) this.#reset();
    }
  }
}
