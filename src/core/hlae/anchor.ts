/**
 * Точки привязки (3D Null) по записи HLAE.
 *
 * Depth Pick — один кадр: пиксель + глубина + камера → точка. Проверяется граница диапазона, край объекта (разброс глубины),
 * что глубина и камера — ровно этого кадра (пропуск не подменяется соседом), и, если дать соседние кадры, — держится ли
 * точка на них (движущийся объект её не пройдёт). Режим и масштаб глубины в файле не записаны: пока человек их не
 * подтвердил или они не проверены референсом (соседние кадры отличают верную кодировку от неверной; точка триангуляции),
 * точка — предварительная: уверенность не выше «low».
 * Triangulation — одна статичная точка, отмеченная на 2+ кадрах с движением камеры, без глубины: пересечение лучей
 * (наименьшие квадраты) + уточнение по ошибке репроекции. Чистое вращение камеры и почти параллельные лучи — вырожденный базис.
 *
 * Не реконструкция карты и не трекинг: одна неподвижная точка мира на один Null.
 */
import { DEFAULT_WORLD, pixelRaySource, projectSource, sourceDirToThree, sourceToThree, type SourceCamera, type Viewport, type WorldTransform } from './coords.js';
import { edgeScore, encodingConfirmed, sampleDepth, sampleDepthBilinear, surfaceNormal, unprojectSource, type DepthEncoding, type DepthFrame } from './depth.js';
import { issue, type Issue } from './issues.js';
import { DEG, dist, dot, len, norm, solve3, sub, symEigenvalues, type Vec3 } from './math.js';

export type ConfidenceLabel = 'high' | 'medium' | 'low' | 'rejected';

export interface AnchorNull {
  kind: 'hlae.anchor';
  name: string;
  method: 'depth-pick' | 'triangulation';
  /** Точка в Source, юниты. */
  source: Vec3;
  /** Точка в сцене InnerLight, метры. */
  position: Vec3;
  /** Нормаль поверхности в сцене (только Depth Pick, если поверхность ровная). */
  normal: Vec3 | null;
  /** Кадры записи, на которых точка задана. */
  frames: number[];
  reprojection: { rmsPx: number; maxPx: number; perView: number[] };
  /** Depth Pick: относительная разница «ожидаемая глубина / глубина в кадре» на проверочных кадрах. */
  consistency: { frame: number; relDepthError: number }[];
  /**
   * Depth Pick: чем подтверждена кодировка глубины (режим, масштаб). user — человеком; reference — совпала с точкой
   * триангуляции, а неверные варианты — нет; frames — на проверочных кадрах сходится только она; unconfirmed — нет.
   * Триангуляция — null (глубина не используется).
   */
  encodingCheck: { status: 'user' | 'reference' | 'frames' | 'unconfirmed'; detail: string } | null;
  /** Оценка ошибки положения, метры (≈1σ по худшему направлению). */
  uncertainty: number;
  confidence: number;
  label: ConfidenceLabel;
  issues: Issue[];
  /** Предложение слоя для InnerLight: редактируемый Null, к нему привязываются текст, объект, свет, эмиттер (parent). */
  layer: { type: 'null'; name: string; params: { position: Vec3; rotation: Vec3; scale: number } };
}

const label = (c: number, issues: Issue[]): ConfidenceLabel =>
  issues.some((i) => i.level === 'error') ? 'rejected' : c >= 0.7 ? 'high' : c >= 0.4 ? 'medium' : 'low';
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

function makeNull(name: string, method: AnchorNull['method'], source: Vec3, world: WorldTransform, rest: Omit<AnchorNull, 'kind' | 'name' | 'method' | 'source' | 'position' | 'layer' | 'label'>): AnchorNull {
  const position = sourceToThree(source, world);
  const confidence = rest.issues.some((i) => i.level === 'error') ? 0 : clamp01(rest.confidence);
  return {
    kind: 'hlae.anchor', name, method, source, position, ...rest, confidence, label: label(confidence, rest.issues),
    layer: { type: 'null', name, params: { position, rotation: [0, 0, 0], scale: 1 } },
  };
}

/* ───────────── Depth Pick ───────────── */

