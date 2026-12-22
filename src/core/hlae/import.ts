/**
 * «Импорт → HLAE Take»: план take (scan → buildTakePlan) → команды Store для ОДНОЙ транзакции (один Undo).
 *
 * Создаётся настоящая 3D-композиция и её экземпляр на монтаже:
 * - файлы записи — медиа-ресурсы со своими FPS (300/500 не подменяются FPS композиции), последовательности — папкой с шаблоном,
 *   глубина — данными (float EXR как есть, с описанием кодировки), камера — трек `.cam` (позы читаются из файла, не ключами);
 * - слои — снизу вверх: чёрный фон, мир/кадр, игроки, оружие, руки — плоскости в кадре (фон для 3D-объектов);
 *   глубина и маски — данные (не рисуются); пары чёрный/белый (частицы, HUD) — слой «на чёрном» с эффектом hlaePair,
 *   который читает слой «на белом» («Только как источник»): поверх кадра кладётся ниже · (белый − чёрный) + чёрный;
 *   проходы без пары и неизвестные — «Только как источник» (доступны как второй вход, в кадр не идут, ничего не подменяют);
 * - сдвиг потока — localOrigin слоя (секунды времени take); синхронизация — `sync` композиции (ведущий проход и фаза);
 * - звук записи — звук композиции от начала take.
 *
 * Чистая функция: тот же план и документ → те же команды и id. Исходные файлы не трогаются (ссылки на месте).
 */
import type { ProjectDoc } from '../schema.js';
import { collectIds } from '../store.js';
import { resolveTime, timeContext } from '../time.js';
import type { LayerPlan, PassPlan, SourceInfo, TakePlan } from './types.js';

export interface TakeImportOptions {
  /** Где на монтаже начинается экземпляр, с. */
  at: number;
  /** Видеодорожка; без неё — первая, на которой место свободно, иначе новая. */
  track?: string;
}

export interface TakeImport {
  commands: unknown[];
  comp: string;
  shot: string;
  /** Что сделано не так, как в плане, — показать человеку. */
  notes: string[];
}

export class TakeImportError extends Error {}

const ID_MAX = 64;
/** Кусок id из любого имени (кириллица, пробелы): латиница, цифры, «-». */
function slug(s: string): string {
  const map: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ы: 'y', э: 'e', ю: 'yu', я: 'ya' };
  return [...s.toLowerCase()].map((c) => map[c] ?? c).join('').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
}

/** Свободные id: один раз на документ, без повторов внутри импорта. */
function idMaker(doc: ProjectDoc) {
  const taken = collectIds(doc);
  return (...parts: string[]) => {
    const base = parts.map(slug).filter(Boolean).join('-').slice(0, ID_MAX - 4) || 'x';
    let id = /^[a-z]/.test(base) ? base : `h${base}`.slice(0, ID_MAX - 4), n = 1;
    while (taken.has(id)) id = `${base.slice(0, ID_MAX - 4)}-${++n}`;
    taken.add(id);
    return id;
  };
}

const ROLE_DATA: Record<string, 'depth' | 'matte'> = { depth: 'depth', matte: 'matte' };

function timing(s: SourceInfo): Record<string, unknown> {
  const fps = s.fps ?? 1;
  const exact = Math.abs(fps - Math.round(fps)) < 1e-9;
  const fpsSource = s.fpsSource === 'assumed' || s.fpsSource === null ? 'guess' : s.fpsSource;
  if (s.kind === 'video') {
    return {
      origin: 'container-pts', rate: s.fpsSource === 'container' && exact ? { num: Math.round(fps), den: 1 } : null, fpsSource,
      firstStamp: s.startTime, precision: s.timeBase ? s.timeBase[0] / s.timeBase[1] : 1 / fps,
    };
  }
  return { origin: 'file-number', rate: null, fpsSource, firstStamp: null, precision: 1 / fps };
}

