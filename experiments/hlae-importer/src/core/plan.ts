/**
 * Сборка плана импорта из результатов сканирования (чистая функция: без файлов и ffmpeg).
 * Один take → одна 3D-прекомпозиция: камера, проходы в порядке сведения, слои-данные (глубина, маски), место для 3D-объектов.
 */
import { CamTrack, type CamFile } from './cam.ts';
import { classifySource } from './classify.ts';
import { DEFAULT_WORLD, toSceneCamera, type WorldTransform } from './coords.ts';
import { defaultExrEncoding, type DepthEncoding } from './depth.ts';
import { issue, type Issue } from './issues.ts';
import {
  PLAN_SCHEMA, ROLE_LABELS, type CameraPlan, type DepthPlan, type ImportOptions, type ImportPlan, type LayerPlan, type PassPlan,
  type PassRole, type PrecompPlan, type ProxyPlan, type SourceInfo, type TakePlan,
} from './types.ts';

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

/** Ручная роль по ключам: `take/проход`, `проход`, rel-путь источника, `проход/настройка`. */
function manualRole(assign: ImportOptions['assign'], take: string, s: SourceInfo): PassRole | null {
  if (!assign) return null;
  for (const k of [`${take}/${s.pass}`, s.rel, `${take}/${s.rel}`, s.setting ? `${s.pass}/${s.setting}` : '', s.pass]) {
    if (k && assign[k]) return assign[k]!;
  }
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
      source: s.id, role: c.role, roleSource: manual ? 'manual' : 'auto', confidence: c.confidence, reason: c.reason, offsetFrames: 0,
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

  /* ── время take ── */
  const cam = scan.cam;
  const camOk = !!cam && !cam.issues.some((i) => i.level === 'error') && !!cam.timing && cam.timing.fps > 0;
  if (cam && !camOk && cam.timing?.fps !== 0) issues.push(issue('error', 'take.camera.unusable', 'Камера не импортируется: в файле .cam ошибки (см. ниже)', scan.camSource ?? undefined));
  for (const i of cam?.issues ?? []) issues.push({ ...i, where: i.where ?? scan.camSource ?? undefined } as Issue);
  const videos = media.filter((s) => s.kind === 'video' && s.fps);
  const refVideo = videos.find((s) => ['beauty', 'world'].includes(passOf(s).role)) ?? videos[0];
  let fps: number | null = null;
  let fpsSource: TakePlan['clock']['fpsSource'] = null;
  if (camOk) { fps = cam!.timing!.fps; fpsSource = 'camera-timestamps'; }
  else if (refVideo) { fps = refVideo.fps; fpsSource = 'video-in-take'; }
  else if (opts.fps) { fps = opts.fps; fpsSource = 'user'; }
  if (!fps && media.length) issues.push(issue('error', 'take.fps.unknown', 'FPS записи неизвестен: нет камеры и видео. Укажите FPS записи вручную (--fps); FPS проекта для этого не используется'));
  if (opts.fps && fps && fpsSource !== 'user' && rel(opts.fps, fps) > 1e-3) {
    issues.push(issue('warning', 'take.fps.override-ignored', `Указан FPS ${opts.fps}, но по ${fpsSource === 'camera-timestamps' ? 'меткам камеры' : 'видео'} запись идёт с ${fps.toFixed(3)} fps — берём фактический`));
  }

  const inherited: string[] = [];
  for (const s of media) {
    if (s.kind === 'sequence' && s.fps == null && fps) { s.fps = fps; s.fpsSource = fpsSource; inherited.push(s.pass); }
    if (s.fps && fps && rel(s.fps, fps) > 1e-3) {
      issues.push(issue('warning', 'pass.fps.mismatch', `«${s.pass}»: ${s.fps} fps, а запись — ${fps.toFixed(3)} fps. FPS не подменяется: кадры будут браться по времени, проверьте запись`, s.rel));
    }
  }
  if (inherited.length) {
    issues.push(issue('info', 'seq.fps.inherited', `У последовательностей кадров нет своего FPS — взят FPS записи ${fps!.toFixed(3)} (${fpsSource === 'camera-timestamps' ? 'по меткам камеры' : fpsSource === 'user' ? 'указан вручную' : 'по видео take'}): ${inherited.join(', ')}`));
  }
  const camFrames = camOk ? cam!.timing!.frameCount : null;
  const frameCount = camFrames ?? Math.max(0, ...media.map((s) => s.frameCount ?? 0));
  for (const s of media) {
    if (camFrames != null && s.frameCount != null) {
      const d = s.frameCount - camFrames;
      if (Math.abs(d) > 1) issues.push(issue('warning', 'pass.frames.mismatch', `«${s.pass}»: ${s.frameCount} кадров, в камере ${camFrames}. Проверьте, что это одна запись`, s.rel));
      else if (d !== 0) issues.push(issue('info', 'pass.frames.off-by-one', `«${s.pass}»: ${s.frameCount} кадров, в камере ${camFrames} (разница в кадр — крайний кадр будет держаться)`, s.rel));
    }
    if (s.kind === 'video' && s.startTime && s.fps && Math.abs(s.startTime) * s.fps >= 0.5) {
      s.issues.push(issue('info', 'video.start', `Видео начинается с ${s.startTime.toFixed(3)} с в контейнере — кадр 0 take = первый кадр файла`, s.rel));
    }
  }
  const duration = fps ? frameCount / fps : 0;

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
      frameCount: cam!.timing!.frameCount, missing: cam!.timing!.missing, aspect, aspectSource, gameTime0: cam!.timing!.t0, world,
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
    } else {
      enc = { kind: 'normalized', channel: 'Y', pixelType: s.format === 'exr' ? 'unknown' : /10|prores|444/i.test(s.codec ?? '') ? '10bit' : '8bit', mode: 'radial', modeSource: 'default', scale: opts.depthScale ?? 0, clampMin: null, clampMax: null };
      if (!opts.depthScale) issues.push(issue('warning', 'depth.scale.unknown', `Глубина «${s.pass}» записана нормализованной картинкой (${s.format}): без depthValMax записи (--depth-scale) точку по ней не поставить. Лучше EXR (captureType depthF)`, s.rel));
      else issues.push(issue('info', 'depth.normalized', `Глубина «${s.pass}» нормализованная: значение × ${opts.depthScale} юнитов, точность ниже EXR`, s.rel));
    }
    if (opts.depthMode) { enc.mode = opts.depthMode; enc.modeSource = 'user'; }
    else if (!modeWarned) {
      modeWarned = true;
      issues.push(issue('info', 'depth.mode.default', 'Режим глубины в файле не записан: считаем «linear» (расстояние по лучу), как в примере HLAE для EXR. Если писали pyramidalLinear — выберите «по оси» (--depth-mode planar)', s.rel));
    }
    if (opts.depthClamp) { enc.clampMin = opts.depthClamp.min; enc.clampMax = opts.depthClamp.max; }
    depth.push({ pass: p.id, encoding: enc });
  }

  /* ── слои прекомпа ── */
  const precomp = buildPrecomp(take, passes, byId, sources, { fps, projectFps, duration, w: ref?.w ?? Math.round(1080 * aspect), h: ref?.h ?? 1080, camera, issues });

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

