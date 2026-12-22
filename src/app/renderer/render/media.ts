/**
 * Текстуры медиа для рендера. Превью: фото и GIF — из файла (HEIC — PNG из cache/), видео — прокси <video> из cache/.
 * Время у каждого места показа своё (экземпляры одной композиции): видео ведёт пул декодеров (video-pool.ts), у GIF — текстура на кадр.
 * Экспорт: видео — точный кадр оригинала через FFmpeg (prepareFrame перед кадром), остальное — как в превью.
 */
import * as THREE from 'three';
import { frameCountOf, mediaOf, mediaTime, videoFrameIndex } from '../../../core/media.js';
import type { MediaT, ProjectDoc } from '../../../core/schema.js';
import { isData } from '../../../core/draw-order.js';
import { scenesOf, type ShotFrame } from '../../../core/evaluate.js';
import { seekVideo } from './video-seek.js';
import { VideoPool, type Captured, type VideoPort, type VideoWant } from './video-pool.js';

export interface MediaApi {
  readMedia(dir: string, file: string): Promise<Uint8Array>;
  mediaPreview(dir: string, file: string, kind: MediaT['kind'], alpha: boolean): Promise<{ read?: string; url?: string }>;
  mediaFrame?(dir: string, file: string, w: number, h: number, fps: number, index: number): Promise<Uint8Array>;
}

type Entry =
  | { state: 'loading' }
  | { state: 'error'; error: string }
  | { state: 'image'; tex: THREE.Texture }
  | { state: 'gif'; frames: ImageBitmap[]; ends: number[]; texs: (THREE.Texture | undefined)[] }
  | { state: 'video'; url: string };

const key = (m: MediaT) => `${m.id}|${m.file}`;
const mime = (file: string) => {
  const e = file.split('.').pop()!.toLowerCase();
  return e === 'jpg' || e === 'jpeg' ? 'image/jpeg' : e === 'webp' ? 'image/webp' : e === 'gif' ? 'image/gif' : e === 'avif' ? 'image/avif' : e === 'bmp' ? 'image/bmp' : 'image/png';
};

/** Картинка из байтов — <img> (поворот из EXIF как в браузере). */
export async function loadImage(bytes: Uint8Array, file: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: mime(file) }));
  const img = new Image();
  img.src = url;
  try { await img.decode(); } finally { URL.revokeObjectURL(url); }
  return img;
}

/** GIF по кадрам: ImageDecoder (WebCodecs), у кадров свои длительности. Кадры перевёрнуты под WebGL. */
export async function decodeGif(bytes: Uint8Array): Promise<{ frames: ImageBitmap[]; ends: number[]; w: number; h: number }> {
  const Dec = (globalThis as unknown as { ImageDecoder: new (o: { data: ArrayBuffer; type: string }) => {
    tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
    decode(o: { frameIndex: number }): Promise<{ image: VideoFrame }>;
    close(): void;
  } }).ImageDecoder;
  const dec = new Dec({ data: bytes.slice().buffer, type: 'image/gif' });
  await dec.tracks.ready;
  const n = dec.tracks.selectedTrack?.frameCount ?? 1;
  const frames: ImageBitmap[] = [], ends: number[] = [];
  let t = 0, w = 0, h = 0;
  for (let i = 0; i < n; i++) {
    const { image } = await dec.decode({ frameIndex: i });
    w = image.displayWidth; h = image.displayHeight;
    // браузеры показывают кадры короче 20 мс как 100 мс — так же, чтобы GIF шёл как везде
    const d = image.duration && image.duration >= 20000 ? image.duration / 1e6 : 0.1;
    t += d;
    ends.push(t);
    frames.push(await createImageBitmap(image, { imageOrientation: 'flipY', premultiplyAlpha: 'none' }));
    image.close();
  }
  dec.close();
  return { frames, ends, w, h };
}

/** Кадры видео, нужные слою в этот момент: текущий и, при смешивании (слоумо), следующий. */
function frameIndices(m: MediaT, params: Record<string, unknown>, time: number | undefined): number[] {
  const t = mediaTime(m, params as never, time);
  if (t === null) return [];
  const i = videoFrameIndex(m, t);
  const last = frameCountOf(m) - 1;
  return params.frameBlend === 'blend' && i < last && t * (m.fps ?? 0) - i > 1e-4 ? [i, i + 1] : [i];
}