export interface DepthPickInput {
  name?: string;
  frame: number;
  camera: SourceCamera;
  px: number;
  py: number;
  depth: DepthFrame;
  encoding: DepthEncoding;
  viewport: Viewport;
  world?: WorldTransform;
  /** Другие кадры с глубиной: проверить, что точка на них на своём месте (статичная поверхность) и кодировку. */
  verify?: { frame: number; camera: SourceCamera; depth: DepthFrame }[];
  /**
   * Какой кадр глубины реально прочитан. held — кадр пропущен в записи и показан соседний: глубина не от этой камеры,
   * точку не ставим.
   */
  depthRef?: { index: number; held: boolean; heldFrom: number | null };
  /** Поза камеры взята с соседнего кадра (строки .cam нет). */
  cameraHeld?: boolean;
  /** Человек подтвердил кодировку глубины для этой точки. */
  confirmed?: boolean;
  /** Опорная точка (Source, юниты; например, триангуляция того же места) и её неопределённость, юниты. */
  reference?: { point: Vec3; uncertainty: number };
}

/** Квант значения глубины: половина шага мантиссы (half — 11 бит, float — 24). */
const quantum = (v: number, enc: DepthEncoding) =>
  enc.pixelType === 'half' ? Math.abs(v) * 2 ** -11 : enc.pixelType === 'float' ? Math.abs(v) * 2 ** -24
    : enc.pixelType === '10bit' ? enc.scale / 1024 / 2 : enc.pixelType === '8bit' ? enc.scale / 256 / 2 : Math.abs(v) * 1e-3;

/** Относительный квант значения глубины. */
const relQuantum = (enc: DepthEncoding) => (enc.pixelType === 'half' ? 2 ** -11 : enc.pixelType === 'float' ? 2 ** -24 : 1e-3);

