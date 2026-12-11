import type { ProjectDoc } from '../../core/schema.js';

/**
 * Звук: декодирование (декодер Chromium понимает WAV, MP3, AAC/M4A, FLAC, OGG/Opus),
 * воспроизведение всех дорожек с их сдвигом и громкостью, часы плеера.
 * Время проигрывания берётся из часов звуковой карты, а не из счётчика кадров —
 * поэтому картинка не уезжает от звука.
 */
export class AudioEngine {
  readonly ctx = new AudioContext({ latencyHint: 'interactive' });
  #buffers = new Map<string, AudioBuffer>();
  #peaks = new Map<string, Float32Array>();
  #sources: AudioBufferSourceNode[] = [];
  #startCtx = 0;
  #startT = 0;
  #playing = false;

  get playing() { return this.#playing; }
  has(file: string) { return this.#buffers.has(file); }
  duration(file: string) { return this.#buffers.get(file)?.duration ?? 0; }

  async load(file: string, read: () => Promise<Uint8Array>): Promise<void> {
    if (this.#buffers.has(file)) return;
    const bytes = await read();
    const copy = bytes.slice().buffer; // decodeAudioData забирает буфер себе
    this.#buffers.set(file, await this.ctx.decodeAudioData(copy));
  }

  /** Моно-сведение для анализа. */
  mono(file: string): { samples: Float32Array; sampleRate: number } | null {
    const b = this.#buffers.get(file);
    if (!b) return null;
    const out = new Float32Array(b.length);
    for (let c = 0; c < b.numberOfChannels; c++) {
      const ch = b.getChannelData(c);
      for (let i = 0; i < b.length; i++) out[i]! += ch[i]! / b.numberOfChannels;
    }
    return { samples: out, sampleRate: b.sampleRate };
  }

  /** Пики для волны: максимум модуля на каждые ~5 мс. */
  peaks(file: string): { data: Float32Array; rate: number } | null {
    const b = this.#buffers.get(file);
    if (!b) return null;
    const rate = 200;
    let p = this.#peaks.get(file);
    if (!p) {
      const step = Math.max(1, Math.floor(b.sampleRate / rate));
      p = new Float32Array(Math.ceil(b.length / step));
      for (let c = 0; c < b.numberOfChannels; c++) {
        const ch = b.getChannelData(c);
        for (let i = 0; i < b.length; i++) { const k = (i / step) | 0, v = Math.abs(ch[i]!); if (v > p[k]!) p[k] = v; }
      }
      this.#peaks.set(file, p);
    }
    return { data: p, rate };
  }

  play(doc: ProjectDoc, t: number) {
    this.stop();
    void this.ctx.resume();
    this.#startCtx = this.ctx.currentTime + 0.03;
    this.#startT = t;
    this.#playing = true;
    for (const tr of doc.audio) {
      const buf = tr.file ? this.#buffers.get(tr.file) : undefined;
      if (!buf || tr.muted) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const gain = this.ctx.createGain();
      gain.gain.value = tr.gain;
      src.connect(gain).connect(this.ctx.destination);
      const into = t - tr.offset;
      if (into >= buf.duration) continue;
      if (into >= 0) src.start(this.#startCtx, into);
      else src.start(this.#startCtx - into, 0);
      this.#sources.push(src);
    }
  }

  stop(): number {
    const t = this.time();
    for (const s of this.#sources) { try { s.stop(); } catch { /* уже остановлен */ } s.disconnect(); }
    this.#sources = [];
    this.#playing = false;
    this.#startT = t;
    return t;
  }

  /** Текущее время плеера с поправкой на задержку вывода звука. */
  time(): number {
    if (!this.#playing) return this.#startT;
    const lat = (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0;
    return Math.max(this.#startT, this.#startT + (this.ctx.currentTime - this.#startCtx) - lat);
  }
}
