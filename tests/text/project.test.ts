/** Проект с 2D-текстом на диске: сохранение, журнал, перенос папки; старые документы и формат не меняются. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { migrateWithReport } from '../../src/core/migrate.js';
import { Store, type JournalEntry } from '../../src/core/store.js';
import { textPresetCommands } from '../../src/core/text/presets.js';
import { importFont, readProjectFont } from '../../src/node/fonts.js';
import { appendJournal, openProject, saveProject } from '../../src/node/project-file.js';
import { fontFile, run, T, project } from './kit.js';

let base = '';
beforeAll(async () => { base = await fs.mkdtemp(path.join(os.tmpdir(), 'il-text-')); });
afterAll(async () => { await fs.rm(base, { recursive: true, force: true }); });

it('сохранить → перенести папку → открыть: слова, шрифт, пресет и ключи прежние; журнал после сохранения доигрывается', async () => {
  const dir = path.join(base, 'Клип 1'), s = project();
  const [font] = await importFont(dir, fontFile('Oswald-wght.ttf'));
  run(s, [{ type: 'add_font', font: font! }, { type: 'set_param', target: `${T}/params/font`, value: font!.id }]);
  run(s, textPresetCommands(s.doc, 'text-word-slam-v1', { scene: 'shots/s1', layer: 't1' })!.commands);
  await saveProject(dir, s.doc, s.seq);
  const journal: JournalEntry[] = [];
  s.subscribe((e) => { if (e.type === 'journal') journal.push(e.entry); });
  run(s, [{ type: 'set_param', target: `${T}/params/text`, value: 'ПОСЛЕ\nСОХРАНЕНИЯ' }]);
  await appendJournal(dir, journal);
  const moved = path.join(base, 'другой диск', 'Клип');
  await fs.cp(dir, moved, { recursive: true });
  const got = await openProject(moved);
  expect(got.warnings).toEqual([]);
  expect(got.doc).toEqual(s.doc);
  expect(await readProjectFont(moved, got.doc.fonts![0]!.files[0]!.file!)).toHaveLength((await fs.stat(fontFile('Oswald-wght.ttf'))).size);
});

it('формат тот же (v5): документ без шрифтов не получает новых полей, миграции нет', () => {
  const doc = createProject({ duration: 4 }), st = new Store(doc);
  run(st, [{ type: 'add_shot', id: 'a', name: 'a', start: { s: 0 }, end: { s: 4 } }, { type: 'add_layer', shot: 'a', layer: { id: 'o', type: 'text3d', name: '3D', params: { text: 'СТАРЫЙ' } } }, { type: 'add_stack', target: 'shots/a/layers/o', item: { id: 'r', type: 'reveal' } }]);
  const raw = JSON.parse(JSON.stringify(st.doc)), r = migrateWithReport(raw);
  expect(raw.version).toBe(5); expect('fonts' in raw).toBe(false); expect(JSON.stringify(raw)).not.toContain('"preset"');
  expect(r.doc).toEqual(raw);
});
