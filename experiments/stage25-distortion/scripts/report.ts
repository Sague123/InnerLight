/**
 * Реальные кадры «до/после»: report/*.png + report/metrics.json.   node run.mjs report [секция…]
 * Секции: effects maps edges alpha quality presets (по умолчанию все). Кадры считает GLSL (SwiftShader — программный рендерер,
 * НЕ физический GPU), сцены — синтетические (тексты-заглушки, неон, HDR), без реальных видео и текстов песен.
 * Порядок панелей слева направо описан в README (шрифтов нет, подписей на картинках нет).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { evalExpr } from '../../../src/core/expr.js';
import { runPlanCpu } from '../src/cpu.js';
import { boxDown, crop, encodePng, hstack, newImg, upscale, vstack, type Img } from '../src/image.js';
import { psnr } from '../src/metrics.js';
import type { EffectType, ParamValues } from '../src/params.js';
import { ctxOf, planChain, planEffect, type PassDesc, type Quality } from '../src/plan.js';
import { buildPreset, launchOps, paramsAt, PRESET_IDS } from '../src/presets.js';
import { compose, makeScene, toDisplay } from '../src/scenes.js';
import { closeGpu, gpu } from '../tests/helpers.js';

const out = path.resolve(process.cwd(), 'report');
mkdirSync(out, { recursive: true });
const want = new Set(process.argv.slice(2));
const on = (s: string) => want.size === 0 || want.has(s);
const g = (await gpu())!;
const metrics: Record<string, unknown> = { renderer: g.info.renderer, note: 'SwiftShader (программный рендерер), не физический GPU' };
const save = (name: string, img: Img, alpha = false) => { writeFileSync(path.join(out, name), encodePng(img, alpha)); console.log('→', name, `${img.w}×${img.h}`); };
const run = async (passes: PassDesc[], inputs: Record<string, Img>): Promise<Img> => (await g.run(passes, inputs, [])).out;
const disp = (im: Img, down: number, exposure = 1): Img => boxDown(toDisplay(im, exposure), down);

const W = 1920, H = 1080;
const ctxF = (q: Quality = 'final') => ctxOf(W, H, q, 30);
const neon = makeScene('neon', W, H), text = makeScene('text', W, H), glass = makeScene('transparent', W, H);
const frameNeon = compose(neon.layer, neon.backdrop), frameText = compose(text.layer, text.backdrop);

/** Сетка-линейка: шахматка 120 px@1080, цветные линии, круги — геометрия искажения видна сразу. Непрозрачная, линейный свет. */
function grid(): Img {
  const im = newImg(W, H, [0, 0, 0, 1]);
  for (let row = 0; row < H; row++) for (let x = 0; x < W; x++) {
    const cx = Math.floor(x / 60), cy = Math.floor(row / 60), chk = (cx + cy) % 2 === 0;
    let v = chk ? 0.1 : 0.32; let r = v, gg = v * 1.05, b = v * 1.2;
    const lx = x % 240 < 3, ly = row % 240 < 3;
    if (lx) { r = 1.6; gg = 0.4; b = 0.2; }
    if (ly) { r = 0.2; gg = 1.0; b = 1.8; }
    const d = Math.hypot(x - 960, row - 540);
    if (Math.abs(d - 300) < 3 || Math.abs(d - 120) < 3) { r = 3; gg = 2.6; b = 0.6; }
    im.data.set([r, gg, b, 1], (row * W + x) * 4);
  }
  return im;
}
const frameGrid = grid();

const pairRow = async (type: EffectType, p: Partial<ParamValues>, src: Img, down = 3, extra: Record<string, Img> = {}, mapSize?: [number, number]) => {
  const pl = planEffect(type, p, ctxF(), { mapSize });
  return hstack([disp(src, down), disp(await run(pl.passes, { src, ...extra }), down)]);
};

