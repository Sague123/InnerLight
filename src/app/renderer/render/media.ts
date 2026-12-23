/**
 * Текстуры медиа для рендера. Превью: фото и GIF — из файла (HEIC — PNG из cache/), видео — прокси <video> из cache/.
 * Время у каждого места показа своё (экземпляры одной композиции): видео ведёт пул декодеров (video-pool.ts), у GIF — текстура на кадр.
 * Экспорт: видео — точный кадр оригинала через FFmpeg (prepareFrame перед кадром), остальное — как в превью.
 */
import * as THREE from 'three';
import { frameCountOf, mediaOf, mediaTime, videoFrameIndex } from '../../../core/media.js';
import type { MediaT, ProjectDoc } from '../../../core/schema.js';
import { dataSources, isData } from '../../../core/draw-order.js';
import { scenesOf, type ShotFrame } from '../../../core/evaluate.js';
import { seekVideo } from './video-seek.js';
import { camTrackOf, loadCamTrack, sequenceFileName, streamFrameAt } from '../../../core/take.js';
import type { SeqFrame } from '../../../node/hlae/seqframe.js';
import type { DepthFrame } from '../../../core/hlae/depth.js';
import { occlusionFrameStatus } from '../../../core/hlae/occlusion.js';
import { takePlacement } from '../../../core/hlae/frame-rect.js';
import { occlusionOf } from '../../../core/draw-order.js';
import { ByteCache } from './byte-cache.js';
import { ReadQueue } from './read-queue.js';
import { decodeTgaOffThread } from './tga-decoder.js';
import { VideoPool, type Captured, type VideoPort, type VideoWant } from './video-pool.js';

export interface MediaApi {
  readMedia(dir: string, file: string): Promise<Uint8Array>;
  mediaPreview(dir: string, file: string, kind: MediaT['kind'], alpha: boolean): Promise<{ read?: string; url?: string }>;
  mediaFrame?(dir: string, file: string, w: number, h: number, fps: number, index: number): Promise<Uint8Array>;
  /** Кадр последовательности записи (папка + имя кадра). */
  mediaSeqFrame?(dir: string, folder: string, name: string): Promise<SeqFrame>;
  /** Кадр глубины записи (EXR) — float как есть: для окклюзии. */
  hlaeDepthFrame?(dir: string, folder: string, name: string, channel: string): Promise<DepthFrame>;
}

/** Сколько кадров последовательностей держать на видеокарте самое большее (300 fps записи — ~0,3 с на поток). */
const SEQ_KEEP = 192;
/**
 * И сколько байт: предел главный — кадр 1080p RGBA весит 8 МБ, 4K — 33 МБ, а 320×180 — 0,2 МБ. Общий на все потоки
 * (картинки и глубина): большая запись с восемью проходами не съедает память видеокарты.
 */
export const SEQ_BYTES = 384 * 1024 * 1024;
/** Сколько кадров записи читать одновременно (картинки и глубина вместе). */
export const SEQ_READS = 8;

/** Кадр записи, который понадобится: медиа, номер кадра, картинка или глубина. */
export interface SeqWant { m: MediaT; k: number; depth: boolean }
const wantKey = (w: SeqWant) => `${key(w.m)}#${w.depth ? 'd' : ''}${w.k}`;
/** Кадр в памяти: RGBA8 или float32 — по 4 байта на пиксель. */
const wantBytes = (m: MediaT) => Math.max(1, m.w * m.h * 4);
/** Ошибка чтения кадра записи: экспорт с ней останавливается, а не рисует соседний кадр. */
export class SequenceFrameError extends Error { override name = 'SequenceFrameError'; }

type Entry =
  | { state: 'loading' }
  | { state: 'error'; error: string }
  | { state: 'image'; tex: THREE.Texture }
  | { state: 'gif'; frames: ImageBitmap[]; ends: number[]; texs: (THREE.Texture | undefined)[] }
  | { state: 'video'; url: string }
  /** Последовательность кадров: текстуры по номеру кадра (последние SEQ_KEEP), чтение — по запросу (ReadQueue). */
  | { state: 'sequence'; failed: Map<number, string>; dFailed: Map<number, string> }
  /** Трек камеры: разобран в кэш ядра (core/take.ts), позы берёт evaluate. */
  | { state: 'camtrack' };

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