export function depthPick(inp: DepthPickInput): AnchorNull {
  const world = inp.world ?? DEFAULT_WORLD;
  const issues: Issue[] = [];
  const s = sampleDepth(inp.depth, inp.encoding, inp.px, inp.py, inp.viewport);
  const name = inp.name ?? `Точка (глубина, кадр ${inp.frame})`;
  const empty = { frames: [inp.frame], normal: null, reprojection: { rmsPx: 0, maxPx: 0, perView: [0] }, consistency: [], encodingCheck: null, uncertainty: Infinity, confidence: 0 };
  if (inp.depthRef?.held) {
    issues.push(issue('error', 'depth.frame.missing', `Кадра глубины ${inp.depthRef.heldFrom} нет в записи (вместо него держится ${inp.depthRef.index}): глубина с другого кадра при камере этого дала бы неверную точку. Выберите соседний кадр`));
    return makeNull(name, 'depth-pick', [NaN, NaN, NaN], world, { ...empty, issues });
  }
  if (inp.cameraHeld) {
    issues.push(issue('error', 'depth.camera.missing', 'Строки камеры для этого кадра нет в .cam (держится предыдущая поза): точка по глубине с чужой позой была бы неверной. Выберите соседний кадр'));
    return makeNull(name, 'depth-pick', [NaN, NaN, NaN], world, { ...empty, issues });
  }
  if (!s.valid) {
    issues.push(issue('error', s.clamped ? 'depth.clamped' : 'depth.invalid', `Нельзя поставить точку: ${s.reason}`));
    return makeNull(name, 'depth-pick', [NaN, NaN, NaN], world, { ...empty, issues });
  }
  let confidence = 1;
  let unc = quantum(s.value, inp.encoding);
  if (inp.encoding.kind === 'normalized') {
    issues.push(issue('warning', 'depth.normalized', 'Глубина из нормализованного видео: точность ограничена разрядностью, лучше EXR (depthF)'));
    confidence *= 0.7;
  }
  const edge = edgeScore(inp.camera, inp.depth, inp.encoding, inp.px, inp.py, inp.viewport);
  if (edge > 0.01) {
    issues.push(issue('warning', 'depth.edge', `Точка на краю объекта (скачок глубины у соседних пикселей ${(Math.min(edge, 1) * 100).toFixed(0)} %): сдвиньте на ровную поверхность`));
    confidence *= 0.35;
    unc += Math.min(edge, 1) * s.value * 0.5;
  }
  // гипотезы кодировки: принятая и неверные варианты (другой режим, масштаб ±10 %)
  const vp = inp.viewport, enc = inp.encoding;
  const other = enc.mode === 'radial' ? 'planar' : 'radial';
  const hyp = (mode: DepthEncoding['mode'], k: number) => {
    const P = unprojectSource(inp.camera, inp.px, inp.py, s.value * k, mode, vp);
    const errs: { frame: number; rel: number }[] = [];
    for (const v of inp.verify ?? []) {
      const p = projectSource(v.camera, P, vp);
      if (!p || p.x < 0 || p.y < 0 || p.x >= vp.w || p.y >= vp.h) continue;
      const m = sampleDepthBilinear(v.depth, enc, p.x, p.y, vp);
      if (!Number.isFinite(m)) continue;
      const expected = mode === 'planar' ? p.depth : dist(P, v.camera.position);
      errs.push({ frame: v.frame, rel: Math.abs(m * k - expected) / expected });
    }
    return { P, errs, max: errs.length ? Math.max(...errs.map((e) => e.rel)) : NaN, mode, k };
  };
  const h0 = hyp(enc.mode, 1);
  const src = h0.P;
  const alts = [hyp(other, 1), hyp(enc.mode, 1.1), hyp(enc.mode, 0.9)];
  const posTol = Math.max(unc, 0.5); // юниты: смещение меньше этого — вариант не важен
  const altName = (a: (typeof alts)[number]) => a.mode !== enc.mode ? `режим «${a.mode === 'radial' ? 'по лучу' : 'по оси'}»` : `масштаб ×${a.k}`;

  // проверка по другим кадрам: точка должна попадать в ту же глубину
  const consistency: AnchorNull['consistency'] = h0.errs.map((e) => ({ frame: e.frame, relDepthError: e.rel }));
  const checked = h0.errs.length, failed = h0.errs.filter((e) => e.rel > 0.03).length;
  const better = alts.find((a) => a.errs.length === checked && a.max <= 0.01);
  if (checked && failed) {
    if (better) issues.push(issue('warning', 'depth.encoding.suspect', `Точка не держится на ${failed} из ${checked} проверочных кадров при принятой кодировке, но сходится при ${altName(better)} — проверьте режим/масштаб глубины записи`));
    else issues.push(issue('warning', 'depth.unstable', `Точка не держится на ${failed} из ${checked} проверочных кадров: похоже на движущийся объект (игрок) или край`));
    confidence *= failed === checked ? 0.15 : 0.5;
  } else if (!checked && inp.verify?.length) {
    issues.push(issue('info', 'depth.unverified', 'Проверочные кадры не видят точку — проверка по времени не выполнена'));
  }

  // чем подтверждена кодировка
  const matters = alts.filter((a) => dist(a.P, src) > posTol);
  let check: NonNullable<AnchorNull['encodingCheck']>;
  if (inp.confirmed || encodingConfirmed(enc)) {
    check = { status: 'user', detail: 'режим и масштаб глубины подтверждены человеком' };
  } else {
    let byRef: string | null = null;
    if (inp.reference) {
      const tol = Math.max(3 * inp.reference.uncertainty, posTol);
      const d0 = dist(src, inp.reference.point);
      if (d0 > tol) {
        issues.push(issue('warning', 'depth.reference.mismatch', `Точка по глубине в ${(d0 * world.metersPerUnit).toFixed(2)} м от опорной (допуск ${(tol * world.metersPerUnit).toFixed(2)} м): кодировка глубины или опорная точка неверны`));
        confidence *= 0.3;
      } else if (matters.every((a) => dist(a.P, inp.reference!.point) > tol)) {
        byRef = `совпала с опорной точкой (${(d0 * world.metersPerUnit).toFixed(3)} м), неверные варианты — нет`;
      }
    }
    // шум: остаток верной гипотезы и квант формата; неверный вариант должен промахиваться заметно сильнее
    const noise = Math.max(h0.max, relQuantum(enc), 1e-5);
    const byFrames = checked > 0 && h0.max <= 0.01 && matters.every((a) => a.errs.length > 0 && a.max >= 5 * noise);
    if (byRef) check = { status: 'reference', detail: byRef };
    else if (byFrames) check = { status: 'frames', detail: `на ${checked} проверочных кадрах сходится только принятая кодировка (${(h0.max * 100).toFixed(2)} %)` };
    else check = { status: 'unconfirmed', detail: 'режим/масштаб глубины не подтверждены' };
  }
  if (check.status === 'unconfirmed') {
    const shift = Math.max(0, ...alts.map((a) => dist(a.P, src)));
    issues.push(issue('warning', 'depth.unconfirmed',
      `Кодировка глубины не подтверждена (режим ${enc.modeSource === 'user' ? 'задан' : `взят «${enc.mode === 'radial' ? 'linear, по лучу' : 'pyramidalLinear, по оси'}»`}, масштаб ${enc.scaleSource === 'user' ? 'задан' : enc.scaleSource === 'assumed' ? '1 юнит по документации' : 'неизвестен'}): при другой точка сместится до ${(shift * world.metersPerUnit).toFixed(2)} м. Точка предварительная — подтвердите кодировку или проверьте по другим кадрам / триангуляции`));
    confidence = Math.min(confidence, 0.35);
  }

  const n = surfaceNormal(inp.camera, inp.depth, inp.encoding, inp.px, inp.py, inp.viewport);
  return makeNull(name, 'depth-pick', src, world, {
    frames: [inp.frame],
    normal: n ? sourceDirToThree(n) : null,
    reprojection: { rmsPx: 0, maxPx: 0, perView: [0] },
    consistency, encodingCheck: check,
    uncertainty: unc * world.metersPerUnit,
    confidence, issues,
  });
}

