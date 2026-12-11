import { Project, SCHEMA_VERSION, type ProjectDoc } from './schema.js';

/**
 * Миграции документа: ключ — версия, из которой мигрируем, значение — функция в следующую версию.
 * Пока версия одна. Пример на будущее: `1: (d) => ({ ...d, version: 2, newField: [] })`.
 */
const migrations: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>> = {};

export class MigrationError extends Error {
  override name = 'MigrationError';
}

export function migrate(raw: unknown): ProjectDoc {
  if (!raw || typeof raw !== 'object') throw new MigrationError('проект не является объектом');
  let doc = raw as Record<string, unknown>;
  if (typeof doc.version !== 'number') throw new MigrationError('в проекте нет version');
  let v: number = doc.version;
  if (v > SCHEMA_VERSION) throw new MigrationError(`проект создан более новой версией (${v}), обнови приложение`);
  while (v < SCHEMA_VERSION) {
    const step = migrations[v];
    if (!step) throw new MigrationError(`нет миграции из версии ${v}`);
    doc = step(doc);
    v = doc.version as number;
  }
  return Project.parse(doc) as ProjectDoc;
}
