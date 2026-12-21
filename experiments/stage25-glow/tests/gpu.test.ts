import { afterAll, describe, expect, it } from 'vitest';
import { ctxOf, planDeepGlow, planOldGlow, analyzePlan, type Quality } from '../src/plan.js';
import { GLOW_PRESETS, type ParamValues } from '../src/params.js';
import { makeScene } from '../src/scenes.js';
import { closeGpu, gpu, parity, testFrame } from './helpers.js';
import { launchGpu } from '../src/gpu-runner.js';

/** CPU↔GLSL: те же PassDesc исполняются эталоном (float64/float32) и реальными шейдерами (WebGL2, RGBA32F).
 *  ВАЖНО: WebGL2 здесь — SwiftShader (программный растеризатор), а не физический GPU. Тест сверяет арифметику шейдеров, не скорость. */
const g = await gpu();
afterAll(closeGpu);
const d = describe.skipIf(!g);

d('GLSL ≙ CPU: параметры и качество', () => {
  const cases: [string, Partial<ParamValues>, Quality, number, number][] = [
    ['по умолчанию, чётный', {}, 'final', 256, 144],
    ['нечётный размер', {}, 'final', 211, 123],
    ['preview', { radius: 60 }, 'preview', 301, 169],
    ['draft', { radius: 60 }, 'draft', 301, 169],
    ['screen', { blend: 'screen', threshold: 0.5 }, 'final', 211, 123],
    ['lighten', { blend: 'lighten', threshold: 0.5 }, 'final', 211, 123],
    ['coverage + glowOnly', { alphaMode: 'coverage', glowOnly: true }, 'final', 211, 123],
    ['hue/sat/градиент/tint', { hue: 70, saturation: 1.6, gradient: 1, coreColor: '#FFEEAA', tailColor: '#2255FF', tint: '#FFDDCC', core: 1 }, 'final', 211, 123],
    ['levels 6 и 8', { levels: 8, radius: 150, tail: 1 }, 'final', 257, 150],
    ...GLOW_PRESETS.filter((p) => p.type === 'deepGlow').map((p): [string, Partial<ParamValues>, Quality, number, number] => ['пресет ' + p.name, p.params, 'final', 241, 135]),
  ];
  for (const [name, params, q, w, h] of cases) {
    it(name, async () => {
      const plan = planDeepGlow(params, ctxOf(w, h, q)).passes;
      const r = await parity(plan, { src: testFrame(w, h) });
      // относительно размаха значений: float32-арифметика и порядок суммирования
      expect(r.diff.max / Math.max(1, r.peak), `max ${r.diff.max} peak ${r.peak}`).toBeLessThan(2e-4);
    });
  }
  it('сцены: все шесть, с premultiplied-альфой, совпадают с эталоном', async () => {
    for (const n of ['text', 'neon', 'hdr', 'particles', 'lines', 'transparent'] as const) {
      const sc = makeScene(n, 320), plan = planDeepGlow(GLOW_PRESETS.find((p) => p.id === 'deep-glow')!.params, ctxOf(sc.layer.w, sc.layer.h)).passes;
      const r = await parity(plan, { src: sc.layer });
      expect(r.diff.max / Math.max(1, r.peak), n).toBeLessThan(2e-4);
    }
  });
  it('старое свечение (порт шейдеров fx-chain): те же шейдеры ≙ эталон', async () => {
    const plan = planOldGlow({}, ctxOf(211, 123));
    const r = await parity(plan, { src: testFrame(211, 123) });
    expect(r.diff.max / Math.max(1, r.peak)).toBeLessThan(2e-4);
  });
  it('все шейдеры компилируются без ошибок', async () => { expect(await g!.compileAll()).toEqual([]); });
});

d('GLSL: полуточные (RGBA16F) цели ближе к реальному GPU', () => {
  it('RGBA16F отличается от RGBA32F не более чем на ≈0.5 % размаха', async () => {
    const h = await launchGpu({ half: true });
    if (!h) return;
    try {
      const plan = planDeepGlow({}, ctxOf(256, 144)).passes, src = testFrame(256, 144);
      const a = await parity(plan, { src }, g!), b = await h.run(plan, { src }, []);
      let m = 0; for (let i = 0; i < a.gpu.data.length; i++) m = Math.max(m, Math.abs(a.gpu.data[i]! - b.out.data[i]!));
      expect(m / a.peak).toBeLessThan(5e-3);
    } finally { await h.close(); }
  });
});

d('GLSL: масштаб 1080p ↔ 4K и стоимость', () => {
  const code = (cx: number, cy: number, rad: number) => `const o = new Float32Array(w*h*4); for (let i = 0; i < w*h; i++) o[i*4+3] = 1;
    for (let y = -${rad}; y <= ${rad}; y++) for (let x = -${rad}; x <= ${rad}; x++) if (x*x + y*y <= ${rad * rad}) { const i = ((${cy}+y)*w + ${cx}+x)*4; o[i]=o[i+1]=o[i+2]=40; } return o;`;
  const radii = [0, 8, 16, 32, 64, 128, 256];
  const prof = async (W: number, H: number, q: Quality) => {
    const s = H / 1080, cx = W / 2, cy = H / 2, plan = planDeepGlow({ radius: 40, tail: 0.6, core: 0, threshold: 0.5, glowOnly: true }, ctxOf(W, H, q));
    const r = await g!.runLarge(plan.passes, { w: W, h: H, code: code(cx, cy, Math.round(4 * s)) }, { probes: radii.map((rr) => [cx + Math.round(rr * s), cy] as [number, number]) });
    return r.probes.map((p) => p[0]!);
  };
  it('4K и Full HD дают совпадающий радиальный профиль (±3 % после нормировки на площадь источника)', async () => {
    const a = await prof(1920, 1080, 'final'), b = await prof(3840, 2160, 'final');
    // источник в 4K ровно вдвое шире (радиус 8 против 4) — яркость в нормированных точках сопоставима; 1/ (дискретизация диска) даёт малую поправку
    for (let i = 1; i < radii.length; i++) expect(Math.abs(b[i]! / a[i]! - 1), `r=${radii[i]}`).toBeLessThan(0.03);
  }, 300000);
  it('число проходов и чтений текстур: 2N+p−1 проходов, ровно два полноразмерных; 4K ≈ 3.6× чтений Full HD', () => {
    const a = analyzePlan(planDeepGlow({ levels: 7 }, ctxOf(1920, 1080)).passes), b = analyzePlan(planDeepGlow({ levels: 7 }, ctxOf(3840, 2160)).passes);
    expect(a.passes).toBe(14); expect(b.passes).toBe(15);
    expect(a.fullResPasses).toBe(2); expect(b.fullResPasses).toBe(2);
    expect(b.textureReads / a.textureReads).toBeGreaterThan(3.2); expect(b.textureReads / a.textureReads).toBeLessThan(4);
  });
});
