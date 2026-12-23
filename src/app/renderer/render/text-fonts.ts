/**
 * Загруженные шрифты 2D-текста — одни на окно (вьюпорты, снимки для Claude, экспорт в своём окне). Файлы проекта и системы читает
 * основной процесс. Подбор запасных — встроенные шрифты, затем шрифты проекта в порядке документа: превью и экспорт рисуют одинаково.
 */
import jbUrl from '../font-files/JetBrainsMono-wght.ttf?url';
import oswaldUrl from '../font-files/Oswald-wght.ttf?url';
import playfairUrl from '../font-files/PlayfairDisplay-Italic-wght.ttf?url';
import russoUrl from '../font-files/RussoOne-Regular.ttf?url';
import unboundedUrl from '../font-files/Unbounded-wght.ttf?url';
import type { FontAssetT, ProjectDoc } from '../../../core/schema.js';
import { BUNDLED_FONTS, bundledFont } from '../../../core/text/bundled.js';
import { facesOf, FontBook, type Face, type FontEntry } from '../../../core/text/font.js';

const URLS: Record<string, string> = { 'bundled:unbounded': unboundedUrl, 'bundled:oswald': oswaldUrl, 'bundled:russo-one': russoUrl, 'bundled:jetbrains-mono': jbUrl, 'bundled:playfair-display': playfairUrl };

/** Содержимое файла шрифта: exact = false — на машине другая версия этого шрифта. null — файла нет. */
export type ReadFont = (family: string, file: FontAssetT['files'][number]) => Promise<{ bytes: Uint8Array; exact: boolean } | null>;
/** ok — есть, loading — читается, changed — другая версия с тем же именем, missing — файла нет, broken — не читается. */
export type FontState = 'ok' | 'loading' | 'changed' | 'missing' | 'broken';
interface Slot { state: FontState; faces: Face[]; done: Promise<void> }

export class TextFonts {
  readonly book = new FontBook();
  /** Загрузился или пропал шрифт: кадры, посчитанные раньше, устарели. */
  onReady: () => void = () => {};
  #read: ReadFont | null = null;
  #bundled = new Map<string, Face[]>();
  #bundledDone: Promise<void> | null = null;
  /** Файл проекта (гарнитура + отпечаток) → начертания. Держатся только шрифты открытого документа. */
  #files = new Map<string, Slot>();
  #sig = '';

  /** Открыт другой проект: файлы прежнего больше не нужны. */
  open(read: ReadFont): void { this.#read = read; this.#files.clear(); this.#sig = ''; }
  /** Перечитать пропавшие файлы (человек вернул их или установил шрифт в систему). */
  retry(): void { for (const [k, s] of this.#files) if (s.state !== 'ok' && s.state !== 'loading') this.#files.delete(k); this.#sig = ''; }

  #loadBundled(): Promise<void> {
    return (this.#bundledDone ??= Promise.all(BUNDLED_FONTS.map(async (f) => { this.#bundled.set(f.id, facesOf(new Uint8Array(await (await fetch(URLS[f.id]!)).arrayBuffer()))); })).then(() => this.#refresh()));
  }
  #refresh() { this.#sig = ''; this.onReady(); }

  #file(family: string, file: FontAssetT['files'][number]): Slot {
    const key = `${family}|${file.hash}`;
    let s = this.#files.get(key);
    if (s) return s;
    s = { state: 'loading', faces: [], done: Promise.resolve() };
    this.#files.set(key, s);
    const slot = s, read = this.#read;
    slot.done = (async () => {
      try {
        const got = read ? await read(family, file) : null;
        if (!got) { slot.state = 'missing'; return; }
        // у точной копии начертания — по номерам из документа, у другой версии номера могли сдвинуться
        slot.faces = got.exact ? facesOf(got.bytes, file.faces.map((f) => f.index)) : facesOf(got.bytes).filter((f) => f.info.family === family);
        slot.state = slot.faces.length ? (got.exact ? 'ok' : 'changed') : 'broken';
      } catch { slot.state = 'broken'; }
    })().then(() => { if (this.#files.get(key) === slot) this.#refresh(); });
    return slot;
  }

  /** Привести набор к документу: начать загрузку нового, отпустить лишнее. */
  sync(doc: Pick<ProjectDoc, 'fonts'>): void {
    const sig = JSON.stringify((doc.fonts ?? []).map((f) => [f.id, f.family, f.files.map((x) => x.hash)]));
    if (sig === this.#sig) return;
    void this.#loadBundled();
    const live = new Set<string>(), entries: FontEntry[] = [];
    for (const f of BUNDLED_FONTS) { const faces = this.#bundled.get(f.id); if (faces) entries.push({ id: f.id, family: f.family, faces }); }
    for (const f of doc.fonts ?? []) {
      const slots = f.files.map((x) => { live.add(`${f.family}|${x.hash}`); return this.#file(f.family, x); });
      entries.push({ id: f.id, family: f.family, faces: slots.flatMap((s) => s.faces) });
    }
    for (const k of [...this.#files.keys()]) if (!live.has(k)) this.#files.delete(k);
    this.book.set(entries);
    this.#sig = sig;
  }
  /** Дождаться всех шрифтов документа (экспорт и точные снимки — до первого кадра). */
  async prepare(doc: Pick<ProjectDoc, 'fonts'>): Promise<void> {
    this.sync(doc);
    await this.#loadBundled();
    await Promise.all([...this.#files.values()].map((s) => s.done));
    this.#sig = '';
    this.sync(doc);
  }

  state(doc: Pick<ProjectDoc, 'fonts'>, id: string): FontState {
    if (bundledFont(id)) return this.#bundled.has(id) ? 'ok' : 'loading';
    const f = doc.fonts?.find((x) => x.id === id);
    if (!f) return 'missing';
    const all = f.files.map((x) => this.#files.get(`${f.family}|${x.hash}`)?.state ?? 'loading');
    return (['loading', 'missing', 'broken', 'changed'] as const).find((s) => all.includes(s)) ?? 'ok';
  }
  #css = new WeakMap<Document, Set<string>>();
  /** Имя гарнитуры для образцов в интерфейсе (CSS). Файл подгружается один раз; кадр от этого не зависит. */
  cssFamily(doc: Pick<ProjectDoc, 'fonts'>, id: string, target: Document = document): string {
    const file = doc.fonts?.find((x) => x.id === id), first = file?.files[0], name = `il-${id.replace(/\W/g, '-')}${first ? `-${first.hash}` : ''}`, read = this.#read;
    let known = this.#css.get(target);
    if (!known) this.#css.set(target, (known = new Set()));
    if (!known.has(name)) { known.add(name); void (async () => {
      try {
        const bytes = URLS[id] ? new Uint8Array(await (await fetch(URLS[id])).arrayBuffer()) : file && first && read ? (await read(file.family, first))?.bytes : null;
        if (!bytes) return;
        const view = target.defaultView as (Window & typeof globalThis) | null;
        target.fonts.add(await new (view ?? window).FontFace(name, bytes as Uint8Array<ArrayBuffer>, first ? {} : { weight: '1 1000' }).load());
      } catch { /* образец останется обычным шрифтом интерфейса */ }
    })(); }
    return name;
  }
  /** Можно ли уже рисовать текст этим шрифтом: пока он читается, слой не показывается — без мигания чужой гарнитурой. */
  ready(doc: Pick<ProjectDoc, 'fonts'>, id: string): boolean { return this.#bundled.size === BUNDLED_FONTS.length && this.state(doc, id) !== 'loading'; }
}

export const textFonts = new TextFonts();
