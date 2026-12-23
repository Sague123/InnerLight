/**
 * Реальные кадры «до/после» и последовательности ударов: report/*.png + report/metrics.json.   node run.mjs report [секция…]
 * Секции: shake punch blur transparent border motionblur presets (по умолчанию все). Кадры считает GLSL (SwiftShader — программный рендерер,
 * НЕ физический GPU), сцены — синтетические (тексты-заглушки, неон, HDR), без реальных видео и текстов песен.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { evalKeys, type TimeRef } from '../src/bind.js';
import { runPlanCpu } from '../src/cpu.js';
import { boxDown, encodePng, hstack, newImg, vstack, type Img } from '../src/image.js';
import { peakOf, psnr } from '../src/metrics.js';
import { motionWorld, timeMaps } from '../src/motion-scene.js';
import type { ParamValues } from '../src/params.js';
import { ctxOf, planDirectionalBlur, planMotionBlur, planRadialBlur, planShake, planVectorMotionBlur, planZoomPunch, type PassDesc } from '../src/plan.js';
import { buildPreset, launchOps } from '../src/presets.js';
import { compose, makeScene, toDisplay } from '../src/scenes.js';
import { shutterWindow } from '../src/shutter.js';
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
const label = (im: Img): Img => im;            // подписи — в README (шрифтов нет): порядок панелей слева направо описан там

const W = 1920, H = 1080;
const text = makeScene('text', W, H), neon = makeScene('neon', W, H);
const frameText = compose(text.layer, text.backdrop), frameNeon = compose(neon.layer, neon.backdrop);

if (on('shake')) {
  const cont = await run(planShake({ time: 3.17, amount: 46, rotation: 2.5, frequency: 7, seed: 4, edge: 'overscan' }, ctxOf(W, H)).passes, { src: frameText });
  const imp = await run(planShake({ mode: 'impact', time: 0.012, amount: 90, rotation: 3, frequency: 10, attack: 0, decay: 0.3, shutter: 270, samples: 24, edge: 'overscan', seed: 2 }, ctxOf(W, H, 'final', 24)).passes, { src: frameText });
  save('shake.png', hstack([disp(frameText, 3), disp(cont, 3), disp(imp, 3)]));
  // последовательность удара: 24 fps, кадры 0…7 от удара
  const seq: Img[] = [];
  for (let f = 0; f < 8; f++) seq.push(disp(await run(planShake({ mode: 'impact', time: f / 24, amount: 90, rotation: 3, frequency: 10, attack: 0, decay: 0.3, shutter: 180, samples: 16, edge: 'overscan', seed: 2 }, ctxOf(W, H, 'final', 24)).passes, { src: frameNeon }), 3));
  save('shake-sequence.png', vstack([hstack(seq.slice(0, 4)), hstack(seq.slice(4))]));
  // непрерывная тряска: 12 кадров подряд на 24 fps и на 60 fps в одном моменте (должны совпасть)
  const a = await run(planShake({ time: 5, amount: 40, rotation: 2, shutter: 0, edge: 'overscan' }, ctxOf(W, H, 'final', 24)).passes, { src: frameNeon });
  const b = await run(planShake({ time: 5, amount: 40, rotation: 2, shutter: 0, edge: 'overscan' }, ctxOf(W, H, 'final', 144)).passes, { src: frameNeon });
  let d = 0; for (let i = 0; i < a.data.length; i++) d = Math.max(d, Math.abs(a.data[i]! - b.data[i]!));
  metrics.shakeFpsIndependence = { maxDiff24vs144fps: d };
}

if (on('punch')) {
  const ages = [-0.05, 0, 0.02, 0.05, 0.1, 0.2, 0.35, 0.7], seq: Img[] = [];
  const p = { strength: 0.35, attack: 0.05, decay: 0.3, overshoot: 0.45, rotation: 3, center: [0.5, 0.5], shutter: 180, samples: 64, edge: 'overscan' };
  for (const age of ages) seq.push(disp(await run(planZoomPunch({ ...p, time: age }, ctxOf(W, H, 'final', 24)).passes, { src: frameText }), 3));
  save('punch-sequence.png', vstack([hstack(seq.slice(0, 4)), hstack(seq.slice(4))]));
  const nb = await run(planZoomPunch({ ...p, time: 0.03, shutter: 0 }, ctxOf(W, H)).passes, { src: frameNeon }), bl = await run(planZoomPunch({ ...p, time: 0.03, shutter: 360, samples: 32 }, ctxOf(W, H, 'final', 30)).passes, { src: frameNeon });
  save('punch-blur.png', hstack([disp(frameNeon, 3), disp(nb, 3), disp(bl, 3)]));
}

if (on('blur')) {
  const dir = async (p: Partial<ParamValues>) => disp(await run(planDirectionalBlur(p, ctxOf(W, H)).passes, { src: frameNeon }), 3);
  save('blur-directional.png', hstack([disp(frameNeon, 3), await dir({ length: 140, angle: 0, samples: 96 }), await dir({ length: 360, angle: 32, samples: 128, profile: 'triangle' }), await dir({ length: 360, angle: 32, samples: 16 })]));
  const rad = async (p: Partial<ParamValues>) => disp(await run(planRadialBlur(p, ctxOf(W, H)).passes, { src: frameNeon }), 3);
  save('blur-radial.png', hstack([disp(frameNeon, 3), await rad({ zoom: 0.35, samples: 96 }), await rad({ zoom: 0, spin: 14, samples: 96 }), await rad({ zoom: 0.5, spin: 10, inner: 220, samples: 96 })]));
}

if (on('transparent') || on('border')) {
  // прозрачный слой с HDR: correct premultiplied vs «наивный» straight-размытие (цвет и альфа размываются раздельно, прозрачные пиксели чёрные)
  const layer = neon.layer;
  const checker = newImg(W, H, [0, 0, 0, 1]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = ((x >> 5) + (y >> 5)) & 1 ? 0.08 : 0.2; checker.data.set([c, c, c, 1], (y * W + x) * 4); }
  const ours = await run(planDirectionalBlur({ length: 220, angle: 20, samples: 128, edge: 'transparent' }, ctxOf(W, H)).passes, { src: layer });
  const straight = newImg(W, H, [0, 0, 0, 0]);                              // layer → straight (rgb/a)
  for (let i = 0; i < W * H; i++) { const a = layer.data[i * 4 + 3]!; if (a > 0) for (let c = 0; c < 3; c++) straight.data[i * 4 + c] = layer.data[i * 4 + c]! / a; straight.data[i * 4 + 3] = a; }
  const naiveS = await run(planDirectionalBlur({ length: 220, angle: 20, samples: 128, edge: 'transparent' }, ctxOf(W, H)).passes, { src: straight });
  const naive = newImg(W, H, [0, 0, 0, 0]);                                  // «straight» результат → композит как straight: rgb·a
  for (let i = 0; i < W * H; i++) { const a = naiveS.data[i * 4 + 3]!; for (let c = 0; c < 3; c++) naive.data[i * 4 + c] = naiveS.data[i * 4 + c]! * a; naive.data[i * 4 + 3] = a; }
  save('blur-transparent.png', hstack([disp(compose(layer, checker), 3), disp(compose(ours, checker), 3), disp(compose(naive, checker), 3)]));
  // метрика: минимальная яркость/альфа-отношение на краю ореола (должна быть ≈ яркости источника, а у наивного — ниже)
  let worstOurs = 0, worstNaive = 0, n = 0;
  for (let i = 0; i < W * H; i++) { const a = ours.data[i * 4 + 3]!; if (a > 0.02 && a < 0.5) { n++; const o = ours.data[i * 4 + 1]! / a, nv = naive.data[i * 4 + 1]! / Math.max(a, 1e-6); worstOurs += o; worstNaive += nv; } }
  metrics.haloEdgeMeanGreen = { premultiplied: worstOurs / n, naiveStraight: worstNaive / n, edgePixels: n };

  // границы кадра: яркий объект на краю + горизонтальный блюр; три режима
  const edgeObj = newImg(W, H, [0, 0, 0, 0]);
  for (let y = 380; y < 700; y++) for (let x = 0; x < 260; x++) { const a = Math.min(1, (260 - x) / 40); edgeObj.data.set([14 * a, 9 * a, 3 * a, a], (y * W + x) * 4); }
  const panel = async (edge: string) => disp(compose(await run(planDirectionalBlur({ length: 300, angle: 0, samples: 128, edge }, ctxOf(W, H)).passes, { src: edgeObj }), checker), 3);
  save('blur-border.png', hstack([disp(compose(edgeObj, checker), 3), await panel('clamp'), await panel('mirror'), await panel('transparent')]));
}

if (on('motionblur')) {
  const w = 960, h = 540, fps = 24, t = 0.5, ctx = ctxOf(w, h, 'final', fps);
  const world = motionWorld({ x0: -300, vx: 2400, omega: 720 });
  const bd = makeScene('text', w, h).backdrop, over = (l: Img) => toDisplay(compose(l, bd), 1);
  const rend = (tt: number) => world.frame(tt, w, h);
  const sharp = rend(t);
  const plan = planMotionBlur({ samples: 32 }, ctx, t);
  const inputs: Record<string, Img> = {};
  plan.frameInputs.forEach((id, k) => { inputs[id] = rend(plan.samples.times[k]!); });
  const temporal = runPlanCpu(plan.passes, inputs);       // накопление N кадров — CPU-эталон (на GPU оно проверено точным паритетом; 32 кадра 960×540 не пролезают в одну страницу браузера)
  const vec = await run(planVectorMotionBlur({ velocityX: 2400, shutterAngle: 180, shutterPhase: -90, samples: 96 }, ctx).passes, { src: sharp });
  const win = shutterWindow(t, fps, { angle: 180, phase: -90 }), K = 160, ref = newImg(w, h, [0, 0, 0, 0]);
  for (let k = 0; k < K; k++) { const f = rend(win.t0 + ((k + 0.5) / K) * win.length); for (let i = 0; i < ref.data.length; i++) ref.data[i]! += f.data[i]! / K; }
  const pk = peakOf(ref), diff = (a: Img): Img => { const o = newImg(w, h, [0, 0, 0, 1]); for (let i = 0; i < w * h; i++) { const d = Math.min(1, (Math.abs(a.data[i * 4]! - ref.data[i * 4]!) + Math.abs(a.data[i * 4 + 1]! - ref.data[i * 4 + 1]!) + Math.abs(a.data[i * 4 + 2]! - ref.data[i * 4 + 2]!)) / pk * 6); o.data.set([d, d, d, 1], i * 4); } return o; };
  save('motionblur.png', vstack([hstack([over(sharp), over(temporal)]), hstack([over(vec), over(ref)])]));
  save('motionblur-diff.png', hstack([diff(temporal), diff(vec), diff(sharp)]));
  // временной блюр с N выборок (недобор: «ступеньки» призраков) и speed ramp
  const few = planMotionBlur({ samples: 5 }, ctx, t), fin: Record<string, Img> = {};
  few.frameInputs.forEach((id, k) => { fin[id] = rend(few.samples.times[k]!); });
  const fewOut = runPlanCpu(few.passes, fin);
  save('motionblur-samples.png', hstack([over(fewOut), over(temporal)]));
  const rampTm = timeMaps.ramp(0.3, 0.4, 4), ramp = motionWorld({ x0: -900, vx: 900, omega: 0, grid: false, bar: false });
  const panels: Img[] = [];
  for (const tt of [0.15, 0.5, 0.85]) {
    const pl = planMotionBlur({ samples: 48, shutterAngle: 360, shutterPhase: -180 }, ctx, tt), inp: Record<string, Img> = {};
    pl.frameInputs.forEach((id, k) => { inp[id] = ramp.frame(rampTm(pl.samples.times[k]!), w, h); });
    panels.push(over(runPlanCpu(pl.passes, inp)));
  }
  save('motionblur-ramp.png', vstack(panels));
  metrics.motionBlur = {
    psnrVsReference: { temporal32: psnr(temporal, ref, pk), temporal5: psnr(fewOut, ref, pk), vectorLinear: psnr(vec, ref, pk), sharp: psnr(sharp, ref, pk) },
    note: 'эталон — среднее по 160 подкадрам окна экспозиции; vectorLinear — приближение по скорости диска, окно 180°/24 fps',
  };
}

if (on('presets')) {
  const w = 960, h = 540, fps = 24, hitAt = 1.0;
  const sc = makeScene('neon', w, h), base = compose(sc.layer, sc.backdrop);
  const res = (r: TimeRef) => ('s' in r ? r.s : 0);
  for (const id of ['bass-impact', 'pulse-808', 'snare-hit', 'kill-impact', 'whip-transition']) {
    const built = buildPreset(id), ops = launchOps(built, [{ s: hitAt }]);
    const frames: Img[] = [];
    const first = id === 'whip-transition' ? -4 : -1;
    for (let f = first; f < first + 8; f++) {
      const t = hitAt + f / fps;
      let cur = base;
      for (const [i, it] of built.preset.items.entries()) {
        const params: Record<string, unknown> = { ...it.params };
        for (const o of ops) if (o.item === i) params[o.param] = evalKeys(o.keys, t, res);
        const c = ctxOf(w, h, 'final', fps), p = params as Partial<ParamValues>;
        const plan = { shake: planShake, zoomPunch: planZoomPunch, directionalBlur: planDirectionalBlur, radialBlur: planRadialBlur }[it.type as 'shake'](p, c);
        cur = await run(plan.passes, { src: cur });
      }
      frames.push(boxDown(toDisplay(cur, 1), 2));
    }
    save(`preset-${id}.png`, vstack([hstack(frames.slice(0, 4)), hstack(frames.slice(4))]));
  }
}
writeFileSync(path.join(out, 'metrics.json'), JSON.stringify(metrics, null, 1));
void label;
await closeGpu();