if (on('effects')) {
  const rows: Img[] = [];
  const cases: [string, EffectType, Partial<ParamValues>, Img][] = [
    ['turbulent', 'turbulentDisplace', { amount: 46, scale: 220, complexity: 4, seed: 7, evolution: 3.1 }, frameNeon],
    ['wave', 'waveWarp', { amplitude: 34, wavelength: 330, direction: 20, phase: 40 }, frameText],
    ['ripple', 'ripple', { radius: 620, amplitude: 30, frequency: 9, decay: 1.4, width: 110, center: [0.45, 0.5] }, frameGrid],
    ['bulge', 'bulgePinch', { radius: 420, strength: 0.75, center: [0.5, 0.5] }, frameGrid],
    ['pinch', 'bulgePinch', { radius: 520, strength: -0.8, center: [0.5, 0.5] }, frameGrid],
    ['twirl', 'twirl', { radius: 520, angle: 260, center: [0.5, 0.5] }, frameGrid],
  ];
  for (const [name, t, p, src] of cases) { const row = await pairRow(t, p, src); save(`fx-${name}.png`, row); rows.push(row); }
  save('effects-sheet.png', vstack([hstack([rows[0]!, rows[1]!]), hstack([rows[2]!, rows[3]!]), hstack([rows[4]!, rows[5]!])], 6));
  // эволюция шума: 4 значения, тот же сид — узор плавно «течёт»
  const evo: Img[] = [];
  for (const e of [0, 0.5, 1, 1.5]) evo.push(disp(await run(planEffect('turbulentDisplace', { amount: 46, scale: 220, complexity: 4, seed: 7, evolution: e }, ctxF()).passes, { src: frameGrid }), 4));
  save('turbulent-evolution.png', hstack(evo));
  const seeds: Img[] = [];
  for (const s of [1, 2, 3, 4]) seeds.push(disp(await run(planEffect('turbulentDisplace', { amount: 46, scale: 220, complexity: 4, seed: s }, ctxF()).passes, { src: frameGrid }), 4));
  save('turbulent-seeds.png', hstack(seeds));
  const cx: Img[] = [];
  for (const c of [1, 2, 4, 8]) cx.push(disp(await run(planEffect('turbulentDisplace', { amount: 46, scale: 360, complexity: c, seed: 7 }, ctxF()).passes, { src: frameGrid }), 4));
  save('turbulent-complexity.png', hstack(cx));
}

if (on('maps')) {
  // карта: кольца + градиент (R — по x, G — по y), полупрозрачная нижняя часть (там смещения нет)
  const m = newImg(W, H, [0, 0, 0, 0]);
  for (let row = 0; row < H; row++) for (let x = 0; x < W; x++) {
    const y = H - 1 - row, d = Math.hypot(x - 960, y - 540), ring = 0.5 + 0.5 * Math.sin(d / 14), a = y < 200 ? 0.35 : 1;
    m.data.set([ring * a, (0.5 + 0.5 * Math.sin(x / 90) * Math.cos(y / 70)) * a, 0.4 * a, a], (row * W + x) * 4);
  }
  const mapDisp = disp(m, 3);
  const a = await run(planEffect('displacementMap', { amount: 40 }, ctxF(), { mapSize: [W, H] }).passes, { src: frameGrid, map: m });
  const b = await run(planEffect('displacementMap', { amount: 40, channelX: 'luma', channelY: 'none', mapFit: 'center' }, ctxF(), { mapSize: [W, H] }).passes, { src: frameText, map: m });
  save('displacement-map.png', hstack([disp(frameGrid, 3), mapDisp, disp(a, 3)]));
  // карта меньше кадра: stretch / center / tile
  const small = newImg(480, 270, [0, 0, 0, 1]);
  for (let row = 0; row < 270; row++) for (let x = 0; x < 480; x++) small.data.set([0.5 + 0.5 * Math.sin(x / 12), 0.5 + 0.5 * Math.cos(row / 12), 0.5, 1], (row * 480 + x) * 4);
  const fits: Img[] = [];
  for (const fit of ['stretch', 'center', 'tile']) fits.push(disp(await run(planEffect('displacementMap', { amount: 50, mapFit: fit }, ctxF(), { mapSize: [480, 270] }).passes, { src: frameGrid, map: small }), 4));
  save('displacement-fit.png', hstack(fits));
  save('displacement-text.png', hstack([disp(frameText, 3), disp(b, 3)]));
}

