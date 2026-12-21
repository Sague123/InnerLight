import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeScene } from '../src/scenes.js';
import { planKeyer, type PlanContext } from '../src/plan.js';
import type { KeyerType, ParamValues } from '../src/params.js';
import { KEYING_PRESETS } from '../src/params.js';
import { premultiply, type Img } from '../src/image.js';
import { CTX, closeGpu, gpu, parity } from './helpers.js';

/**
 * Сверка CPU-эталона (double) и GLSL (WebGL2, RGBA32F). Допуск 2e-4 — арифметика float32 и
 * разный порядок суммирования. ВАЖНО: GLSL здесь выполняется в SwiftShader (программный растеризатор
 * внутри Chromium), а не на физическом GPU. Если браузер не запустился — тесты пропускаются, а не «зеленеют».
 */
const TOL = 2e-4;
let available = false;
beforeAll(async () => { available = (await gpu()) !== null; }, 60_000);
afterAll(closeGpu);

const scene = makeScene('green', { w: 160, seed: 3 });
const blue = makeScene('blue', { w: 160, seed: 4 });
const ref = makeScene('green', { w: 160, empty: true, seed: 99 });

interface Case { name: string; type: KeyerType; params: Partial<ParamValues>; ctx?: Partial<PlanContext>; src?: () => Img; withRef?: boolean }
const toLinearPremul = (im: Img): Img => premultiply(im);

const cases: Case[] = [
  { name: 'chroma: по умолчанию', type: 'chromaKey', params: {} },
  { name: 'chroma: рабочее пространство sRGB', type: 'chromaKey', params: { space: 'srgb' } },
  { name: 'chroma: вход premultiplied', type: 'chromaKey', params: {}, ctx: { premulIn: true }, src: () => toLinearPremul(scene.plate) },
  { name: 'chroma: вход линейный (srcLinear)', type: 'chromaKey', params: {}, ctx: { srcLinear: true } },
  { name: 'chroma: сильная постобработка', type: 'chromaKey', params: { shrinkGrow: 1.5, feather: 1.2, despotWhite: 1, despotBlack: 1, clipBlack: 0.05, clipWhite: 0.9 } },
  { name: 'chroma: без edge-solve', type: 'chromaKey', params: { edgeSolve: 0 } },
  { name: 'chroma: Alpha Matte', type: 'chromaKey', params: { output: 'alphaMatte' } },
  { name: 'chroma: Original', type: 'chromaKey', params: { output: 'original' } },
  { name: 'chroma: выход straight', type: 'chromaKey', params: {}, ctx: { premulOut: false } },
  { name: 'chroma: масштаб кадра 0.15', type: 'chromaKey', params: { shrinkGrow: 2, feather: 2 }, ctx: { scale: 160 / 1080 } },
  { name: 'chroma: синий экран', type: 'chromaKey', params: { keyColor: '#0047BB' }, src: () => blue.plate },
  { name: 'colorKey: зелёный', type: 'colorKey', params: { keyColor: '#00B140' } },
  { name: 'colorKey: красный + invert', type: 'colorKey', params: { keyColor: '#D9A184', invert: true, tolerance: 0.15 } },
  { name: 'colorKey: edgeClean', type: 'colorKey', params: { keyColor: '#00B140', edgeClean: 1 } },
  { name: 'lumaKey: luma', type: 'lumaKey', params: { source: 'luma', low: 0.2, high: 0.9, edgeClean: 1 } },
  { name: 'lumaKey: channel + invert', type: 'lumaKey', params: { source: 'channel', low: 0.1, high: 0.8, invert: true } },
  { name: 'lumaKey: linear ramp (Unmult)', type: 'lumaKey', params: { source: 'channel', low: 0.0005, softness: 1, ramp: 'linear', space: 'linear', edgeClean: 1 } },
  { name: 'lumaKey: linear ramp, верхний срез', type: 'lumaKey', params: { source: 'channel', low: 0, high: 0.9995, softness: 1, ramp: 'linear', space: 'linear', edgeClean: 1 } },
  { name: 'lumaKey: оба среза', type: 'lumaKey', params: { source: 'luma', low: 0.3, high: 0.7, softness: 0.2, edgeClean: 1 } },
  { name: 'lumaKey: linear-пространство', type: 'lumaKey', params: { space: 'linear', low: 0.05, edgeClean: 1 } },
  { name: 'differenceMatte', type: 'differenceMatte', params: { edgeClean: 0.5 }, withRef: true },
  { name: 'despill', type: 'despill', params: { keyColor: '#00B140' } },
  { name: 'despill: sRGB', type: 'despill', params: { keyColor: '#00B140', space: 'srgb', bias: 0.5 } },
  { name: 'matteRefine: с продлением цвета', type: 'matteRefine', params: { shrinkGrow: 1, feather: 1, extendColor: true, clipBlack: 0.1 } },
  ...KEYING_PRESETS.map((p): Case => ({ name: `пресет ${p.name}`, type: p.type, params: p.params, src: p.id === 'blue-screen' ? () => blue.plate : undefined })),
];

