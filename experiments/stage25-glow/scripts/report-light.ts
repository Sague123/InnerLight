/**
 * Контрольные кадры Light Streaks / Light Sweep / Flash.  node experiments/stage25-glow/run.mjs report-light [streaks|sweep|flash|all]
 * Кадры считаются настоящими GLSL-шейдерами в WebGL2 headless Chromium (SwiftShader — программный; скорость физического GPU не измеряется).
 * Сцены считаются в 1920×1080 и показываются уменьшенными в 3 раза (честная толщина тонких лучей), плюс кроп 1:1.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchGpu, type GpuSession } from '../src/gpu-runner.js';
import { analyzePlan, ctxOf, planLightStreaks, planLightSweep, planFlash, type PassDesc } from '../src/plan.js';
import { GLOW_PRESETS, type EffectType, type ParamValues } from '../src/params.js';
import { compose, makeScene, SCENES, toDisplay } from '../src/scenes.js';
import { boxDown, crop, encodePng, hstack, vstack, type Img } from '../src/image.js';
import { plot } from './_plot.js';

const out = path.resolve(process.cwd(), 'report');
mkdirSync(out, { recursive: true });
const save = (name: string, img: Img) => writeFileSync(path.join(out, name), encodePng(img));
const g = (await launchGpu()) as GpuSession;
const which = process.argv[2] ?? 'all';
const W = 1920, H = 1080;
const preset = (id: string) => GLOW_PRESETS.find((p) => p.id === id)!;
const show = (layer: Img, backdrop: Img) => boxDown(toDisplay(compose(layer, backdrop)), 3);
const metricsFile = (n: string, m: unknown) => writeFileSync(path.join(out, `metrics-${n}.json`), JSON.stringify(m, null, 1));
const colStats = (o: Img, s: Img) => {
  let minD = Infinity, maxA = 0, over1 = 0, peak = 0;
  for (let i = 0; i < o.w * o.h; i++) {
    for (let c = 0; c < 3; c++) minD = Math.min(minD, o.data[i * 4 + c]! - s.data[i * 4 + c]!);
    maxA = Math.max(maxA, Math.abs(o.data[i * 4 + 3]! - s.data[i * 4 + 3]!));
    const m = Math.max(o.data[i * 4]!, o.data[i * 4 + 1]!, o.data[i * 4 + 2]!); if (m > 1) over1++; peak = Math.max(peak, m);
  }
  return { minDelta: minD, maxAlphaDelta: maxA, pixelsAbove1: over1, peak };
};
const render = async (plan: PassDesc[], layer: Img) => (await g.run(plan, { src: layer })).out;
const impulse = (cx: number, cy: number, rad: number) => `const o = new Float32Array(w*h*4); for (let i = 0; i < w*h; i++) o[i*4+3] = 1;
  for (let y = -${rad}; y <= ${rad}; y++) for (let x = -${rad}; x <= ${rad}; x++) if (x*x + y*y <= ${rad * rad}) { const i = ((${cy}+y)*w + ${cx}+x)*4; o[i]=o[i+1]=o[i+2]=40; } return o;`;
void ({} as { t: EffectType; p: ParamValues });

async function streaks() {
  const m: Record<string, unknown> = {};
  const per: Record<string, unknown> = {};
  const sheets: Img[] = [];
  for (const n of SCENES) {
    const sc = makeScene(n, W), tiles = [show(sc.layer, sc.backdrop)], st: Record<string, unknown> = {};
    for (const id of ['anamorphic', 'starburst']) {
      const o = await render(planLightStreaks(preset(id).params, ctxOf(W, H)).passes, sc.layer);
      tiles.push(show(o, sc.backdrop)); st[id] = colStats(o, sc.layer);
      if (n === 'particles' && id === 'starburst') save('streaks-crop-1to1.png', crop(toDisplay(compose(o, sc.backdrop)), 640, 120, 640, 360));
    }
    per[n] = st;
    const row = hstack(tiles, 4); sheets.push(row); save(`streaks-${n}.png`, row);
  }
  m.scenes = per;
  // только лучи: два пресета на neon и hdr
  const only: Img[] = [];
  for (const n of ['hdr', 'neon', 'text'] as const) for (const id of ['anamorphic', 'starburst']) {
    const sc = makeScene(n, W);
    only.push(boxDown(toDisplay(await render(planLightStreaks({ ...preset(id).params, glowOnly: true }, ctxOf(W, H)).passes, sc.layer)), 3));
  }
  save('streaks-only.png', vstack([hstack(only.slice(0, 2), 4), hstack(only.slice(2, 4), 4), hstack(only.slice(4), 4)], 4));
  // осевой профиль, 1080p и 4K (GPU): импульс HDR=40, порог .5
  const rs: number[] = []; for (let r = 6; r < 1100; r *= Math.pow(2, 0.25)) rs.push(Math.round(r));
  const prof = async (Wd: number, Hd: number, params: object) => {
    const s = Hd / 1080, cx = Wd / 2, cy = Hd / 2;
    const pl = planLightStreaks({ glowOnly: true, threshold: 0.5, intensity: 1, width: 8, ...params }, ctxOf(Wd, Hd));
    const r = await g.runLarge(pl.passes, { w: Wd, h: Hd, code: impulse(cx, cy, Math.round(4 * s)) }, { probes: rs.map((x) => [Math.min(Wd - 1, cx + Math.round(x * s)), cy] as [number, number]) });
    return r.probes.map((p) => p[0]!);
  };
  const profs: Record<string, number[]> = {};
  const pm: Record<string, unknown> = {};
  for (const f of [0, 0.5, 1]) {
    const v = await prof(1920, 1080, { length: 600, falloff: f });
    profs[`falloff${f}`] = v;
    const upto = rs.findLastIndex((x) => x <= 150);   // до 0.25 длины — область без окна
    const ratios = v.slice(1).map((x, i) => v[i]! / x);
    const slopes = rs.slice(1).map((r, i) => (v[i + 1]! > 0 ? Math.log(v[i]! / v[i + 1]!) / Math.log(r / rs[i]!) : NaN));
    pm[`falloff${f}`] = {
      monotone: v.every((x, i) => i === 0 || x <= v[i - 1]! * (1 + 1e-6)), maxStepRatioUpTo150px: Math.max(...ratios.slice(0, upto)),
      slopeRange0_150px: [Math.min(...slopes.slice(0, upto).filter(Number.isFinite)), Math.max(...slopes.slice(0, upto).filter(Number.isFinite))],
      lastNonZeroPx: rs[v.findLastIndex((x) => x > 1e-7)], v,
    };
  }
  const p4 = await prof(3840, 2160, { length: 600, falloff: 0.5 }), p1 = profs['falloff0.5']!;
  pm.scale4kOver1080 = { maxDeviationBelow500px: Math.max(...p4.map((x, i) => (rs[i]! <= 500 && p1[i]! > 1e-4 ? Math.abs(x / p1[i]! - 1) : 0))) };
  m.profileRadii = rs; m.profile = pm;
  save('streaks-profile.png', plot(rs, [{ v: profs.falloff0!, col: [0.2, 0.4, 0.9] }, { v: profs['falloff0.5']!, col: [0.1, 0.65, 0.3] }, { v: profs.falloff1!, col: [0.9, 0.3, 0.2] }], [10, 20, 40, 80, 160, 320, 640]));
  // стоимость
  const cost: Record<string, unknown> = {};
  for (const [name, w, h] of [['1080p', 1920, 1080], ['4k', 3840, 2160]] as const) for (const [pid, ps] of [['anamorphic', preset('anamorphic').params], ['starburst', preset('starburst').params], ['6dir-long', { directions: 6, length: 1000 }]] as const)
    for (const q of ['final', 'preview'] as const) cost[`${name}-${pid}-${q}`] = analyzePlan(planLightStreaks(ps, ctxOf(w, h, q)).passes);
  m.cost = cost;
  metricsFile('streaks', m);
  console.log(JSON.stringify({ profile: Object.fromEntries(Object.entries(pm).map(([k, v]) => [k, { ...(v as object), v: undefined }])), cost }, null, 1));
}

async function sweep() {
  const m: Record<string, unknown> = {};
  const per: Record<string, unknown> = {};
  for (const n of SCENES) {
    const sc = makeScene(n, W), tiles = [show(sc.layer, sc.backdrop)], st: Record<string, unknown> = {};
    for (const id of ['metallic-sweep', 'text-reveal']) {
      const o = await render(planLightSweep(preset(id).params, ctxOf(W, H)).passes, sc.layer);
      tiles.push(show(o, sc.backdrop));
      let same = 0; for (let i = 0; i < W * H * 4; i += 4) if (o.data[i] === sc.layer.data[i] && o.data[i + 1] === sc.layer.data[i + 1] && o.data[i + 2] === sc.layer.data[i + 2]) same++;
      st[id] = { ...colStats(o, sc.layer), pixelsIdenticalToInput: same / (W * H) };
    }
    per[n] = st; save(`sweep-${n}.png`, hstack(tiles, 4));
  }
  m.scenes = per;
  // последовательность: Metallic Sweep по тексту и неону, Text Reveal по тексту и прозрачному объекту (позиции 0.15…0.85)
  const positions = [0.15, 0.32, 0.5, 0.68, 0.85];
  // dim: умножение излучения слоя (premultiplied rgb, альфа та же) — яркий белый текст (≈3) после тональной кривой уже на пределе, блик на нём не виден;
  // для показа блика берём тот же текст с яркостью 0.25 (серебристый металл). Лист sweep-text.png — на исходном ярком тексте.
  const dim = (l: Img, k: number): Img => { const o = { w: l.w, h: l.h, data: new Float32Array(l.data) }; for (let i = 0; i < o.w * o.h; i++) for (let c = 0; c < 3; c++) o.data[i * 4 + c] = o.data[i * 4 + c]! * k; return o; };
  const rowOf = async (id: string, n: (typeof SCENES)[number], k = 1) => {
    const sc0 = makeScene(n, W), sc = { ...sc0, layer: dim(sc0.layer, k) }, tiles: Img[] = [];
    for (const position of positions) tiles.push(show(await render(planLightSweep({ ...preset(id).params, position }, ctxOf(W, H)).passes, sc.layer), sc.backdrop));
    return hstack(tiles.map((t) => boxDown(t, 1)), 4);
  };
  const shrink = (img: Img) => boxDown(img, 1);
  save('sweep-sequence-metallic.png', vstack([shrink(await rowOf('metallic-sweep', 'text', 0.25)), shrink(await rowOf('metallic-sweep', 'neon'))], 4));
  save('sweep-sequence-reveal.png', vstack([shrink(await rowOf('text-reveal', 'text')), shrink(await rowOf('text-reveal', 'transparent'))], 4));
  // поперечный профиль 1080p / 4K
  const code = `const o = new Float32Array(w*h*4); for (let i = 0; i < w*h; i++) o[i*4+3] = 1; return o;`;
  const ds = [-240, -180, -120, -80, -40, 0, 40, 80, 120, 180, 240];
  const prof = async (Wd: number, Hd: number) => {
    const s = Hd / 1080, pl = planLightSweep({ angle: 0, width: 400, softness: 0.7, intensity: 1, position: 0.5 }, ctxOf(Wd, Hd));
    return (await g.runLarge(pl.passes, { w: Wd, h: Hd, code }, { probes: ds.map((d) => [Math.round(Wd / 2 + d * s), 10] as [number, number]) })).probes.map((p) => p[0]!);
  };
  const a = await prof(1920, 1080), b = await prof(3840, 2160);
  m.crossSection = { offsetsPx1080: ds, v1080: a, v4k: b, maxDiff: Math.max(...a.map((x, i) => Math.abs(x - b[i]!))) };
  const cost: Record<string, unknown> = {};
  for (const [name, w, h] of [['1080p', 1920, 1080], ['4k', 3840, 2160]] as const) cost[name] = analyzePlan(planLightSweep({}, ctxOf(w, h)).passes);
  m.cost = cost;
  metricsFile('sweep', m);
  console.log(JSON.stringify({ crossSection: (m.crossSection as { maxDiff: number }).maxDiff, cost, scenes: per }, null, 1));
}

async function flash() {
  const m: Record<string, unknown> = {}, per: Record<string, unknown> = {};
  for (const n of SCENES) {
    // вспышка — на готовом кадре (слой поверх видео, альфа = 1): так её и применяют ко всему шоту
    const sc = makeScene(n, W), frame = compose(sc.layer, sc.backdrop), tiles = [boxDown(toDisplay(frame), 3)], st: Record<string, unknown> = {};
    for (const id of ['white-hit', 'red-impact']) {
      const o = await render(planFlash(preset(id).params, ctxOf(W, H)).passes, frame);
      tiles.push(boxDown(toDisplay(o), 3)); st[id] = colStats(o, frame);
    }
    per[n] = st; save(`flash-${n}.png`, hstack(tiles, 4));
  }
  m.scenes = per;
  // Огибающая задана КЛЮЧАМИ параметра intensity (атака 2 кадра, затем спад), шейдер времени не знает: каждая плитка — отдельный кадр renderFrame(doc, t)
  const env = [0, 1.5, 1.05, 0.6, 0.3, 0.1];
  const rowOf = async (id: string, n: (typeof SCENES)[number]) => {
    const sc = makeScene(n, W), frame = compose(sc.layer, sc.backdrop), tiles: Img[] = [];
    for (const i of env) tiles.push(boxDown(toDisplay(await render(planFlash({ ...preset(id).params, intensity: i }, ctxOf(W, H)).passes, frame)), 3));
    return hstack(tiles, 4);
  };
  save('flash-envelope.png', vstack([await rowOf('white-hit', 'text'), await rowOf('red-impact', 'transparent')], 4));
  m.envelopeKeys = env;
  const cost: Record<string, unknown> = {};
  for (const [name, w, h] of [['1080p', 1920, 1080], ['4k', 3840, 2160]] as const) cost[name] = analyzePlan(planFlash({}, ctxOf(w, h)).passes);
  m.cost = cost; metricsFile('flash', m);
  console.log(JSON.stringify({ cost, scenes: per }, null, 1));
}

if (which === 'flash' || which === 'all') await flash();
if (which === 'sweep' || which === 'all') await sweep();
if (which === 'streaks' || which === 'all') await streaks();
await g.close();
