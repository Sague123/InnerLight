/** Печатает таблицы параметров для README из KEYING_SPECS (чтобы документация не расходилась с кодом). */
import { KEYING_SPECS, KEYING_PRESETS, type ParamSpec } from '../src/params.js';
const fmt = (v: unknown) => (typeof v === 'boolean' ? (v ? 'да' : 'нет') : String(v));
const range = (s: ParamSpec) => (s.type === 'number' ? `${s.min}…${s.max}${s.unit ? ' ' + s.unit : ''}` : s.type === 'enum' ? s.options!.join(' \\| ') : s.type === 'color' ? 'цвет #RRGGBB' : 'да/нет');
const work = (s: ParamSpec) => (s.work ? `${s.work[0]}…${s.work[1]}` : '—');
for (const [type, spec] of Object.entries(KEYING_SPECS)) {
  console.log(`\n#### ${spec.label} (\`${type}\`)\n\n| Параметр | Смысл | Умолчание | Допустимо | Рабочий диапазон |\n|---|---|---|---|---|`);
  for (const [k, s] of Object.entries(spec.params)) console.log(`| \`${k}\` | ${s.label}${s.hint ? ' — ' + s.hint.replace(/\|/g, '\\|') : ''} | ${fmt(s.default)} | ${range(s)} | ${work(s)} |`);
}
console.log('\n#### Пресеты\n\n| Пресет | Узел | Значения |\n|---|---|---|');
for (const p of KEYING_PRESETS) console.log(`| ${p.name} | \`${p.type}\` | ${Object.entries(p.params).map(([k, v]) => `${k}=${fmt(v)}`).join(', ')} |`);
