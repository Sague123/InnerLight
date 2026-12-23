// Сборка приложения: основной процесс и preload — esbuild (CJS для Electron), окно — Vite.
import { build } from 'esbuild';
import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { build as vite } from 'vite';

const root = path.join(import.meta.dirname, '..');
const out = path.join(root, 'dist', 'app');
const dev = process.argv.includes('--dev');

await rm(out, { recursive: true, force: true });
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'ffmpeg-static', 'heic-decode'], sourcemap: dev, logLevel: 'warning' };
await build({ ...common, entryPoints: [path.join(root, 'src/app/main/main.ts')], outfile: path.join(out, 'main.cjs') });
await build({ ...common, entryPoints: [path.join(root, 'src/app/preload/preload.ts')], outfile: path.join(out, 'preload.cjs') });
await build({ ...common, entryPoints: [path.join(root, 'src/app/preload/popout-preload.ts')], outfile: path.join(out, 'popout-preload.cjs') });
await vite({ configFile: path.join(root, 'vite.config.ts'), logLevel: 'warn', build: { sourcemap: dev } });
// встроенные шрифты распространяются вместе с текстом своей лицензии (OFL)
const fonts = path.join(root, 'src/app/renderer/font-files'), licenses = path.join(out, 'licenses');
await mkdir(licenses, { recursive: true });
for (const f of (await readdir(fonts)).filter((x) => x.startsWith('OFL-'))) await cp(path.join(fonts, f), path.join(licenses, f));
console.log('собрано → dist/app');
