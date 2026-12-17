/** Логика браузера проекта (src/app/renderer/browser.ts): дерево папок, поиск «где лежит», использованные медиа, вложение. */
import { describe, expect, it } from 'vitest';
import { audioAssets, clampSize, folderCount, folderItems, folderList, foldersOf, looseItems, searchTree, newFolderName, nestedShots, nestTargets, shotParents, SIZE_DEFAULT, SIZE_MAX, SIZE_MIN, tabItems, usedMedia } from '../src/app/renderer/browser.js';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';

const MEDIA = { kind: 'image' as const, w: 64, h: 36, dur: null, fps: null, alpha: false, audio: false };
const run = (s: Store, ...commands: unknown[]) => { const r = s.dispatch({ author: 'user', commands: commands as never }); if (!r.ok) throw new Error(r.error.message); };

function store() {
  const s = new Store(createProject({ duration: 12 }));
  run(s,
    { type: 'add_media', media: { ...MEDIA, id: 'm1', name: 'один.png', file: '/f/один.png' } },
    { type: 'add_media', media: { ...MEDIA, id: 'm2', name: 'два.png', file: '/f/два.png' } },
    { type: 'add_audio_asset', asset: { name: 'трек.wav', file: '/f/трек.wav' } },
    { type: 'add_shot', id: 'a', name: 'А', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_shot', id: 'b', name: 'Б', start: { s: 2 }, end: { s: 4 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'l1', type: 'media', name: 'один', source: 'media:m1' } },
    { type: 'add_layer', shot: 'a', layer: { id: 'l2', type: 'media', name: 'один ещё раз', source: 'media:m1' } },
    { type: 'add_layer', shot: 'a', layer: { id: 'l3', type: 'media', name: 'два', source: 'media:m2' } },
  );
  return s;
}

describe('браузер проекта: чтение документа', () => {
  it('элементы вкладок: медиа и звук отдельно от шотов; звук без повторов по файлу', () => {
    const { doc } = store();
    expect(tabItems(doc, 'media')).toEqual(['media:m1', 'media:m2', 'audio:/f/трек.wav']);
    expect(tabItems(doc, 'shots')).toEqual(['shot:a', 'shot:b']);
    expect(tabItems(doc, 'all')).toEqual(['media:m1', 'media:m2', 'audio:/f/трек.wav', 'shot:a', 'shot:b']);
    expect(audioAssets(doc)).toHaveLength(1);
  });

  it('папки: корень, вложенность, счётчик с подпапками, список «куда переложить»', () => {
    const s = store();
    run(s, { type: 'add_folder', id: 'f1', name: 'Фото', tab: 'media' }, { type: 'add_folder', id: 'f2', name: 'Дубли', tab: 'media', parent: 'f1' });
    run(s, { type: 'move_to_folder', items: ['media:m1'], folder: 'f1' }, { type: 'move_to_folder', items: ['media:m2', 'audio:/f/трек.wav'], folder: 'f2' });
    const doc = s.doc;
    expect(looseItems(doc, 'media')).toEqual([]);
    expect(folderItems(doc, doc.browser.folders[0]!)).toEqual(['media:m1']);
    expect(folderCount(doc, doc.browser.folders[0]!)).toBe(3);
    expect(folderList(doc).map((x) => [x.folder.id, x.depth])).toEqual([['f1', 0], ['f2', 1]]);
    expect(folderList(doc, 'f1')).toEqual([]); // сама папка и её поддерево не предлагаются
    expect(newFolderName(doc)).toBe('Папка');
    run(s, { type: 'add_folder', name: 'Папка', tab: 'media' });
    expect(newFolderName(s.doc)).toBe('Папка 2');
  });

  it('элемент, чей файл пропал из проекта (звук без клипа), в папке не показывается', () => {
    const s = store();
    run(s, { type: 'add_folder', id: 'f1', name: 'Звук', tab: 'media' }, { type: 'move_to_folder', items: ['audio:/нет/такого.wav'], folder: 'f1' });
    expect(folderItems(s.doc, s.doc.browser.folders[0]!)).toEqual([]);
  });

  it('папки не привязаны к вкладке: в «Медиа»/«Шоты» видна папка с подходящим или пустая', () => {
    const s = store();
    run(s, { type: 'add_folder', id: 'f1', name: 'Смесь' }, { type: 'add_folder', id: 'f2', name: 'Только шоты' }, { type: 'add_folder', id: 'f3', name: 'Пустая' });
    run(s, { type: 'move_to_folder', items: ['media:m1', 'shot:a'], folder: 'f1' }, { type: 'move_to_folder', items: ['shot:b'], folder: 'f2' });
    const names = (tab: 'all' | 'media' | 'shots') => foldersOf(s.doc, tab, null).map((f) => f.id);
    expect(names('all')).toEqual(['f1', 'f2', 'f3']);
    expect(names('media')).toEqual(['f1', 'f3']);
    expect(names('shots')).toEqual(['f1', 'f2', 'f3']);
    expect(folderItems(s.doc, s.doc.browser.folders[0]!, 'media')).toEqual(['media:m1']);
    expect(folderItems(s.doc, s.doc.browser.folders[0]!, 'shots')).toEqual(['shot:a']);
    expect(looseItems(s.doc, 'all')).toEqual(['media:m2', 'audio:/f/трек.wav']);
  });

  it('поиск находит вложенное и даёт путь: папки и шоты-родители', () => {
    const s = store();
    run(s, { type: 'add_folder', id: 'f1', name: 'Сцены' }, { type: 'move_to_folder', items: ['shot:a'], folder: 'f1' }, { type: 'nest_shot', parent: 'a', child: 'b' });
    const nameOf = (r: string) => (r.startsWith('shot:') ? s.doc.shots.find((x) => x.id === r.slice(5))?.name : r.startsWith('media:') ? s.doc.media.find((x) => x.id === r.slice(6))?.name : 'трек.wav') ?? '';
    const find = (q: string, tab: 'all' | 'media' | 'shots' = 'all') => searchTree(s.doc, tab, q, nameOf).map((h) => [h.kind, h.name, h.path.join(' › ')]);
    expect(find('Б')).toEqual([['link', 'Б', 'Сцены › А'], ['shot', 'Б', '']]); // и ссылка (путь — папка и шот-родитель), и сам шот в корне
    expect(find('картинка')).toEqual([]);
    expect(find('один.png')).toEqual([['media', 'один.png', 'Сцены › А'], ['media', 'один.png', '']]); // и как файл шота, и сам файл в корне // файл, использованный в шоте
    expect(find('сцен')).toEqual([['folder', 'Сцены', '']]);
    expect(find('один.png', 'shots')).toEqual([]);
    expect(find('')).toEqual([]);
  });

  it('использованные медиа шота — по слоям, без повторов; пустой шот ничего не использует', () => {
    const { doc } = store();
    expect(usedMedia(doc, doc.shots[0]!).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(usedMedia(doc, doc.shots[1]!)).toEqual([]);
  });

  it('вложение: дети, родители и допустимые цели без кругов', () => {
    const s = store();
    run(s, { type: 'add_shot', id: 'c', name: 'В', start: { s: 4 }, end: { s: 6 }, camera: false }, { type: 'nest_shot', parent: 'a', child: 'b' }, { type: 'nest_shot', parent: 'b', child: 'c' });
    const doc = s.doc;
    expect(nestedShots(doc, 'a').map((x) => x.id)).toEqual(['b']);
    expect(shotParents(doc, 'c').map((x) => x.id)).toEqual(['b']);
    expect(nestTargets(doc, 'a').map((x) => x.id)).toEqual([]); // a уже содержит b и c
    expect(nestTargets(doc, 'c').map((x) => x.id)).toEqual(['a']); // в b уже вложен
  });

  it('размер значков зажимается в границы ползунка', () => {
    expect(clampSize(1)).toBe(SIZE_MIN);
    expect(clampSize(9999)).toBe(SIZE_MAX);
    expect(clampSize('x')).toBe(SIZE_DEFAULT);
    expect(clampSize(77.4)).toBe(77);
  });
});
