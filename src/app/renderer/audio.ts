import type { ProjectDoc } from '../../core/schema.js';
import { playClips, renderVarispeed, type PlayClip } from '../../core/varispeed.js';
import { sniffAudio, type Sniffed } from './audio-sniff.js';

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
  #sniffed = new Map<string, Sniffed>();
  #sources: AudioBufferSourceNode[] = [];
  #startCtx = 0;
  #startT = 0;
  #playing = false;
  /** Звук видео «как пластинка»: посчитанный буфер связанного клипа по подписи (клип, время шота и слоя, сетка). */
  #warped = new Map<string, AudioBuffer>();

  get playing() { return this.#playing; }
  has(file: string) { return this.#buffers.has(file); }
  duration(file: string) { return this.#buffers.get(file)?.duration ?? 0; }
  /** Что известно о декодированном файле (пусто, пока файл не загружен). */
  facts(file: string | null): { sampleRate?: number; channels?: number; duration?: number } {
    const b = file ? this.#buffers.get(file) : undefined;
    if (!b) return {};
    // частота — из заголовка файла (буфер пересчитан под звуковую карту); число каналов буфер сохраняет
    const f = this.#sniffed.get(file!);
    return { ...(f?.sampleRate ? { sampleRate: f.sampleRate } : {}), channels: f?.channels ?? b.numberOfChannels, duration: b.duration };
  }

  async load(file: string, read: () => Promise<Uint8Array>): Promise<void> {
    if (this.#buffers.has(file)) return;
    const bytes = await read();
    this.#sniffed.set(file, sniffAudio(bytes));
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

  /**
   * Играть с момента t клипа. solo — дорожки, которые слышно (пусто — все); solo только для прослушивания, в экспорт не идёт.
   * Каждый клип звучит своим окном файла [in, in + dur] с плавными краями и громкостью клипа × дорожки.
   */
  play(doc: ProjectDoc, t: number, solo: ReadonlySet<string> = new Set()) {
    this.stop();
    void this.ctx.resume();
    this.#startCtx = this.ctx.currentTime + 0.03;
    this.#startT = t;
    this.#playing = true;
    for (const c0 of playClips(doc)) {
      const raw = this.#buffers.get(c0.file), g = c0.gain;
      if (!raw || (solo.size && !(c0.track && solo.has(c0.track)))) continue;
      // картинка идёт не 1:1 — звучит посчитанный буфер на отрезке клипа (окно файла = весь буфер)
      const buf = this.#warpedBuffer(c0, raw) ?? raw;
      const c = c0.warp ? { ...c0, offset: c0.warp.start, in: 0, dur: buf.duration } : c0;
      const end = Math.min(buf.duration, c.dur === null ? Infinity : c.in + c.dur); // конец окна во времени файла
      const from = Math.max(c.in, t - c.offset); // откуда в файле начинать
      if (from >= end) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const gain = this.ctx.createGain();
      src.connect(gain).connect(this.ctx.destination);
      const when = this.#startCtx + Math.max(0, c.offset + from - t); // момент звуковой карты, когда звучит from
      // плавные края: огибающая по времени файла
      const at = (fileT: number) => when + (fileT - from);
      const env = (fileT: number) => {
        let k = 1;
        if (c.fadeIn > 0) k = Math.min(k, Math.max(0, (fileT - c.in) / c.fadeIn));
        if (c.fadeOut > 0) k = Math.min(k, Math.max(0, (end - fileT) / c.fadeOut));
        return k * g;
      };
      gain.gain.setValueAtTime(env(from), when);
      if (c.fadeIn > 0 && from < c.in + c.fadeIn) gain.gain.linearRampToValueAtTime(env(c.in + c.fadeIn), at(c.in + c.fadeIn));
      if (c.fadeOut > 0) {
        const fo = Math.max(from, end - c.fadeOut);
        if (fo > from) gain.gain.setValueAtTime(env(fo), at(fo));
        gain.gain.linearRampToValueAtTime(0, at(end));
      }
      src.start(when, from, end - from);
      this.#sources.push(src);
    }
  }

  #warpedBuffer(c: PlayClip, raw: AudioBuffer): AudioBuffer | null {
    if (!c.warp) return null;
    const sig = JSON.stringify([c.key, c.file, c.sig, raw.sampleRate]);
    let buf = this.#warped.get(sig);
    if (!buf) {
      const chans = Array.from({ length: raw.numberOfChannels }, (_, i) => raw.getChannelData(i));
      const out = renderVarispeed(chans, raw.sampleRate, c.warp, raw.sampleRate);
      buf = this.ctx.createBuffer(out.length, Math.max(1, out[0]!.length), raw.sampleRate);
      out.forEach((ch, i) => buf!.copyToChannel(ch as Float32Array<ArrayBuffer>, i));
      // старые версии этого клипа больше не нужны
      for (const k of this.#warped.keys()) if (k.startsWith(`["${c.key}",`)) this.#warped.delete(k);
      this.#warped.set(sig, buf);
    }
    return buf;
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
