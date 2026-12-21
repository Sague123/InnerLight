import { afterAll, describe, expect, it } from 'vitest';
import { ctxOf, planDeepGlow, planFlash, planLightStreaks, planLightSweep, planOldGlow, analyzePlan, type Quality } from '../src/plan.js';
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
  it('additive: альфа слоя на GPU возвращается бит-в-бит, rgb не меньше входа (резкие края альфы не плывут)', async () => {
    for (const planOf of [(c: ReturnType<typeof ctxOf>) => planDeepGlow({}, c).passes, (c: ReturnType<typeof ctxOf>) => planLightStreaks({ threshold: 0.6 }, c).passes]) {
      const sc = makeScene('transparent', 480), o = (await g!.run(planOf(ctxOf(480, 270)), { src: sc.layer })).out;
      for (let i = 0; i < 480 * 270; i++) { expect(o.data[i * 4 + 3]).toBe(sc.layer.data[i * 4 + 3]); for (let c = 0; c < 3; c++) expect(o.data[i * 4 + c]!).toBeGreaterThanOrEqual(sc.layer.data[i * 4 + c]! - 1e-6); }
    }
  });
  it('все шейдеры компилируются без ошибок', async () => { expect(await g!.compileAll()).toEqual([]); });
});

d('GLSL ≙ CPU: Light Streaks', () => {
  const cases: [string, Partial<ParamValues>, Quality, number, number][] = [
    ['по умолчанию', {}, 'final', 256, 144],
    ['нечётный размер, угол 33°, 3 направления', { angle: 33, directions: 3, length: 200 }, 'final', 211, 123],
    ['6 направлений, длинные, широкие', { directions: 6, length: 900, width: 40, falloff: 1 }, 'final', 301, 169],
    ['preview / draft', { directions: 2 }, 'preview', 301, 169],
    ['draft', { directions: 2 }, 'draft', 301, 169],
    ['screen + coverage + glowOnly', { blend: 'screen', alphaMode: 'coverage', glowOnly: true }, 'final', 211, 123],
    ...GLOW_PRESETS.filter((p) => p.type === 'lightStreaks').map((p): [string, Partial<ParamValues>, Quality, number, number] => ['пресет ' + p.name, p.params, 'final', 241, 135]),
  ];
  for (const [name, params, q, w, h] of cases) {
    it(name, async () => {
      const r = await parity(planLightStreaks(params, ctxOf(w, h, q)).passes, { src: testFrame(w, h) });
      expect(r.diff.max / Math.max(1, r.peak), `max ${r.diff.max} peak ${r.peak}`).toBeLessThan(2e-4);
    });
  }
  it('все сцены с пресетом Anamorphic', async () => {
    for (const n of ['text', 'neon', 'hdr', 'particles', 'lines', 'transparent'] as const) {
      const sc = makeScene(n, 320), r = await parity(planLightStreaks(GLOW_PRESETS.find((p) => p.id === 'anamorphic')!.params, ctxOf(sc.layer.w, sc.layer.h)).passes, { src: sc.layer });
      expect(r.diff.max / Math.max(1, r.peak), n).toBeLessThan(2e-4);
    }
  });
  it('общая база с Deep Glow: склеенный план (Deep Glow + лучи на его уровне 1) совпадает с CPU и с независимым планом лучей', async () => {
    const ctx = ctxOf(241, 135), glow = planDeepGlow({ threshold: 0.9, softness: 0.4 }, ctx), sp = { threshold: 0.9, softness: 0.4, length: 150 };
    const shared = planLightStreaks(sp, ctx, { ns: 'S', reuse: glow.pyramid, output: 'out' }), own = planLightStreaks(sp, ctx);
    const gp = glow.passes.map((p) => (p.output === 'out' ? { ...p, output: 'glowOut' } : p));
    const r = await parity([...gp, ...shared.passes], { src: testFrame(241, 135) });
    const o = await g!.run(own.passes, { src: testFrame(241, 135) });
    expect(r.diff.max / Math.max(1, r.peak)).toBeLessThan(2e-4);
    let m = 0; for (let i = 0; i < o.out.data.length; i++) m = Math.max(m, Math.abs(o.out.data[i]! - r.gpu.data[i]!));
    expect(m / r.peak).toBeLessThan(2e-4);
  });
});

