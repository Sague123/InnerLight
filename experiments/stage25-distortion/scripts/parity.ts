/** CPU↔GLSL на всех случаях: report/parity.json (худшее относительное расхождение по эффектам, краям и качествам).   node run.mjs parity */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EDGES } from '../src/params.js';
import { ctxOf, planEffect, type Quality } from '../src/plan.js';
import { CASES } from '../tests/cases.js';
import { closeGpu, gpu, parity, testFrame, testMap } from '../tests/helpers.js';

const W = 193, H = 107, src = testFrame(W, H), map = testMap(101, 59), g = (await gpu())!;
const rows: { случай: string; края: string; качество: string; 'отн. расхождение': number }[] = [];
for (const [name, type, p] of CASES) for (const edge of EDGES) for (const q of ['preview', 'final'] as Quality[]) {
  const r = await parity(planEffect(type, { ...p, edge }, ctxOf(W, H, q), { mapSize: [map.w, map.h] }).passes, { src, map }, g);
  rows.push({ случай: name, края: edge, качество: q, 'отн. расхождение': r.diff.max / r.peak });
}
const worst = rows.reduce((a, b) => (b['отн. расхождение'] > a['отн. расхождение'] ? b : a));
const byEffect: Record<string, number> = {};
for (const r of rows) byEffect[r.случай] = Math.max(byEffect[r.случай] ?? 0, r['отн. расхождение']);
mkdirSync(path.resolve(process.cwd(), 'report'), { recursive: true });
writeFileSync(path.resolve(process.cwd(), 'report/parity.json'), JSON.stringify({ renderer: g.info.renderer, cases: rows.length, worst, byEffect }, null, 2));
console.log(rows.length, 'случаев; худшее', worst);
await closeGpu();
