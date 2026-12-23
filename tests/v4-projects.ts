/** Проекты формата v4, сделанные прежним кодом (tests/fixtures/v4/make-v4.ts.txt): копия во временной папке, готовая к открытию. */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveFfmpeg } from '../src/node/export.js';
import { accDir } from './hlae/acc.js';

export const fixtures = path.join(import.meta.dirname, 'fixtures', 'v4');

/** Тот же ролик, что у эталонных кадров: зелёный фон #00B140, белый и едущий оранжевый квадраты, серая полоса. */
const KEYED_VIDEO = ['-f', 'lavfi', '-i', 'color=c=0x00B140:s=320x180:r=30:d=2', '-f', 'lavfi', '-i', 'color=c=0xFF8800:s=60x60:r=30:d=2',
  '-filter_complex', '[0]drawbox=x=40:y=20:w=50:h=50:color=white:t=fill,drawbox=x=0:y=150:w=320:h=20:color=0x808080:t=fill[b];[b][1]overlay=x=100+40*t:y=60',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-crf', '10', '-t', '2'];

export async function oldProject(name: 'hlae' | 'keyed', media = true): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `innerlight old ${name} `));
  const acc = name === 'hlae' ? JSON.stringify(await accDir()).slice(1, -1) : '';
  for (const f of ['project.json', 'journal.jsonl']) await fs.writeFile(path.join(dir, f), (await fs.readFile(path.join(fixtures, name, f), 'utf8')).split('@ACC@').join(acc));
  if (name === 'keyed' && media) {
    await fs.mkdir(path.join(dir, 'media'));
    const r = spawnSync(resolveFfmpeg(), ['-v', 'error', '-y', ...KEYED_VIDEO, path.join(dir, 'media', 'green.mp4')]);
    if (r.status !== 0) throw new Error(String(r.stderr));
  }
  return dir;
}