d('GLSL ≙ CPU: Light Sweep', () => {
  const cases: [string, Partial<ParamValues>, number, number][] = [
    ['по умолчанию', {}, 256, 144],
    ['нечётный размер, угол −70°', { angle: -70, position: 0.37 }, 211, 123],
    ['жёсткий край, широкая', { softness: 0, width: 900, position: 0.6 }, 301, 169],
    ['reveal, мягкая кромка', { mode: 'reveal', softness: 1, width: 300, angle: 15 }, 241, 135],
    ['reveal, резкая кромка', { mode: 'reveal', softness: 0, width: 100 }, 241, 135],
    ['без маски по альфе', { maskByAlpha: false, intensity: 6, color: '#33AAFF' }, 211, 123],
    ...GLOW_PRESETS.filter((p) => p.type === 'lightSweep').map((p): [string, Partial<ParamValues>, number, number] => ['пресет ' + p.name, p.params, 241, 135]),
  ];
  for (const [name, params, w, h] of cases) {
    it(name, async () => {
      const r = await parity(planLightSweep(params, ctxOf(w, h)).passes, { src: testFrame(w, h) });
      // один проход, без накопления ошибок: расхождение — только последние биты float32 и крайние значения smoothstep
      expect(r.diff.max / Math.max(1, r.peak), `max ${r.diff.max} peak ${r.peak}`).toBeLessThan(2e-5);
    });
  }
  it('альфа вне полосы возвращается бит-в-бит на GPU, вне полосы кадр идентичен входу', async () => {
    const sc = makeScene('transparent', 480), o = (await g!.run(planLightSweep({ position: 0.5, width: 150, angle: 0 }, ctxOf(480, 270)).passes, { src: sc.layer })).out;
    let same = 0;
    for (let i = 0; i < 480 * 270; i++) { expect(o.data[i * 4 + 3]).toBe(sc.layer.data[i * 4 + 3]); if (o.data[i * 4] === sc.layer.data[i * 4]) same++; }
    expect(same).toBeGreaterThan(480 * 270 * 0.5);
  });
  it('4K и 1080p: полоса в px@1080 одинакова (профиль поперёк, ±0.5 %)', async () => {
    const code = `const o = new Float32Array(w*h*4); for (let i = 0; i < w*h; i++) o[i*4+3] = 1; return o;`;
    const prof = async (W: number, H: number) => {
      const pl = planLightSweep({ angle: 0, width: 400, softness: 0.7, intensity: 1, position: 0.5 }, ctxOf(W, H)), s = H / 1080;
      const xs = [-180, -120, -60, 0, 60, 120, 180].map((d) => Math.round(W / 2 + d * s));
      return (await g!.runLarge(pl.passes, { w: W, h: H, code }, { probes: xs.map((x) => [x, 10] as [number, number]) })).probes.map((p) => p[0]!);
    };
    const a = await prof(1920, 1080), b = await prof(3840, 2160);
    for (let i = 0; i < a.length; i++) expect(Math.abs(a[i]! - b[i]!), `i=${i}`).toBeLessThan(5e-3);
  }, 300000);
});

d('GLSL ≙ CPU: Flash', () => {
  const cases: [string, Partial<ParamValues>, number, number][] = [
    ['add по умолчанию', {}, 211, 123], ['screen, HDR-интенсивность 6', { blend: 'screen', intensity: 6, color: '#33AAFF' }, 211, 123],
    ['mix 0.5 и 3', { blend: 'mix', intensity: 0.5 }, 241, 135], ['mix 3', { blend: 'mix', intensity: 3, color: '#FF8800' }, 241, 135],
    ['без маски', { maskByAlpha: false, intensity: 2 }, 211, 123],
    ...GLOW_PRESETS.filter((p) => p.type === 'flashPro').map((p): [string, Partial<ParamValues>, number, number] => ['пресет ' + p.name, p.params, 241, 135]),
  ];
  for (const [name, params, w, h] of cases) it(name, async () => {
    const r = await parity(planFlash(params, ctxOf(w, h)).passes, { src: testFrame(w, h) });
    expect(r.diff.max / Math.max(1, r.peak), `max ${r.diff.max} peak ${r.peak}`).toBeLessThan(2e-6);
  });
  it('альфа бит-в-бит на GPU; интенсивность 0 — кадр бит-в-бит', async () => {
    const sc = makeScene('transparent', 320), o = (await g!.run(planFlash({ intensity: 0 }, ctxOf(320, 180)).passes, { src: sc.layer })).out;
    for (let i = 0; i < o.data.length; i++) expect(o.data[i]).toBe(sc.layer.data[i]);
  });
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
  it('лучи: 4K и 1080p дают один профиль (±3 % до 0.5 длины)', async () => {
    const run = async (W: number, H: number) => {
      const s = H / 1080, cx = W / 2, cy = H / 2, plan = planLightStreaks({ glowOnly: true, threshold: 0.5, length: 600, width: 8, intensity: 1 }, ctxOf(W, H));
      const rr = [16, 32, 64, 128, 256];
      const r = await g!.runLarge(plan.passes, { w: W, h: H, code: code(cx, cy, Math.round(4 * s)) }, { probes: rr.map((x) => [cx + Math.round(x * s), cy] as [number, number]) });
      return r.probes.map((p) => p[0]!);
    };
    const a = await run(1920, 1080), b = await run(3840, 2160);
    for (let i = 0; i < a.length; i++) expect(Math.abs(b[i]! / a[i]! - 1), `i=${i}`).toBeLessThan(0.03);
  }, 300000);
  it('число проходов и чтений текстур: 2N+p−1 проходов, ровно два полноразмерных; 4K ≈ 3.6× чтений Full HD', () => {
    const a = analyzePlan(planDeepGlow({ levels: 7 }, ctxOf(1920, 1080)).passes), b = analyzePlan(planDeepGlow({ levels: 7 }, ctxOf(3840, 2160)).passes);
    expect(a.passes).toBe(14); expect(b.passes).toBe(15);
    expect(a.fullResPasses).toBe(2); expect(b.fullResPasses).toBe(2);
    expect(b.textureReads / a.textureReads).toBeGreaterThan(3.2); expect(b.textureReads / a.textureReads).toBeLessThan(4);
  });
});