interface PrecompCtx { fps: number | null; projectFps: number; duration: number; w: number; h: number; camera: CameraPlan | null; issues: Issue[] }

/**
 * Порядок сведения (снизу вверх), по схеме HLAE для CS2:
 *   чёрный фон | мир | [3D-объекты] | игроки | оружие | руки → × (частицы_белые − частицы_чёрные) + частицы_чёрные → HUD.
 * Если мира нет — основа кадр «normal», а игроки/оружие/руки с альфой ложатся поверх 3D-объектов (закрывают их).
 */
function buildPrecomp(take: string, passes: PassPlan[], byId: Map<string, SourceInfo>, sources: SourceInfo[], c: PrecompCtx): PrecompPlan {
  const time = (p: PassPlan): LayerPlan['time'] => ({ clock: 'take', fps: byId.get(p.source)?.fps ?? c.fps, offsetFrames: p.offsetFrames, frameBlend: 'nearest' });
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
  for (const p of of('particles')) top.push(media(p, { blend: 'screen', note: 'частицы одним проходом: «Экран» поверх (без пары чёрный/белый точная альфа неизвестна)' }));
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
  if (c.camera) top.unshift({ id: 'camera', name: `Камера HLAE (${c.camera.source})`, kind: 'camera', role: null, source: c.camera.source, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: { clock: 'take', fps: c.camera.fps, offsetFrames: 0, frameBlend: 'nearest' }, note: 'поза ровно по кадрам записи, без сглаживания' });
  top.unshift({ id: 'anchors', name: 'Точки привязки (Null)', kind: 'null-group', role: null, source: null, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: null, note: 'пусто: добавляются Depth Pick / Triangulation' });
  for (const a of sources.filter((s) => s.kind === 'audio')) top.push({ id: `audio-${slug(a.pass)}`, name: `Звук — ${a.rel}`, kind: 'audio', role: null, source: a.id, inputs: [], fx: null, blend: 'normal', visible: true, data: false, time: { clock: 'take', fps: null, offsetFrames: 0, frameBlend: 'nearest' }, note: 'звук записи (startmovie wav) идёт от кадра 0' });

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
    layers: top, insertSlot: 'slot-3d', formula, requiresFx,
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
