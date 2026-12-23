/**
 * Шрифты на диске: импорт TTF/OTF/TTC в папку проекта fonts/, шрифты системы, чтение файла по записи документа.
 *
 * Правило владельца: копировать в проект можно только шрифт, встраивание которого разрешено в самом файле. Остальные системные шрифты
 * работают на этой машине по отпечатку содержимого, файла в проекте нет — об этом предупреждает интерфейс.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FontAssetT } from '../core/schema.js';
import { contentId, facesOf } from '../core/text/font.js';
import { embedding, FontError, readFaces, type FaceInfo } from '../core/text/sfnt.js';
import { writeAtomic } from './project-file.js';

export const FONT_DIR = 'fonts';
export const FONT_EXT = ['ttf', 'otf', 'ttc', 'otc'];
export const MAX_FONT_BYTES = 64 * 1024 * 1024;

const slug = (s: string) => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).toLowerCase() || 'font';
const faceOf = ({ index, style, weight, italic, wght, cyrillic }: FaceInfo) => ({ index, style, weight, italic, wght: wght && { min: wght.min, max: wght.max }, cyrillic });

async function load(source: string): Promise<{ bytes: Uint8Array; faces: FaceInfo[]; hash: string }> {
  const st = await fs.stat(source).catch(() => null);
  if (!st?.isFile()) throw new FontError('файл шрифта не найден');
  if (st.size > MAX_FONT_BYTES) throw new FontError(`шрифт больше ${MAX_FONT_BYTES / 1024 / 1024} МБ`);
  const bytes = new Uint8Array(await fs.readFile(source));
  // контуры разбираются до записи: битый файл не должен попасть в проект
  return { bytes, faces: facesOf(bytes).map((f) => f.info), hash: contentId(bytes) };
}

/** Записи проекта из одного файла: гарнитура — запись (в коллекции .ttc их бывает несколько). */
function assets(source: 'project' | 'local', file: string | null, name: string, hash: string, faces: readonly FaceInfo[]): FontAssetT[] {
  return [...new Set(faces.map((f) => f.family))].map((family, i) => {
    const own = faces.filter((f) => f.family === family);
    return { id: `font_${hash}${i ? `_${i + 1}` : ''}`, family, source, note: embedding(own[0]!).note, files: [{ file, name, hash, faces: own.map(faceOf) }] };
  });
}

/**
 * Проверить файл и скопировать его в fonts/ проекта под именем по содержимому (повтор ничего не меняет). Ошибки — словами для человека;
 * при ошибке папка проекта не меняется. Документ не трогает: записи кладёт команда add_font.
 */
export async function importFont(projectDir: string, source: string): Promise<FontAssetT[]> {
  const { bytes, faces, hash } = await load(source);
  for (const f of faces) {
    const e = embedding(f);
    if (!e.allowed) throw new FontError(`«${f.family}»: ${e.note}. Скопировать его в проект нельзя. Установите шрифт в систему и выберите его в списке «Системные»: он будет работать только на этом компьютере.`);
  }
  const first = faces[0]!, ext = readFaces(bytes).length > 1 ? 'ttc' : first.format === 'otf' ? 'otf' : 'ttf', name = `${slug(first.family)}-${hash}.${ext}`;
  const dir = path.join(projectDir, FONT_DIR), file = path.join(dir, name);
  const same = await fs.readFile(file).then((b) => contentId(new Uint8Array(b)) === hash, () => false);
  if (!same) { await fs.mkdir(dir, { recursive: true }); await writeAtomic(file, bytes); }
  return assets('project', `${FONT_DIR}/${name}`, path.basename(source), hash, faces);
}

/** Файл шрифта проекта — только внутри папки fonts (путь в чужом проекте мог быть любым). null — файла нет. */
export async function readProjectFont(projectDir: string, file: string): Promise<Uint8Array | null> {
  const root = path.resolve(projectDir, FONT_DIR), full = path.resolve(projectDir, ...file.split('/')), rel = path.relative(root, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new FontError('путь шрифта выходит за папку проекта');
  return fs.readFile(full).then((b) => new Uint8Array(b), (e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e; });
}

/* ───────────── Шрифты системы ───────────── */

export interface SystemFace extends FaceInfo { file: string }
/** Гарнитура системы для списка. copyable — файлы можно положить в проект; иначе note говорит почему нет. */
export interface SystemFamily { family: string; faces: number; cyrillic: boolean; variable: boolean; copyable: boolean; note: string }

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

async function fontFiles(dir: string, depth = 0): Promise<string[]> {
  if (depth > 6) return [];
  const list = await fs.readdir(dir, { withFileTypes: true }).catch(() => []), out: string[] = [];
  for (const e of list.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await fontFiles(p, depth + 1)));
    else if (FONT_EXT.includes(path.extname(e.name).slice(1).toLowerCase())) out.push(p);
  }
  return out;
}

