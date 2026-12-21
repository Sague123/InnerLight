/**
 * Таблицы параметров и пресетов для README (из GLOW_SPECS / GLOW_PRESETS — единственный источник).
 *   node experiments/stage25-glow/run.mjs docs-params   → переписывает блок между <!-- PARAMS:begin --> и <!-- PARAMS:end --> в README.md
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { GLOW_PRESETS, GLOW_SPECS, type EffectType, type ParamSpec } from '../src/params.js';

const fmt = (v: unknown) => (typeof v === 'number' ? String(+v.toFixed(4)) : String(v));
const range = (s: ParamSpec) => (s.type === 'number' ? `${fmt(s.min)} … ${fmt(s.max)}${s.step === 1 ? ', целое' : ''}${s.unit ? ` ${s.unit}` : ''}` : s.type === 'enum' ? s.options!.join(' \\| ') : s.type === 'color' ? '#RRGGBB' : 'вкл/выкл');
const work = (s: ParamSpec) => (s.work ? `${fmt(s.work[0])} … ${fmt(s.work[1])}` : '—');
const anim = (s: ParamSpec) => (s.animatable ? 'да' : 'нет');

let md = '';
for (const t of Object.keys(GLOW_SPECS) as EffectType[]) {
  const spec = GLOW_SPECS[t];
  md += `\n#### ${spec.label} (\`${t}\`)\n\n| Параметр | id | По умолчанию | Диапазон | Рабочий диапазон | Анимируем | Смысл |\n|---|---|---|---|---|---|---|\n`;
  for (const [k, s] of Object.entries(spec.params)) md += `| ${s.label} | \`${k}\` | ${fmt(s.default)} | ${range(s)} | ${work(s)} | ${anim(s)} | ${s.hint ?? ''} |\n`;
  md += `\n**Пресеты:**\n\n| Пресет | id | Значения |\n|---|---|---|\n`;
  for (const p of GLOW_PRESETS.filter((x) => x.type === t)) md += `| ${p.name} | \`${p.id}\` | ${Object.entries(p.params).map(([k, v]) => `${k}=${fmt(v)}`).join(', ')} |\n`;
}
const file = path.resolve(process.cwd(), 'README.md');
const src = readFileSync(file, 'utf8');
const a = src.indexOf('<!-- PARAMS:begin -->'), b = src.indexOf('<!-- PARAMS:end -->');
if (a < 0 || b < 0) { console.log(md); process.exit(0); }
writeFileSync(file, src.slice(0, a) + '<!-- PARAMS:begin -->\n' + md + src.slice(b));
console.log('README.md: таблицы параметров обновлены');
