/**
 * Запись (take) внутри композиции: у каждого потока — видео, последовательности кадров, трека камеры — своя шкала
 * (FPS, сдвиг, число кадров, пропуски), и кадр каждого выбирается без интерполяции.
 *
 * Если у композиции есть `sync`, кадр всех потоков берётся по интервалу ПОКАЗАННОГО кадра ведущего слоя (обычно видео 60 fps),
 * а не по времени композиции: на весь кадр видео приходится одна поза камеры и один кадр глубины — по фазе (начало, середина,
 * конец выдержки). Иначе закреплённый 3D-объект «плыл» бы по неподвижной картинке. Без `sync` поток берёт кадр, идущий в момент τ.
 *
 * Время композиции τ — то же, что у всех её слоёв: скорость, ремап, реверс и стоп-кадр экземпляра меняют только τ.
 * Сдвиг потока — `localOrigin` слоя: момент композиции, в который идёт кадр 0 потока (секунды исходного времени, не доли и не метки).
 *
 * Позы трека камеры читаются из файла `.cam` (как кадры видео — из видеофайла): в документе — только ссылка и как понимать файл.
 * Файл разбирается один раз и лежит в кэше по id и пути медиа (`loadCamTrack`). Пока он не загружен, камера стоит на своих
 * параметрах и кадр помечен `pending` — превью дорисует, пререндер и экспорт такой кадр не берут.
 */
import { CamTrack, parseCam, type CamFile } from './hlae/cam.js';
import { frameAt, frameForInterval, frameTime, type FrameRef, type SamplePhase, type StreamClock } from './hlae/clock.js';
import { toSceneCamera } from './hlae/coords.js';
import type { CompSyncT, LayerT, MediaT, ParamT, ValueT } from './schema.js';

export type { FrameRef, SamplePhase, StreamClock };

/** Поток записи: у него кадры со своей частотой. */
export const isStream = (m: Pick<MediaT, 'kind' | 'fps'>) => (m.kind === 'video' || m.kind === 'sequence' || m.kind === 'camtrack') && !!m.fps;

/** Кадров в потоке (у последовательности и трека — точно из файла, у видео — по длительности и частоте). */
export function streamFrames(m: Pick<MediaT, 'kind' | 'dur' | 'fps' | 'seq' | 'cam'>): number {
  if (m.kind === 'sequence' && m.seq) return m.seq.count;
  if (m.kind === 'camtrack' && m.cam) return m.cam.frames;
  return Math.max(1, Math.round((m.dur ?? 0) * (m.fps ?? 0)));
}

/** Шкала потока: кадр 0 — в момент origin композиции. */
export function streamClock(m: MediaT, origin: number): StreamClock | null {
  if (!isStream(m)) return null;
  return { fps: m.fps!, frameCount: streamFrames(m), start: origin, missing: m.kind === 'sequence' ? m.seq?.missing ?? [] : [], firstNumber: m.seq?.first ?? null };
}

/** Номер файла кадра последовательности → имя файла по шаблону (`%05d.tga`). */
export function sequenceFileName(pattern: string, n: number): string {
  return pattern.replace(/%(0?)(\d*)d/, (_all, zero: string, width: string) => (zero && width ? String(n).padStart(Number(width), '0') : String(n)));
}

/* ───────────── Трек камеры: файл → позы ───────────── */

const tracks = new Map<string, CamTrack>();
const trackKey = (m: MediaT) => `${m.id}|${m.file}|${m.cam?.fovMode}|${m.cam?.aspect}`;

/** Разобрать файл трека и положить в кэш. Возвращает разбор (с замечаниями) — показать человеку, если в файле что-то не так. */
export function loadCamTrack(m: MediaT, text: string): CamFile {
  const cam = parseCam(text, m.name, m.cam ? { fovMode: m.cam.fovMode } : {});
  if (cam.timing && m.cam) tracks.set(trackKey(m), new CamTrack(cam, m.cam.aspect));
  return cam;
}
export const camTrackOf = (m: MediaT): CamTrack | null => tracks.get(trackKey(m)) ?? null;
/** Забыть разобранные треки (файл заменили на диске или тест начинает с чистого листа). */
export function forgetCamTracks(m?: MediaT) { if (m) tracks.delete(trackKey(m)); else tracks.clear(); }

/* ───────────── Выбор кадров в момент τ ───────────── */

