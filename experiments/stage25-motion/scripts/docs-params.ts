/**
 * Генерирует таблицы параметров и пресетов в README.md между маркерами
 * `<!-- PARAMS:begin -->` … `<!-- PARAMS:end -->` — из MOTION_SPECS и presets.ts, чтобы документация не расходилась с кодом.
 * Запуск: `node run.mjs docs-params` (из папки прототипа).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EFFECT_TYPES, MOTION_SPECS, type ParamSpec } from '../src/params.js';
import { buildPreset, PRESET_IDS, PRESET_DEFAULTS } from '../src/presets.js';

const fmt = (v: unknown): string => (Array.isArray(v) ? `[${v.join(', ')}]` : String(v));
const range = (s: ParamSpec): string => (s.type === 'enum' ? (s.options ?? []).join(' / ') : s.min !== undefined ? `${fmt(s.min)} … ${fmt(s.max)}` : '—');
const esc = (t: string): string => t.replace(/\|/g, '\\|').replace(/\n/g, ' ');

const out: string[] = [];
for (const type of EFFECT_TYPES) {
  const spec = MOTION_SPECS[type];
  out.push(`#### \`${type}\` — ${spec.label}`, '', '| Параметр | Ключ | Тип | По умолчанию | min … max (допустимо) | Рабочий диапазон | Ед. | Анимируется | Уровень | Подсказка |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const [key, s] of Object.entries(spec.params)) {
    out.push(`| ${s.label} | \`${key}\` | ${s.type} | ${fmt(s.default)} | ${range(s)} | ${s.work ? `${s.work[0]} … ${s.work[1]}` : '—'} | ${s.unit ?? ''} | ${s.animatable ? 'да' : 'нет'} | ${s.tier ?? 'all'} | ${esc(s.hint ?? '')} |`);
  }
  out.push('');
}
out.push('#### Пресеты', '', '| id (`motion-…`) | Название | Эффекты по порядку | Привязки (что бьёт ключами) | Атака / затухание по умолчанию, с |', '|---|---|---|---|---|');
for (const id of PRESET_IDS) {
  const b = buildPreset(id);
  const d = PRESET_DEFAULTS[id]!;
  const binds = b.bindings.map((x) => `${b.preset.items[x.item]!.type}.${x.param} (${x.kind})`).join(', ');
  out.push(`| \`${b.preset.id}\` | ${b.preset.name} | ${b.preset.items.map((i) => i.type).join(' → ')} | ${binds} | ${d.attack} / ${d.decay} |`);
}
out.push('');

const file = path.resolve(process.cwd(), 'README.md');
const src = readFileSync(file, 'utf8');
const A = '<!-- PARAMS:begin -->', B = '<!-- PARAMS:end -->';
const i = src.indexOf(A), j = src.indexOf(B);
if (i < 0 || j < 0) throw new Error('в README нет маркеров PARAMS');
writeFileSync(file, `${src.slice(0, i + A.length)}\n\n${out.join('\n')}\n${src.slice(j)}`);
console.log(`README: таблицы обновлены (${out.length} строк)`);