if (on('edges')) {
  const bd = neon.backdrop, edges: Img[] = [];
  for (const edge of ['clamp', 'mirror', 'transparent', 'wrap']) {
    // сильная волна сдвигает содержимое за границу; прозрачные края видны на фоне-шахматке слоя
    const lay = await run(planEffect('waveWarp', { amplitude: 120, wavelength: 900, direction: 90, phase: 0, edge, displacement: 'longitudinal' }, ctxF()).passes, { src: makeLayerGrid() });
    edges.push(disp(edge === 'transparent' ? compose(lay, bd) : lay, 4));
  }
  save('edges.png', hstack(edges));
}
function makeLayerGrid(): Img {            // слой с полупрозрачным фоном и яркой рамкой — края искажения заметны
  const im = newImg(W, H, [0, 0, 0, 0]);
  for (let row = 0; row < H; row++) for (let x = 0; x < W; x++) {
    const edge = x < 24 || x >= W - 24 || row < 24 || row >= H - 24, chk = (Math.floor(x / 90) + Math.floor(row / 90)) % 2 === 0;
    const a = edge ? 1 : chk ? 0.85 : 0.55, c: [number, number, number] = edge ? [3, 2.4, 0.5] : chk ? [0.2, 0.6, 1] : [1, 0.4, 0.3];
    im.data.set([c[0] * a, c[1] * a, c[2] * a, a], (row * W + x) * 4);
  }
  return im;
}

if (on('alpha')) {
  const layer = glass.layer, bd = glass.backdrop, rows: Img[] = [];
  const m: Record<string, unknown> = {};
  const alphaCases: [string, EffectType, Partial<ParamValues>][] = [['turbulent', 'turbulentDisplace', { amount: 40, scale: 140, complexity: 4, seed: 3 }], ['ripple', 'ripple', { radius: 420, amplitude: 22, frequency: 12, decay: 0.8, center: [0.5, 0.5] }], ['twirl', 'twirl', { radius: 420, angle: 220 }]];
  for (const [name, t, p] of alphaCases) {
    const o = await run(planEffect(t, p, ctxF()).passes, { src: layer });
    let nan = 0, minA = 1, maxA = 0, maxRgb = 0; for (let i = 0; i < o.data.length; i++) if (!Number.isFinite(o.data[i]!)) nan++;
    for (let i = 0; i < W * H; i++) { minA = Math.min(minA, o.data[i * 4 + 3]!); maxA = Math.max(maxA, o.data[i * 4 + 3]!); maxRgb = Math.max(maxRgb, o.data[i * 4]!, o.data[i * 4 + 1]!, o.data[i * 4 + 2]!); }
    let inMax = 0; for (let i = 0; i < W * H; i++) inMax = Math.max(inMax, layer.data[i * 4]!, layer.data[i * 4 + 1]!, layer.data[i * 4 + 2]!);
    m[name] = { nan, alphaRange: [minA, maxA], rgbMax: maxRgb, rgbMaxInput: inMax };
    const alphaGray = (im: Img) => { const o2 = newImg(im.w, im.h, [0, 0, 0, 1]); for (let i = 0; i < im.w * im.h; i++) { const a = im.data[i * 4 + 3]!; o2.data.set([a, a, a, 1], i * 4); } return o2; };
    rows.push(hstack([disp(compose(layer, bd), 4), disp(compose(o, bd), 4), boxDown(alphaGray(layer), 4), boxDown(alphaGray(o), 4)]));
  }
  metrics.alpha = m;
  save('alpha.png', vstack(rows));
}

