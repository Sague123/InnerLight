/**
 * Стоимость проходов и текстур (из плана) + время выполнения на SwiftShader: report/cost.json.   node run.mjs cost
 * ВАЖНО: время — программного рендерера SwiftShader на CPU контейнера, НЕ физического GPU. Оно годится только для сравнения
 * проходов друг с другом; для оценки на видеокарте используйте столбцы «чтений текстуры» и «пикселей записано».
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ParamValues } from '../src/params.js';
import { analyzePlan, ctxOf, planDirectionalBlur, planMotionBlur, planRadialBlur, planShake, planVectorMotionBlur, planZoomPunch, type PassDesc, type Quality } from '../src/plan.js';
import { closeGpu, gpu } from '../tests/helpers.js';

const GEN = `const d = new Float32Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; const v = ((x ^ y) & 255) / 255; d[o] = v * 4; d[o + 1] = v; d[o + 2] = 0.2; d[o + 3] = 1; } return d;`;
const g = (await gpu())!;
interface Case { name: string; make: (w: number, h: number, q: Quality) => { passes: PassDesc[] }; qualities?: Quality[] }
const cases: Case[] = [
  { name: 'Shake (поза, 1 выборка)', make: (w, h, q) => planShake({ time: 0.7, amount: 30, rotation: 2 }, ctxOf(w, h, q)) },
  { name: 'Shake + затвор 180°, 16 выборок', make: (w, h, q) => planShake({ mode: 'impact', time: 0.02, amount: 40, shutter: 180, samples: 16 }, ctxOf(w, h, q, 24)), qualities: ['final', 'preview', 'draft'] },
  { name: 'Zoom Punch (поза)', make: (w, h, q) => planZoomPunch({ time: 0.05, strength: 0.3 }, ctxOf(w, h, q)) },
  { name: 'Zoom Punch + размытие, 24 выборки', make: (w, h, q) => planZoomPunch({ time: 0.05, strength: 0.3, shutter: 270, samples: 24 }, ctxOf(w, h, q, 24)), qualities: ['final', 'preview', 'draft'] },
  { name: 'Directional 200 px, 64 выборки', make: (w, h, q) => planDirectionalBlur({ length: 200, samples: 64 }, ctxOf(w, h, q)), qualities: ['final', 'preview', 'draft'] },
  { name: 'Directional 600 px, 128 выборок', make: (w, h, q) => planDirectionalBlur({ length: 600, samples: 128 }, ctxOf(w, h, q)), qualities: ['final', 'preview', 'draft'] },
  { name: 'Radial зум 0.4 + вращение, 64 выборки', make: (w, h, q) => planRadialBlur({ zoom: 0.4, spin: 15, samples: 64 }, ctxOf(w, h, q)), qualities: ['final', 'preview', 'draft'] },
  { name: 'Vector Motion Blur, 64 выборки', make: (w, h, q) => planVectorMotionBlur({ velocityX: 2400, samples: 64 }, ctxOf(w, h, q)), qualities: ['final', 'preview', 'draft'] },
  { name: 'Motion Blur временной, 16 кадров (только накопление)', make: (w, h, q) => planMotionBlur({ samples: 16 }, ctxOf(w, h, q, 24), 1), qualities: ['final', 'preview', 'draft'] },
];
const rows: Record<string, unknown>[] = [];
for (const [w, h, reps] of [[1920, 1080, 5], [3840, 2160, 3]] as const) for (const c of cases) for (const q of c.qualities ?? ['final']) {
  const plan = c.make(w, h, q).passes, st = analyzePlan(plan);
  // у временного плана входы f0…f(N−1)/ref — отдельные кадры; для замера стоимости подставляем один и тот же src (чтения те же)
  const bench = plan.map((p) => ({ ...p, inputs: Object.fromEntries(Object.entries(p.inputs).map(([k, v]) => [k, /^f\d+$|^ref$/.test(v) ? 'src' : v])) }));
  const t = await g.bench(bench, { w, h, code: GEN }, reps);
  rows.push({ эффект: c.name, размер: `${w}×${h}`, качество: q, проходов: st.passes, полноразмерных: st.fullResPasses, 'чтений текстуры, млн': +(st.textureReads / 1e6).toFixed(1), 'пикселей записано, млн': +(st.pixelsWritten / 1e6).toFixed(2), 'пик промежуточных текстур, МБ': +(st.peakBytes / 2 ** 20).toFixed(1), 'SwiftShader, мс (медиана)': +t.medianMs.toFixed(0) });
  console.log(rows[rows.length - 1]);
}
mkdirSync(path.resolve(process.cwd(), 'report'), { recursive: true });
writeFileSync(path.resolve(process.cwd(), 'report/cost.json'), JSON.stringify({ renderer: g.info.renderer, note: 'время — SwiftShader на CPU контейнера, не физический GPU; RGBA16F-оценка текстур: 8 Б/пиксель', rows }, null, 1));
await closeGpu();
void ({} as ParamValues);
