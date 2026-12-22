/**
 * Сборка плана импорта из результатов сканирования (чистая функция: без файлов и ffmpeg).
 * Один take → одна 3D-прекомпозиция: камера, проходы в порядке сведения, слои-данные (глубина, маски), место для 3D-объектов.
 */
import { CamTrack, type CamFile } from './cam.js';
import { classifySource } from './classify.js';
import { DEFAULT_WORLD, toSceneCamera, type WorldTransform } from './coords.js';
import { defaultExrEncoding, encodingConfirmed, type DepthEncoding } from './depth.js';
import { issue, type Issue } from './issues.js';
import {
  PLAN_SCHEMA, ROLE_LABELS, type CameraPlan, type DepthPlan, type ImportOptions, type ImportPlan, type LayerPlan, type PassPlan,
  type PassRole, type PrecompPlan, type ProxyPlan, type SourceInfo, type StreamOverride, type SyncPlan, type TakePlan,
} from './types.js';

export interface TakeScan {
  name: string;
  dir: string;
  layout: TakePlan['layout'];
  sources: SourceInfo[];
  /** Разобранный .cam (основной), если есть. */
  cam: CamFile | null;
  camSource: string | null;
  camPath: string | null;
  issues: Issue[];
}

export const DEFAULT_PROJECT_FPS = 60;
const MAX_COMP_FPS = 240; // схема InnerLight: LocalComposition.fps ≤ 240

const slug = (s: string) => s.replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '') || 'x';
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-12);

/** Ключи ручных настроек потока: `take/проход`, rel-путь источника, `take/rel`, `проход/настройка`, `проход`. */
const keysOf = (take: string, s: SourceInfo) => [`${take}/${s.pass}`, s.rel, `${take}/${s.rel}`, s.setting ? `${s.pass}/${s.setting}` : '', s.pass].filter(Boolean);

function manualRole(assign: ImportOptions['assign'], take: string, s: SourceInfo): PassRole | null {
  if (!assign) return null;
  for (const k of keysOf(take, s)) if (assign[k]) return assign[k]!;
  return null;
}

function overrideFor(streams: ImportOptions['streams'], take: string, s: SourceInfo): StreamOverride | null {
  if (!streams) return null;
  for (const k of keysOf(take, s)) if (streams[k]) return streams[k]!;
  return null;
}

