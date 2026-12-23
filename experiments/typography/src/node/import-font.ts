/** Импорт TTF/OTF/TTC: проверка файла и права на встраивание, копия в папку проекта `fonts/` под именем по содержимому. */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FontAsset } from '../text/font-asset.js';
import { contentId, Face } from '../text/font.js';
import { embedding, FontError, readFaces } from '../text/sfnt.js';

export const FONT_DIR = 'fonts';
export const MAX_FONT_BYTES = 64 * 1024 * 1024;
const RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Атомарно: временный файл рядом + rename (на Windows антивирус может держать файл — повторяем, как writeAtomic движка). */
async function writeAtomic(file: string, bytes: Uint8Array): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, bytes);
    for (let i = 0; ; i++) {
      try { await fs.rename(tmp, file); return; } catch (e) {
        if (i >= 5 || !RETRY.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
        await new Promise((r) => setTimeout(r, 20 * (i + 1)));
      }
    }
  } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
}

const slug = (s: string) => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).toLowerCase() || 'font';

/**
 * Проверить и скопировать шрифт в проект. Ошибки — FontError словами для человека; при ошибке в папке проекта ничего не меняется.
 * Документ не трогает: вернувшийся FontAsset кладёт команда add_font.
 */
export async function importFont(projectDir: string, source: string): Promise<FontAsset> {
  const st = await fs.stat(source).catch(() => null);
  if (!st?.isFile()) throw new FontError('файл шрифта не найден');
  if (st.size > MAX_FONT_BYTES) throw new FontError(`шрифт больше ${MAX_FONT_BYTES / 1024 / 1024} МБ`);
  const bytes = new Uint8Array(await fs.readFile(source));
  const infos = readFaces(bytes);
  for (const f of infos) { const e = embedding(f); if (!e.allowed) throw new FontError(`«${f.family}»: ${e.note}. Скопировать его в проект нельзя — выберите другой шрифт.`); }
  // разбор до записи: битый файл не должен попасть в проект
  const faces: typeof infos = [];
  let why: unknown = null;
  for (const f of infos) { try { new Face(bytes, f.index); faces.push(f); } catch (e) { why = e; } }
  if (!faces.length) throw why instanceof FontError ? why : new FontError('в файле нет начертаний, которые можно нарисовать');
  const first = faces[0]!, sha = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
  const name = `${slug(first.family)}-${sha}${infos.length > 1 ? '.ttc' : first.format === 'otf' ? '.otf' : '.ttf'}`;
  const dir = path.join(projectDir, FONT_DIR), file = path.join(dir, name);
  await fs.mkdir(dir, { recursive: true });
  if (!(await fs.stat(file).catch(() => null))) await writeAtomic(file, bytes);
  return {
    id: `font_${contentId(bytes)}`, file: `${FONT_DIR}/${name}`, name: path.basename(source), license: embedding(first).note,
    faces: faces.map(({ index, family, style, weight, italic, wght, cyrillic }) => ({ index, family, style, weight, italic, wght, cyrillic })),
  };
}

/** Файл шрифта из документа — только внутри папки fonts проекта (путь в чужом проекте мог быть любым). */
export async function readProjectFont(projectDir: string, asset: Pick<FontAsset, 'file'>): Promise<Uint8Array> {
  const root = path.resolve(projectDir, FONT_DIR), file = path.resolve(projectDir, ...asset.file.split('/')), rel = path.relative(root, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new FontError('путь шрифта выходит за папку проекта');
  return new Uint8Array(await fs.readFile(file));
}
