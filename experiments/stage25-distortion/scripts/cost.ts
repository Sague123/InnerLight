/**
 * Стоимость проходов (из плана) + время выполнения на SwiftShader: report/cost.json.   node run.mjs cost
 * ВАЖНО: время — программного рендерера SwiftShader на CPU контейнера, НЕ физического GPU. Оно годится только для сравнения
 * эффектов друг с другом; для оценки на видеокарте используйте столбцы «чтений текстуры» и «пикселей записано».
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { EffectType, ParamValues } from '../src/params.js';
import { analyzePlan, ctxOf, planChain, planEffect, type PassDesc, type Quality } from '../src/plan.js';
import { closeGpu, gpu } from '../tests/helpers.js';
import { GEN } from '../tests/gen.js';

const g = (await gpu())!;
interface Case { name: string; make: (w: number, h: number, q: Quality) => { passes: PassDesc[] }; qualities?: Quality[] }
const sw = (p: PassDesc[]): PassDesc[] => p.map((x) => ({ ...x, inputs: Object.fromEntries(Object.entries(x.inputs).map(([k, v]) => [k, v === 'map' ? 'src' : v])) }));
const one = (t: EffectType, p: Partial<ParamValues>): Case['make'] => (w, h, q) => planEffect(t, p, ctxOf(w, h, q), { mapSize: [w, h] });
const cases: Case[] = [
  { name: 'Turbulent, 3 октавы', make: one('turbulentDisplace', { amount: 40, scale: 200, complexity: 3 }), qualities: ['final', 'preview'] },
  { name: 'Turbulent, 8 октав', make: one('turbulentDisplace', { amount: 40, scale: 200, complexity: 8 }), qualities: ['final', 'preview', 'draft'] },
  { name: 'Wave Warp', make: one('waveWarp', { amplitude: 30 }), qualities: ['final', 'preview'] },
  { name: 'Ripple', make: one('ripple', { radius: 700, amplitude: 24 }), qualities: ['final', 'preview'] },
  { name: 'Bulge', make: one('bulgePinch', { strength: 0.6 }), qualities: ['final', 'preview'] },
  { name: 'Pinch −1 (aa = 3)', make: one('bulgePinch', { strength: -1 }), qualities: ['final', 'preview'] },
  { name: 'Twirl', make: one('twirl', { angle: 200 }), qualities: ['final', 'preview'] },
  { name: 'Displacement Map (карта того же размера)', make: one('displacementMap', { amount: 40 }), qualities: ['final', 'preview'] },
  { name: 'Цепочка Liquid Warp (3 прохода)', make: (w, h, q) => planChain([{ type: 'waveWarp', params: { amplitude: 16 } }, { type: 'waveWarp', params: { amplitude: 9, direction: 115 } }, { type: 'turbulentDisplace', params: { amount: 10, scale: 300, complexity: 2 } }], ctxOf(w, h, q)), qualities: ['final', 'preview'] },
];
const rows: Record<string, unknown>[] = [];
for (const [w, h, reps] of [[1920, 1080, 5], [3840, 2160, 3]] as const) for (const c of cases) for (const q of c.qualities ?? ['final']) {
  const plan = c.make(w, h, q).passes, st = analyzePlan(plan);
  const t = await g.bench(sw(plan), { w, h, code: GEN }, reps);
  rows.push({ эффект: c.name, размер: `${w}×${h}`, качество: q, подвыборок: plan[0]!.uniforms.uAA as number ** 2, проходов: st.passes, 'чтений текстуры, млн': +(st.textureReads / 1e6).toFixed(1), 'записано пикселей, млн': +(st.pixelsWritten / 1e6).toFixed(2), 'промежуточных текстур, МБ': +(st.peakBytes / 1048576).toFixed(1), 'мс (SwiftShader, медиана)': +t.medianMs.toFixed(0) });
  console.log(rows[rows.length - 1]);
}
mkdirSync(path.resolve(process.cwd(), 'report'), { recursive: true });
writeFileSync(path.resolve(process.cwd(), 'report/cost.json'), JSON.stringify({ renderer: g.info.renderer, note: 'время — SwiftShader на CPU контейнера, не физический GPU', rows }, null, 2));
await closeGpu();