/* ───────────── Triangulation ───────────── */

export interface TriView { frame: number; camera: SourceCamera; px: number; py: number }
export interface TriangulateInput {
  name?: string;
  views: TriView[];
  viewport: Viewport;
  world?: WorldTransform;
  /** Ожидаемая точность клика, пиксели (по умолчанию 0.5). */
  pixelSigma?: number;
}

type Sym3 = [number, number, number, number, number, number, number, number, number];

function reproj(views: TriView[], X: Vec3, vp: Viewport): number[] | null {
  const out: number[] = [];
  for (const v of views) {
    const p = projectSource(v.camera, X, vp);
    if (!p) return null;
    out.push(p.x - v.px, p.y - v.py);
  }
  return out;
}

export function triangulate(inp: TriangulateInput): AnchorNull {
  const world = inp.world ?? DEFAULT_WORLD;
  const vp = inp.viewport;
  const issues: Issue[] = [];
  const name = inp.name ?? `Точка (триангуляция, ${inp.views.length} кадр.)`;
  const frames = inp.views.map((v) => v.frame);
  const fail = (code: string, msg: string) => {
    issues.push(issue('error', code, msg));
    return makeNull(name, 'triangulation', [NaN, NaN, NaN], world, { frames, normal: null, reprojection: { rmsPx: NaN, maxPx: NaN, perView: [] }, consistency: [], encodingCheck: null, uncertainty: Infinity, confidence: 0, issues });
  };
  if (inp.views.length < 2) return fail('tri.views', 'Нужна одна и та же точка минимум на двух кадрах');
  if (new Set(frames).size < frames.length) issues.push(issue('warning', 'tri.same-frame', 'Один и тот же кадр отмечен дважды'));
  let baseline = 0;
  for (const a of inp.views) for (const b of inp.views) baseline = Math.max(baseline, dist(a.camera.position, b.camera.position));
  if (baseline < 1e-3) return fail('tri.no-translation', 'Камера между кадрами не сдвигалась (только поворот или стоит): глубину по таким кадрам не найти. Возьмите кадры дальше друг от друга');

  // пересечение лучей: Σ (I − d dᵀ) X = Σ (I − d dᵀ) C
  const A: Sym3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b: Vec3 = [0, 0, 0];
  for (const v of inp.views) {
    const d = norm(pixelRaySource(v.camera, v.px, v.py, vp));
    const C = v.camera.position;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const m = (i === j ? 1 : 0) - d[i]! * d[j]!;
      A[i * 3 + j]! += m;
      b[i]! += m * C[j]!;
    }
  }
  const ev = symEigenvalues(A);
  if (ev[0] < 1e-7 * inp.views.length) return fail('tri.degenerate', 'Лучи почти параллельны (вырожденный базис): камера двигалась вдоль взгляда на точку или слишком мало. Возьмите кадры с боковым смещением');
  let X = solve3(A, b);
  if (!X) return fail('tri.degenerate', 'Система для пересечения лучей вырождена');

  // уточнение Гаусса — Ньютона по ошибке репроекции (пиксели)
  let r = reproj(inp.views, X, vp);
  if (!r) return fail('tri.behind', 'Точка пересечения лучей оказалась за камерой на одном из кадров: отметки не про одну и ту же точку');
  let JtJ: Sym3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let it = 0; it < 12; it++) {
    const h = Math.max(1e-3, len(sub(X, inp.views[0]!.camera.position)) * 1e-6);
    const J: number[][] = [];
    for (let k = 0; k < 3; k++) {
      const Xp: Vec3 = [...X]; Xp[k]! += h;
      const rp = reproj(inp.views, Xp, vp);
      if (!rp) return fail('tri.behind', 'Точка ушла за камеру при уточнении');
      J.push(rp.map((v, i) => (v - r![i]!) / h));
    }
    JtJ = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const g: Vec3 = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) JtJ[i * 3 + j] = J[i]!.reduce((s, v, n) => s + v * J[j]![n]!, 0);
      g[i] = J[i]!.reduce((s, v, n) => s + v * r![n]!, 0);
    }
    const step = solve3(JtJ, [-g[0], -g[1], -g[2]]);
    if (!step) break;
    const Xn: Vec3 = [X[0] + step[0], X[1] + step[1], X[2] + step[2]];
    const rn = reproj(inp.views, Xn, vp);
    if (!rn) break;
    const sse = (a: number[]) => a.reduce((s, v) => s + v * v, 0);
    if (sse(rn) > sse(r)) break;
    X = Xn; r = rn;
    if (len(step) < 1e-9 * (1 + len(X))) break;
  }

  const perView = inp.views.map((_, i) => Math.hypot(r![2 * i]!, r![2 * i + 1]!));
  const rms = Math.sqrt(perView.reduce((s, v) => s + v * v, 0) / perView.length);
  const maxPx = Math.max(...perView);
  // параллакс: наибольший угол между лучами в найденной точке
  let parallax = 0;
  for (const a of inp.views) for (const c of inp.views) {
    const u = norm(sub(X, a.camera.position)), w = norm(sub(X, c.camera.position));
    parallax = Math.max(parallax, Math.acos(Math.max(-1, Math.min(1, dot(u, w)))) / DEG);
  }
  // ковариация: σ² (JᵀJ)⁻¹, σ — по остаткам, не меньше точности клика
  const n = inp.views.length;
  const sigma = Math.max(inp.pixelSigma ?? 0.5, n > 2 ? rms * Math.sqrt((2 * n) / (2 * n - 3)) : 0);
  const evJ = symEigenvalues(JtJ);
  const unc = evJ[0] > 0 ? sigma / Math.sqrt(evJ[0]) : Infinity;
  const range = len(sub(X, inp.views[0]!.camera.position));

  let confidence = 1;
  if (parallax < 0.2) { issues.push(issue('error', 'tri.degenerate', `Угол между лучами ${parallax.toFixed(2)}° — слишком мал, глубина не определена`)); }
  else if (parallax < 2) { issues.push(issue('warning', 'tri.weak-parallax', `Малый угол между лучами (${parallax.toFixed(1)}°): глубина неточна. Возьмите кадры с большим сдвигом камеры`)); confidence *= parallax / 2; }
  if (rms > 2) {
    const worst = perView.indexOf(maxPx);
    issues.push(issue('warning', 'tri.residual', `Ошибка репроекции ${rms.toFixed(1)} px (худший кадр ${frames[worst]}: ${maxPx.toFixed(1)} px). Точка двигалась или отмечена неточно`));
    confidence *= clamp01(1 - (rms - 2) / 6);
  }
  if (unc / range > 0.05) { issues.push(issue('warning', 'tri.uncertain', `Неуверенная глубина: ±${(unc * world.metersPerUnit).toFixed(2)} м на расстоянии ${(range * world.metersPerUnit).toFixed(1)} м`)); confidence *= 0.5; }
  confidence *= clamp01(parallax / 5) * 0.5 + 0.5;

  return makeNull(name, 'triangulation', X, world, {
    frames, normal: null,
    reprojection: { rmsPx: rms, maxPx, perView },
    consistency: [], encodingCheck: null,
    uncertainty: unc * world.metersPerUnit,
    confidence, issues,
  });
}
