/** Сводка CPU↔GLSL по всем эффектам и пресетам: report/parity.json.   node run.mjs parity */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { closeGpu, gpu, parity, testFrame } from '../tests/helpers.js';
import { ctxOf, planFor, type Quality } from '../src/plan.js';
import { GLOW_PRESETS, type EffectType, type ParamValues } from '../src/params.js';
import { makeScene } from '../src/scenes.js';

const g = (await gpu())!;
const rows: { effect: string; case: string; size: string; maxAbs: number; peak: number; rel: number; passes: number }[] = [];
const add = async (effect: EffectType, name: string, params: Partial<ParamValues>, w: number, h: number, q: Quality = 'final', src = testFrame(w, h)) => {
  const plan = planFor(effect, params, ctxOf(w, h, q)).passes, r = await parity(plan, { src }, g);
  rows.push({ effect, case: name, size: `${w}×${h}${q === 'final' ? '' : ' ' + q}`, maxAbs: r.diff.max, peak: r.peak, rel: r.diff.max / Math.max(1, r.peak), passes: plan.length });
};
for (const t of ['deepGlow', 'lightStreaks', 'lightSweep', 'flashPro'] as EffectType[]) {
  await add(t, 'по умолчанию', {}, 241, 135);
  await add(t, 'нечётный размер', {}, 211, 123);
  for (const p of GLOW_PRESETS.filter((x) => x.type === t)) {
    await add(t, p.name, p.params, 241, 135);
    const sc = makeScene('neon', 320); await add(t, p.name + ' (сцена neon)', p.params, sc.layer.w, sc.layer.h, 'final', sc.layer);
  }
}
for (const q of ['preview', 'draft'] as const) { await add('deepGlow', 'по умолчанию', {}, 301, 169, q); await add('lightStreaks', 'по умолчанию', { directions: 3 }, 301, 169, q); }
mkdirSync(path.resolve(process.cwd(), 'report'), { recursive: true });
writeFileSync(path.resolve(process.cwd(), 'report/parity.json'), JSON.stringify({ renderer: g.info.renderer, rows }, null, 1));
const worst: Record<string, number> = {};
for (const r of rows) worst[r.effect] = Math.max(worst[r.effect] ?? 0, r.rel);
console.log(rows.length, 'случаев; худшее относительное расхождение по эффектам:', worst);
await closeGpu();
