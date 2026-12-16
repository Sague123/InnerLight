import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { writeAtomic } from './project-file.js';

/**
 * Настройки пользователя (раскладка окон, рабочие пространства) — один JSON в папке данных приложения.
 * Не документ проекта: у каждого пользователя свои. Запись атомарная (временный файл + rename), записи идут по очереди.
 */
export class PrefsStore {
  #data: Record<string, unknown>;
  #queue: Promise<void> = Promise.resolve();
  constructor(readonly file: string) {
    try {
      const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      this.#data = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch { this.#data = {}; }
  }
  get all(): Record<string, unknown> { return this.#data; }
  /** Положить значение (undefined — удалить ключ); возвращает, когда оно на диске. */
  set(key: string, value: unknown): Promise<void> {
    if (value === undefined) delete this.#data[key]; else this.#data[key] = value;
    const text = JSON.stringify(this.#data);
    this.#queue = this.#queue.then(async () => {
      mkdirSync(path.dirname(this.file), { recursive: true });
      await writeAtomic(this.file, text);
    }).catch(() => { /* не получилось сохранить настройки — не фатально */ });
    return this.#queue;
  }
}
