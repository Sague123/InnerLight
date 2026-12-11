import { promises as fs } from 'node:fs';
import path from 'node:path';
import { migrate } from '../core/migrate.js';
import { applyPatches } from '../core/patch.js';
import { Project, type ProjectDoc } from '../core/schema.js';
import type { JournalEntry, Store } from '../core/store.js';

/**
 * Проект на диске — папка:
 *   project.json   — документ на момент последнего сохранения + seq журнала;
 *   journal.jsonl  — все изменения по одному JSON на строку (append-only).
 * После сбоя загрузка берёт project.json и доигрывает журнал после его seq.
 */
export const PROJECT_FILE = 'project.json';
export const JOURNAL_FILE = 'journal.jsonl';

interface SavedProject {
  format: 'innerlight';
  seq: number;
  doc: ProjectDoc;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Атомарная запись: временный файл + rename. На Windows rename может упасть, если файл держит антивирус — повторяем. */
export async function writeAtomic(file: string, data: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, data, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt < 5 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
        await sleep(20 * (attempt + 1));
        continue;
      }
      await fs.rm(tmp, { force: true });
      throw e;
    }
  }
}

export async function saveProject(dir: string, doc: ProjectDoc, seq: number): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const data: SavedProject = { format: 'innerlight', seq, doc };
  await writeAtomic(path.join(dir, PROJECT_FILE), JSON.stringify(data, null, 2));
}

export async function appendJournal(dir: string, entries: JournalEntry[]): Promise<void> {
  if (!entries.length) return;
  await fs.mkdir(dir, { recursive: true });
  await fs.appendFile(path.join(dir, JOURNAL_FILE), entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
}

export async function readJournal(dir: string): Promise<JournalEntry[]> {
  let text: string;
  try {
    text = await fs.readFile(path.join(dir, JOURNAL_FILE), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const out: JournalEntry[] = [];
  lines.forEach((line, i) => {
    try {
      out.push(JSON.parse(line) as JournalEntry);
    } catch {
      // Оборванная последняя строка — след сбоя во время записи, её пропускаем. Битая строка в середине — порча файла.
      if (i !== lines.length - 1) throw new Error(`журнал повреждён в строке ${i + 1}`);
    }
  });
  return out;
}

export async function loadProject(dir: string): Promise<{ doc: ProjectDoc; seq: number; replayed: number }> {
  const raw = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8')) as SavedProject;
  if (raw.format !== 'innerlight') throw new Error('это не проект InnerLight');
  const doc = migrate(raw.doc);
  let seq = raw.seq;
  let replayed = 0;
  for (const e of await readJournal(dir)) {
    if (e.seq <= seq) continue;
    if (e.seq !== seq + 1) throw new Error(`в журнале пропуск: после ${seq} идёт ${e.seq}`);
    applyPatches(doc, e.patches);
    seq = e.seq;
    replayed++;
  }
  return { doc: Project.parse(doc) as ProjectDoc, seq, replayed };
}

/**
 * Автосохранение: каждое изменение сразу дописывается в журнал,
 * а project.json перезаписывается не чаще раза в delayMs.
 */
export class Autosaver {
  #queue: JournalEntry[] = [];
  #chain: Promise<void> = Promise.resolve();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #unsub: () => void;
  #error: unknown = null;

  constructor(private store: Store, private dir: string, private delayMs = 1000) {
    this.#unsub = store.subscribe((e) => {
      if (e.type !== 'journal') return;
      this.#queue.push(e.entry);
      this.#enqueue(() => this.#drain());
      this.#schedule();
    });
  }

  /** Последняя ошибка записи, если была (UI показывает её пользователю). */
  get error(): unknown { return this.#error; }

  async flush(): Promise<void> {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null; }
    this.#enqueue(() => this.#drain());
    this.#enqueue(() => saveProject(this.dir, this.store.doc, this.store.seq));
    await this.#chain;
  }

  /** Дописать журнал на диск, не трогая project.json. */
  async flushJournal(): Promise<void> {
    this.#enqueue(() => this.#drain());
    await this.#chain;
  }

  async dispose(): Promise<void> {
    this.#unsub();
    await this.flush();
  }

  #drain() {
    const batch = this.#queue.splice(0);
    return appendJournal(this.dir, batch);
  }

  #enqueue(job: () => Promise<void>) {
    this.#chain = this.#chain.then(job).catch((e) => { this.#error = e; });
  }

  #schedule() {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#enqueue(() => saveProject(this.dir, this.store.doc, this.store.seq));
    }, this.delayMs);
  }
}
