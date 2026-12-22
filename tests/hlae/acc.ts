/**
 * Синтетические записи HLAE для тестов (tests/hlae/synth): собираются один раз на версию генератора и лежат во временной папке ОС.
 * Сборка — во временную папку и rename (атомарно): параллельные тест-файлы не видят наполовину готовый набор.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeAcceptanceSet } from './synth/make.js';

let ready: Promise<string> | null = null;

async function signature(): Promise<string> {
  const dir = path.join(import.meta.dirname, 'synth');
  const h = createHash('sha1');
  for (const f of (await readdir(dir)).sort()) h.update(f).update(await readFile(path.join(dir, f)));
  return h.digest('hex').slice(0, 12);
}

/** Папка с наборами rec_500fps, rec_mixed и т. д. Тесты только читают её. */
export function accDir(): Promise<string> {
  ready ??= (async () => {
    const final = path.join(os.tmpdir(), `innerlight-hlae-acc-${await signature()}`);
    if (existsSync(path.join(final, '.done'))) return final;
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'innerlight-hlae-tmp-'));
    await makeAcceptanceSet(tmp);
    await import('node:fs/promises').then((fs) => fs.writeFile(path.join(tmp, '.done'), ''));
    try { await rename(tmp, final); } catch { await rm(tmp, { recursive: true, force: true }); } // другой процесс успел первым
    return final;
  })();
  return ready;
}