/** Все пригодные начертания. Битые и неподдерживаемые файлы пропускаются — их число в skipped. */
export async function scanFonts(dirs: readonly string[] = fontDirs()): Promise<{ faces: SystemFace[]; skipped: number }> {
  const all = [...new Set((await Promise.all(dirs.map((d) => fontFiles(d)))).flat())], faces: SystemFace[] = [];
  let skipped = 0, next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < all.length) {
      const file = all[next++]!;
      try {
        if ((await fs.stat(file)).size > MAX_FONT_BYTES) { skipped++; continue; }
        const own = readFaces(new Uint8Array(await fs.readFile(file))).filter((f) => f.outlines === 'glyf' || f.outlines === 'cff');
        if (!own.length) skipped++;
        faces.push(...own.map((f) => ({ ...f, file })));
      } catch (e) { if (!(e instanceof FontError) && !(e as NodeJS.ErrnoException).code) throw e; skipped++; }
    }
  }));
  const key = (f: SystemFace) => `${f.family}\u0000${String(f.weight).padStart(4, '0')}${f.italic ? 1 : 0}\u0000${f.file}`;
  return { faces: faces.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)), skipped };
}

/** Список системных шрифтов. Папки читаются один раз — при первом обращении; refresh — перечитать. */
export class SystemFonts {
  #dirs: () => readonly string[];
  #scan: Promise<SystemFace[]> | null = null;
  #hash = new Map<string, Promise<string | null>>();
  constructor(dirs: () => readonly string[] = fontDirs) { this.#dirs = dirs; }

  #faces(refresh = false): Promise<SystemFace[]> {
    if (refresh || !this.#scan) { this.#hash.clear(); this.#scan = scanFonts(this.#dirs()).then((r) => r.faces); }
    return this.#scan;
  }
  #hashOf(file: string): Promise<string | null> {
    let h = this.#hash.get(file);
    if (!h) this.#hash.set(file, (h = fs.readFile(file).then((b) => contentId(new Uint8Array(b)), () => null)));
    return h;
  }

  async list(refresh = false): Promise<SystemFamily[]> {
    const by = new Map<string, SystemFace[]>();
    for (const f of await this.#faces(refresh)) { const l = by.get(f.family); if (l) l.push(f); else by.set(f.family, [f]); }
    return [...by].map(([family, faces]) => {
      const bad = faces.map((f) => embedding(f)).find((e) => !e.allowed);
      return { family, faces: faces.length, cyrillic: faces.some((f) => f.cyrillic), variable: faces.some((f) => f.wght), copyable: !bad, note: (bad ?? embedding(faces[0]!)).note };
    });
  }

  /** Взять гарнитуру в проект: все её файлы копируются, а если хоть один нельзя — вся гарнитура остаётся только на этой машине. */
  async use(projectDir: string, family: string): Promise<FontAssetT[]> {
    const faces = (await this.#faces()).filter((f) => f.family === family), files = [...new Set(faces.map((f) => f.file))];
    if (!files.length) throw new FontError(`шрифт «${family}» не найден среди установленных`);
    const copy = faces.every((f) => embedding(f).allowed), out: FontAssetT[] = [];
    let why: unknown = null;
    for (const file of files) {
      try {
        const got = copy ? await importFont(projectDir, file) : await load(file).then((x) => assets('local', null, path.basename(file), x.hash, x.faces));
        out.push(...got.filter((a) => a.family === family));
      } catch (e) { why = e; }
    }
    if (!out.length) throw why instanceof Error ? why : new FontError(`шрифт «${family}» не читается`);
    const first = out[0]!, seen = new Set<string>();
    // одинаковые копии одного файла в разных папках — один раз
    const own = out.flatMap((a) => a.files).filter((f) => !seen.has(f.hash) && seen.add(f.hash));
    const bad = faces.map((f) => embedding(f)).find((e) => !e.allowed);
    return [{ ...first, ...(bad ? { note: bad.note } : {}), files: own }];
  }

  /**
   * Файл шрифта, которого нет в проекте: сначала по отпечатку, затем — та же гарнитура с тем же начертанием другой версии (exact: false).
   * Ищется только среди установленных: путь из документа сюда не попадает.
   */
  async read(family: string, want: FontAssetT['files'][number]): Promise<{ bytes: Uint8Array; exact: boolean } | null> {
    const faces = (await this.#faces()).filter((f) => f.family === family);
    const face = want.faces[0]!, like = (f: SystemFace) => f.italic === face.italic && f.weight === face.weight && f.style === face.style;
    let other: string | null = null;
    for (const file of [...new Set(faces.map((f) => f.file))].sort((a, b) => Number(path.basename(b) === want.name) - Number(path.basename(a) === want.name))) {
      if ((await this.#hashOf(file)) === want.hash) return { bytes: new Uint8Array(await fs.readFile(file)), exact: true };
      if (!other && faces.some((f) => f.file === file && like(f))) other = file;
    }
    return other ? { bytes: new Uint8Array(await fs.readFile(other)), exact: false } : null;
  }
}
