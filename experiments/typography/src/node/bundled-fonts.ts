/** Шрифты прототипа (fonts/, лицензия OFL): байты и адрес на диске. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { FontBook } from '../text/font.js';
import { HERE } from './bundle.js';

export const BUNDLED = ['Unbounded-wght.ttf', 'RussoOne-Regular.ttf', 'Oswald-wght.ttf', 'JetBrainsMono-wght.ttf', 'PlayfairDisplay-Italic-wght.ttf'] as const;
export const fontFile = (name: string) => path.join(HERE, 'fonts', name);
export const readFont = async (name: string) => new Uint8Array(await fs.readFile(fontFile(name)));

export async function bundledBook(): Promise<FontBook> {
  const book = new FontBook();
  for (const f of BUNDLED) book.add(await readFont(f), 'bundled');
  return book;
}