if (on('quality')) {
  // мелкая шахматка 2 px: Pinch сжимает её, без подвыборок — муар; финал — гладко. Показываем фрагмент ×3
  const chk = newImg(W, H, [0, 0, 0, 1]);
  for (let row = 0; row < H; row++) for (let x = 0; x < W; x++) { const v = (Math.floor(x / 2) + Math.floor(row / 2)) % 2 === 0 ? 1.5 : 0.15; chk.data.set([v, v, v, 1], (row * W + x) * 4); }
  const p = { radius: 700, strength: -1, center: [0.5, 0.5] as [number, number] };
  const q: Record<string, Img> = {};
  for (const quality of ['draft', 'preview', 'final'] as Quality[]) q[quality] = await run(planEffect('bulgePinch', p, ctxF(quality)).passes, { src: chk });
  const ref = await run((() => { const pl = planEffect('bulgePinch', p, ctxF('final')); pl.passes[0]!.uniforms.uAA = 3; return pl.passes; })(), { src: chk });
  const view = (im: Img) => upscale(toDisplay(crop(im, 760, 420, 260, 180)), 3);
  save('quality.png', hstack([view(q.preview!), view(q.final!)]));
  metrics.quality = { pinchChecker: { previewVsFinalPsnrDb: psnr(q.preview!, q.final!, 1.5), draftEqualsPreview: Buffer.from(q.draft!.data.buffer).equals(Buffer.from(q.preview!.data.buffer)) }, finalAa: planEffect('bulgePinch', p, ctxF('final')).aa };
  void ref;
  // Turbulent 8 октав: превью (4 октавы) против финала
  const tp = { amount: 60, scale: 260, complexity: 8, seed: 5 };
  const a = await run(planEffect('turbulentDisplace', tp, ctxF('final')).passes, { src: frameNeon }), b = await run(planEffect('turbulentDisplace', tp, ctxF('preview')).passes, { src: frameNeon });
  (metrics.quality as Record<string, unknown>).turbulent8 = { previewVsFinalPsnrDb: psnr(a, b, 4) };
  save('quality-turbulent.png', hstack([disp(b, 3), disp(a, 3)]));
}

if (on('presets')) {
  const hitAt = 1;
  const mk = (id: string) => {
    const b = buildPreset(id), l = launchOps(b, b.continuous ? [] : [{ marker: 'k', at: hitAt }]);
    return (t: number) => paramsAt(b, l, t, (r) => ('s' in r ? r.s : 'marker' in r ? hitAt + r.offset : NaN), (e, tt, v) => evalExpr(e, { value: v as number | number[], t: tt, real: tt, local: tt, dur: 10, bpm: 120, downbeat: 0, beatsPerBar: 4, fps: 30, seed: 0, events: () => [], marker: () => NaN, noise: () => 0 }));
  };
  const frame = async (id: string, t: number, src: Img) => run(planChain(mk(id)(t) as never, ctxF()).passes, { src });
  const strips: Record<string, [number[], Img]> = {
    'heat-haze': [[0.5, 1.0, 1.5, 2.0], frameText],
    shockwave: [[hitAt + 0.05, hitAt + 0.15, hitAt + 0.3, hitAt + 0.5], frameGrid],
    'liquid-warp': [[0, 1, 2, 3], frameNeon],
    'beat-distortion': [[hitAt + 0.02, hitAt + 0.06, hitAt + 0.15, hitAt + 0.3], frameText],
    'lens-warp': [[0], frameGrid],
  };
  const pm: Record<string, unknown> = {};
  for (const [id, [times, src]] of Object.entries(strips)) {
    const panels: Img[] = [disp(src, 4)];
    for (const t of times) panels.push(disp(await frame(id, t, src), 4));
    save(`preset-${id}.png`, hstack(panels));
    // насколько заметен эффект: PSNR к исходнику в первой точке (меньше — заметнее)
    pm[id] = times.map((t) => 0).length ? { psnrToOriginalDb: await Promise.all(times.map(async (t) => +psnr(src, await frame(id, t, src), 4).toFixed(1))), times } : {};
  }
  metrics.presets = pm;
  // интенсивность Lens Warp: 0.5 / 1 / 1.5
  const lens: Img[] = [disp(frameGrid, 4)];
  for (const k of [0.5, 1, 1.5]) lens.push(disp(await run(planChain(buildPreset('lens-warp', { intensity: k }).preset.items as never, ctxF()).passes, { src: frameGrid }), 4));
  save('preset-lens-warp-intensity.png', hstack(lens));
}

writeFileSync(path.join(out, 'metrics.json'), JSON.stringify(metrics, null, 2));
await closeGpu();
void runPlanCpu;
