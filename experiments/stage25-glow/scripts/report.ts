/**
 * Контрольные кадры и замеры Deep Glow. Запуск: node experiments/stage25-glow/run.mjs report
 * Пишет report/*.png и report/metrics.json. Кадры считаются настоящими GLSL-шейдерами в WebGL2 headless Chromium
 * (SwiftShader — программный растеризатор; скорость физического GPU здесь НЕ измеряется).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchGpu } from '../src/gpu-runner.js';
import { analyzePlan, ctxOf, planDeepGlow, planOldGlow, type Quality } from '../src/plan.js';
import { GLOW_PRESETS } from '../src/params.js';
import { compose, makeScene, SCENES, toDisplay, type SceneName } from '../src/scenes.js';
import { encodePng, hstack, vstack, type Img } from '../src/image.js';
import { plot } from './_plot.js';

const out = path.resolve(process.cwd(), 'report');
mkdirSync(out, { recursive: true });
const save = (name: string, img: Img) => writeFileSync(path.join(out, name), encodePng(img));
const g = (await launchGpu())!;
const metrics: Record<string, unknown> = { gpu: g.info, note: 'WebGL2 через SwiftShader (программный): сверяется корректность, не скорость' };
const W = 640;
const dd = GLOW_PRESETS.filter((p) => p.type === 'deepGlow');
const label = (img: Img, _t: string) => img;   // подписи — в README (имена файлов/порядок), PNG без шрифта

// 1. До/после по пресетам: строка = сцена; плитки: до, 5 пресетов (2 ряда по 3)
const sceneStats: Record<string, unknown> = {};
for (const n of SCENES) {
  const sc = makeScene(n, W);
  const tiles: Img[] = [toDisplay(compose(sc.layer, sc.backdrop))];
  const st: Record<string, unknown> = {};
  for (const p of dd) {
    const plan = planDeepGlow(p.params, ctxOf(W, sc.layer.h)).passes;
    const o = (await g.run(plan, { src: sc.layer })).out;
    tiles.push(toDisplay(compose(o, sc.backdrop)));
    // сохранение исходного цвета и альфы: минимум (out − src) по rgb, максимум |Δα|, доля пикселей > 1 (HDR не обрезан)
    let minD = Infinity, maxA = 0, over1 = 0, peak = 0;
    for (let i = 0; i < W * sc.layer.h; i++) {
      for (let c = 0; c < 3; c++) minD = Math.min(minD, o.data[i * 4 + c]! - sc.layer.data[i * 4 + c]!);
      maxA = Math.max(maxA, Math.abs(o.data[i * 4 + 3]! - sc.layer.data[i * 4 + 3]!));
      const m = Math.max(o.data[i * 4]!, o.data[i * 4 + 1]!, o.data[i * 4 + 2]!); if (m > 1) over1++; peak = Math.max(peak, m);
    }
    st[p.id] = { minDelta: minD, maxAlphaDelta: maxA, pixelsAbove1: over1, peak };
  }
  sceneStats[n] = st;
  save(`before-after-${n}.png`, vstack([hstack(tiles.slice(0, 3), 4), hstack(tiles.slice(3), 4)], 4));
}
metrics.scenes = sceneStats;

// 2. Новое против старого: до | старое (порт fx-chain, значения по умолчанию) | Deep Glow (пресет Deep Glow) | Neon
const cmpRows: Img[] = [];
for (const n of SCENES) {
  const sc = makeScene(n, 480), ctx = ctxOf(480, sc.layer.h);
  const old = (await g.run(planOldGlow({}, ctx), { src: sc.layer })).out;
  const dg = (await g.run(planDeepGlow(dd.find((p) => p.id === 'deep-glow')!.params, ctx).passes, { src: sc.layer })).out;
  const ne = (await g.run(planDeepGlow(dd.find((p) => p.id === 'neon')!.params, ctx).passes, { src: sc.layer })).out;
  cmpRows.push(hstack([sc.layer, old, dg, ne].map((l) => toDisplay(compose(l, sc.backdrop))).slice(0, 4), 4));
}
save('compare-old-vs-new.png', vstack(cmpRows.map((r) => r), 4));

// 3. Только ореол (glowOnly) Deep Glow по всем сценам, с тем же отображением (ACES), без фона и без источника
const halo: Img[] = [];
for (const n of SCENES) {
  const sc = makeScene(n, W);
  const o = (await g.run(planDeepGlow({ ...dd.find((p) => p.id === 'deep-glow')!.params, glowOnly: true }, ctxOf(W, sc.layer.h)).passes, { src: sc.layer })).out;
  halo.push(toDisplay(o));
}
save('halo-only.png', vstack([hstack(halo.slice(0, 3), 4), hstack(halo.slice(3), 4)], 4));

// 4. Радиальные профили (GPU, 1080p и 4K): импульс HDR=40, порог .5, ядро 0
const code = (cx: number, cy: number, rad: number) => `const o = new Float32Array(w*h*4); for (let i = 0; i < w*h; i++) o[i*4+3] = 1;
  for (let y = -${rad}; y <= ${rad}; y++) for (let x = -${rad}; x <= ${rad}; x++) if (x*x + y*y <= ${rad * rad}) { const i = ((${cy}+y)*w + ${cx}+x)*4; o[i]=o[i+1]=o[i+2]=40; } return o;`;
const rs: number[] = []; for (let r = 4; r < 900; r *= Math.pow(2, 0.25)) rs.push(Math.round(r));
async function profile(Wd: number, Hd: number, params: object, q: Quality = 'final') {
  const s = Hd / 1080, cx = Wd / 2, cy = Hd / 2;
  const pl = planDeepGlow({ radius: 40, core: 0, threshold: 0.5, glowOnly: true, ...params }, ctxOf(Wd, Hd, q));
  const res = await g.runLarge(pl.passes, { w: Wd, h: Hd, code: code(cx, cy, Math.round(4 * s)) }, { probes: rs.map((r) => [Math.min(Wd - 1, cx + Math.round(r * s)), cy] as [number, number]) });
  return res.probes.map((p) => p[0]!);
}
const prof: Record<string, { v: number[]; maxStepRatio: number; monotone: boolean; lastNonZeroPx: number; slopeAt: Record<string, number> }> = {};
for (const tail of [0, 0.5, 1]) {
  const v = await profile(1920, 1080, { tail });
  const ratios = v.slice(1).map((x, i) => v[i]! / x);
  const within = rs.map((r, i) => (r <= 240 ? i : -1)).filter((i) => i > 0);   // до 6R (R = 40·0.5 = 20 px полуширины... радиус 40 px@1080 → 6R = 240)
  const slopeAt: Record<string, number> = {};
  for (const r of [10, 20, 40, 80, 160]) { const i = rs.findIndex((x) => x >= r); if (i > 0) slopeAt[r] = Math.log(v[i - 1]! / v[i]!) / Math.log(rs[i]! / rs[i - 1]!); }
  prof[`tail${tail}`] = {
    v, maxStepRatio: Math.max(...within.map((i) => ratios[i - 1]!)), monotone: v.every((x, i) => i === 0 || x <= v[i - 1]! * (1 + 1e-6)),
    lastNonZeroPx: rs[v.findLastIndex((x) => x > 1e-7)] ?? 0, slopeAt,
  };
}
metrics.profileRadii = rs;
metrics.profile1080 = prof;
// сравнение масштаба 4K ↔ 1080p
const p4k = await profile(3840, 2160, { tail: 0.5 }), p1k = prof['tail0.5']!.v;
metrics.scale4kOver1080 = { ratios: p4k.map((x, i) => x / p1k[i]!), maxDeviation: Math.max(...p4k.map((x, i) => (p1k[i]! > 1e-4 ? Math.abs(x / p1k[i]! - 1) : 0))), comparedUpTo: rs[p1k.findLastIndex((x) => x > 1e-4)] };
const pPrev = await profile(1920, 1080, { tail: 0.5 }, 'preview'), pDraft = await profile(1920, 1080, { tail: 0.5 }, 'draft');
metrics.qualityVsFinal = {
  preview: pPrev.map((x, i) => x / p1k[i]!), draft: pDraft.map((x, i) => x / p1k[i]!),
};

save('profile-1080.png', plot(rs, [{ v: prof.tail0!.v, col: [0.2, 0.4, 0.9] }, { v: prof['tail0.5']!.v, col: [0.1, 0.65, 0.3] }, { v: prof.tail1!.v, col: [0.9, 0.3, 0.2] }]));
void label;

// 5. Проходы и чтения текстур (по плану, без измерения времени)
const cost: Record<string, unknown> = {};
for (const [name, Wd, Hd] of [['1080p', 1920, 1080], ['4k', 3840, 2160]] as const)
  for (const q of ['final', 'preview', 'draft'] as const) {
    cost[`${name}-${q}`] = analyzePlan(planDeepGlow({}, ctxOf(Wd, Hd, q)).passes);
  }
cost['1080p-old'] = analyzePlan(planOldGlow({}, ctxOf(1920, 1080)));
cost['4k-old'] = analyzePlan(planOldGlow({}, ctxOf(3840, 2160)));
metrics.cost = cost;

writeFileSync(path.join(out, 'metrics.json'), JSON.stringify(metrics, null, 1));
console.log(JSON.stringify({ cost, profile: Object.fromEntries(Object.entries(prof).map(([k, v]) => [k, { maxStepRatio: v.maxStepRatio, monotone: v.monotone, lastNonZeroPx: v.lastNonZeroPx, slopeAt: v.slopeAt }])), scale: metrics.scale4kOver1080 && { dev: (metrics.scale4kOver1080 as { maxDeviation: number }).maxDeviation, upTo: (metrics.scale4kOver1080 as { comparedUpTo: number }).comparedUpTo } }, null, 1));
await g.close();
