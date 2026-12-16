/** Логика браузера проекта (src/app/renderer/browser.ts): дерево папок, поиск «где лежит», использованные медиа, вложение. */
import { describe, expect, it } from 'vitest';
import { audioAssets, clampSize, folderCount, folderItems, folderList, looseItems, newFolderName, nestedShots, nestTargets, shotParents, SIZE_DEFAULT, SIZE_MAX, SIZE_MIN, tabItems, usedMedia } from '../src/app/renderer/browser.js';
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
    expect(folderList(doc, 'media').map((x) => [x.folder.id, x.depth])).toEqual([['f1', 0], ['f2', 1]]);
    expect(folderList(doc, 'media', 'f1')).toEqual([]); // сама папка и её поддерево не предлагаются
    expect(folderList(doc, 'shots')).toEqual([]);
    expect(newFolderName(doc, 'media')).toBe('Папка');
    run(s, { type: 'add_folder', name: 'Папка', tab: 'media' });
    expect(newFolderName(s.doc, 'media')).toBe('Папка 2');
    expect(newFolderName(s.doc, 'shots')).toBe('Папка');
  });

  it('элемент, чей файл пропал из проекта (звук без клипа), в папке не показывается', () => {
    const s = store();
    run(s, { type: 'add_folder', id: 'f1', name: 'Звук', tab: 'media' }, { type: 'move_to_folder', items: ['audio:/нет/такого.wav'], folder: 'f1' });
    expect(folderItems(s.doc, s.doc.browser.folders[0]!)).toEqual([]);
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