/** Настройки текстуры кадра видео: одинаковые у снимка, играющего видео и точного кадра экспорта. */
function videoTexture<T extends THREE.Texture>(tex: T): T {
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

/** Декодер пула — элемент <video>. */
class VideoElementPort implements VideoPort<THREE.Texture> {
  readonly el = document.createElement('video');
  readonly tex: THREE.VideoTexture;
  constructor() {
    const el = this.el;
    el.crossOrigin = 'anonymous';
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    this.tex = videoTexture(new THREE.VideoTexture(el));
  }
  get time() { return this.el.currentTime; }
  get ready() { return this.el.readyState >= 2 && !this.el.seeking; }
  /** Дождаться события, если оно ещё нужно; ошибка элемента — ошибка. */
  #until(event: string, start: () => void): Promise<void> {
    const el = this.el;
    return new Promise((res, rej) => {
      const off = () => { el.removeEventListener(event, ok); el.removeEventListener('error', bad); };
      const ok = () => { off(); res(); };
      const bad = () => { off(); rej(new Error('видео не открылось')); };
      el.addEventListener(event, ok);
      el.addEventListener('error', bad);
      start();
    });
  }
  open(url: string) { this.el.pause(); return this.#until('loadeddata', () => { this.el.src = url; }); }
  seek(t: number, frame: number) {
    if (!this.el.paused) this.el.pause();
    return seekVideo(this.el, t, frame, () => { const f = new VideoFrame(this.el), at = f.timestamp / 1e6; f.close(); return at; });
  }
  play(t: number, rate: number) {
    const el = this.el;
    if (Math.abs(el.currentTime - t) > 0.04) el.currentTime = t;
    el.playbackRate = Math.min(16, Math.max(1 / 16, rate));
    void el.play().catch(() => {});
  }
  rate(rate: number) { this.el.playbackRate = rate; if (this.el.paused) void this.el.play().catch(() => {}); }
  jump(t: number) { this.el.currentTime = t; }
  pause() { this.el.pause(); }
  async capture(): Promise<Captured<THREE.Texture>> {
    const bmp = await createImageBitmap(this.el, { imageOrientation: 'flipY', premultiplyAlpha: 'none' });
    const tex = videoTexture(new THREE.Texture(bmp));
    tex.flipY = false;
    tex.needsUpdate = true;
    // картинка в памяти и её копия на видеокарте
    return { tex, bytes: bmp.width * bmp.height * 8, dispose: () => { tex.dispose(); bmp.close(); } };
  }
  dispose() { this.el.pause(); this.el.removeAttribute('src'); this.el.load(); this.tex.dispose(); }
}

export class MediaTextures {
  #entries = new Map<string, Entry>();
  /** Новая текстура готова — перерисовать. */
  onReady: () => void = () => {};
  /** Видео встало на кадр после перемотки — перерисовать (пререндер не сбрасывать). */
  onFrame: () => void = () => {};
  /** Точные кадры видео для экспорта: «id|кадр» → текстура кадра. */
  #exact = new Map<string, THREE.DataTexture>();
  /** Декодеры и кадры видео превью. */
  readonly videos = new VideoPool<THREE.Texture>(() => new VideoElementPort());
  #waiting = false;
  /** Рисуется не текущий момент, а выборка другого (эхо): при воспроизведении видео под неё не перематывается. */
  sampling = false;

  constructor(readonly api: MediaApi, readonly dir: string, readonly exact = false) {
    this.videos.onFrame = () => this.onFrame();
    this.videos.onError = (k, error) => { this.#entries.set(k, { state: 'error', error }); this.onReady(); };
  }

  /** Начало прохода рисования. playing — превью играет (видео вперёд тогда идёт само, а не перематывается каждый кадр). */
  begin(playing: boolean) { this.#waiting = false; this.videos.begin(playing); }
  /** В этом проходе показано не всё или не то: файл грузится, кадр видео ещё не встал. Такой кадр нельзя класть в пререндер. */
  get stale() { return this.#waiting || this.videos.stale; }

  status(m: MediaT): 'loading' | 'ready' | 'error' {
    const e = this.#entries.get(key(m));
    return !e || e.state === 'loading' ? 'loading' : e.state === 'error' ? 'error' : 'ready';
  }
  error(m: MediaT): string | null { const e = this.#entries.get(key(m)); return e?.state === 'error' ? e.error : null; }

  /** Начать загрузку всего, что есть в документе (повторно не грузит). */
  load(doc: ProjectDoc) { for (const m of doc.media) void this.#load(m); }
  /** Дождаться загрузки (экспорт ждёт до первого кадра). */
  async prepare(doc: ProjectDoc) { await Promise.all(doc.media.map((m) => this.#load(m))); }

  #loading = new Map<string, Promise<void>>();
  #load(m: MediaT): Promise<void> {
    const k = key(m);
    const had = this.#loading.get(k);
    if (had) return had;
    this.#entries.set(k, { state: 'loading' });
    const p = (async () => {
      try {
        if (m.kind === 'video' && this.exact) { this.#entries.set(k, { state: 'image', tex: new THREE.Texture() }); return; }
        const pv = await this.api.mediaPreview(this.dir, m.file, m.kind, m.alpha);
        if (m.kind === 'video') {
          this.#entries.set(k, { state: 'video', url: pv.url! });
        } else if (m.kind === 'gif') {
          const g = await decodeGif(await this.api.readMedia(this.dir, pv.read!));
          this.#entries.set(k, { state: 'gif', frames: g.frames, ends: g.ends, texs: [] });
        } else {
          const img = await loadImage(await this.api.readMedia(this.dir, pv.read!), pv.read!);
          const tex = new THREE.Texture(img);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.anisotropy = 4;
          tex.needsUpdate = true;
          this.#entries.set(k, { state: 'image', tex });
        }
      } catch (e) {
        this.#entries.set(k, { state: 'error', error: (e as Error).message });
      }
      this.onReady();
    })();
    this.#loading.set(k, p);
    return p;
  }

  /**
   * Смешивание соседних кадров при слоумо (точные кадры: экспорт, замеры, превью на паузе и пререндер; при воспроизведении — ближайший кадр):
   * следующий кадр и его доля. null — смешивать нечего.
   */
  nextFrame(m: MediaT, t: number, slot: string): { tex: THREE.Texture; w: number } | null {
    if (m.kind !== 'video' || !m.fps) return null;
    const i = videoFrameIndex(m, t), w = t * m.fps - i;
    if (w <= 1e-4 || i + 1 >= frameCountOf(m)) return null;
    let tex: THREE.Texture | null | undefined;
    if (this.exact) tex = this.#exact.get(`${m.id}|${i + 1}`);
    else {
      const e = this.#entries.get(key(m));
      if (e?.state !== 'video' || this.videos.playing) return null;
      if (!this.videos.ensure(this.#want(m, e.url, i + 1, t, `${slot}+`))) this.videos.stale = true;
      tex = this.videos.peek(key(m), i + 1);
    }
    return tex ? { tex, w: Math.min(1, w) } : null;
  }

  #want(m: MediaT, url: string, index: number, time: number, slot: string, clock?: number): VideoWant {
    return { slot, file: key(m), url, fps: m.fps ?? 30, index, time, clock, sampling: this.sampling };
  }

  /**
   * Текстура файла на момент t файла (null — не загружен или нечего показывать). slot — место показа (путь экземпляра и слой):
   * у двух экземпляров одного файла время разное, и кадр одного никогда не достаётся другому. clock — время трека (скорость прокси).
   */
  texture(m: MediaT, t: number, slot: string, clock?: number): THREE.Texture | null {
    if (m.kind === 'video' && this.exact) return this.#exact.get(`${m.id}|${videoFrameIndex(m, t)}`) ?? null;
    const e = this.#entries.get(key(m));
    if (!e || e.state === 'loading') { if (!e) void this.#load(m); this.#waiting = true; return null; }
    if (e.state === 'image') return e.tex;
    if (e.state === 'gif') return this.#gifFrame(e, t);
    if (e.state === 'video') return this.videos.get(this.#want(m, e.url, videoFrameIndex(m, t), t, this.sampling && !this.videos.playing ? `${slot}~${videoFrameIndex(m, t)}` : slot, clock));
    return null;
  }

  /** Кадр GIF: у каждого своя текстура — два экземпляра в одной сцене могут показывать разные кадры. */
  #gifFrame(e: Extract<Entry, { state: 'gif' }>, t: number): THREE.Texture {
    const total = e.ends[e.ends.length - 1]!, tt = Math.min(t, total - 1e-6);
    let i = e.ends.findIndex((x) => tt < x);
    if (i < 0) i = e.ends.length - 1;
    let tex = e.texs[i];
    if (!tex) {
      tex = e.texs[i] = new THREE.Texture(e.frames[i]!);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
    }
    return tex;
  }

  /** Пререндер: заказать кадры видео сцены. true — всё уже есть, можно рисовать. */
  ensure(doc: ProjectDoc, top: ShotFrame[]): boolean {
    let ok = true;
    for (const sc of top.flatMap((x) => [...scenesOf(x)])) for (const l of sc.layers) {
      if (l.type !== 'media' || isData(l)) continue;
      const m = mediaOf(doc, l), e = m && this.#entries.get(key(m));
      if (!m || e?.state !== 'video') continue;
      const [i, next] = frameIndices(m, l.params, l.time), slot = `${sc.id}/${l.id}`;
      if (i !== undefined && !this.videos.ensure(this.#want(m, e.url, i, l.time ?? 0, slot))) ok = false;
      if (next !== undefined && !this.videos.ensure(this.#want(m, e.url, next, l.time ?? 0, `${slot}+`))) ok = false;
    }
    return ok;
  }

  /**
   * Экспорт: загрузить точные кадры видео для всех медиа-слоёв, видимых в кадре (лишние из прошлых кадров — выбросить).
   * extra — сцены других моментов, которые кадр тоже рисует (копии эха, см. echoSamples).
   */
  async prepareFrame(doc: ProjectDoc, current: ShotFrame[], extra: ShotFrame[] = []) {
    if (!this.exact || !this.api.mediaFrame) return;
    // вместе со всем, что лежит во вложенных композициях
    const shots = [...current, ...extra].flatMap((s) => [...scenesOf(s)]);
    const want = new Set<string>();
    for (const shot of shots) for (const l of shot.layers) {
      if (l.type !== 'media' || isData(l)) continue;
      const m = mediaOf(doc, l);
      if (!m || m.kind !== 'video' || !m.fps) continue;
      for (const index of frameIndices(m, l.params, l.time)) want.add(`${m.id}|${index}`);
    }
    for (const [k, tex] of this.#exact) if (!want.has(k)) { tex.dispose(); this.#exact.delete(k); }
    for (const shot of shots) for (const l of shot.layers) {
      if (l.type !== 'media' || isData(l)) continue;
      const m = mediaOf(doc, l);
      if (!m || m.kind !== 'video' || !m.fps) continue;
      for (const index of frameIndices(m, l.params, l.time)) {
        const k = `${m.id}|${index}`;
        if (this.#exact.has(k)) continue;
        // размер кадра — как у файла (до 4K по большей стороне)
        const s = Math.min(1, 3840 / Math.max(m.w, m.h));
        const w = Math.max(2, Math.round((m.w * s) / 2) * 2), h = Math.max(2, Math.round((m.h * s) / 2) * 2);
        const rgba = await this.api.mediaFrame(this.dir, m.file, w, h, m.fps, index);
        // FFmpeg отдаёт кадр сверху вниз, WebGL ждёт снизу вверх
        const flipped = new Uint8Array(rgba.length), row = w * 4;
        for (let y = 0; y < h; y++) flipped.set(rgba.subarray(y * row, y * row + row), (h - 1 - y) * row);
        const tex = new THREE.DataTexture(flipped, w, h, THREE.RGBAFormat);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        this.#exact.set(k, tex);
      }
    }
  }

  dispose() {
    for (const e of this.#entries.values()) {
      if (e.state === 'image') e.tex.dispose();
      if (e.state === 'gif') { for (const x of e.texs) x?.dispose(); for (const f of e.frames) f.close(); }
    }
    for (const x of this.#exact.values()) x.dispose();
    this.videos.dispose();
    this.#entries.clear();
    this.#exact.clear();
    this.#loading.clear();
  }
}
