/**
 * Текстуры медиа для рендера. Превью: фото и GIF — из файла (HEIC — PNG из cache/), видео — прокси <video> из cache/.
 * Экспорт: видео — точный кадр оригинала через FFmpeg (prepareFrame перед кадром), остальное — как в превью.
 */
import * as THREE from 'three';
import { frameCountOf, mediaOf, mediaTime, videoFrameIndex } from '../../../core/media.js';
import type { MediaT, ProjectDoc } from '../../../core/schema.js';
import type { ShotFrame } from '../../../core/evaluate.js';

export interface MediaApi {
  readMedia(dir: string, file: string): Promise<Uint8Array>;
  mediaPreview(dir: string, file: string, kind: MediaT['kind'], alpha: boolean): Promise<{ read?: string; url?: string }>;
  mediaFrame?(dir: string, file: string, w: number, h: number, fps: number, index: number): Promise<Uint8Array>;
}

type Entry =
  | { state: 'loading' }
  | { state: 'error'; error: string }
  | { state: 'image'; tex: THREE.Texture }
  | { state: 'gif'; tex: THREE.Texture; frames: ImageBitmap[]; ends: number[]; shown: number }
  | { state: 'video'; tex: THREE.VideoTexture; el: HTMLVideoElement };

/** Сколько разных кадров видео на файл готовим сверх текущего под выборки затвора (память: кадр до 4K ≈ 33 МБ). */
const MAX_EXTRA = 8;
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

