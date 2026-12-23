/** Список системных шрифтов: node experiments/typography/scripts/run.mjs fonts [часть имени] — и сколько времени занял обход. */
import { systemFonts } from '../src/node/system-fonts.js';
import { embedding } from '../src/text/sfnt.js';

const q = (process.argv[2] ?? '').toLowerCase(), t0 = performance.now(), { fonts, skipped } = await systemFonts();
const by = new Map<string, typeof fonts>();
for (const f of fonts) if (f.family.toLowerCase().includes(q)) by.set(f.family, [...(by.get(f.family) ?? []), f]);
for (const [family, list] of [...by].sort(([a], [b]) => a.localeCompare(b, 'ru'))) console.log(`${family} — ${list.map((f) => (f.wght ? `${f.wght.min}…${f.wght.max}` : `${f.weight}`) + (f.italic ? ' курсив' : '')).join(', ')}${list.some((f) => f.cyrillic) ? '' : ' · без кириллицы'}${list.every((f) => embedding(f).allowed) ? '' : ' · встраивать нельзя'}`);
console.log(`\nгарнитур: ${by.size}, начертаний: ${fonts.length}, пропущено файлов: ${skipped}, ${(performance.now() - t0).toFixed(0)} мс`);
