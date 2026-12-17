/** Браузер проекта: папки, вложение шотов, уборка ссылок, undo, сохранение и открытие, права Claude. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { migrate } from '../src/core/migrate.js';
import { Project } from '../src/core/schema.js';
import { Store } from '../src/core/store.js';
import { Autosaver, loadProject, PROJECT_FILE, saveProject } from '../src/node/project-file.js';

const MEDIA = { name: 'кадр.png', file: '/внешняя папка/кадр.png', kind: 'image' as const, w: 64, h: 36, dur: null, fps: null, alpha: false, audio: false };
const run = (s: Store, ...commands: unknown[]) => s.dispatch({ author: 'user', commands: commands as never });
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };

function store() {
  const s = new Store(createProject({ duration: 12 }));
  ok(run(s,
    { type: 'add_media', media: { ...MEDIA, id: 'm1' } },
    { type: 'add_media', media: { ...MEDIA, id: 'm2', name: 'второй.png', file: '/внешняя папка/второй.png' } },
    { type: 'add_shot', id: 'a', name: 'А', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_shot', id: 'b', name: 'Б', start: { s: 2 }, end: { s: 4 }, camera: false },
    { type: 'add_shot', id: 'c', name: 'В', start: { s: 4 }, end: { s: 6 }, camera: false },
  ));
  return s;
}

describe('папки браузера', () => {
  it('создание, подпапка, переименование, перенос медиа, аудио и шотов', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Фото', tab: 'media' }, { type: 'add_folder', id: 'f2', name: 'Дубли', tab: 'media', parent: 'f1' }, { type: 'add_folder', id: 'g1', name: 'Припев', tab: 'shots' }));
    ok(run(s, { type: 'rename_folder', folder: 'f1', name: 'Фото проекта' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1', 'audio:/внешняя папка/трек.wav'], folder: 'f1' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m2'], folder: 'f2' }));
    ok(run(s, { type: 'move_to_folder', items: ['shot:a', 'shot:b'], folder: 'g1' }));
    const f = Object.fromEntries(s.doc.browser.folders.map((x) => [x.id, x]));
    expect(f.f1).toMatchObject({ name: 'Фото проекта', tab: 'media', parent: null, items: ['media:m1', 'audio:/внешняя папка/трек.wav'] });
    expect(f.f2).toMatchObject({ parent: 'f1', items: ['media:m2'] });
    expect(f.g1!.items).toEqual(['shot:a', 'shot:b']);
  });

  it('элемент лежит ровно в одной папке: перенос вынимает его из прежней, null — на корень', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Раз', tab: 'media' }, { type: 'add_folder', id: 'f2', name: 'Два', tab: 'media' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1'], folder: 'f1' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1'], folder: 'f2' }));
    expect(s.doc.browser.folders.map((x) => x.items)).toEqual([[], ['media:m1']]);
    ok(run(s, { type: 'move_to_folder', items: ['media:m1'], folder: null }));
    expect(s.doc.browser.folders.map((x) => x.items)).toEqual([[], []]);
    expect(run(s, { type: 'move_to_folder', items: ['media:m1'], folder: null }).ok).toBe(false); // уже на корне
  });

  it('в папке может лежать всё сразу; битые ссылки и циклы папок отклоняются', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Всё', tab: 'all' }, { type: 'add_folder', id: 'f2', name: 'Вложенная', parent: 'f1' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1', 'shot:a'], folder: 'f1' }));
    expect(s.doc.browser.folders[0]!.items).toEqual(['media:m1', 'shot:a']);
    expect(s.doc.browser.folders[1]!.tab).toBe('all'); // без tab папка «со вкладки Все»
    expect(run(s, { type: 'move_to_folder', items: ['media:нет'], folder: 'f1' }).ok).toBe(false);
    expect(run(s, { type: 'move_to_folder', items: ['shot:нет'], folder: 'f1' }).ok).toBe(false);
    expect(run(s, { type: 'move_to_folder', items: ['что-то'], folder: 'f1' }).ok).toBe(false);
    expect(run(s, { type: 'move_folder', folder: 'f1', parent: 'f2' }).ok).toBe(false); // родитель в своей подпапке
    expect(run(s, { type: 'move_folder', folder: 'f1', parent: 'f1' }).ok).toBe(false);
    ok(run(s, { type: 'move_folder', folder: 'f2', parent: null }));
    expect(s.doc.browser.folders.find((x) => x.id === 'f2')!.parent).toBeNull();
  });

  it('цвет папки: задаётся, сбрасывается, не трогает содержимое; не hex отклоняется; Claude не может', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Цветная' }));
    ok(run(s, { type: 'move_to_folder', items: ['shot:a'], folder: 'f1' }));
    ok(run(s, { type: 'set_folder_color', folder: 'f1', color: '#E06C75' }));
    expect(s.doc.browser.folders[0]).toMatchObject({ color: '#e06c75', items: ['shot:a'], name: 'Цветная' });
    expect(run(s, { type: 'set_folder_color', folder: 'f1', color: '#e06c75' }).ok).toBe(false); // уже такой
    expect(run(s, { type: 'set_folder_color', folder: 'f1', color: 'красный' }).ok).toBe(false);
    ok(s.undo());
    expect(s.doc.browser.folders[0]!.color).toBeUndefined();
    ok(s.redo());
    ok(run(s, { type: 'set_folder_color', folder: 'f1', color: null }));
    expect('color' in s.doc.browser.folders[0]!).toBe(false);
    expect(Project.safeParse(s.doc).success).toBe(true);
    ok(s.startTask({ prompt: 'x', marks: ['shots/a'] }));
    expect(s.dispatch({ author: 'claude', commands: [{ type: 'set_folder_color', folder: 'f1', color: '#e06c75' }] as never }).ok).toBe(false);
  });

  it('шот и его место в папке — одна запись истории; удаление непустой папки отменяется одним Undo', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Сцены' }));
    const n = s.doc.shots.length;
    ok(run(s, { type: 'add_shot', id: 'd', name: 'Новый', start: { s: 6 }, end: { s: 8 }, camera: false }, { type: 'move_to_folder', items: ['shot:d'], folder: 'f1' }));
    expect(s.doc.browser.folders[0]!.items).toEqual(['shot:d']);
    ok(run(s, { type: 'add_folder', id: 'f2', name: 'Внутри', parent: 'f1' }, { type: 'move_to_folder', items: ['media:m1'], folder: 'f2' }));
    const full = structuredClone(s.doc);
    ok(run(s, { type: 'remove_folder', folder: 'f1' }));
    expect(s.doc.browser.folders.map((f) => f.id)).toEqual(['f2']); // подпапка поднялась
    expect(s.doc.shots).toHaveLength(n + 1); // сам шот не удалён
    ok(s.undo());
    expect(s.doc).toEqual(full);
    ok(s.undo()); // и шот с папкой вместе — второй Undo
    expect(s.doc.shots).toHaveLength(n + 1);
    ok(s.undo());
    expect(s.doc.shots).toHaveLength(n);
  });

  it('убрать вложение — только связь: шот, медиа и файл остаются', () => {
    const s = store();
    ok(run(s, { type: 'add_layer', shot: 'a', layer: { id: 'l1', type: 'media', name: 'к', source: 'media:m1' } }));
    ok(run(s, { type: 'nest_shot', parent: 'a', child: 'b' }));
    const shots = structuredClone(s.doc.shots), media = structuredClone(s.doc.media);
    ok(run(s, { type: 'unnest_shot', parent: 'a', child: 'b' }));
    expect(s.doc.browser.nests).toEqual([]);
    expect(s.doc.shots).toEqual(shots);
    expect(s.doc.media).toEqual(media);
  });

  it('удаление папки поднимает содержимое и подпапки выше, а не теряет их', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Верх', tab: 'media' }, { type: 'add_folder', id: 'f2', name: 'Середина', tab: 'media', parent: 'f1' }, { type: 'add_folder', id: 'f3', name: 'Низ', tab: 'media', parent: 'f2' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1'], folder: 'f2' }, { type: 'move_to_folder', items: ['media:m2'], folder: 'f3' }));
    ok(run(s, { type: 'remove_folder', folder: 'f2' }));
    const f = Object.fromEntries(s.doc.browser.folders.map((x) => [x.id, x]));
    expect(f.f2).toBeUndefined();
    expect(f.f3!.parent).toBe('f1');
    expect(f.f1!.items).toEqual(['media:m1']);
    expect(f.f3!.items).toEqual(['media:m2']);
    ok(run(s, { type: 'remove_folder', folder: 'f1' }));
    expect(s.doc.browser.folders.map((x) => [x.id, x.parent, x.items])).toEqual([['f3', null, ['media:m2']]]);
    // медиа никуда не делись и не копировались: тот же файл по ссылке
    expect(s.doc.media.map((m) => m.file)).toEqual(['/внешняя папка/кадр.png', '/внешняя папка/второй.png']);
  });

  it('удаление шота и медиа убирает ссылки из папок и вложений', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Медиа', tab: 'media' }, { type: 'add_folder', id: 'g1', name: 'Шоты', tab: 'shots' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1', 'media:m2'], folder: 'f1' }, { type: 'move_to_folder', items: ['shot:a', 'shot:b'], folder: 'g1' }));
    ok(run(s, { type: 'nest_shot', parent: 'a', child: 'b' }, { type: 'nest_shot', parent: 'c', child: 'b' }, { type: 'nest_shot', parent: 'a', child: 'c' }));
    ok(run(s, { type: 'remove_shot', shot: 'b' }));
    expect(s.doc.browser.folders.find((x) => x.id === 'g1')!.items).toEqual(['shot:a']);
    expect(s.doc.browser.nests).toEqual([{ parent: 'a', child: 'c' }]);
    ok(run(s, { type: 'remove_media', media: 'm1' }));
    expect(s.doc.browser.folders.find((x) => x.id === 'f1')!.items).toEqual(['media:m2']);
    expect(Project.safeParse(s.doc).success).toBe(true);
    // и всё это одной записью истории каждое — undo возвращает ссылки вместе с шотом
    s.undo(); s.undo();
    expect(s.doc.browser.folders.find((x) => x.id === 'g1')!.items).toEqual(['shot:a', 'shot:b']);
    expect(s.doc.browser.nests).toHaveLength(3);
  });

  it('любая правка браузера отменяется и повторяется как обычная запись истории', () => {
    const s = store();
    const before = structuredClone(s.doc);
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Фото', tab: 'media' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1'], folder: 'f1' }));
    ok(run(s, { type: 'nest_shot', parent: 'a', child: 'b' }));
    const after = structuredClone(s.doc);
    for (let i = 0; i < 3; i++) ok(s.undo());
    expect(s.doc).toEqual(before);
    for (let i = 0; i < 3; i++) ok(s.redo());
    expect(s.doc).toEqual(after);
  });
});

describe('вложение шотов (ссылки без рендера)', () => {
  it('вложить, не повторять, не замыкать в круг, убрать', () => {
    const s = store();
    ok(run(s, { type: 'nest_shot', parent: 'a', child: 'b' }, { type: 'nest_shot', parent: 'b', child: 'c' }));
    expect(run(s, { type: 'nest_shot', parent: 'a', child: 'b' }).ok).toBe(false); // повтор
    expect(run(s, { type: 'nest_shot', parent: 'a', child: 'a' }).ok).toBe(false); // сам в себя
    expect(run(s, { type: 'nest_shot', parent: 'c', child: 'a' }).ok).toBe(false); // a → b → c → a
    expect(run(s, { type: 'nest_shot', parent: 'a', child: 'нет' }).ok).toBe(false);
    ok(run(s, { type: 'nest_shot', parent: 'a', child: 'c' })); // ромб (c в двух шотах) — не круг
    ok(run(s, { type: 'unnest_shot', parent: 'a', child: 'b' }));
    expect(s.doc.browser.nests).toEqual([{ parent: 'b', child: 'c' }, { parent: 'a', child: 'c' }]);
    expect(run(s, { type: 'unnest_shot', parent: 'a', child: 'b' }).ok).toBe(false);
  });

  it('вложение — не сцена: кадр и состав шотов не меняются', () => {
    const s = store();
    const shots = structuredClone(s.doc.shots), media = structuredClone(s.doc.media), comp = structuredClone(s.doc.comp);
    ok(run(s, { type: 'nest_shot', parent: 'a', child: 'b' }, { type: 'add_folder', id: 'f1', name: 'Папка', tab: 'shots' }));
    expect(s.doc.shots).toEqual(shots);
    expect(s.doc.media).toEqual(media);
    expect(s.doc.comp).toEqual(comp);
  });
});

describe('схема проверяет раскладку', () => {
  it('битый документ не принимается: дубль id, элемент в двух папках, круг вложений', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Раз', tab: 'media' }, { type: 'add_folder', id: 'f2', name: 'Два', tab: 'media' }));
    const bad = (mutate: (d: ReturnType<typeof structuredClone<typeof s.doc>>) => void) => { const d = structuredClone(s.doc); mutate(d); return Project.safeParse(d).success; };
    expect(bad(() => {})).toBe(true);
    expect(bad((d) => { d.browser.folders[1]!.id = 'f1'; })).toBe(false);
    expect(bad((d) => { d.browser.folders[0]!.items = ['media:m1']; d.browser.folders[1]!.items = ['media:m1']; })).toBe(false);
    expect(bad((d) => { d.browser.folders[0]!.items = ['media:нет']; })).toBe(false);
    expect(bad((d) => { d.browser.folders[0]!.parent = 'f2'; d.browser.folders[1]!.parent = 'f1'; })).toBe(false);
    expect(bad((d) => { d.browser.nests = [{ parent: 'a', child: 'b' }, { parent: 'b', child: 'a' }]; })).toBe(false);
    expect(bad((d) => { d.browser.nests = [{ parent: 'a', child: 'a' }]; })).toBe(false);
  });

  it('проект без поля browser (старые файлы v4) открывается с пустым браузером', () => {
    const doc = createProject() as Record<string, unknown>;
    delete doc.browser;
    expect(migrate(doc).browser).toEqual({ folders: [], nests: [] });
  });
});

describe('права Claude', () => {
  it('раскладку браузера Claude не меняет, но удаление шота в его задаче не ломается', () => {
    const s = store();
    ok(run(s, { type: 'add_folder', id: 'g1', name: 'Шоты', tab: 'shots' }));
    ok(run(s, { type: 'move_to_folder', items: ['shot:a'], folder: 'g1' }, { type: 'nest_shot', parent: 'a', child: 'b' }));
    ok(s.startTask({ prompt: 'убери первый', marks: ['shots/a'] }));
    const as = (...commands: unknown[]) => s.dispatch({ author: 'claude', commands: commands as never });
    for (const c of [
      { type: 'add_folder', name: 'Своя', tab: 'shots' }, { type: 'rename_folder', folder: 'g1', name: 'Чужая' }, { type: 'remove_folder', folder: 'g1' },
      { type: 'move_folder', folder: 'g1', parent: null }, { type: 'move_to_folder', items: ['shot:a'], folder: null },
      { type: 'nest_shot', parent: 'a', child: 'c' }, { type: 'unnest_shot', parent: 'a', child: 'b' },
    ]) expect(as(c).ok, JSON.stringify(c)).toBe(false);
    ok(as({ type: 'remove_shot', shot: 'a' }));
    expect(s.doc.browser.folders[0]!.items).toEqual([]);
    expect(s.doc.browser.nests).toEqual([]);
  });
});

describe('сохранение и повторное открытие', () => {
  const dirs: string[] = [];
  afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true }))); });
  const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight браузер ')); dirs.push(d); return d; };

  it('папки и вложение переживают project.json и журнал', async () => {
    const dir = await tmp();
    const s = store();
    await saveProject(dir, s.doc, s.seq);
    const saver = new Autosaver(s, dir, 60_000);
    ok(run(s, { type: 'add_folder', id: 'f1', name: 'Фото', tab: 'media' }, { type: 'add_folder', id: 'g1', name: 'Припев', tab: 'shots' }));
    ok(run(s, { type: 'move_to_folder', items: ['media:m1'], folder: 'f1' }, { type: 'move_to_folder', items: ['shot:a'], folder: 'g1' }, { type: 'nest_shot', parent: 'a', child: 'b' }));
    await saver.flushJournal(); // project.json старый — как после сбоя: раскладка приходит из журнала
    const crashed = await loadProject(dir);
    expect(crashed.doc.browser).toEqual(s.doc.browser);
    await saver.flush();
    const saved = JSON.parse(await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8'));
    expect(saved.doc.browser.folders.map((f: { name: string }) => f.name)).toEqual(['Фото', 'Припев']);
    await saver.dispose();
    const reopened = await loadProject(dir);
    expect(reopened.doc).toEqual(s.doc);
    expect(reopened.doc.browser.nests).toEqual([{ parent: 'a', child: 'b' }]);
    // файлы остались там, где были: проект ссылается, а не копирует
    expect((await fs.readdir(dir)).sort()).toEqual(expect.not.arrayContaining(['media']));
  });
});