export function buildTakePlan(scan: TakeScan, opts: ImportOptions = {}): TakePlan {
  const projectFps = opts.projectFps ?? DEFAULT_PROJECT_FPS;
  const world: WorldTransform = { ...DEFAULT_WORLD, ...opts.world };
  const issues: Issue[] = [...scan.issues];
  const take = scan.name;
  const sources = scan.sources.map((s) => ({ ...s, issues: [...s.issues] }));
  const byId = new Map(sources.map((s) => [s.id, s]));
  const secondary = new Set(sources.flatMap((s) => s.alternates));
  const media = sources.filter((s) => (s.kind === 'video' || s.kind === 'sequence') && !secondary.has(s.id));

  /* ── роли ── */
  const passes: PassPlan[] = media.map((s) => {
    const manual = manualRole(opts.assign, take, s);
    const c = manual ? { role: manual, confidence: 1, reason: 'назначено вручную' } : classifySource(s);
    return {
      id: `pass-${slug(s.setting ? `${s.pass}-${s.setting}` : s.pass)}`, name: s.setting ? `${s.pass} (${s.setting})` : s.pass,
      source: s.id, role: c.role, roleSource: manual ? 'manual' : 'auto', confidence: c.confidence, reason: c.reason, start: 0, startSource: 'aligned',
    };
  });
  // одинаковые id (две папки с одним именем в разных местах) — нумеруем
  const seen = new Map<string, number>();
  for (const p of passes) { const n = seen.get(p.id) ?? 0; seen.set(p.id, n + 1); if (n) p.id = `${p.id}-${n + 1}`; }
  for (const p of passes) {
    if (p.role === 'unknown') issues.push(issue('warning', 'pass.unknown', `Проход «${p.name}» не распознан — выберите роль вручную, иначе он импортируется скрытым`, p.name));
    else if (p.roleSource === 'auto' && p.confidence < 0.65) issues.push(issue('info', 'pass.guess', `Роль «${ROLE_LABELS[p.role]}» для «${p.name}» угадана неуверенно: ${p.reason}`, p.name));
  }
  const passOf = (s: SourceInfo) => passes.find((p) => p.source === s.id)!;

  /* ── время: у каждого потока своя шкала (FPS, сдвиг, кадры) ── */
  const cam = scan.cam;
  const camOk = !!cam && !cam.issues.some((i) => i.level === 'error') && !!cam.timing && cam.timing.fps > 0;
  if (cam && !camOk && cam.timing?.fps !== 0) issues.push(issue('error', 'take.camera.unusable', 'Камера не импортируется: в файле .cam ошибки (см. ниже)', scan.camSource ?? undefined));
  for (const i of cam?.issues ?? []) issues.push({ ...i, where: i.where ?? scan.camSource ?? undefined } as Issue);
  const camFps = camOk ? cam!.timing!.fps : null;
  const camFrames = camOk ? cam!.timing!.frameCount : null;

  // ручной FPS по потокам — раньше всего: от него зависят наследование и длительности
  for (const s of media) {
    const ov = overrideFor(opts.streams, take, s);
    if (!ov?.fps) continue;
    if (s.fps && rel(s.fps, ov.fps) > 1e-3) {
      issues.push(issue('warning', 'pass.fps.user', `«${s.pass}»: FPS ${ov.fps} задан вручную, а по ${s.kind === 'video' ? 'меткам видео' : 'файлу'} ${s.fps.toFixed(3)}. Берём заданный`, s.rel));
    }
    s.fps = ov.fps; s.fpsSource = 'user';
  }
  // у последовательностей своего FPS нет: берём у потока той же длительности — у кого столько же кадров
  const rates: { label: string; fps: number; frames: number; source: 'inherited-camera' | 'inherited-video' }[] = [];
  if (camOk) rates.push({ label: 'камеры', fps: camFps!, frames: camFrames!, source: 'inherited-camera' });
  for (const v of media.filter((x) => x.kind === 'video' && x.fps && x.frameCount && x.fpsSource !== 'user')) rates.push({ label: `видео «${v.pass}»`, fps: v.fps!, frames: v.frameCount!, source: 'inherited-video' });
  const inherited: string[] = [];
  for (const s of media) {
    if (s.kind !== 'sequence' || s.fps != null || !s.frameCount) continue;
    const match = rates.find((r) => Math.abs(r.frames - s.frameCount!) <= 1);
    if (match) {
      s.fps = match.fps; s.fpsSource = match.source;
      inherited.push(`${s.pass} ← ${match.label} ${match.fps.toFixed(3)}`);
    } else if (opts.fps) {
      s.fps = opts.fps; s.fpsSource = 'user';
    } else if (rates.length) {
      const g = rates[0]!;
      s.fps = g.fps; s.fpsSource = g.source;
      issues.push(issue('warning', 'seq.fps.guess', `«${s.pass}»: ${s.frameCount} кадров — не совпадает ни с одним потоком (${rates.map((r) => `${r.label}: ${r.frames}`).join(', ')}). FPS взят у ${g.label} (${g.fps.toFixed(3)}) предположительно — проверьте и задайте FPS прохода вручную`, s.rel));
    }
  }
  if (inherited.length) {
    issues.push(issue('info', 'seq.fps.inherited', `У последовательностей кадров нет своего FPS — взят у потока с тем же числом кадров: ${inherited.join('; ')}. Если неверно — задайте FPS прохода вручную`));
  }
  const videos = media.filter((s) => s.kind === 'video' && s.fps);
  const refVideo = videos.find((s) => ['beauty', 'world'].includes(passOf(s).role)) ?? videos[0];
  if (!camOk && !refVideo && !opts.fps && media.some((s) => !s.fps)) {
    issues.push(issue('error', 'take.fps.unknown', 'FPS записи неизвестен: нет камеры и видео. Задайте FPS потоков вручную; FPS проекта для этого не используется'));
  }
  const actual = camFps ?? refVideo?.fps ?? null;
  if (opts.fps && actual && rel(opts.fps, actual) > 1e-3) {
    issues.push(issue('warning', 'take.fps.override-ignored', `Указан FPS ${opts.fps}, но по ${camFps ? 'меткам камеры' : 'видео'} запись идёт с ${actual.toFixed(3)} fps — берём фактический (FPS отдельного потока задаётся вручную)`));
  }

  // сдвиги: по умолчанию все потоки начинаются с начала записи (так пишет HLAE); иначе — вручную
  for (const p of passes) {
    const s = byId.get(p.source)!;
    const ov = overrideFor(opts.streams, take, s);
    if (ov?.offset != null) { p.start = ov.offset; p.startSource = 'user'; }
    else if (ov?.offsetFrames != null) {
      if (s.fps) { p.start = ov.offsetFrames / s.fps; p.startSource = 'user'; }
      else issues.push(issue('warning', 'pass.offset.no-fps', `«${s.pass}»: сдвиг в кадрах не применён — у потока нет FPS`, s.rel));
    }
    if (s.kind === 'video' && s.startTime && s.fps && Math.abs(s.startTime) * s.fps >= 0.5 && p.startSource !== 'user') {
      issues.push(issue('warning', 'video.start', `«${s.pass}»: первый кадр в контейнере на ${s.startTime.toFixed(3)} с. Считаем, что он совпадает с началом записи (HLAE пишет все потоки с одного кадра); если видео начато позже — сдвиг «${s.pass}» ${+s.startTime.toFixed(6)} с`, s.rel));
    }
  }
  const camOv = opts.streams?.[`${take}/camera`] ?? opts.streams?.camera;
  const camStart = camOv?.offset ?? (camOv?.offsetFrames != null && camFps ? camOv.offsetFrames / camFps : 0);

  /* ── ведущий проход и фаза ── */
  const split = passes.some((p) => p.role === 'world');
  const prefer: PassRole[] = [...(split ? ['world'] as PassRole[] : ['beauty'] as PassRole[]), 'world', 'beauty', 'players', 'weapons', 'viewmodel', 'particles', 'hud'];
  let displayPass: PassPlan | null = null;
  // ведущий проход, выбранный человеком (по имени прохода), — если у него есть FPS и кадры
  if (opts.display) {
    displayPass = passes.find((p) => (p.name === opts.display || p.id === opts.display) && byId.get(p.source)!.fps && byId.get(p.source)!.frameCount) ?? null;
    if (!displayPass) issues.push(issue('warning', 'sync.display.ignored', `Ведущий проход «${opts.display}» не найден или у него нет FPS — выбран по ролям`));
  }
  if (!displayPass) for (const r of prefer) { displayPass = passes.find((p) => p.role === r && byId.get(p.source)!.fps && byId.get(p.source)!.frameCount) ?? null; if (displayPass) break; }
  const display = displayPass ? byId.get(displayPass.source)! : null;
  const displayFps = display?.fps ?? null;
  const phase = opts.phase ?? 'start';
  const phaseSource: SyncPlan['phaseSource'] = opts.phase ? 'user' : 'default';
  const finer: SyncPlan['finer'] = [];
  if (displayFps) {
    if (camFps && camFps > displayFps * (1 + 1e-3)) finer.push({ id: 'camera', fps: camFps, perDisplayFrame: camFps / displayFps });
    for (const p of passes) {
      const s = byId.get(p.source)!;
      if (p !== displayPass && s.fps && s.fps > displayFps * (1 + 1e-3)) finer.push({ id: p.id, fps: s.fps, perDisplayFrame: s.fps / displayFps });
    }
  }
  if (finer.length) {
    const names = finer.map((f) => `${f.id === 'camera' ? 'камера' : passes.find((p) => p.id === f.id)!.name} ${f.fps.toFixed(3)} fps (${+f.perDisplayFrame.toFixed(3)} на кадр)`).join(', ');
    if (phaseSource === 'default') {
      issues.push(issue('warning', 'sync.phase.unknown', `Ведущий проход «${displayPass!.name}» ${displayFps!.toFixed(3)} fps реже потоков: ${names}. Какой из их кадров соответствует кадру «${displayPass!.name}» (начало, середина или конец выдержки), в файлах не записано — взято начало. Если видео писали с размытием (sampler) — выберите середину (фаза «середина»); сверьте по точке привязки`));
    } else {
      issues.push(issue('info', 'sync.phase', `Кадры потоков ${names} берутся по фазе «${phase}» кадра «${displayPass!.name}» (задано вручную)`));
    }
    for (const f of finer) if (Math.abs(f.perDisplayFrame - Math.round(f.perDisplayFrame)) > 1e-3) {
      issues.push(issue('warning', 'sync.ratio.fractional', `${f.id === 'camera' ? 'Камера' : `«${f.id}»`}: ${+f.perDisplayFrame.toFixed(4)} кадров на кадр ведущего — не целое; на разных кадрах попадёт разное число, берётся ближайший по фазе без смешивания`));
    }
  }
  const sync: SyncPlan = { display: displayPass?.id ?? null, displayFps, phase, phaseSource, finer };

  /* ── длительности потоков: сравниваем время, а не число кадров (при разном FPS) ── */
  type Span = { name: string; where?: string; start: number; fps: number; frames: number };
  const spans: Span[] = [];
  if (camOk) spans.push({ name: 'камера', where: scan.camSource ?? undefined, start: camStart, fps: camFps!, frames: camFrames! });
  for (const p of passes) { const s = byId.get(p.source)!; if (s.fps && s.frameCount) spans.push({ name: p.name, where: s.rel, start: p.start, fps: s.fps, frames: s.frameCount }); }
  const refSpan = display ? spans.find((x) => x.where === display.rel)! : spans[0];
  const dur = (x: Span) => x.frames / x.fps;
  if (refSpan) for (const x of spans) {
    if (x === refSpan) continue;
    const d0 = refSpan.start + dur(refSpan), d1 = x.start + dur(x);
    const tol = 1 / Math.min(x.fps, refSpan.fps);
    const diff = Math.abs(d1 - d0);
    const what = (y: Span) => `${y.frames} кадров / ${+y.fps.toFixed(3)} fps = ${dur(y).toFixed(3)} с${y.start ? ` от ${y.start.toFixed(3)} с` : ''}`;
    if (diff > tol * 1.001 + 1e-9) {
      issues.push(issue('warning', 'pass.duration.mismatch', `«${x.name}»: ${what(x)}, а «${refSpan.name}»: ${what(refSpan)} — конец расходится на ${diff.toFixed(3)} с. Проверьте FPS и сдвиг потоков и что это одна запись`, x.where));
    } else if (diff > 1e-9) {
      issues.push(issue('info', 'pass.duration.edge', `«${x.name}» заканчивается на ${diff.toFixed(4)} с ${d1 > d0 ? 'позже' : 'раньше'} «${refSpan.name}» (меньше кадра) — на краю держится крайний кадр`, x.where));
    }
  }
  const fps = displayFps ?? camFps ?? refVideo?.fps ?? opts.fps ?? null;
  const fpsSource: TakePlan['clock']['fpsSource'] = display ? display.fpsSource : camOk ? 'camera-timestamps' : opts.fps ? 'user' : null;
  const frameCount = display?.frameCount ?? camFrames ?? Math.max(0, ...media.map((s) => s.frameCount ?? 0));
  const duration = spans.length ? Math.max(...spans.map((x) => x.start + dur(x))) : 0;

  /* ── размер кадра и камера ── */
  const sized = media.filter((s) => s.w && s.h);
  const ref = sized.find((s) => passOf(s).role === 'beauty') ?? sized.find((s) => passOf(s).role === 'world') ?? sized[0];
  let aspect = ref ? ref.w! / ref.h! : opts.aspect ?? 16 / 9;
  const aspectSource = ref ? `размер «${ref.pass}» ${ref.w}×${ref.h}` : opts.aspect ? 'указано вручную' : 'по умолчанию 16:9';
  if (!ref && !opts.aspect && cam) issues.push(issue('warning', 'take.aspect.assumed', 'Нет видео с размером кадра: FOV камеры пересчитан для 16:9. Укажите соотношение сторон записи (--aspect)'));
  for (const s of sized) {
    if (s === ref) continue;
    if (Math.abs(s.w! / s.h! - aspect) > 1e-3) issues.push(issue('warning', 'pass.aspect.mismatch', `«${s.pass}» ${s.w}×${s.h} — другое соотношение сторон, чем у «${ref!.pass}»`, s.rel));
    else if (s.w !== ref!.w) issues.push(issue('info', 'pass.size', `«${s.pass}» ${s.w}×${s.h} — другой размер при том же соотношении (растянется на кадр)`, s.rel));
  }
  let camera: CameraPlan | null = null;
  if (camOk) {
    const track = new CamTrack(cam!, aspect);
    const s0 = track.at(0);
    camera = {
      source: scan.camSource!, path: scan.camPath!, version: cam!.version, fovMode: cam!.fovMode, fps: cam!.timing!.fps, nominalFps: cam!.timing!.nominalFps,
      frameCount: cam!.timing!.frameCount, missing: cam!.timing!.missing, aspect, aspectSource, gameTime0: cam!.timing!.t0, start: camStart, world,
      first: s0 ? toSceneCamera(s0.camera, aspect, world) : null, keys: 'hold-per-source-frame',
    };
    if (camera.first?.nearVertical) issues.push(issue('info', 'camera.vertical', 'Камера смотрит почти вертикально: поворот передаётся кватернионом, а не целью'));
    const fovV = camera.first?.fov ?? 0;
    if (fovV > 140) issues.push(issue('warning', 'camera.fov.range', `Вертикальный FOV ${fovV.toFixed(1)}° больше 140° — за пределом слоя «Камера» InnerLight`));
  }

  /* ── глубина ── */
  const depth: DepthPlan[] = [];
  let modeWarned = false;
  for (const p of passes.filter((x) => x.role === 'depth')) {
    const s = byId.get(p.source)!;
    let enc: DepthEncoding;
    if (s.format === 'exr') {
      enc = defaultExrEncoding(s.exr?.depthChannel ?? 'Z', (s.exr?.pixelType as DepthEncoding['pixelType']) ?? 'unknown');
      if (s.exr && !s.exr.depthChannel) issues.push(issue('warning', 'depth.channel', `В EXR «${s.pass}» не найден канал глубины (есть: ${s.exr.channels.join(', ')})`, s.rel));
      if (opts.depthScale) { enc.scale = opts.depthScale; enc.scaleSource = 'user'; }
    } else {
      enc = { kind: 'normalized', channel: 'Y', pixelType: /10|prores|444/i.test(s.codec ?? '') ? '10bit' : '8bit', mode: 'radial', modeSource: 'default', scale: opts.depthScale ?? 0, scaleSource: opts.depthScale ? 'user' : 'unknown', clampMin: null, clampMax: null };
      if (!opts.depthScale) issues.push(issue('warning', 'depth.scale.unknown', `Глубина «${s.pass}» записана нормализованной картинкой (${s.format}): без depthValMax записи (масштаб глубины) точку по ней не поставить. Лучше EXR (captureType depthF)`, s.rel));
      else issues.push(issue('info', 'depth.normalized', `Глубина «${s.pass}» нормализованная: значение × ${opts.depthScale} юнитов, точность ниже EXR`, s.rel));
    }
    if (opts.depthMode) { enc.mode = opts.depthMode; enc.modeSource = 'user'; }
    if (opts.depthConfirm) { enc.modeSource = 'user'; if (enc.scaleSource === 'assumed') enc.scaleSource = 'user'; }
    if (!encodingConfirmed(enc) && !modeWarned) {
      modeWarned = true;
      const unknown = [enc.modeSource !== 'user' ? `режим (взят «${enc.mode === 'radial' ? 'linear — по лучу' : 'pyramidalLinear — по оси'}»)` : '', enc.scaleSource !== 'user' ? `масштаб (${enc.scaleSource === 'assumed' ? '1 значение = 1 юнит, по документации HLAE' : 'неизвестен'})` : ''].filter(Boolean).join(' и ');
      issues.push(issue('warning', 'depth.unconfirmed', `Глубина «${s.pass}»: в файле не записаны ${unknown}. До подтверждения режима и масштаба человеком или проверки по другим кадрам / триангуляции точки Depth Pick — предварительные`, s.rel));
    }
    if (opts.depthClamp) { enc.clampMin = opts.depthClamp.min; enc.clampMax = opts.depthClamp.max; }
    depth.push({ pass: p.id, encoding: enc });
  }

  /* ── слои прекомпа ── */
  const precomp = buildPrecomp(take, passes, byId, sources, { fps: displayFps, projectFps, duration, w: ref?.w ?? Math.round(1080 * aspect), h: ref?.h ?? 1080, camera, issues, sync });

  /* ── прокси ── */
  const proxies: ProxyPlan[] = [];
  for (const s of media) {
    const big = (s.w ?? 0) * (s.h ?? 0) > 1920 * 1080;
    const fast = (s.fps ?? 0) > projectFps * 2;
    if (!big && !fast) continue;
    const role = passOf(s).role;
    if (role === 'depth') continue; // глубину не сжимаем: для неё важны исходные float
    proxies.push({
      source: s.id, scale: (s.w ?? 0) > 1280 ? 0.5 : 1, keepsEveryFrame: true,
      reason: [fast ? `${+s.fps!.toFixed(3)} fps — для прокрутки нужен внутрикадровый кодек` : '', big ? `${s.w}×${s.h} — уменьшить для превью` : ''].filter(Boolean).join('; '),
    });
  }

  for (const s of sources) for (const i of s.issues) issues.push({ ...i, where: i.where ?? s.rel });
  return {
    id: slug(take), name: take, dir: scan.dir, layout: scan.layout, sources, passes, camera, depth,
    audio: sources.filter((s) => s.kind === 'audio').map((s) => s.id),
    clock: { fps, fpsSource, frameCount, duration },
    precomp, proxies, issues,
  };
}

