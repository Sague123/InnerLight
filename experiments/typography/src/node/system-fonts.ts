/** Шрифты системы: Windows, macOS, Linux. Читаются только заголовки; контуры — когда шрифт выбран. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FontError, readFaces, type FaceInfo } from '../text/sfnt.js';

export interface SystemFont extends FaceInfo { file: string }

/** Папки шрифтов: системные и личные (на Windows шрифт «только для меня» лежит в LocalAppData). */
export function fontDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  if (platform === 'win32') {
    const j = path.win32.join;
    return [j(env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows', 'Fonts'), j(env.LOCALAPPDATA ?? j(home, 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts')];
  }
  const j = path.posix.join;
  if (platform === 'darwin') return ['/System/Library/Fonts', '/Library/Fonts', j(home, 'Library', 'Fonts')];
  return ['/usr/share/fonts', '/usr/local/share/fonts', j(env.XDG_DATA_HOME ?? j(home, '.local', 'share'), 'fonts'), j(home, '.fonts')];
}

async function files(dir: string, depth = 0): Promise<string[]> {
  if (depth > 6) return [];
  const list = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: string[] = [];
  for (const e of list.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(p, depth + 1)));
    else if (/\.(ttf|otf|ttc|otc)$/i.test(e.name)) out.push(p);
  }
  return out;
}

/** Все пригодные начертания. Битые и неподдерживаемые файлы пропускаются — их число в skipped. */
export async function systemFonts(dirs: readonly string[] = fontDirs()): Promise<{ fonts: SystemFont[]; skipped: number }> {
  const all = [...new Set((await Promise.all(dirs.map((d) => files(d)))).flat())], fonts: SystemFont[] = [];
  let skipped = 0, next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < all.length) {
      const file = all[next++]!;
      try {
        const own = readFaces(new Uint8Array(await fs.readFile(file))).filter((f) => f.outlines === 'glyf' || f.outlines === 'cff');
        if (!own.length) skipped++;
        fonts.push(...own.map((f) => ({ ...f, file })));
      } catch (e) { if (!(e instanceof FontError) && !(e as NodeJS.ErrnoException).code) throw e; skipped++; }
    }
  }));
  const key = (f: SystemFont) => `${f.family}\u0000${String(f.weight).padStart(4, '0')}${f.italic ? 1 : 0}\u0000${f.file}`;
  return { fonts: fonts.sort((a, b) => (key(a) < key(b) ? -1 : 1)), skipped };
}