export class MediaTextures {
  #entries = new Map<string, Entry>();
  /** Играет ли превью (видео тогда идёт само, а не перематывается каждый кадр). */
  playing = false;
  /** Новая текстура готова — перерисовать. */
  onReady: () => void = () => {};
  /** Видео встало на кадр после перемотки — перерисовать (пререндер не сбрасывать). */
  onFrame: () => void = () => {};
  /** Точные кадры видео для экспорта: «id|кадр» → текстура кадра. */
  #exact = new Map<string, THREE.DataTexture>();
  /**
   * Идёт сборка выборок затвора (временной Motion Blur): превью не перематывает <video> (оно показывает один кадр), экспорт берёт ближайший
   * из подготовленных кадров, если точного на этот момент нет (см. `prepareFrame(..., extra)`).
   */
  sampling = false;
  /** Сколько точных кадров видео сейчас держит экспорт/замер (диагностика памяти затвора). */
  get exactCount(): number { return this.#exact.size; }
  /** Видео в превью ещё не встало на нужный кадр (такой кадр нельзя класть в пререндер). */
  stale = false;

  constructor(readonly api: MediaApi, readonly dir: string, readonly exact = false) {}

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
          const el = document.createElement('video');
          el.crossOrigin = 'anonymous';
          el.muted = true;
          el.playsInline = true;
          el.preload = 'auto';
          el.src = pv.url!;
          await new Promise<void>((res, rej) => { el.onloadeddata = () => res(); el.onerror = () => rej(new Error('видео не открылось')); });
          el.addEventListener('seeked', () => this.onFrame());
          const tex = new THREE.VideoTexture(el);
          tex.colorSpace = THREE.SRGBColorSpace;
          this.#entries.set(k, { state: 'video', tex, el });
        } else if (m.kind === 'gif') {
          const g = await decodeGif(await this.api.readMedia(this.dir, pv.read!));
          const tex = new THREE.Texture(g.frames[0]);
          tex.flipY = false;
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.needsUpdate = true;
          this.#entries.set(k, { state: 'gif', tex, frames: g.frames, ends: g.ends, shown: 0 });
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

  /** Последний запрошенный момент файла и время трека — по ним скорость проигрывания прокси (слоумо, ускорение). */
  #last = new Map<string, { clock: number; t: number; rate: number }>();

  /**
   * Смешивание соседних кадров при слоумо (только точные кадры — экспорт и замеры; в превью — ближайший кадр):
   * следующий кадр и его доля. null — смешивать нечего.
   */
  nextFrame(m: MediaT, t: number): { tex: THREE.Texture; w: number } | null {
    if (m.kind !== 'video' || !this.exact || !m.fps) return null;
    const i = videoFrameIndex(m, t), w = t * m.fps - i;
    const tex = this.#exact.get(`${m.id}|${i + 1}`);
    return tex && w > 1e-4 ? { tex, w: Math.min(1, w) } : null;
  }

  /** Текстура файла на момент t файла (null — не загружен или нечего показывать). clock — время трека (для скорости прокси). */
  texture(m: MediaT, t: number, clock?: number): THREE.Texture | null {
    if (m.kind === 'video' && this.exact) {
      const i = videoFrameIndex(m, t);
      const hit = this.#exact.get(`${m.id}|${i}`);
      if (hit || !this.sampling) return hit ?? null;
      let best: THREE.DataTexture | null = null, bd = Infinity;
      for (const [k, tex] of this.#exact) { const [id, idx] = k.split('|'); if (id !== m.id) continue; const d = Math.abs(Number(idx) - i); if (d < bd) { bd = d; best = tex; } }
      return best;
    }
    const e = this.#entries.get(key(m));
    if (this.sampling && e?.state === 'video') return e.tex;
    if (!e || e.state === 'loading') { if (!e) void this.#load(m); this.stale = true; return null; }
    if (e.state === 'image') return e.tex;
    if (e.state === 'gif') {
      const total = e.ends[e.ends.length - 1]!;
      const tt = Math.min(t, total - 1e-6);
      let i = e.ends.findIndex((x) => tt < x);
      if (i < 0) i = e.ends.length - 1;
      if (i !== e.shown) { e.tex.image = e.frames[i]!; e.tex.needsUpdate = true; e.shown = i; }
      return e.tex;
    }
    if (e.state === 'video') {
      const el = e.el;
      // скорость картинки: сколько секунд файла за секунду трека (слоумо, ускорение; реверс и стоп — подмоткой)
      const prev = this.#last.get(m.id);
      let rate = prev?.rate ?? 1;
      if (clock !== undefined) {
        if (prev && clock > prev.clock && clock - prev.clock < 0.25) rate = (t - prev.t) / (clock - prev.clock);
        this.#last.set(m.id, { clock, t, rate });
      }
      const forward = rate >= 1 / 16 && rate <= 16;
      if (this.playing && forward) {
        if (Math.abs(el.playbackRate - rate) > 0.01) el.playbackRate = rate;
        if (el.paused) { el.currentTime = t; void el.play().catch(() => {}); }
        else if (Math.abs(el.currentTime - t) > 0.25 * Math.max(1, rate)) el.currentTime = t;
      } else if (this.playing) {
        // назад или стоп-кадр: браузер не играет видео задом — ставим кадр подмоткой
        if (!el.paused) el.pause();
        if (!el.seeking && Math.abs(el.currentTime - t) > 0.5 / (m.fps ?? 30)) el.currentTime = t;
      } else {
        if (!el.paused) el.pause();
        if (!el.seeking && Math.abs(el.currentTime - t) > 0.5 / (m.fps ?? 30)) el.currentTime = t;
        if (el.seeking || Math.abs(el.currentTime - t) > 0.5 / (m.fps ?? 30)) this.stale = true;
      }
      return e.tex;
    }
    return null;
  }

  /** Экспорт: загрузить точные кадры видео для всех медиа-слоёв, видимых в кадре (лишние из прошлых кадров — выбросить). */
  async prepareFrame(doc: ProjectDoc, current: ShotFrame[], extra: ShotFrame[] = []) {
    if (!this.exact || !this.api.mediaFrame) return;
    // extra — шоты на моменты выборок затвора: их кадры нужны только как «ближайшие», берём не больше MAX_EXTRA различных на файл (память)
    const shots = [...current, ...this.#limitExtra(doc, extra, current)];
    const want = new Set<string>();
    for (const shot of shots) for (const l of shot.layers) {
      if (l.type !== 'media') continue;
      const m = mediaOf(doc, l);
      if (!m || m.kind !== 'video' || !m.fps) continue;
      for (const index of frameIndices(m, l.params, l.time)) want.add(`${m.id}|${index}`);
    }
    for (const [k, tex] of this.#exact) if (!want.has(k)) { tex.dispose(); this.#exact.delete(k); }
    for (const shot of shots) for (const l of shot.layers) {
      if (l.type !== 'media') continue;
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

  /** Выборки затвора: оставить шоты, дающие не больше MAX_EXTRA новых кадров на файл (остальные возьмут ближайший подготовленный). */
  #limitExtra(doc: ProjectDoc, extra: ShotFrame[], current: ShotFrame[]): ShotFrame[] {
    const seen = new Map<string, Set<number>>();
    const note = (shot: ShotFrame, commit: boolean): boolean => {
      const add: [string, number][] = [];
      for (const l of shot.layers) {
        if (l.type !== 'media') continue;
        const m = mediaOf(doc, l);
        if (!m || m.kind !== 'video' || !m.fps) continue;
        for (const index of frameIndices(m, l.params, l.time)) if (!seen.get(m.id)?.has(index)) add.push([m.id, index]);
      }
      const per = new Map<string, number>();
      for (const [id] of add) per.set(id, (per.get(id) ?? 0) + 1);
      if (!commit && [...per].some(([id, n]) => (seen.get(id)?.size ?? 0) + n > MAX_EXTRA + 2)) return false;
      for (const [id, index] of add) { const set = seen.get(id) ?? new Set<number>(); set.add(index); seen.set(id, set); }
      return true;
    };
    for (const shot of current) note(shot, true);
    return extra.filter((shot) => note(shot, false));
  }

  dispose() {
    for (const e of this.#entries.values()) {
      if (e.state === 'image') e.tex.dispose();
      if (e.state === 'gif') { e.tex.dispose(); for (const f of e.frames) f.close(); }
      if (e.state === 'video') { e.el.pause(); e.el.removeAttribute('src'); e.el.load(); e.tex.dispose(); }
    }
    for (const x of this.#exact.values()) x.dispose();
    this.#entries.clear();
    this.#exact.clear();
    this.#loading.clear();
  }
}