interface PrecompCtx { fps: number | null; projectFps: number; duration: number; w: number; h: number; camera: CameraPlan | null; issues: Issue[]; sync: SyncPlan }

/**
 * Порядок сведения (снизу вверх), по схеме HLAE для CS2:
 *   чёрный фон | мир | [3D-объекты] | игроки | оружие | руки → × (частицы_белые − частицы_чёрные) + частицы_чёрные → HUD.
 * Если мира нет — основа кадр «normal», а игроки/оружие/руки с альфой ложатся поверх 3D-объектов (закрывают их).
 */
function buildPrecomp(take: string, passes: PassPlan[], byId: Map<string, SourceInfo>, sources: SourceInfo[], c: PrecompCtx): PrecompPlan {
  const follow = (id: string): 'self' | 'display' => (c.sync.display && c.sync.display !== id ? 'display' : 'self');
  const time = (p: PassPlan): LayerPlan['time'] => ({ clock: 'take', fps: byId.get(p.source)?.fps ?? null, start: p.start, frameBlend: 'nearest', follow: follow(p.id) });
  const media = (p: PassPlan, o: Partial<LayerPlan> = {}): LayerPlan => ({
    id: p.id, name: `${ROLE_LABELS[p.role]} — ${p.name}`, kind: 'media', role: p.role, source: p.source, inputs: [], fx: null,
    blend: 'normal', visible: true, data: false, time: time(p), note: null, ...o,
  });
  const of = (...roles: PassRole[]) => passes.filter((p) => roles.includes(p.role));
  const top: LayerPlan[] = [];
  const requiresFx: string[] = [];
  const split = of('world').length > 0;

  // HUD
  const hb = of('hudBlack'), hw = of('hudWhite');
  if (hb.length && hw.length) {
    requiresFx.push('hlae.hudBW');
    top.push({ id: 'fx-hud', name: 'HUD (альфа из чёрного и белого)', kind: 'fx-combine', role: 'hud', source: null, inputs: [hb[0]!.id, hw[0]!.id], fx: 'hlae.hudBW', blend: 'normal', visible: true, data: false, time: null, note: 'α = 1 − (белый − чёрный), цвет = чёрный / α' });
  }
  for (const p of of('hud')) top.push(media(p, { note: 'HUD с альфой: поверх всего' }));
  // частицы
  const pb = of('particlesBlack'), pw = of('particlesWhite');
  if (pb.length && pw.length) {
    requiresFx.push('hlae.particlesBW');
    top.push({ id: 'fx-particles', name: 'Частицы (из чёрного и белого)', kind: 'fx-combine', role: 'particles', source: null, inputs: [pb[0]!.id, pw[0]!.id], fx: 'hlae.particlesBW', blend: 'normal', visible: true, data: false, time: null, note: 'всё ниже × (белые − чёрные) + чёрные' });
  } else if (pb.length || pw.length) {
    c.issues.push(issue('warning', 'pass.particles.pair', 'Для частиц нужен парный проход (на чёрном и на белом); импортирован один — он скрыт'));
  }
  for (const p of of('particles')) top.push(media(p, { visible: false, note: 'частицы одним проходом: без пары чёрный/белый точной альфы нет — только как источник, в кадр не идёт' }));
  if (requiresFx.length) c.issues.push(issue('warning', 'pass.bw.space', 'Пары чёрный/белый сводятся в линейном свете: в файлах HLAE не записано, где игра смешивала частицы и HUD. Если сведение не совпадает с проходом normal — смените «Цвет смешивания» в эффекте пары на sRGB'));
  // игроки, оружие, руки — поверх 3D-объектов
  for (const p of of('viewmodel', 'weapons', 'players')) top.push(media(p, { note: split ? null : 'с альфой: закрывает 3D-объекты, вставленные за ним' }));
  top.push({ id: 'slot-3d', name: '3D-объекты (текст, эмиттеры, свет — привязка к точкам)', kind: 'insert-slot', role: null, source: null, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: null, note: 'новые объекты — сюда: за игроками, перед миром' });
  if (split) {
    for (const p of of('world')) top.push(media(p));
    for (const p of of('beauty')) top.push(media(p, { visible: false, note: 'есть раздельные проходы — normal оставлен скрытым для сверки' }));
  } else {
    for (const p of of('beauty')) top.push(media(p));
  }
  if (!of('world', 'beauty').length && passes.length) c.issues.push(issue('warning', 'take.no-base', 'Нет основного кадра (normal/screen или world): под 3D-объектами будет чёрный фон'));
  top.push({ id: 'bg', name: 'Чёрный фон', kind: 'solid', role: null, source: null, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: null, note: null });
  // данные: глубина, маски, неизвестные и одиночные частицы — скрыты
  for (const p of of('depth')) top.push(media(p, { visible: false, data: true, note: 'исходные значения глубины: для точек привязки, тумана, DOF; в кадр не идёт' }));
  for (const p of of('matte')) top.push(media(p, { visible: false, data: true, note: 'маска: используйте как track matte' }));
  for (const p of [...(pb.length && pw.length ? [] : [...pb, ...pw])]) top.push(media(p, { visible: false, note: 'нет пары — скрыт' }));
  for (const p of of('unknown')) top.push(media(p, { visible: false, note: 'роль не назначена' }));
  // камера и звук
  if (c.camera) top.unshift({ id: 'camera', name: `Камера HLAE (${c.camera.source})`, kind: 'camera', role: null, source: c.camera.source, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: { clock: 'take', fps: c.camera.fps, start: c.camera.start, frameBlend: 'nearest', follow: follow('camera') }, note: c.sync.display && c.sync.finer.some((f) => f.id === 'camera') ? `поза ровно по кадрам записи, без сглаживания; на показанный кадр «${passes.find((p) => p.id === c.sync.display)?.name}» — одна поза (фаза ${c.sync.phase})` : 'поза ровно по кадрам записи, без сглаживания' });
  top.unshift({ id: 'anchors', name: 'Точки привязки (Null)', kind: 'null-group', role: null, source: null, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: null, note: 'пусто: добавляются Depth Pick / Triangulation' });
  for (const a of sources.filter((s) => s.kind === 'audio')) top.push({ id: `audio-${slug(a.pass)}`, name: `Звук — ${a.rel}`, kind: 'audio', role: null, source: a.id, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: { clock: 'take', fps: null, start: 0, frameBlend: 'nearest', follow: 'self' }, note: 'звук записи (startmovie wav) идёт от начала take' });

  const names = (rs: PassRole[]) => of(...rs).map((p) => p.name).join(' | ');
  const base = split ? names(['world']) : names(['beauty']) || 'чёрный фон';
  let formula = `чёрный фон | ${base} | [3D-объекты]`;
  const over = names(['players', 'weapons', 'viewmodel']);
  if (over) formula += ` | ${over}`;
  if (requiresFx.includes('hlae.particlesBW')) formula = `(${formula}) × (${pw[0]!.name} − ${pb[0]!.name}) + ${pb[0]!.name}`;
  if (of('particles').length) formula += ` ⊕screen ${names(['particles'])}`;
  if (requiresFx.includes('hlae.hudBW') || of('hud').length) formula += ' | HUD';

  const fps = Math.min(c.projectFps, MAX_COMP_FPS);
  return {
    name: `HLAE ${take}`, kind: '3d', w: c.w, h: c.h, fps, sourceFps: c.fps, duration: c.duration,
    fullFrameSpeed: c.fps && c.fps > fps ? fps / c.fps : null,
    layers: top, insertSlot: 'slot-3d', formula, requiresFx, sync: c.sync,
  };
}