describe('GLSL ≡ CPU', () => {
  it('все шейдеры компилируются без ошибок', async (ctx) => {
    if (!available) return ctx.skip();
    expect(await (await gpu())!.compileAll()).toEqual([]);
  }, 60_000);

  for (const c of cases) {
    it(c.name, async (ctx) => {
      if (!available) return ctx.skip();
      const plan = planKeyer(c.type, c.params, { ...CTX, ...c.ctx });
      const inputs: Record<string, Img> = { src: c.src ? c.src() : scene.plate };
      if (c.withRef) inputs.ref = ref.plate;
      const r = await parity(plan, inputs);
      const worst = Object.entries(r.perPass).sort((a, b) => b[1] - a[1])[0];
      if (process.env.PARITY_LOG) console.log(c.name, r.diff.max.toExponential(2), worst?.[0]);
      expect(r.diff.max, `худший проход: ${worst?.[0]} (${worst?.[1]})`).toBeLessThan(TOL);
    }, 120_000);
  }
});

/**
 * Те же планы на половинной точности (RGBA16F — как цели цепочки эффектов): что ломается, а что нет.
 * Допуск грубее (≈ 2⁻¹¹ на значение, а суммы окна edge-solve накапливают ошибку) — 8-битный вывод не должен
 * отличаться заметно: max < 0,03 (≈ 8 уровней; измерено до 0,019).
 */
describe('GLSL RGBA16F ≈ CPU (8-битная видимая разница)', () => {
  let half: Awaited<ReturnType<typeof import('../src/gpu-runner.js').launchGpu>> = null;
  beforeAll(async () => { const { launchGpu } = await import('../src/gpu-runner.js'); half = await launchGpu({ half: true }); }, 60_000);
  afterAll(async () => { await half?.close(); });
  for (const c of cases.filter((x) => ['chroma: по умолчанию', 'chroma: сильная постобработка', 'chroma: синий экран', 'colorKey: зелёный', 'lumaKey: linear ramp (Unmult)', 'differenceMatte', 'despill', 'matteRefine: с продлением цвета'].includes(x.name))) {
    it(c.name, async (ctx) => {
      if (!half) return ctx.skip();
      const plan = planKeyer(c.type, c.params, { ...CTX, ...c.ctx });
      const inputs: Record<string, Img> = { src: c.src ? c.src() : scene.plate };
      if (c.withRef) inputs.ref = ref.plate;
      const { runPlanCpu } = await import('../src/cpu.js');
      const { diffImages } = await import('../src/metrics.js');
      const d = diffImages(runPlanCpu(plan, inputs), (await half.run(plan, inputs)).out);
      if (process.env.PARITY_LOG) console.log('half', c.name, d.max.toExponential(2), 'mean', d.mean.toExponential(2));
      expect(d.max).toBeLessThan(0.03);
    }, 120_000);
  }
});
