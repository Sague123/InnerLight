/** Нумерованные последовательности кадров по списку имён файлов: группы, номер первого кадра, пропуски. */

export const IMAGE_EXT = ['tga', 'png', 'exr', 'bmp', 'jpg', 'jpeg', 'tif', 'tiff', 'dpx'];
export const VIDEO_EXT = ['mov', 'mp4', 'avi', 'mkv', 'webm', 'm4v', 'mxf'];
export const AUDIO_EXT = ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac'];
/** Служебные файлы HLAE, которые прототип узнаёт, но не импортирует. */
export const AUX_EXT = ['xml', 'bvh', 'agr', 'txt', 'cfg', 'json', 'log'];

export const extOf = (f: string) => { const i = f.lastIndexOf('.'); return i < 0 ? '' : f.slice(i + 1).toLowerCase(); };
export const stemOf = (f: string) => { const i = f.lastIndexOf('.'); return i < 0 ? f : f.slice(0, i); };

export interface Sequence {
  /** Часть имени до номера (может быть пустой: `00000.tga`). */
  prefix: string;
  ext: string;
  /** Ширина номера (минимальная из встреченных). */
  padding: number;
  first: number;
  last: number;
  /** Файлы по возрастанию номера. */
  files: string[];
  /** Пропущенные номера (абсолютные номера файлов). */
  missingNumbers: number[];
  /** Номера, встреченные дважды с разной шириной (00001.tga и 1.tga). */
  duplicates: number[];
  /** Шаблон для ffmpeg: `prefix%05d.ext`. */
  pattern: string;
}

const NUM = /^(.*?)(\d+)\.([A-Za-z0-9]+)$/;

export function findSequences(names: readonly string[]): { sequences: Sequence[]; rest: string[] } {
  const groups = new Map<string, { prefix: string; ext: string; items: { n: number; w: number; f: string }[] }>();
  const rest: string[] = [];
  for (const f of names) {
    const ext = extOf(f);
    const m = NUM.exec(f);
    if (!IMAGE_EXT.includes(ext) || !m) { rest.push(f); continue; }
    const key = `${m[1]}\u0000${ext}`;
    const g = groups.get(key) ?? { prefix: m[1]!, ext, items: [] };
    g.items.push({ n: Number(m[2]), w: m[2]!.length, f });
    groups.set(key, g);
  }
  const sequences: Sequence[] = [];
  for (const g of groups.values()) {
    g.items.sort((a, b) => a.n - b.n || a.w - b.w);
    const files: string[] = [], dup: number[] = [];
    let prev = -1;
    for (const it of g.items) { if (it.n === prev) { dup.push(it.n); continue; } files.push(it.f); prev = it.n; }
    const nums = [...new Set(g.items.map((i) => i.n))];
    const first = nums[0]!, last = nums.at(-1)!;
    const have = new Set(nums), missing: number[] = [];
    for (let n = first; n <= last; n++) if (!have.has(n)) missing.push(n);
    const padding = Math.min(...g.items.map((i) => i.w));
    sequences.push({ prefix: g.prefix, ext: g.ext, padding, first, last, files, missingNumbers: missing, duplicates: dup, pattern: `${g.prefix}%0${padding}d.${g.ext}` });
  }
  sequences.sort((a, b) => a.prefix.localeCompare(b.prefix) || a.ext.localeCompare(b.ext));
  return { sequences, rest };
}