export interface StreamFrame {
  /** Кадр потока, который показан (с учётом удержания пропуска). */
  index: number;
  /** Вместо пропущенного кадра показан предыдущий: какой кадр хотели. */
  heldFrom: number | null;
  /** За краем потока показан крайний кадр. */
  edge: 'before' | 'after' | null;
  /** Номер файла (последовательность). */
  fileNumber: number | null;
}
const toFrame = (r: FrameRef): StreamFrame => ({ index: r.index, heldFrom: r.heldFrom, edge: r.edge, fileNumber: r.fileNumber });

const plain = (p: ParamT | undefined, v: number) => !p || (p.value === v && !p.keys.length && !p.behaviors.length && !p.expr);
/** Слой идёт по времени композиции без своего «Времени» (скорость 100 %, без ремапа) — его поток можно синхронизировать. */
export const followsComp = (l: Pick<LayerT, 'params'>) => l.params.timeMode?.value !== 'remap' && plain(l.params.speed, 100) && plain(l.params.start, 0);

/** Поток слоя: медиа слоя «Медиа» или трек камеры (source 'media:<id>'). */
export function layerStream(media: ReadonlyMap<string, MediaT>, l: Pick<LayerT, 'type' | 'source'>): MediaT | null {
  if ((l.type !== 'media' && l.type !== 'camera') || !l.source?.startsWith('media:')) return null;
  const m = media.get(l.source.slice(6));
  if (!m || !isStream(m)) return null;
  return l.type === 'camera' ? (m.kind === 'camtrack' ? m : null) : m.kind === 'camtrack' ? null : m;
}

/**
 * Кадры потоков сцены в момент τ. zero — начало слоёв во времени сцены (у композиции 0).
 * С sync — по интервалу показанного кадра ведущего слоя и фазе; без — кадр, идущий в τ. Слои со своим «Временем» не входят.
 */
export function takeFrames(layers: readonly LayerT[], media: ReadonlyMap<string, MediaT>, sync: CompSyncT | undefined, tau: number, zero = 0): Map<string, StreamFrame> {
  const out = new Map<string, StreamFrame>();
  // без синхронизации обычное видео идёт по своему непрерывному времени (как всегда); кадрами — только последовательности и треки
  const clockOf = (l: LayerT) => {
    const m = layerStream(media, l);
    if (!m || !followsComp(l) || (!sync && m.kind === 'video')) return null;
    return streamClock(m, zero + (l.localOrigin ?? 0));
  };
  let interval: [number, number] | null = null;
  const lead = sync?.display ? layers.find((l) => l.id === sync.display && l.enabled) : undefined;
  const leadClock = lead ? clockOf(lead) : null;
  if (lead && leadClock) {
    const r = frameAt(leadClock, tau);
    if (r) {
      out.set(lead.id, toFrame(r));
      // интервал ПОКАЗАННОГО кадра (при удержании пропуска — того, что на экране)
      interval = [frameTime(leadClock, r.index), frameTime(leadClock, r.index + 1)];
    }
  }
  for (const l of layers) {
    if (out.has(l.id) || !l.enabled) continue;
    const c = clockOf(l);
    if (!c) continue;
    const r = interval ? frameForInterval(c, interval[0], interval[1], sync!.phase) : frameAt(c, tau);
    if (r) out.set(l.id, toFrame(r));
  }
  return out;
}

/** Момент файла для кадра k (середина кадра): по нему существующий выбор кадра видео (videoFrameIndex) даёт ровно k. */
export const frameMidTime = (m: Pick<MediaT, 'fps'>, k: number) => (k + 0.5) / (m.fps ?? 1);

/** Поза камеры из трека для кадра k → параметры слоя «Камера» (позиция, цель, крен, вертикальный FOV). null — трек не загружен. */
export function camTrackParams(m: MediaT, k: number): { params: Record<string, ValueT>; held: boolean } | null {
  const tr = camTrackOf(m);
  const s = tr?.at(k);
  if (!tr || !s || !m.cam) return null;
  const sc = toSceneCamera(s.camera, m.cam.aspect, { metersPerUnit: m.cam.metersPerUnit, origin: m.cam.origin });
  return { params: { position: sc.layer.position, target: sc.layer.target, roll: sc.layer.roll, fov: sc.layer.fov, useTarget: true }, held: s.held };
}

/**
 * Кадр последовательности или трека в момент t ФАЙЛА (у слоя со своим «Временем» или в превью по времени файла):
 * за краями — крайний, пропуск — предыдущий снятый. С синхронизацией evaluate уже дал середину нужного кадра — результат тот же.
 */
export function streamFrameAt(m: MediaT, t: number): StreamFrame | null {
  const c = streamClock(m, 0);
  const r = c && frameAt(c, t);
  return r ? toFrame(r) : null;
}
