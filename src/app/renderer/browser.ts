/**
 * Браузер проекта — чистая логика (без DOM и React), чтобы её проверять тестами.
 * Папки и вложение лежат в документе (`doc.browser`) и правятся командами; здесь только чтение: что показать и в каком порядке.
 * Исходные файлы не копируются: у элемента вкладки «Медиа» есть ссылка на файл, а шот показывает ссылки на то, что использует.
 */
import { mediaIdOf } from '../../core/media.js';
import type { AudioClipT, BrowserFolderT, LayerT, MediaT, ProjectDoc, ShotT } from '../../core/schema.js';
import { resolveTime, timeContext } from '../../core/time.js';

export type BrowserTab = 'media' | 'shots';
export type BrowserView = 'list' | 'tiles';

export const mediaRef = (id: string) => `media:${id}`;
export const audioRef = (file: string) => `audio:${file}`;
export const shotRef = (id: string) => `shot:${id}`;
export const refKind = (ref: string) => ref.slice(0, ref.indexOf(':'));
export const refValue = (ref: string) => ref.slice(ref.indexOf(':') + 1);

/** Размер значков (пиксели): границы ползунка и значение по умолчанию. */
export const SIZE_MIN = 32, SIZE_MAX = 160, SIZE_DEFAULT = 56;
export const clampSize = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, n))) : SIZE_DEFAULT);

/** Аудиофайлы проекта: импортированные в библиотеку и уже лежащие на дорожках; один файл — один элемент. */
export function audioAssets(doc: ProjectDoc): { ref: string; name: string; file: string }[] {
  const byFile = new Map<string, { ref: string; name: string; file: string }>();
  for (const a of doc.audioAssets) byFile.set(a.file, { ref: audioRef(a.file), name: a.name, file: a.file });
  for (const c of doc.audio) if (c.file && !byFile.has(c.file)) byFile.set(c.file, { ref: audioRef(c.file), name: c.name, file: c.file });
  return [...byFile.values()];
}

/** Все элементы вкладки (ссылки): медиа и звук либо шоты, в порядке документа. */
export function tabItems(doc: ProjectDoc, tab: BrowserTab): string[] {
  return tab === 'shots' ? doc.shots.map((s) => shotRef(s.id)) : [...doc.media.map((m) => mediaRef(m.id)), ...audioAssets(doc).map((a) => a.ref)];
}

export const foldersOf = (doc: ProjectDoc, tab: BrowserTab, parent: string | null): BrowserFolderT[] => doc.browser.folders.filter((f) => f.tab === tab && f.parent === parent);

/** Элементы папки, которые ещё существуют (звук, чей файл пропал из проекта, не показываем). */
export function folderItems(doc: ProjectDoc, folder: BrowserFolderT): string[] {
  const live = new Set(tabItems(doc, folder.tab));
  return folder.items.filter((i) => live.has(i));
}

/** Элементы вкладки, не лежащие ни в одной папке. */
export function looseItems(doc: ProjectDoc, tab: BrowserTab): string[] {
  const inFolder = new Set(doc.browser.folders.filter((f) => f.tab === tab).flatMap((f) => f.items));
  return tabItems(doc, tab).filter((i) => !inFolder.has(i));
}

/** Сколько элементов в папке, считая подпапки. */
export function folderCount(doc: ProjectDoc, folder: BrowserFolderT): number {
  return folderItems(doc, folder).length + foldersOf(doc, folder.tab, folder.id).reduce((n, f) => n + folderCount(doc, f), 0);
}

/** Папка, где лежит элемент, или null — корень вкладки. */
export const folderOfItem = (doc: ProjectDoc, ref: string): BrowserFolderT | null => doc.browser.folders.find((f) => f.items.includes(ref)) ?? null;

/** Папки вкладки плоским списком для выбора «куда переложить»: с глубиной вложенности. */
export function folderList(doc: ProjectDoc, tab: BrowserTab, skipTree: string | null = null): { folder: BrowserFolderT; depth: number }[] {
  const out: { folder: BrowserFolderT; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of foldersOf(doc, tab, parent)) {
      if (f.id === skipTree) continue;
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Новое имя папки: «Папка», «Папка 2», «Папка 3»… среди папок той же вкладки. */
export function newFolderName(doc: ProjectDoc, tab: BrowserTab, base = 'Папка'): string {
  const names = new Set(doc.browser.folders.filter((f) => f.tab === tab).map((f) => f.name));
  if (!names.has(base)) return base;
  let n = 2;
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** Слои шота: свои, а у шота-экземпляра композиции — слои композиции. */
function layersOf(doc: ProjectDoc, shot: ShotT): LayerT[] {
  return [...shot.layers, ...(shot.comp ? doc.compositions.find((c) => c.id === shot.comp)?.layers ?? [] : [])];
}

/** Медиа, которые использует шот (слоями «Медиа»), без повторов, в порядке слоёв. Это ссылки на файлы проекта, не копии. */
export function usedMedia(doc: ProjectDoc, shot: ShotT): MediaT[] {
  const seen = new Set<string>();
  const out: MediaT[] = [];
  for (const layer of layersOf(doc, shot)) {
    const id = mediaIdOf(layer);
    const media = id ? doc.media.find((m) => m.id === id) : undefined;
    if (media && !seen.has(media.id)) { seen.add(media.id); out.push(media); }
  }
  return out;
}

/** Звук видео, связанный с шотом (клип с link на этот шот). */
export const linkedAudio = (doc: ProjectDoc, shot: ShotT): AudioClipT[] => doc.audio.filter((a) => a.link === shot.id);

/** Шоты, вложенные в данный, в порядке вложения. */
export function nestedShots(doc: ProjectDoc, id: string): ShotT[] {
  return doc.browser.nests.filter((n) => n.parent === id).flatMap((n) => doc.shots.filter((s) => s.id === n.child));
}
/** Шоты, в которые вложен данный. */
export const shotParents = (doc: ProjectDoc, id: string): ShotT[] => doc.browser.nests.filter((n) => n.child === id).flatMap((n) => doc.shots.filter((s) => s.id === n.parent));

/** Шоты, в которые данный вкладывать можно: не он сам, не уже вложенные и не те, что сами лежат внутри него (иначе круг). */
export function nestTargets(doc: ProjectDoc, child: string): ShotT[] {
  const below = new Set([child]);
  for (let grew = true; grew;) { grew = false; for (const n of doc.browser.nests) if (below.has(n.parent) && !below.has(n.child)) { below.add(n.child); grew = true; } }
  return doc.shots.filter((s) => !below.has(s.id) && !doc.browser.nests.some((n) => n.parent === s.id && n.child === child));
}

/** Время для подписи: «0:04.5». */
export const fmtTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
/** Начало и конец шота в секундах (метки и доли уже разрешены). */
export function shotSpan(doc: ProjectDoc, shot: ShotT): { start: number; end: number } {
  const tc = timeContext(doc);
  return { start: resolveTime(tc, shot.start), end: resolveTime(tc, shot.end) };
}
export const shotTrackName = (doc: ProjectDoc, shot: ShotT) => doc.videoTracks.find((t) => t.id === shot.track)?.name ?? shot.track;