export function buildImportPlan(root: string, takes: TakeScan[], opts: ImportOptions = {}, unassigned: string[] = [], issues: Issue[] = []): ImportPlan {
  const projectFps = opts.projectFps ?? DEFAULT_PROJECT_FPS;
  const all = [...issues];
  if (projectFps > MAX_COMP_FPS) all.push(issue('warning', 'project.fps', `FPS проекта ${projectFps} больше ${MAX_COMP_FPS} — композиция будет ${MAX_COMP_FPS} fps`));
  if (!takes.length) all.push(issue('error', 'scan.empty', 'В папке не найдено ни одной записи HLAE (нет .cam, видео, последовательностей кадров)'));
  if (unassigned.length) all.push(issue('warning', 'scan.unassigned', `Файлы без take: ${unassigned.slice(0, 5).join(', ')}${unassigned.length > 5 ? '…' : ''}`));
  const plans = takes.map((t) => buildTakePlan(t, opts));
  // одинаковые id take (одинаковые имена папок в разных местах)
  const seen = new Map<string, number>();
  for (const t of plans) { const n = seen.get(t.id) ?? 0; seen.set(t.id, n + 1); if (n) t.id = `${t.id}-${n + 1}`; }
  return { schema: PLAN_SCHEMA, root, options: { ...opts, projectFps }, takes: plans, unassigned, issues: all };
}
