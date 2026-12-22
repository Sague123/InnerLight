/**
 * Сводка CPU↔GLSL по всем эффектам, пресетам и размерам: report/parity.json.   node run.mjs parity
 * Малые кадры — попиксельно целиком; 1080p — целиком для проходов с одной выборкой; 4K — по зондам (CPU считает только эти пиксели).
 * Рендерер — SwiftShader (программный), а не физический GPU: это проверка корректности шейдера, не скорости.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { toTex, warpPixel } from '../src/cpu.js';
import { PRESET_IDS, buildPreset } from '../src/presets.js';
import { launchOps } from '../src/presets.js';
import { evalKeys } from '../src/bind.js';
import type { ParamValues } from '../src/params.js';
import { ctxOf, planDirectionalBlur, planMotionBlur, planRadialBlur, planShake, planVectorMotionBlur, planZoomPunch, type PassDesc, type Quality } from '../src/plan.js';
import { makeScene, compose } from '../src/scenes.js';
import { closeGpu, gpu, parity, testFrame } from '../tests/helpers.js';
import type { Img } from '../src/image.js';

const g = (await gpu())!;
interface Row { effect: string; case: string; size: string; mode: string; maxAbs: number; peak: number; rel: number; taps: number }
const rows: Row[] = [];
type Planner = (p: Partial<ParamValues>, c: ReturnType<typeof ctxOf>) => { passes: PassDesc[] };
const P: Record<string, Planner> = { shake: planShake, zoomPunch: planZoomPunch, directionalBlur: planDirectionalBlur, radialBlur: planRadialBlur, vectorMotionBlur: planVectorMotionBlur };
const add = async (effect: string, name: string, params: Partial<ParamValues>, w: number, h: number, q: Quality = 'final', src: Img = testFrame(w, h), fps = 30) => {
  const plan = P[effect]!(params, ctxOf(w, h, q, fps)).passes, r = await parity(plan, { src }, g);
  rows.push({ effect, case: name, size: `${w}×${h}${q === 'final' ? '' : ' ' + q}`, mode: 'полный кадр', maxAbs: r.diff.max, peak: r.peak, rel: r.diff.max / Math.max(1, r.peak), taps: plan[0]!.uniforms.uN as number });
};

// 1. все пресеты (каждый эффект пресета, привязанный к моменту удара) на сцене и тестовом кадре с HDR
for (const id of PRESET_IDS) {
  const b = buildPreset(id), ops = launchOps(b, [{ s: 1 }]);
  const res = (r: { s?: number }) => r.s!;
  for (const [i, it] of b.preset.items.entries()) for (const age of [0.0, 0.015, 0.06]) {
    const params: Record<string, unknown> = { ...it.params };
    for (const o of ops) if (o.item === i) params[o.param] = evalKeys(o.keys, 1 + age, res as never);
    await add(it.type, `${b.preset.name} #${i + 1} +${age * 1000} мс`, params as Partial<ParamValues>, 241, 135, 'final', testFrame(241, 135), 30);
  }
}
// 2. матрица параметров на нечётных размерах
const sc = makeScene('neon', 320), neon = compose(sc.layer, sc.backdrop);
for (const edge of ['clamp', 'mirror', 'transparent', 'overscan']) await add('shake', `edge=${edge}`, { time: 0.41, amount: 40, rotation: 6, edge, seed: 3 }, 211, 123);
await add('shake', 'impact + затвор 270°', { mode: 'impact', time: 0.02, amount: 50, rotation: 3, shutter: 270, samples: 24, frequency: 12 }, 211, 123);
await add('zoomPunch', 'центр не в середине + вращение', { time: 0.05, strength: 0.5, rotation: 8, center: [0.27, 0.64], edge: 'mirror' }, 211, 123);
await add('zoomPunch', 'отдаление + transparent', { time: 0.15, strength: -0.3, edge: 'transparent' }, 211, 123);
for (const profile of ['box', 'triangle', 'gaussian']) await add('directionalBlur', `profile=${profile}`, { length: 180, angle: 27, samples: 64, profile }, 211, 123);
for (const edge of ['clamp', 'mirror', 'transparent']) { await add('directionalBlur', `edge=${edge}`, { length: 400, angle: -35, samples: 32, edge, bias: 0.4 }, 211, 123); await add('radialBlur', `edge=${edge}`, { zoom: 0.5, spin: 25, samples: 48, edge, center: [0.3, 0.6], inner: 100 }, 211, 123); }
await add('directionalBlur', 'сцена neon, длинный путь + джиттер', { length: 600, angle: 8, samples: 16 }, sc.layer.w, sc.layer.h, 'final', neon);
await add('radialBlur', 'сцена neon', { zoom: 0.4, spin: 10, samples: 48 }, sc.layer.w, sc.layer.h, 'final', neon);
await add('vectorMotionBlur', 'скорости X/Y + вращение + зум', { velocityX: 1800, velocityY: -700, angularVelocity: 120, zoomVelocity: 0.9, shutterAngle: 270, shutterPhase: -135, samples: 48 }, 211, 123);
for (const q of ['preview', 'draft'] as const) { await add('directionalBlur', 'по умолчанию', { length: 200, samples: 64 }, 301, 169, q); await add('radialBlur', 'по умолчанию', { zoom: 0.5, samples: 64 }, 301, 169, q); }
// 3. 1080p целиком: проходы с одной выборкой (точная ручная билинейка) и один с аппаратной
await add('shake', '1080p, поза без размытия', { time: 0.7, amount: 30, rotation: 2, edge: 'overscan' }, 1920, 1080, 'final', testFrame(1920, 1080));
await add('zoomPunch', '1080p, поза', { time: 0.05, strength: 0.3, rotation: 4, center: [0.4, 0.55] }, 1920, 1080, 'final', testFrame(1920, 1080));

// 4. временное накопление (точное)
{
  const w = 211, h = 123, mb = planMotionBlur({ samples: 7, shutterAngle: 270, intensity: 0.6, profile: 'gaussian' }, ctxOf(w, h, 'final', 24), 1);
  const inputs: Record<string, Img> = {};
  mb.frameInputs.forEach((id, k) => { const f = testFrame(w, h); for (let i = 0; i < f.data.length; i++) f.data[i] = f.data[i]! * (1 + 0.13 * k) + (i % 11) * 0.003; inputs[id] = f; });
  const r = await parity(mb.passes, inputs, g);
  rows.push({ effect: 'motionBlur', case: 'накопление 7 кадров + ref, gaussian', size: `${w}×${h}`, mode: 'полный кадр', maxAbs: r.diff.max, peak: r.peak, rel: r.diff.max / r.peak, taps: mb.passes.length });
}

// 5. 4K по зондам: исходник строится кодом в странице И в Node (одна и та же функция), CPU считает только зондовые пиксели
const GEN = `
const d = new Float32Array(w * h * 4), s = h / 1080;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const X = x / s, Y = y / s;
  const a = 30 * Math.exp(-(((X - 700) ** 2 + (Y - 420) ** 2) / (2 * 40 * 40))), b = (Math.abs(X - 1300) < 3 ? 6 : 0) + (Math.abs(Y - 800) < 2 ? 4 : 0);
  const al = 0.35 + 0.65 * (x / w), c = ((Math.floor(X / 60) + Math.floor(Y / 60)) & 1) ? 0.25 : 0.05;
  const o = (y * w + x) * 4;
  d[o] = (a + b + c) * al; d[o + 1] = (a * 0.7 + b + c) * al; d[o + 2] = (a * 0.4 + b * 0.5 + c * 2) * al; d[o + 3] = al;
}
return d;`;
const genNode = (w: number, h: number): Img => ({ w, h, data: new Function('w', 'h', GEN)(w, h) as Float32Array });
const probesFor = (w: number, h: number): [number, number][] => {
  const pts: [number, number][] = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1], [w >> 1, h >> 1], [1, h >> 1], [w - 2, h >> 1], [w >> 1, 1], [w >> 1, h - 2]];
  for (let i = 0; i < 70; i++) pts.push([Math.floor(((i * 7919) % 1000) / 1000 * w), Math.floor(((i * 104729) % 1000) / 1000 * h)]);
  for (const [fx, fy] of [[700 / 1920, 1 - 420 / 1080], [1300 / 1920, 0.45], [0.3, 0.3]] as const) for (let d = -3; d <= 3; d++) pts.push([Math.round(fx * w) + d * 5, Math.round(fy * h) + d * 3]);
  return pts;
};
const big: { name: string; effect: string; params: Partial<ParamValues>; q?: Quality }[] = [
  { name: 'shake overscan', effect: 'shake', params: { time: 0.7, amount: 30, rotation: 2, edge: 'overscan' } },
  { name: 'zoom punch', effect: 'zoomPunch', params: { time: 0.05, strength: 0.3, rotation: 4, center: [0.4, 0.55] } },
  { name: 'directional 300 px, 64 выборки', effect: 'directionalBlur', params: { length: 300, angle: 20, samples: 64 } },
  { name: 'directional 300 px, превью', effect: 'directionalBlur', params: { length: 300, angle: 20, samples: 64 }, q: 'preview' },
  { name: 'radial зум+вращение', effect: 'radialBlur', params: { zoom: 0.4, spin: 15, samples: 64, center: [0.4, 0.55], edge: 'mirror' } },
  { name: 'vector motion blur', effect: 'vectorMotionBlur', params: { velocityX: 2400, angularVelocity: 90, samples: 64 } },
];
for (const dims of [[3840, 2160], [3841, 2161]] as const) for (const c of big) {
  const [w, h] = dims, plan = P[c.effect]!(c.params, ctxOf(w, h, c.q ?? 'final', 30)).passes, ps = plan[0]!;
  const probes = probesFor(w, h), res = await g.runLarge(plan, { w, h, code: GEN }, { probes });
  const src = toTex(genNode(w, h)), tex = { ...src };
  let max = 0, peak = 0;
  probes.forEach(([x, y], i) => {
    const gy = h - 1 - y;                                    // зонды заданы строкой сверху; CPU-текстура — снизу вверх
    const cpu = warpPixel(ps, tex, x, gy);
    const got = res.probes[i]!;
    for (let k = 0; k < 4; k++) { max = Math.max(max, Math.abs(cpu[k]! - got[k]!)); peak = Math.max(peak, Math.abs(cpu[k]!)); }
  });
  rows.push({ effect: c.effect, case: c.name, size: `${w}×${h}${c.q ? ' ' + c.q : ''}`, mode: `${probes.length} зондов`, maxAbs: max, peak, rel: max / Math.max(1, peak), taps: ps.uniforms.uN as number });
}
mkdirSync(path.resolve(process.cwd(), 'report'), { recursive: true });
writeFileSync(path.resolve(process.cwd(), 'report/parity.json'), JSON.stringify({ renderer: g.info.renderer, note: 'SwiftShader (программный рендерер), не физический GPU', rows }, null, 1));
const worst: Record<string, number> = {};
for (const r of rows) worst[r.effect] = Math.max(worst[r.effect] ?? 0, r.rel);
console.log(rows.length, 'случаев; renderer:', g.info.renderer, '\nхудшее относительное расхождение (maxAbs / max(1, peak)):', worst);
const bad = rows.filter((r) => r.rel > (r.taps <= 2 ? 3e-5 : 2e-3));
if (bad.length) { console.log('ВЫШЛИ ЗА ДОПУСК:', bad); process.exitCode = 1; }
await closeGpu();
