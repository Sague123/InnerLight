/**
 * Реальное открытие проекта формата v4 с нестандартными цветами ключей: миграция в v5 пересчитывает keyColor один раз,
 * старый файл сохраняется как project.v4.json.bak, повторное открытие и сохранение цвет не трогают, хвост журнала в v4 — тоже.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { legacyKeyColorToScreen } from '../src/core/keying/color.js';
import { SCHEMA_VERSION, type ProjectDoc } from '../src/core/schema.js';
import { Store, type JournalEntry } from '../src/core/store.js';
import { appendJournal, openProject, saveProject, PROJECT_FILE } from '../src/node/project-file.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'inner-v4open-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const COLORS = { ck: '#12AB56', ok: '#C03030', ds: '#3A7BD5' };      // нестандартные: не #00B140/#00FF00/#808080
const keyColor = (doc: ProjectDoc, id: string) => {
  for (const sh of doc.shots) for (const l of sh.layers) for (const i of l.stack) if (i.id === id) return i.params.keyColor?.value as string;
  return undefined;
};

/** Проект v5 с тремя ключами → «записанный в v4»: version 4 и прежний смысл цвета. */
function makeV4(dir: string, tail = false) {
  const st = new Store(createProject({ duration: 2 }));
  const journal: JournalEntry[] = [];
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'a', type: 'text3d' } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'ck', type: 'chromaKey', params: { keyColor: COLORS.ck } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'ok', type: 'colorKey', params: { keyColor: COLORS.ok } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'ds', type: 'despill', params: { keyColor: COLORS.ds } } },
    { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'gl', type: 'glow', params: {} } },
  ] as never }).ok).toBe(true);
  const seq = st.seq;
  const snapshot = { ...structuredClone(st.doc), version: 4 } as unknown as ProjectDoc;
  if (tail) {
    st.subscribe((e) => { if (e.type === 'journal') journal.push(e.entry); });
    expect(st.dispatch({ author: 'user', commands: [{ type: 'set_param', target: 'shots/s/layers/a/stack/ck/params/keyColor', value: '#2288AA' }] as never }).ok).toBe(true);
  }
  return { snapshot, seq, journal };
}

describe('открытие проекта v4 с цветами ключей', () => {
  it('миграция один раз: цвета пересчитаны, резервная копия — исходный файл, предупреждение с числом', async () => {
    const dir = path.join(root, 'a'), { snapshot, seq } = makeV4(dir);
    await saveProject(dir, snapshot, seq);
    const original = readFileSync(path.join(dir, PROJECT_FILE), 'utf8');
    const r = await openProject(dir);
    expect(r.upgradedFrom).toBe(4);
    expect(r.doc.version).toBe(SCHEMA_VERSION);
    expect(keyColor(r.doc, 'ck')).toBe(legacyKeyColorToScreen(COLORS.ck));
    expect(keyColor(r.doc, 'ok')).toBe(legacyKeyColorToScreen(COLORS.ok));
    expect(keyColor(r.doc, 'ds')).toBe(legacyKeyColorToScreen(COLORS.ds));
    expect(r.warnings.join(' ')).toMatch(/цвет ключа \(3\) пересчитан/);
    expect(readdirSync(dir)).toContain('project.v4.json.bak');
    expect(readFileSync(path.join(dir, 'project.v4.json.bak'), 'utf8')).toBe(original);           // копия — байт в байт прежний файл
    expect(JSON.parse(readFileSync(path.join(dir, PROJECT_FILE), 'utf8')).doc.version).toBe(SCHEMA_VERSION);
  });
  it('повторное открытие: версия v5, цвета не меняются, копия не перезаписывается, предупреждений нет', async () => {
    const dir = path.join(root, 'b'), { snapshot, seq } = makeV4(dir);
    await saveProject(dir, snapshot, seq);
    const first = await openProject(dir);
    const bak = readFileSync(path.join(dir, 'project.v4.json.bak'), 'utf8');
    const second = await openProject(dir);
    expect(second.upgradedFrom).toBeNull(); expect(second.warnings).toEqual([]);
    for (const id of ['ck', 'ok', 'ds']) expect(keyColor(second.doc, id)).toBe(keyColor(first.doc, id));
    // сохранение «человеком» и ещё одно открытие
    await saveProject(dir, second.doc, second.seq);
    const third = await openProject(dir);
    for (const id of ['ck', 'ok', 'ds']) expect(keyColor(third.doc, id)).toBe(keyColor(first.doc, id));
    expect(readFileSync(path.join(dir, 'project.v4.json.bak'), 'utf8')).toBe(bak);
  });
  it('хвост журнала, записанный в v4, мигрируется вместе с документом (цвет из хвоста тоже пересчитан один раз)', async () => {
    const dir = path.join(root, 'c'), { snapshot, seq, journal } = makeV4(dir, true);
    await saveProject(dir, snapshot, seq);
    await appendJournal(dir, journal);
    const r = await openProject(dir);
    expect(r.replayed).toBe(1);
    expect(keyColor(r.doc, 'ck')).toBe(legacyKeyColorToScreen('#2288AA'));
    const again = await openProject(dir);
    expect(again.replayed).toBe(0);
    expect(keyColor(again.doc, 'ck')).toBe(legacyKeyColorToScreen('#2288AA'));
  });
  it('проект уже в v5 открывается без копии и без пересчёта', async () => {
    const dir = path.join(root, 'd'), { snapshot, seq } = makeV4(dir);
    await saveProject(dir, { ...snapshot, version: SCHEMA_VERSION } as ProjectDoc, seq);
    const r = await openProject(dir);
    expect(r.upgradedFrom).toBeNull();
    expect(keyColor(r.doc, 'ck')).toBe(COLORS.ck);
    expect(readdirSync(dir).some((f) => f.endsWith('.bak'))).toBe(false);
    writeFileSync(path.join(dir, 'x'), '');
  });
});
