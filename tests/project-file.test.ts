import { promises as fs } from 'node:fs';
import { SCHEMA_VERSION } from '../src/core/schema.js';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate, MigrationError } from '../src/core/migrate.js';
import { Store } from '../src/core/store.js';
import { appendJournal, Autosaver, JOURNAL_FILE, loadProject, PROJECT_FILE, saveProject } from '../src/node/project-file.js';
import { fixtureStore, L } from './helpers.js';

const dirs: string[] = [];
async function tmp() {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-'));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

const edit = (s: Store, v: number) =>
  s.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/s3/layers/txt3/params/scale', value: v }] });

describe('файл проекта и автосохранение', () => {
  it('сохранение и загрузка дают тот же документ (папка с пробелами и кириллицей)', async () => {
    const dir = path.join(await tmp(), 'Мой проект 1');
    const s = fixtureStore();
    await saveProject(dir, s.doc, s.seq);
    const loaded = await loadProject(dir);
    expect(loaded.doc).toEqual(s.doc);
    expect(loaded.seq).toBe(s.seq);
    const files = await fs.readdir(dir);
    expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('после «сбоя» журнал доигрывается поверх последнего project.json', async () => {
    const dir = await tmp();
    const s = fixtureStore();
    const saver = new Autosaver(s, dir, 60_000);
    await saver.flush(); // project.json на текущем seq
    edit(s, 2);
    edit(s, 3);
    s.undo();
    await saver.flushJournal(); // журнал на диске, project.json ещё старый — как при падении
    const saved = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8'));
    expect(saved.seq).toBe(s.seq - 3);
    const loaded = await loadProject(dir);
    expect(loaded.replayed).toBe(3);
    expect(loaded.doc).toEqual(s.doc);
    expect(loaded.seq).toBe(s.seq);
    await saver.dispose();
  });

  it('оборванная последняя строка журнала пропускается, битая середина — ошибка', async () => {
    const dir = await tmp();
    const s = fixtureStore();
    await saveProject(dir, s.doc, s.seq);
    const entries: Parameters<typeof appendJournal>[1] = [];
    s.subscribe((e) => { if (e.type === 'journal') entries.push(e.entry); });
    edit(s, 2);
    await appendJournal(dir, entries);
    await fs.appendFile(path.join(dir, JOURNAL_FILE), '{"seq":99,"kind":"tx","patc');
    const loaded = await loadProject(dir);
    expect(loaded.doc).toEqual(s.doc);

    await fs.writeFile(path.join(dir, JOURNAL_FILE), 'мусор\n' + JSON.stringify(entries[0]) + '\n');
    await expect(loadProject(dir)).rejects.toThrow(/повреждён/);
  });

  it('загруженный проект продолжает работу в новом Store с правильным seq', async () => {
    const dir = await tmp();
    const s = fixtureStore();
    const saver = new Autosaver(s, dir, 10);
    edit(s, 5);
    await saver.dispose();
    const { doc, seq } = await loadProject(dir);
    const s2 = new Store(doc, { seq });
    const saver2 = new Autosaver(s2, dir, 10);
    edit(s2, 6);
    await saver2.dispose();
    const again = await loadProject(dir);
    expect(L(again.doc, 'txt3').params.scale!.value).toBe(6);
    expect(again.seq).toBe(seq + 1);
  });

  it('миграция: неизвестная будущая версия и мусор отклоняются понятной ошибкой', () => {
    expect(() => migrate({ version: 99 })).toThrow(MigrationError);
    expect(() => migrate('строка')).toThrow(MigrationError);
    expect(migrate(fixtureStore().doc).version).toBe(SCHEMA_VERSION);
  });
});
