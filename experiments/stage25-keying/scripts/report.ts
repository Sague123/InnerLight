/**
 * Отчёт: кадры до/после, маски α, увеличенные края, метрики против истины и сверка CPU↔GLSL.
 *   node experiments/stage25-keying/run.mjs report [каталог]     (по умолчанию experiments/stage25-keying/report)
 * Кадры рисует GLSL (Chromium/WebGL2), если он запускается; иначе — CPU, и это записано в metrics.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchGpu, type GpuSession } from '../src/gpu-runner.js';
import { runPlanCpu } from '../src/cpu.js';
import { alphaToGray, crop, encodePng, hstack, newImg, overPremulLinear, solid, upscale, vstack, type Img } from '../src/image.js';
import { diffImages, edgeBand, elementStat, evaluateScene, HAIR_ELEMENTS, psnr, SOLID_ELEMENTS } from '../src/metrics.js';
import { KEYING_PRESETS, applyPreset, type KeyerType, type ParamValues } from '../src/params.js';
import { planCost, planKeyer, type PassDesc, type PlanContext } from '../src/plan.js';
import { makeScene, testBackgrounds, truthOver, type Scene } from '../src/scenes.js';
import { hexToRgb, srgbDecode } from '../src/color.js';

const outDir = path.resolve(process.argv[2] ?? path.join(process.cwd(), 'report'));
mkdirSync(outDir, { recursive: true });
const CTX: PlanContext = { srcLinear: false, premulIn: false, premulOut: true, scale: 1 };
const gpu: GpuSession | null = await launchGpu();
const metrics: Record<string, unknown> = {
  renderer: gpu ? gpu.info : 'CPU (Chromium не запустился)',
  note: 'Синтетические сцены с известной истиной; реальный футаж не использовался.',
};

async function exec(plan: PassDesc[], inputs: Record<string, Img>): Promise<{ img: Img; cpu: Img; parity: { max: number; psnr8: number } }> {
  const cpu = runPlanCpu(plan, inputs);
  if (!gpu) return { img: cpu, cpu, parity: { max: 0, psnr8: Infinity } };
  const g = (await gpu.run(plan, inputs)).out;
  // 8-битная сверка: что увидит человек после округления
  const q = (i: Img): Img => { const o = newImg(i.w, i.h); for (let k = 0; k < i.data.length; k++) o.data[k] = Math.round(Math.min(Math.max(i.data[k]!, 0), 1) * 255) / 255; return o; };
  return { img: g, cpu, parity: { max: diffImages(cpu, g).max, psnr8: psnr(q(cpu), q(g)) } };
}
const save = (name: string, img: Img) => writeFileSync(path.join(outDir, name), encodePng(img));
const over = (fg: Img, bg: Img) => overPremulLinear(fg, bg, srgbDecode);
const errImg = (a: Img, b: Img, k = 4): Img => { const o = newImg(a.w, a.h, [0, 0, 0, 1]); for (let i = 0; i < a.w * a.h; i++) { const e = Math.min(Math.abs(a.data[i * 4 + 3]! - b.data[i * 4 + 3]!) * k, 1); o.data.set([e, e * 0.3, 0, 1], i * 4); } return o; };
const trueAlphaImg = (sc: Scene): Img => { const o = newImg(sc.w, sc.h, [0, 0, 0, 1]); for (let i = 0; i < sc.w * sc.h; i++) { const a = sc.alpha[i]!; o.data.set([a, a, a, 1], i * 4); } return o; };
const truthAlphaAsImg = (sc: Scene): Img => { const o = newImg(sc.w, sc.h); for (let i = 0; i < sc.w * sc.h; i++) o.data[i * 4 + 3] = sc.alpha[i]!; return o; };
const alphaOnly = (out: Img): Img => alphaToGray(out);
const checker = (w: number, h: number): Img => { const o = newImg(w, h, [0, 0, 0, 1]); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = ((x >> 4) + (y >> 4)) & 1 ? 0.55 : 0.35; o.data.set([c, c, c, 1], (y * w + x) * 4); } return o; };

async function chromaScene(kind: 'green' | 'blue', presetId: string | null, tag: string) {
  const sc = makeScene(kind, { w: 640 });
  const bgs = testBackgrounds(sc.w, sc.h);
  let params: Partial<ParamValues> = { keyColor: sc.screenHex };
  if (presetId) params = applyPreset('chromaKey', params, KEYING_PRESETS.find((p) => p.id === presetId)!);
  const plan = planKeyer('chromaKey', params, CTX);
  const { img, parity } = await exec(plan, { src: sc.plate });
  const m = evaluateScene(sc, img, bgs);
  const edge = { solid: edgeBand(sc, img, bgs.orange!, SOLID_ELEMENTS), hair: edgeBand(sc, img, bgs.orange!, HAIR_ELEMENTS) };
  const elements = Object.fromEntries(['closeHueA', 'closeHueB', 'whiteLogo', 'blackBar', 'blackDot', 'thinLine', 'head', 'hairDark', 'hairBlond'].map((n) => [n, elementStat(sc, img, n, n.startsWith('hair') || n === 'thinLine' ? 0.5 : 0.98)]));
  metrics[tag] = { params, passes: planCost(plan), parity, ...m, edge, elements };
  const mw = 4;
  const row1 = hstack([sc.plate, over(img, bgs.orange!), truthOver(sc, bgs.orange!), over(img, bgs.dark!)], mw);
  const row2 = hstack([alphaOnly(img), trueAlphaImg(sc), over(img, bgs.light!), errImg(img, truthAlphaAsImg(sc))], mw);
  save(`${tag}_frames.png`, vstack([row1, row2], mw));
  // увеличенные края: эталон | результат на тёмном, светлом, шахматке
  const regions: [string, number, number, number, number][] = kind === 'green'
    ? [['hair', 250, 30, 100, 70], ['closeHueA', 60, 55, 70, 70], ['closeHueB', 60, 160, 70, 60], ['glass', 505, 78, 90, 85]]
    : [['hair', 250, 30, 100, 70], ['closeHueA', 60, 55, 70, 70], ['closeHueB', 60, 160, 70, 60], ['glass', 505, 78, 90, 85]];
  const chk = checker(sc.w, sc.h);
  const rows = regions.map(([, x, y, w, h]) => hstack([upscale(crop(sc.plate, x, y, w, h), 3), upscale(crop(truthOver(sc, bgs.light!), x, y, w, h), 3), upscale(crop(over(img, bgs.light!), x, y, w, h), 3), upscale(crop(truthOver(sc, bgs.dark!), x, y, w, h), 3), upscale(crop(over(img, bgs.dark!), x, y, w, h), 3), upscale(crop(over(img, chk), x, y, w, h), 3)], 3));
  save(`${tag}_edges_zoom.png`, vstack(rows, 4));
  return { sc, img };
}

console.log('chroma green…'); const g = await chromaScene('green', null, 'chroma_green_default');
await chromaScene('green', 'green-screen', 'chroma_green_preset_green-screen');
await chromaScene('green', 'hair-detail', 'chroma_green_preset_hair-detail');
await chromaScene('green', 'clean-edges', 'chroma_green_preset_clean-edges');
console.log('chroma blue…');
await chromaScene('blue', null, 'chroma_blue_default');
await chromaScene('blue', 'blue-screen', 'chroma_blue_preset_blue-screen');

// Despill отдельно: до / после на зелёной сцене, без матте (рефлекс на объекте)
{
  const sc = g.sc;
  const p = planKeyer('despill', { keyColor: sc.screenHex, amount: 1, range: 0.6, restore: 0.3 }, { ...CTX, premulOut: false });
  const { img, parity } = await exec(p, { src: sc.plate });
  // показать только объект: поверх чёрного по истинной α
  const onlyObj = (src: Img): Img => { const o = newImg(sc.w, sc.h, [0, 0, 0, 1]); for (let i = 0; i < sc.w * sc.h; i++) for (let c = 0; c < 3; c++) o.data[i * 4 + c] = src.data[i * 4 + c]! * sc.alpha[i]!; return o; };
  const c = (im: Img) => crop(im, 230, 20, 180, 130);
  save('despill_before_after.png', hstack([upscale(c(onlyObj(sc.plate)), 3), upscale(c(onlyObj(img)), 3), upscale(c(onlyObj(sc.clean)), 3)], 4));
  metrics.despill = { parity };
}

// Black / White
for (const [kind, id, tag] of [['black', 'remove-black', 'luma_remove-black'], ['white', 'remove-white', 'luma_remove-white']] as const) {
  const sc = makeScene(kind, { w: 640 });
  const bgs = testBackgrounds(sc.w, sc.h);
  const preset = KEYING_PRESETS.find((p) => p.id === id)!;
  const plan = planKeyer('lumaKey', applyPreset('lumaKey', {}, preset), CTX);
  const plain = planKeyer('lumaKey', applyPreset('lumaKey', {}, preset) && { ...applyPreset('lumaKey', {}, preset), edgeClean: 0 }, CTX);
  const a = await exec(plan, { src: sc.plate }); const b = await exec(plain, { src: sc.plate });
  const m = evaluateScene(sc, a.img, bgs); const m0 = evaluateScene(sc, b.img, bgs);
  // свойство «без потерь над исходным фоном»: над чёрным (для Remove Black) / над белым — совпадает с исходником
  const home = kind === 'black' ? solid(sc.w, sc.h, [0, 0, 0]) : solid(sc.w, sc.h, [1, 1, 1]);
  const roundtrip = (r: Img) => diffImages(over(r, home), sc.plate, [0, 1, 2]);
  metrics[tag] = { params: applyPreset('lumaKey', {}, preset), parity: a.parity, composite: m.composite, compositeNoClean: m0.composite, roundtripOverSourceBg: { withClean: roundtrip(a.img), withoutClean: roundtrip(b.img) } };
  const chk = checker(sc.w, sc.h);
  save(`${tag}_frames.png`, vstack([hstack([sc.plate, over(a.img, bgs.orange!), over(b.img, bgs.orange!), truthOver(sc, bgs.orange!)], 4), hstack([alphaOnly(a.img), over(a.img, chk), over(b.img, chk), over(a.img, bgs.magenta!)], 4)], 4));
}

// Color Key: любой цвет — выбить зелёный фон, выбить красную ткань, оставить только красную (инверсия)
{
  const sc = g.sc; const bgs = testBackgrounds(sc.w, sc.h);
  const cases: [string, Partial<ParamValues>][] = [
    ['screen_green', { keyColor: '#00B140', tolerance: 0.12, softness: 0.08 }],
    ['shirt_red', { keyColor: '#7C2B30', tolerance: 0.1, softness: 0.06 }],
    ['invert_keep_shirt', { keyColor: '#7C2B30', tolerance: 0.1, softness: 0.06, invert: true }],
    ['white_logo', { keyColor: '#F2F2F2', tolerance: 0.08, softness: 0.05 }],
  ];
  const tiles: Img[] = []; const par: Record<string, unknown> = {};
  for (const [n, p] of cases) { const r = await exec(planKeyer('colorKey', p, CTX), { src: sc.plate }); par[n] = r.parity; tiles.push(over(r.img, bgs.orange!)); tiles.push(alphaOnly(r.img)); }
  metrics.colorKey = par;
  save('colorkey_cases.png', vstack([hstack([tiles[0]!, tiles[2]!, tiles[4]!, tiles[6]!], 4), hstack([tiles[1]!, tiles[3]!, tiles[5]!, tiles[7]!], 4)], 4));
}

// Difference Matte: эталон — тот же экран без объекта (другой шум)
{
  const sc = g.sc; const bgs = testBackgrounds(sc.w, sc.h);
  const ref = makeScene('green', { w: 640, empty: true, seed: 99 }).plate;
  const plan = planKeyer('differenceMatte', { threshold: 0.05, softness: 0.08, edgeClean: 0.5 }, CTX);
  const r = await exec(plan, { src: sc.plate, ref });
  const m = evaluateScene(sc, r.img, bgs);
  const withKeyer = metrics.chroma_green_default as { composite: Record<string, { edgeMae: number }> };
  metrics.differenceMatte = { parity: r.parity, alphaErr: m.alphaErr, bgLeak: m.bgLeak, coreLoss: m.coreLoss, composite: m.composite, note: 'эталон — тот же экран без объекта (независимый шум), без каких-либо ограничений по цвету' };
  save('difference_matte.png', hstack([sc.plate, ref, over(r.img, bgs.orange!), alphaOnly(r.img)], 4));
  void withKeyer;
}

// Matte Refine: сжать / расширить / растушёвка / despot на альфе Chroma Key (цепочка двух эффектов, как в приложении)
{
  const sc = g.sc; const bgs = testBackgrounds(sc.w, sc.h);
  const chroma = await exec(planKeyer('chromaKey', { keyColor: sc.screenHex }, CTX), { src: sc.plate });
  const cases: [string, Partial<ParamValues>][] = [['base', {}], ['shrink_2px', { shrinkGrow: -2 }], ['grow_2px', { shrinkGrow: 2 }], ['feather_3px', { feather: 3 }], ['despot_2px', { despotWhite: 2, despotBlack: 2 }]];
  const row1: Img[] = [], row2: Img[] = []; const par: Record<string, unknown> = {};
  for (const [n, p] of cases) { const r = await exec(planKeyer('matteRefine', p, CTX), { src: chroma.img }); par[n] = r.parity; row1.push(crop(over(r.img, bgs.orange!), 200, 20, 240, 160)); row2.push(crop(alphaOnly(r.img), 200, 20, 240, 160)); }
  metrics.matteRefine = par;
  save('matte_refine.png', vstack([hstack(row1, 4), hstack(row2, 4)], 4));
}

// Исходная альфа: «гарбидж-матте» в исходнике (дыра и полупрозрачная зона) — альфа сохраняется и умножается
{
  const sc = g.sc; const bgs = testBackgrounds(sc.w, sc.h);
  const src = newImg(sc.w, sc.h); src.data.set(sc.plate.data);
  for (let y = 0; y < sc.h; y++) for (let x = 0; x < sc.w; x++) { const i = y * sc.w + x; const d = Math.hypot(x - 320, y - 250); src.data[i * 4 + 3] = d < 40 ? 0 : x > 520 ? 0.5 : 1; }
  const r = await exec(planKeyer('chromaKey', { keyColor: sc.screenHex }, CTX), { src });
  const ref = await exec(planKeyer('chromaKey', { keyColor: sc.screenHex }, CTX), { src: sc.plate });
  let okHole = 0, nHole = 0, okHalf = 0, nHalf = 0;
  for (let y = 0; y < sc.h; y++) for (let x = 0; x < sc.w; x++) { const i = y * sc.w + x; if (src.data[i * 4 + 3] === 0) { nHole++; if (r.img.data[i * 4 + 3] === 0) okHole++; } else if (src.data[i * 4 + 3] === 0.5) { nHalf++; if (Math.abs(r.img.data[i * 4 + 3]! - 0.5 * ref.img.data[i * 4 + 3]!) < 1e-5) okHalf++; } }
  metrics.sourceAlpha = { holePixels: nHole, holeStayedZero: okHole, halfPixels: nHalf, halfEqualsHalfTimesMatte: okHalf, parity: r.parity };
  save('source_alpha.png', hstack([over(src, checker(sc.w, sc.h)), over(r.img, bgs.orange!), alphaOnly(r.img)], 4));
}

writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2));
await gpu?.close();
console.log('готово →', outDir);
void hexToRgb;
