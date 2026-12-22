/** Таблицы параметров и пресетов для README из src/params.ts и src/presets.ts.   node run.mjs docs-params > /tmp/params.md */
import { DISTORTION_SPECS, EFFECT_TYPES, type ParamSpec } from '../src/params.js';
import { buildPreset, PRESET_IDS } from '../src/presets.js';

const fmt = (v: unknown): string => (Array.isArray(v) ? `[${v.join(', ')}]` : v === '' ? '«пусто»' : String(v));
const range = (s: ParamSpec): string => (s.type === 'number' || s.type === 'vec2' ? `${s.min}…${s.max}${s.work ? ` (раб. ${s.work[0]}…${s.work[1]})` : ''}` : s.options ? s.options.join(' / ') : '—');
for (const t of EFFECT_TYPES) {
  const spec = DISTORTION_SPECS[t];
  console.log(`#### \`${t}\` — ${spec.label}\n\n| параметр | подпись | по умолч. | диапазон | ед. | анимируемый | уровень | подсказка |\n|---|---|---|---|---|---|---|---|`);
  for (const [k, s] of Object.entries(spec.params)) console.log(`| \`${k}\` | ${s.label} | ${fmt(s.default)} | ${range(s)} | ${s.unit ?? ''} | ${s.animatable ? 'да' : 'нет'} | ${s.tier ?? 'all'} | ${(s.hint ?? '').replace(/\|/g, '\\|')} |`);
  console.log('');
}
console.log('#### Пресеты\n\n| id | название | вид | эффекты | привязки |\n|---|---|---|---|---|');
for (const id of PRESET_IDS) {
  const b = buildPreset(id);
  console.log(`| \`${b.preset.id}\` | ${b.preset.name} | ${b.continuous ? 'непрерывный' : 'на удары'} | ${b.preset.items.map((i) => i.type).join(' → ')} | ${b.bindings.map((x) => `${x.item}.${x.param}:${x.kind}`).join(', ') || '—'} |`);
}
