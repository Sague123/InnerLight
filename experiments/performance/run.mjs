// Запуск стенда: TypeScript собирается esbuild (он уже в devDependencies) и выполняется. Конфигурация сборки приложения не нужна и не меняется.
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const here = import.meta.dirname, root = path.join(here, '..', '..');
const out = path.join(here, '.work', 'main.mjs');
await build({
  entryPoints: [path.join(here, 'src', 'main.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', target: 'node22',
  external: ['playwright-core', 'ffmpeg-static', 'electron', 'heic-decode'], logLevel: 'warning',
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
});
process.chdir(root);
const { main } = await import(pathToFileURL(out).href);
process.exitCode = await main(process.argv.slice(2), root);