/** Сколько разных кадров на файл готовим сверх текущих под выборки затвора (память: кадр до 4K ≈ 33 МБ). */
const MAX_EXTRA = 8;

/** Слой «Медиа», картинка которого нужна этой сцене: виден сам либо это маска или глубина, которую читает эффект другого слоя (второй вход). */
function pictures(sc: ShotFrame) {
  const read = dataSources(sc.layers, sc.post);
  return sc.layers.filter((l) => l.type === 'media' && (!isData(l) || read.has(l.id)));
}
/** Глубина EXR — числа, а не картинка: её читает только окклюзия (depthTexture), как карта или матте она не показывается. */
const isPicture = (m: MediaT) => m.seq?.format !== 'exr';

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

/** Ближайший по номеру готовый кадр файла: ключи — prefix + номер. null — ни одного нет. */
function nearest<T>(keys: Iterable<string>, prefix: string, index: number, get: (k: string) => T): T | null {
  let best: string | null = null, bd = Infinity;
  for (const k of keys) {
    if (!k.startsWith(prefix)) continue;
    const n = Number(k.slice(prefix.length));
    const d = Math.abs(n - index);
    if (Number.isFinite(n) && d < bd) { bd = d; best = k; }
  }
  return best === null ? null : get(best);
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
  /** Кадры последовательностей, нужные нынешнему кадру экспорта: кэш их не вытесняет, пока он рисуется. */
  #pins = new Set<string>();
  /**
   * Рисуется не текущий момент, а выборка другого:
   *  - 'echo' — копия эха: на паузе и в экспорте — точный кадр, при воспроизведении видео под неё не перематывается;
   *  - 'shutter' — выборка затвора (временной Motion Blur): превью видео под неё не перематывает (показывает кадр места), экспорт берёт
   *    ближайший из подготовленных кадров, если точного на этот момент нет (см. `prepareFrame(..., taps)`).
   */
  sampling: false | 'echo' | 'shutter' = false;
  /** Сколько точных кадров видео сейчас держит экспорт/замер (диагностика памяти затвора). */
  get exactCount(): number { return this.#exact.size; }

  constructor(readonly api: MediaApi, readonly dir: string, readonly exact = false) {
    this.videos.onFrame = () => this.onFrame();
    this.videos.onError = (k, error) => { this.#entries.set(k, { state: 'error', error }); this.onReady(); };
  }

  /** Начало прохода рисования. playing — превью играет (видео вперёд тогда идёт само, а не перематывается каждый кадр). */
  begin(playing: boolean) { this.#waiting = false; this.#pass++; this.videos.begin(playing); }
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
        if (m.kind === 'sequence') { this.#entries.set(k, { state: 'sequence', failed: new Map(), dFailed: new Map() }); return; }
        if (m.kind === 'camtrack') {
          const text = new TextDecoder().decode(await this.api.readMedia(this.dir, m.file));
          const cam = loadCamTrack(m, text);
          const err = cam.issues.find((i) => i.level === 'error');
          if (err || !camTrackOf(m)) throw new Error(err?.message ?? 'трек камеры не прочитан');
          this.#entries.set(k, { state: 'camtrack' });
          return;
        }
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
      this.#loaded++;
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
    else if (this.sampling === 'shutter') tex = this.videos.peek(key(m), i + 1);
    else {
      const e = this.#entries.get(key(m));
      if (e?.state !== 'video' || this.videos.playing) return null;
      if (!this.videos.ensure(this.#want(m, e.url, i + 1, t, `${slot}+`))) this.videos.stale = true;
      tex = this.videos.peek(key(m), i + 1);
    }
    return tex ? { tex, w: Math.min(1, w) } : null;
  }

  #want(m: MediaT, url: string, index: number, time: number, slot: string, clock?: number): VideoWant {
    return { slot, file: key(m), url, fps: m.fps ?? 30, index, time, clock, sampling: this.sampling !== false };
  }

  /**
   * Текстура файла на момент t файла (null — не загружен или нечего показывать). slot — место показа (путь экземпляра и слой):
   * у двух экземпляров одного файла время разное, и кадр одного никогда не достаётся другому. clock — время трека (скорость прокси).
   */
  texture(m: MediaT, t: number, slot: string, clock?: number): THREE.Texture | null {
    if (!isPicture(m)) return null;
    if (m.kind === 'video' && this.exact) {
      const i = videoFrameIndex(m, t), hit = this.#exact.get(`${m.id}|${i}`) ?? null;
      return hit || this.sampling !== 'shutter' ? hit : nearest(this.#exact.keys(), `${m.id}|`, i, (k) => this.#exact.get(k)!);
    }
    const e = this.#entries.get(key(m));
    if (!e || e.state === 'loading') { if (!e) void this.#load(m); this.#waiting = true; return null; }
    if (e.state === 'image') return e.tex;
    if (e.state === 'gif') return this.#gifFrame(e, t);
    if (e.state === 'sequence') return this.#seqTexture(m, e, t, slot);
    if (e.state === 'video') {
      const i = videoFrameIndex(m, t);
      if (this.sampling === 'shutter') return this.videos.near(this.#want(m, e.url, i, t, slot, clock));
      return this.videos.get(this.#want(m, e.url, i, t, this.sampling && !this.videos.playing ? `${slot}~${i}` : slot, clock));
    }
    return null;
  }

  /** Показанный на месте slot кадр последовательности: пока нужный читается, держим прежний (без мигания), кадр — не готов. */
  #seqShown = new Map<string, THREE.Texture>();
  /** Кадры последовательностей (картинки и глубина) всех потоков: предел в байтах. */
  #frames = new ByteCache<string, THREE.Texture>(SEQ_BYTES, SEQ_KEEP, (t) => t.dispose());
  /** Что нельзя вытеснять: показанные сейчас кадры и всё, что нужно нынешнему кадру экспорта. */
  #keep(): Set<THREE.Texture> {
    const keep = new Set(this.#seqShown.values());
    for (const k of this.#pins) { const t = this.#frames.get(k); if (t) keep.add(t); }
    return keep;
  }
  /** Сколько сейчас держит кэш кадров последовательностей (для замеров и тестов). */
  get seqCache() { return { bytes: this.#frames.bytes, size: this.#frames.size, budget: this.#frames.budget, maxItems: this.#frames.maxItems }; }
  /** Поменять предел (тест производительности, настройка под видеокарту). */
  setSeqBudget(bytes: number, items = SEQ_KEEP) { this.#frames.budget = bytes; this.#frames.maxItems = items; this.#queue.aheadBytes = bytes / 4; this.#frames.trim(this.#keep()); }
  /** Чтения кадров записи: не больше SEQ_READS сразу; заготовки читают не больше четверти предела кэша одновременно. */
  #queue = new ReadQueue(SEQ_READS, 2, SEQ_BYTES / 4);
  /** Номер прохода рисования (begin): старые заказы, не повторённые в новом проходе, отменяются. */
  #pass = 0;
  /** Кадры, которых ждёт само рисование (не заготовки): прочитался — перерисовать. */
  #awaited = new Set<string>();
  /** Экспорт: кадры, которых не оказалось при рисовании (settle дочитает их и кадр нарисуется заново). */
  #missed = new Map<string, SeqWant>();
  #disposed = false;
  /** Растёт с каждым загруженным файлом: от трека камеры зависит, какой кадр глубины нужен. */
  get loadedCount() { return this.#loaded; }
  #loaded = 0;
  /** Сколько чтений идёт и ждёт (для замеров и тестов). */
  get seqReads() { return { active: this.#queue.active, queued: this.#queue.queued }; }

  /**
   * Заготовить кадры ближайших показов (upcoming[0] — следующий показ, дальше по порядку) и отменить заказы прошлых проходов,
   * которые больше не нужны. Заготовок — не больше половины предела кэша: иначе они вытесняли бы друг друга.
   */
  prefetch(upcoming: SeqWant[][]) {
    const seen = new Set<string>();
    let bytes = 0;
    for (const [i, wants] of upcoming.entries()) {
      if (bytes > this.#frames.budget / 2) break;
      for (const w of wants) {
        const id = wantKey(w);
        if (seen.has(id)) continue;
        seen.add(id);
        bytes += wantBytes(w.m);
        if (bytes > this.#frames.budget / 2) break;
        const e = this.#entries.get(key(w.m));
        if (!e) void this.#load(w.m);
        else if (e.state === 'sequence') void this.#read(w.m, e, w.k, w.depth, i + 1);
      }
    }
    this.#queue.cancelBefore(this.#pass);
  }

  /** Кадры записи, нужные сценам (проходы в кадре и глубина окклюзии) — для prefetch. */
  sequenceWants(doc: ProjectDoc, top: ShotFrame[]): SeqWant[] {
    const out: SeqWant[] = [];
    for (const sc of top.flatMap((x) => [...scenesOf(x)])) {
      for (const l of pictures(sc)) {
        const m = mediaOf(doc, l);
        if (!m || m.kind !== 'sequence' || !isPicture(m)) continue;
        const t = mediaTime(m, l.params as never, l.time), f = t === null ? null : streamFrameAt(m, t);
        if (f) out.push({ m, k: f.index, depth: false });
      }
      for (const { m, k } of this.#depthWants(doc, sc)) out.push({ m, k, depth: true });
    }
    return out;
  }

  /** Заказать кадр k (картинку или глубину); уже в кэше, нет на диске или не читается — нечего делать. */
  #read(m: MediaT, e: Extract<Entry, { state: 'sequence' }>, k: number, depth: boolean, rank: number): Promise<void> {
    const seq = m.seq, id = wantKey({ m, k, depth });
    const failed = depth ? e.dFailed : e.failed;
    if (!seq || (depth && !m.depth) || k < 0 || k >= seq.count || seq.missing.includes(k) || this.#frames.has(id) || failed.has(k)) return Promise.resolve();
    if (depth ? !this.api.hlaeDepthFrame : !this.api.mediaSeqFrame) { failed.set(k, `${depth ? 'глубина записи' : 'кадры последовательности'} здесь не ${depth ? 'читается' : 'читаются'}`); return Promise.resolve(); }
    if (!rank) this.#awaited.add(id);
    return this.#queue.request({ key: id, bytes: wantBytes(m), rank, pass: this.#pass, run: async () => {
      try {
        const name = sequenceFileName(seq.pattern, seq.first + k);
        const tex = depth ? await this.#depthTex(m, name) : await this.#pictureTex(m, name);
        if (this.#disposed) { tex.tex.dispose(); return; }
        this.#frames.reserved = Math.max(0, this.#queue.activeBytes - wantBytes(m));
        // старые кадры — вон по пределу байт (кроме показанных сейчас)
        this.#frames.set(id, tex.tex, tex.bytes, this.#keep());
      } catch (err) {
        failed.set(k, (err as Error).message);
      }
      // нужный кадр пришёл — перерисовать, но готовый пререндер не сбрасывать (как кадр видео после перемотки)
      if (this.#awaited.delete(id)) this.onFrame();
    } });
  }

  async #pictureTex(m: MediaT, name: string): Promise<{ tex: THREE.Texture; bytes: number }> {
    const fr = await this.api.mediaSeqFrame!(this.dir, m.file, name);
    let tex: THREE.Texture, w: number, h: number;
    if (fr.kind === 'tga') {
      // разбор и переворот под WebGL — в отдельном потоке
      const d = await decodeTgaOffThread(fr.bytes);
      tex = new THREE.DataTexture(d.data, (w = d.w), (h = d.h), THREE.RGBAFormat);
    } else {
      const bmp = await createImageBitmap(new Blob([fr.bytes.slice().buffer]), { imageOrientation: 'flipY', premultiplyAlpha: 'none' });
      tex = new THREE.Texture(bmp);
      tex.flipY = false;
      w = bmp.width; h = bmp.height;
    }
    videoTexture(tex).needsUpdate = true;
    return { tex, bytes: w * h * 4 };
  }

  #seqTexture(m: MediaT, e: Extract<Entry, { state: 'sequence' }>, t: number, slot: string): THREE.Texture | null {
    const f = streamFrameAt(m, t);
    if (!f) return null;
    const tex = this.#frames.get(`${key(m)}#${f.index}`);
    // выборка затвора: лишних чтений не заводим — ближайший из готовых кадров
    if (this.sampling === 'shutter') return tex ?? nearest(this.#frames.keys(), `${key(m)}#`, f.index, (k) => this.#frames.get(k)!) ?? this.#seqShown.get(slot) ?? null;
    if (tex) { this.#seqShown.set(slot, tex); return tex; }
    if (e.failed.has(f.index)) { this.#entries.set(key(m), { state: 'error', error: e.failed.get(f.index)! }); return null; }
    if (this.exact) this.#missed.set(wantKey({ m, k: f.index, depth: false }), { m, k: f.index, depth: false });
    void this.#read(m, e, f.index, false, 0);
    this.#waiting = true;
    return this.#seqShown.get(slot) ?? null;
  }

  /**
   * Кадр k глубины записи (EXR) — float R как есть, строки снизу вверх (WebGL). null — ещё читается (кадр не готов)
   * или не прочитался (тогда окклюзии нет: ошибка в depthError).
   */
  depthTexture(m: MediaT, k: number): THREE.Texture | null {
    const e = this.#entries.get(key(m));
    if (!e) { void this.#load(m); this.#waiting = true; return null; }
    if (e.state !== 'sequence') return null;
    const tex = this.#frames.get(`${key(m)}#d${k}`);
    if (tex) return tex;
    if (e.dFailed.has(k)) return null;
    if (this.sampling === 'shutter') return nearest(this.#frames.keys(), `${key(m)}#d`, k, (x) => this.#frames.get(x)!);
    if (this.exact) this.#missed.set(wantKey({ m, k, depth: true }), { m, k, depth: true });
    void this.#read(m, e, k, true, 0);
    this.#waiting = true;
    return null;
  }
  depthError(m: MediaT, k: number): string | null {
    const e = this.#entries.get(key(m));
    return e?.state === 'sequence' ? e.dFailed.get(k) ?? null : null;
  }
  async #depthTex(m: MediaT, name: string): Promise<{ tex: THREE.Texture; bytes: number }> {
    const fr = await this.api.hlaeDepthFrame!(this.dir, m.file, name, m.depth!.channel);
    // строки сверху вниз → снизу вверх; float как есть (без нормализации и тонмаппинга)
    const data = new Float32Array(fr.width * fr.height);
    for (let y = 0; y < fr.height; y++) data.set(fr.data.subarray(y * fr.width, (y + 1) * fr.width), (fr.height - 1 - y) * fr.width);
    const tex = new THREE.DataTexture(data, fr.width, fr.height, THREE.RedFormat, THREE.FloatType);
    tex.minFilter = tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return { tex, bytes: fr.width * fr.height * 4 };
  }
  /** Кадры глубины, нужные окклюзии слоёв сцены в этот момент (медиа и номер кадра). */
  #depthWants(doc: ProjectDoc, sc: ShotFrame): { m: MediaT; k: number }[] {
    const out: { m: MediaT; k: number }[] = [];
    for (const l of sc.layers) {
      if (!occlusionOf(l)) continue;
      const pl = takePlacement(doc, sc);
      if (!pl || typeof pl === 'string') continue;
      const o = occlusionFrameStatus(doc, sc.layers, l, pl.take);
      if (o.status === 'ok' && o.depth) out.push({ m: o.depth.media, k: o.depth.index });
    }
    return out;
  }

  /** Камера с треком записи, который ещё не прочитан: начать чтение. true — все треки кадра готовы. */
  #camReady(doc: ProjectDoc, layers: { type: string; source: string | null; pending?: boolean }[]): boolean {
    let ok = true;
    for (const l of layers) {
      if (l.type !== 'camera' || !l.pending || !l.source?.startsWith('media:')) continue;
      const m = doc.media.find((x) => x.id === l.source!.slice(6));
      if (m) void this.#load(m);
      ok = false;
    }
    return ok;
  }
  /** Рисование кадра: камера с непрочитанным треком — кадр не тот (в пререндер не класть). */
  checkCameras(doc: ProjectDoc, top: ShotFrame[]) {
    for (const sc of top.flatMap((x) => [...scenesOf(x)])) if (!this.#camReady(doc, sc.layers)) this.#waiting = true;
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
    for (const sc of top.flatMap((x) => [...scenesOf(x)])) if (!this.#camReady(doc, sc.layers)) ok = false;
    for (const sc of top.flatMap((x) => [...scenesOf(x)])) for (const { m, k } of this.#depthWants(doc, sc)) {
      const e = this.#entries.get(key(m));
      if (!e) { void this.#load(m); ok = false; continue; }
      if (e.state === 'sequence' && !this.#frames.has(`${key(m)}#d${k}`) && !e.dFailed.has(k)) { void this.#read(m, e, k, true, 0); ok = false; }
    }
    for (const sc of top.flatMap((x) => [...scenesOf(x)])) for (const l of pictures(sc)) {
      const m = mediaOf(doc, l), e = m && this.#entries.get(key(m));
      if (m && !isPicture(m)) continue;
      if (m && e?.state === 'sequence') {
        const t = mediaTime(m, l.params as never, l.time), f = t === null ? null : streamFrameAt(m, t);
        if (f && !this.#frames.has(`${key(m)}#${f.index}`) && !e.failed.has(f.index)) { void this.#read(m, e, f.index, false, 0); ok = false; }
        continue;
      }
      if (m && !e) { void this.#load(m); ok = false; continue; }
      if (!m || e?.state !== 'video') continue;
      const [i, next] = frameIndices(m, l.params, l.time), slot = `${sc.id}/${l.id}`;
      if (i !== undefined && !this.videos.ensure(this.#want(m, e.url, i, l.time ?? 0, slot))) ok = false;
      if (next !== undefined && !this.videos.ensure(this.#want(m, e.url, next, l.time ?? 0, `${slot}+`))) ok = false;
    }
    return ok;
  }

  /**
   * Экспорт: загрузить точные кадры видео для всех медиа-слоёв, видимых в кадре (лишние из прошлых кадров — выбросить).
   * extra — сцены других моментов, которые кадр тоже рисует точно (копии эха, см. echoSamples).
   * taps — сцены выборок затвора (FrameRenderer.temporalTimes): не больше MAX_EXTRA новых кадров на файл, остальные возьмут ближайший.
   */
  async prepareFrame(doc: ProjectDoc, current: ShotFrame[], extra: ShotFrame[] = [], taps: ShotFrame[] = []) {
    if (!this.exact || !this.api.mediaFrame) return;
    // вместе со всем, что лежит во вложенных композициях
    const flat = (list: ShotFrame[]) => list.flatMap((s) => [...scenesOf(s)]);
    const exactShots = flat([...current, ...extra]);
    const shots = [...exactShots, ...this.#limitTaps(doc, flat(taps), exactShots)];
    this.#pins = new Set(shots.flatMap((sc) => this.#frameKeys(doc, sc).filter((x) => x.key).map((x) => x.key!)));
    const want = new Set<string>();
    for (const shot of shots) for (const l of pictures(shot)) {
      const m = mediaOf(doc, l);
      if (!m || m.kind !== 'video' || !m.fps) continue;
      for (const index of frameIndices(m, l.params, l.time)) want.add(`${m.id}|${index}`);
    }
    for (const [k, tex] of this.#exact) if (!want.has(k)) { tex.dispose(); this.#exact.delete(k); }
    // кадры последовательностей — дождаться все нужные (экспорт берёт ровно их)
    const wants = new Map<string, SeqWant>();
    for (const shot of shots) for (const l of pictures(shot)) {
      const m = mediaOf(doc, l);
      if (!m || m.kind !== 'sequence' || !isPicture(m)) continue;
      await this.#load(m);
      const t = mediaTime(m, l.params as never, l.time), f = t === null ? null : streamFrameAt(m, t);
      if (f) wants.set(wantKey({ m, k: f.index, depth: false }), { m, k: f.index, depth: false });
    }
    for (const shot of shots) for (const { m, k } of this.#depthWants(doc, shot)) {
      await this.#load(m);
      wants.set(wantKey({ m, k, depth: true }), { m, k, depth: true });
    }
    await this.#readAll([...wants.values()]);
    for (const shot of shots) for (const l of pictures(shot)) {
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

  /** Прочитать все кадры (без отмен и заготовок). Не прочитался хоть один — SequenceFrameError. */
  async #readAll(wants: SeqWant[]) {
    await Promise.all(wants.map((w) => {
      const e = this.#entries.get(key(w.m));
      return e?.state === 'sequence' ? this.#read(w.m, e, w.k, w.depth, 0) : Promise.resolve();
    }));
    for (const w of wants) {
      const e = this.#entries.get(key(w.m)), why = e?.state === 'sequence' ? (w.depth ? e.dFailed : e.failed).get(w.k) : e?.state === 'error' ? e.error : undefined;
      if (why !== undefined) throw new SequenceFrameError(`не прочитан кадр записи ${w.m.seq ? sequenceFileName(w.m.seq.pattern, w.m.seq.first + w.k) : w.k} (${w.m.file}): ${why}`);
    }
  }

  /**
   * Экспорт: дочитать кадры записи, которых не оказалось при рисовании. true — кадр надо нарисовать заново.
   */
  async settle(): Promise<boolean> {
    if (!this.#missed.size) return false;
    const wants = [...this.#missed.values()];
    this.#missed.clear();
    for (const w of wants) this.#pins.add(wantKey(w));
    await this.#readAll(wants);
    return true;
  }

  /** Какие кадры файлов нужны сцене: видео и последовательности — картинкой, глубина — окклюзии. key — ключ в кэше последовательностей. */
  #frameKeys(doc: ProjectDoc, sc: ShotFrame): { file: string; index: number; key?: string }[] {
    const out: { file: string; index: number; key?: string }[] = [];
    for (const l of pictures(sc)) {
      const m = mediaOf(doc, l);
      if (!m || !isPicture(m)) continue;
      if (m.kind === 'video' && m.fps) for (const index of frameIndices(m, l.params, l.time)) out.push({ file: m.id, index });
      if (m.kind === 'sequence') {
        const t = mediaTime(m, l.params as never, l.time), f = t === null ? null : streamFrameAt(m, t);
        if (f) out.push({ file: m.id, index: f.index, key: `${key(m)}#${f.index}` });
      }
    }
    for (const { m, k } of this.#depthWants(doc, sc)) out.push({ file: `${m.id}#d`, index: k, key: `${key(m)}#d${k}` });
    return out;
  }
  /** Выборки затвора: оставить сцены, дающие не больше MAX_EXTRA новых кадров на файл (остальные возьмут ближайший подготовленный). */
  #limitTaps(doc: ProjectDoc, taps: ShotFrame[], current: ShotFrame[]): ShotFrame[] {
    const seen = new Map<string, Set<number>>(), extra = new Map<string, number>();
    const fresh = (sc: ShotFrame) => this.#frameKeys(doc, sc).filter((x) => !seen.get(x.file)?.has(x.index));
    const note = (list: { file: string; index: number }[]) => { for (const x of list) { const set = seen.get(x.file) ?? new Set<number>(); set.add(x.index); seen.set(x.file, set); } };
    for (const sc of current) note(fresh(sc));
    return taps.filter((sc) => {
      const add = fresh(sc), per = new Map<string, Set<number>>();
      for (const x of add) per.set(x.file, (per.get(x.file) ?? new Set<number>()).add(x.index));
      if ([...per].some(([file, set]) => (extra.get(file) ?? 0) + set.size > MAX_EXTRA)) return false;
      for (const [file, set] of per) extra.set(file, (extra.get(file) ?? 0) + set.size);
      note(add);
      return true;
    });
  }

  dispose() {
    this.#disposed = true;
    this.#queue.clear();
    this.#awaited.clear();
    this.#missed.clear();
    for (const e of this.#entries.values()) {
      if (e.state === 'image') e.tex.dispose();
      if (e.state === 'gif') { for (const x of e.texs) x?.dispose(); for (const f of e.frames) f.close(); }
    }
    for (const x of this.#exact.values()) x.dispose();
    this.#frames.clear();
    this.videos.dispose();
    this.#entries.clear();
    this.#exact.clear();
    this.#loading.clear();
    this.#seqShown.clear();
  }
}