/** Команды импорта одного take в документ doc. */
export function takeImportCommands(doc: ProjectDoc, take: TakePlan, opts: TakeImportOptions): TakeImport {
  const notes: string[] = [];
  const id = idMaker(doc);
  const pc = take.precomp;
  const byId = new Map(take.sources.map((s) => [s.id, s]));
  const passOf = new Map(take.passes.map((p) => [p.id, p]));
  const errors = take.issues.filter((i) => i.level === 'error');
  if (errors.length) throw new TakeImportError(`В записи есть ошибки: ${errors.map((e) => e.message).join('; ')}`);
  const duration = Math.min(3600, take.clock.duration);
  if (!(duration > 0)) throw new TakeImportError('У записи нет длительности: ни одного потока с FPS и кадрами');

  const compId = id('hlae', take.id);
  const cmds: unknown[] = [];
  const mediaIds = new Map<string, string>();

  /** Медиа-ресурс источника (один на источник, даже если проход в двух слоях). */
  const mediaFor = (s: SourceInfo, pass: PassPlan | null): string => {
    const had = mediaIds.get(s.id);
    if (had) return had;
    if (!s.fps) throw new TakeImportError(`У прохода «${s.pass}» нет FPS — задайте его вручную, без него кадр не выбрать`);
    const frames = s.frameCount ?? 0;
    if (!(frames > 0)) throw new TakeImportError(`У прохода «${s.pass}» не удалось посчитать кадры`);
    const mid = id('m', take.id, s.pass);
    const base = { id: mid, name: `${take.name} · ${s.pass}`, w: s.w ?? pc.w, h: s.h ?? pc.h, dur: frames / s.fps, fps: s.fps, alpha: !!s.alpha, audio: false, timing: timing(s) };
    if (s.kind === 'video') cmds.push({ type: 'add_media', media: { ...base, file: s.path, kind: 'video' } });
    else if (s.kind === 'sequence') {
      const format = s.format.toLowerCase();
      if (format !== 'png' && format !== 'tga' && format !== 'exr') throw new TakeImportError(`Кадры .${s.format} («${s.pass}») пока не читаются: нужны PNG, TGA или EXR`);
      const slash = Math.max(s.path.lastIndexOf('/'), s.path.lastIndexOf('\\'));
      const depth = pass?.role === 'depth' ? take.depth.find((d) => d.pass === pass.id)?.encoding : undefined;
      cmds.push({
        type: 'add_media', media: {
          ...base, file: s.path.slice(0, slash), kind: 'sequence',
          seq: { pattern: s.pattern!, first: s.firstNumber ?? 0, count: frames, missing: s.missing, format },
          ...(depth ? { depth: { kind: depth.kind, channel: depth.channel, pixelType: depth.pixelType, mode: depth.mode, modeSource: depth.modeSource, scale: depth.scale, scaleSource: depth.scaleSource, clampMin: depth.clampMin, clampMax: depth.clampMax } } : {}),
        },
      });
    } else throw new TakeImportError(`Источник «${s.pass}» — не видео и не кадры`);
    mediaIds.set(s.id, mid);
    return mid;
  };

  cmds.push({ type: 'add_composition', id: compId, name: pc.name, kind: '3d', w: pc.w, h: pc.h, fps: pc.fps, duration, background: '#000000', camera: false });

  // слои: план — сверху вниз, InnerLight — снизу вверх (первый — нижний)
  const layerIds = new Map<string, string>();
  const add = (layer: Record<string, unknown>) => cmds.push({ type: 'add_local_layer', comp: compId, layer });
  // данные (глубина, маски) — над картинкой в списке: они не рисуются, а нижним остаётся чёрный фон
  const rev = [...pc.layers].reverse();
  const plans = [...rev.filter((l) => !l.data), ...rev.filter((l) => l.data)];
  const hiddenPasses: { pass: PassPlan; why: string }[] = [];
  const mediaLayer = (lid: string, name: string, s: SourceInfo, pass: PassPlan, params: Record<string, unknown>) =>
    add({ id: lid, type: 'media', name, source: `media:${mediaFor(s, pass)}`, params: { space: 'frame', fit: 'fit', frameBlend: 'nearest', end: 'hold', ...params }, origin: pass.start });
  for (const lp of plans) {
    if (lp.kind === 'fx-combine') {
      const [pb, pw] = lp.inputs.map((i) => passOf.get(i));
      const sb = pb && byId.get(pb.source), sw = pw && byId.get(pw.source);
      if (!pb || !pw || !sb || !sw || [sb, sw].some((x) => x.kind === 'sequence' && x.format.toLowerCase() === 'exr')) {
        for (const p of [pb, pw].filter((p): p is PassPlan => !!p)) hiddenPasses.push({ pass: p, why: 'пару не свести' });
        notes.push(`«${lp.name}»: пару не свести (нет одного из проходов или он в цветном EXR) — проходы только как источник`);
        continue;
      }
      // на белом — источник (в кадр не идёт); на чёрном — слой с эффектом пары: сводится с тем, что под ним
      const black = id(take.id, lp.id), white = id(take.id, pw.id);
      mediaLayer(white, `${pw.name} (на белом — источник пары)`, sw, pw, { role: 'image', guide: true });
      mediaLayer(black, lp.name, sb, pb, { role: 'image' });
      cmds.push({ type: 'add_stack', target: `compositions/${compId}/layers/${black}`, item: { id: id('pair', take.id, lp.role ?? 'bw'), type: 'hlaePair', params: { reference: white, space: 'linear' } } });
      layerIds.set(lp.id, black); layerIds.set(pb.id, black); layerIds.set(pw.id, white);
      continue;
    }
    if (lp.kind === 'insert-slot' || lp.kind === 'null-group' || lp.kind === 'audio' || lp.kind === 'camera') continue;
    if (lp.kind === 'solid') {
      const lid = id('bg', take.id);
      add({ id: lid, type: 'solid', name: lp.name, params: { color: '#000000', size: [pc.w, pc.h] } });
      layerIds.set(lp.id, lid);
      continue;
    }
    const s = lp.source ? byId.get(lp.source) : undefined, pass = passOf.get(lp.id) ?? null;
    if (!s) continue;
    if (s.kind === 'sequence' && s.format.toLowerCase() === 'exr' && !lp.data) {
      hiddenPasses.push({ pass: pass!, why: 'цветной EXR в кадре пока не показывается' });
      continue;
    }
    const lid = id(take.id, lp.id);
    const role = lp.data ? ROLE_DATA[lp.role ?? ''] ?? 'matte' : 'image';
    // одиночный проход частиц: точной альфы без пары нет — в кадр не идёт (только как источник), не подменяем
    const lone = lp.role === 'particles';
    add({
      id: lid, type: 'media', name: lone ? `${lp.name} (без пары — только источник)` : lp.name, source: `media:${mediaFor(s, pass)}`,
      params: { space: 'frame', fit: 'fit', role, frameBlend: 'nearest', end: 'hold', ...(lone || (!lp.visible && !lp.data) ? { guide: true } : {}) },
      origin: pass?.start ?? 0,
    });
    if (lone) notes.push(`«${lp.name}»: один проход частиц без пары чёрный/белый — точной альфы нет, слой только как источник`);
    layerIds.set(lp.id, lid);
  }
  for (const { pass, why } of hiddenPasses) {
    const s = byId.get(pass.source);
    if (!s || layerIds.has(pass.id)) continue;
    const lid = id(take.id, pass.id);
    // цветной EXR в кадре не показывается — данными; остальное — «Только как источник» (читается вторым входом)
    const exr = s.kind === 'sequence' && s.format.toLowerCase() === 'exr';
    mediaLayer(lid, `${pass.name} (${why})`, s, pass, exr ? { role: 'matte' } : { role: 'image', guide: true });
    layerIds.set(pass.id, lid);
  }

  // камера — трек .cam
  const cam = take.camera;
  if (cam) {
    const cs = byId.get(cam.source);
    const mid = id('m', take.id, 'camera');
    cmds.push({
      type: 'add_media', media: {
        id: mid, name: `${take.name} · камера`, file: cam.path, kind: 'camtrack', w: pc.w, h: pc.h, dur: cam.frameCount / cam.fps, fps: cam.fps, alpha: false, audio: false,
        cam: { version: cam.version, fovMode: cam.fovMode, aspect: cam.aspect, metersPerUnit: cam.world.metersPerUnit, origin: cam.world.origin, rows: cam.frameCount - cam.missing.length, frames: cam.frameCount },
        timing: { origin: 'cam-time', rate: null, fpsSource: cs?.fpsSource === 'user' || take.issues.some((i) => i.code === 'cam.fps.user') ? 'user' : 'camera-timestamps', firstStamp: cam.gameTime0, precision: 1e-6 },
      },
    });
    const lid = id(take.id, 'camera');
    add({ id: lid, type: 'camera', name: 'Камера HLAE', source: `media:${mid}`, params: { handheldAmp: 0, handheldDrift: 0 }, origin: cam.start });
    layerIds.set('camera', lid);
  } else {
    // без камеры записи — обычная камера, чтобы 3D-объекты было видно
    add({ id: id(take.id, 'camera'), type: 'camera', name: 'Камера' });
    notes.push('В записи нет .cam: камера композиции — обычная, без движения записи');
  }

  // синхронизация: ведущий проход и фаза
  const display = pc.sync.display ? layerIds.get(pc.sync.display) ?? null : null;
  if (pc.sync.display && !display) notes.push('Ведущий проход не импортирован — потоки берут кадр по времени композиции');
  cmds.push({ type: 'set_comp_sync', comp: compId, sync: { display, phase: pc.sync.phase, phaseSource: pc.sync.phaseSource } });

  // звук записи — от начала take
  for (const a of take.audio.map((x) => byId.get(x)).filter((x): x is SourceInfo => !!x)) {
    cmds.push({ type: 'add_local_audio', comp: compId, clip: { id: id(take.id, 'audio', a.pass), name: `${take.name} · ${a.pass}`, file: a.path, role: 'sfx', offset: 0 } });
  }

  // экземпляр на монтаже: на свободной дорожке, не дальше конца клипа
  const at = Math.max(0, opts.at);
  const end = at + duration;
  // как при импорте видео: клип удлиняется под запись, а не обрезает её
  if (end > doc.comp.duration + 1e-9) {
    const to = Math.min(3600, Math.ceil(end * 100) / 100);
    cmds.push({ type: 'set_comp', duration: to });
    notes.push(`Клип удлинён до ${to.toFixed(2)} с под запись`);
  }
  const free = (track: string) => !doc.shots.some((s) => s.track === track && spanOf(doc, s).a < end - 1e-9 && spanOf(doc, s).b > at + 1e-9);
  let track = opts.track && doc.videoTracks.some((t) => t.id === opts.track && !t.locked) && free(opts.track) ? opts.track : doc.videoTracks.find((t) => !t.locked && free(t.id))?.id;
  if (!track) {
    track = id('v', 'hlae');
    cmds.push({ type: 'add_video_track', track: { id: track, name: `V${doc.videoTracks.length + 1}` } });
  }
  const shot = id('s', take.id);
  cmds.push({ type: 'add_shot', id: shot, name: pc.name, start: { s: round(at) }, end: { s: round(end) }, track, comp: compId });
  return { commands: cmds, comp: compId, shot, notes };
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;
function spanOf(doc: ProjectDoc, s: ProjectDoc['shots'][number]): { a: number; b: number } {
  const tc = timeContext(doc);
  return { a: resolveTime(tc, s.start), b: resolveTime(tc, s.end) };
}

export type { LayerPlan };
