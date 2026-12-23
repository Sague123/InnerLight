// Запуск TypeScript-скриптов прототипа без новых зависимостей: esbuild (уже есть в проекте) → Node.
//   node experiments/typography/scripts/run.mjs demo [--only text-word-slam-v1] …
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const here = path.join(import.meta.dirname, '..');
const name = process.argv[2];
if (!name) { console.error('какой скрипт? demo | stills | playground | fonts [имя] | golden'); process.exit(2); }
// рядом с исходниками: import.meta.dirname внутри бандла должен указывать на ту же глубину (src/node/…)
const out = path.join(here, 'src', 'node', `.run-${process.pid}.mjs`);
await build({ entryPoints: [path.join(here, 'scripts', `${name}.ts`)], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: out, external: ['playwright-core', 'esbuild', 'ffmpeg-static'], logLevel: 'error', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
try { process.argv.splice(1, 2, out); await import(pathToFileURL(out).href); } finally { await rm(out, { force: true }); }
