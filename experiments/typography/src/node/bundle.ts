/** Сборка страницы прототипа esbuild-ом (в приложении то же делает Vite): `?url` — встроенные данные, CSS шрифтов не нужен. */
import path from 'node:path';
import { build, type Plugin } from 'esbuild';

export const HERE = path.join(import.meta.dirname, '..', '..');
export const ROOT = path.join(HERE, '..', '..');

const urls: Plugin = {
  name: 'url-imports',
  setup(b) {
    b.onResolve({ filter: /\?url$/ }, async (a) => {
      const r = await b.resolve(a.path.replace(/\?url$/, ''), { resolveDir: a.resolveDir, kind: a.kind });
      return { path: r.path, namespace: 'as-url' };
    });
    b.onLoad({ filter: /.*/, namespace: 'as-url' }, async (a) => ({ contents: await (await import('node:fs/promises')).readFile(a.path), loader: 'dataurl' }));
  },
};

export async function bundlePage(entry: string): Promise<string> {
  const r = await build({
    entryPoints: [path.join(HERE, 'src', 'web', entry)], bundle: true, write: false, format: 'iife', target: 'chrome120', platform: 'browser', plugins: [urls],
    loader: { '.woff': 'dataurl', '.css': 'empty' }, logLevel: 'error', absWorkingDir: ROOT,
  });
  return r.outputFiles[0]!.text;
}
