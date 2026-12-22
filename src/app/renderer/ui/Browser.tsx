import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { isLinkedFile } from '../../../core/media.js';
import type { BrowserFolderT, MediaT, ShotT } from '../../../core/schema.js';
import { loadPref, savePref, type AppModel } from '../model.js';
import {
  audioAssets, audioRef, clampSize, DEFAULT_FOLDER_COLOR, fmtTime, FOLDER_COLORS, folderCount, folderItems, folderList, foldersOf, folderOfItem, linkedAudio, looseItems, mediaRef,
  nestedShots, nestTargets, refKind, refValue, searchTree, shotRef, shotSpan, shotTrackName, SIZE_DEFAULT, SIZE_MAX, SIZE_MIN, tabItems, usedMedia,
  type BrowserTab, type BrowserView, type Hit,
} from '../browser.js';
import { isAudioPath, retime } from '../timeline-math.js';
import { allWindows, winOf } from '../host-windows.js';
import { ClipThumbnail } from './ClipThumbnail.js';

/** Что тянем внутри браузера: ссылки на элементы (JSON-массив) или папку. Для таймлайна по-прежнему ставятся x-innerlight-media / -audio. */
const DRAG_ITEMS = 'application/x-innerlight-browser-items';
const DRAG_FOLDER = 'application/x-innerlight-browser-folder';

interface MenuEntry { label: string; run: () => void; disabled?: boolean; danger?: boolean }
type MenuItem = MenuEntry | '-' | { heading: string } | { colors: string | undefined; pick: (color: string | null) => void };
interface MenuState { x: number; y: number; label: string; items: MenuItem[] }

/** Контурные значки 16×16 в стиле остального интерфейса. */
const GLYPHS: Record<string, React.ReactNode> = {
  search: <><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></>,
  upload: <><path d="M3 10.5v2.5h10v-2.5M8 2.5v8M5 5.5l3-3 3 3" /></>,
  grid: <><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></>,
  list: <><path d="M5.5 4h8M5.5 8h8M5.5 12h8" /><circle cx="2.8" cy="4" r=".6" /><circle cx="2.8" cy="8" r=".6" /><circle cx="2.8" cy="12" r=".6" /></>,
  folder: <path d="M2 4.5a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1v6a1 1 0 01-1 1H3a1 1 0 01-1-1z" />,
  link: <><path d="M6.8 9.2a2.6 2.6 0 003.7 0l2-2a2.6 2.6 0 00-3.7-3.7l-.8.8" /><path d="M9.2 6.8a2.6 2.6 0 00-3.7 0l-2 2a2.6 2.6 0 003.7 3.7l.8-.8" /></>,
  pencil: <path d="M10.5 3.2l2.3 2.3M3 13l.6-2.7 7-7 2.1 2.1-7 7z" />,
  dots: <><circle cx="3.5" cy="8" r=".9" /><circle cx="8" cy="8" r=".9" /><circle cx="12.5" cy="8" r=".9" /></>,
  film: <><rect x="3" y="2.5" width="10" height="11" rx="1.2" /><path d="M3 5.5h10M3 10.5h10M6 2.5v11M10 2.5v11" /></>,
  wave: <path d="M2 8h1M4.5 5v6M7 3v10M9.5 5.5v5M12 4.5v7M14 8h-.5" />,
  image: <><rect x="2.5" y="3" width="11" height="10" rx="1.2" /><circle cx="6" cy="6.5" r="1" /><path d="M3 12l3.5-3 2.5 2 2-1.5 2.5 2" /></>,
  shot: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M7 6v4l3.5-2z" /></>,
  chevron: <path d="M4 6l4 4 4-4" />,
  note: <><path d="M6 11.5V3.5l6-1.5v8" /><circle cx="4.5" cy="11.5" r="1.6" /><circle cx="10.5" cy="10" r="1.6" /></>,
};
function Glyph({ name }: { name: keyof typeof GLYPHS }) {
  return <svg className="br-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{GLYPHS[name]}</svg>;
}
/** Длительность для подписи: «00:06.12» (мин:сек.сотые). */
const fmtDur = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;

const KIND_LABEL: Record<MediaT['kind'], string> = { video: 'Видео', gif: 'GIF', image: 'Изображение' };
const glyphOfMedia = (m: MediaT) => (m.kind === 'image' ? 'image' : 'film') as 'image' | 'film';
const TAB_LABEL: Record<BrowserTab, string> = { all: 'Все', media: 'Медиа', shots: 'Шоты' };
const isTab = (v: unknown): v is BrowserTab => v === 'all' || v === 'media' || v === 'shots';

/** Браузер проекта: «Все / Медиа / Шоты», папки, шоты со ссылками на вложенное и на файлы. Файлы только по ссылкам — ничего не копируется. */
export function Browser({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const [tab, setTabState] = useState<BrowserTab>(() => { const v = loadPref<string>('browserTab', 'all'); return isTab(v) ? v : 'all'; });
  const [view, setViewState] = useState<BrowserView>(() => (loadPref<string>('browserView', 'list') === 'tiles' ? 'tiles' : 'list'));
  const [size, setSizeState] = useState(() => clampSize(loadPref<number>('browserSize', SIZE_DEFAULT)));
  const [closed, setClosed] = useState<string[]>(() => loadPref<string[]>('browserClosed', []));
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [rename, setRename] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null); // ключ строки шота
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [clip, setClip] = useState<string[]>([]); // скопированные ссылки
  const [confirmDel, setConfirmDel] = useState<string | null>(null); // папка, удаление которой ждёт подтверждения
  const [viewPop, setViewPop] = useState(false);
  const body = useRef<HTMLDivElement>(null);

  const setTab = (t: BrowserTab) => { setTabState(t); savePref('browserTab', t); };
  const setView = (v: BrowserView) => { setViewState(v); savePref('browserView', v); };
  const setSize = (n: number) => { const v = clampSize(n); setSizeState(v); savePref('browserSize', v); };
  const toggleFolder = (id: string) => { const next = closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id]; setClosed(next); savePref('browserClosed', next); };
  const openFolder = (id: string | null) => { if (id && closed.includes(id)) { const next = closed.filter((x) => x !== id); setClosed(next); savePref('browserClosed', next); } };
  const toggleShot = (key: string) => setExpanded((prev) => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });

  // перешли по ссылке на медиа из шота — подсветка гаснет сама
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 1800); return () => clearTimeout(t); }, [flash]);
  useEffect(() => { if (flash) body.current?.querySelector(`[data-ref="${CSS.escape(flash)}"]`)?.scrollIntoView({ block: 'nearest' }); }, [flash, tab]);

  const open = (e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, label: string, items: MenuItem[]) => {
    e.preventDefault(); e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, label, items });
  };
  const choose = (fn: () => unknown) => () => { setMenu(null); void fn(); };

  /** «Переложить в…»: корень и все папки с отступом по вложенности. */
  const moveEntries = (refs: string[]): MenuItem[] => {
    const here = refs.length === 1 ? folderOfItem(doc, refs[0]!)?.id ?? null : undefined;
    return [
      { heading: 'Переложить в' },
      { label: 'Корень', disabled: here === null, run: choose(() => model.moveToFolder(refs, null)) },
      ...folderList(doc).map(({ folder, depth }) => ({ label: `${'\u00a0\u00a0'.repeat(depth)}${folder.name}`, disabled: here === folder.id, run: choose(() => model.moveToFolder(refs, folder.id)) })),
    ];
  };

  /** Импорт и «Создать…» действуют там, где вызвали меню: в папке — внутри неё, на пустом месте — в корне. */
  const importInto = async (kind: 'media' | 'audio', folder: string | null) => {
    setMenu(null);
    if (tab === 'shots') setTab('all');
    const before = new Set(tabItems(model.doc!, 'all'));
    if (kind === 'media') await model.importMedia(undefined, undefined, null, true);
    else await model.importAudio(undefined, undefined, true);
    const now = model.doc!;
    const fresh = tabItems(now, 'all').filter((r) => !before.has(r));
    if (folder && fresh.length && now.browser.folders.some((f) => f.id === folder)) { model.moveToFolder(fresh, folder); openFolder(folder); }
  };
  const newFolder = (parent: string | null) => {
    const id = model.addFolder('all', parent);
    if (!id) return;
    openFolder(parent);
    setActiveKey(`f:${id}`);
    setRename(id);
  };
  const newShot = (folder: string | null) => {
    if (tab === 'media') setTab('all');
    openFolder(folder);
    model.addShotFromBrowser(folder);
  };
  /** Три общих пункта «Импорт… / Создать шот / Создать папку» для папки или корня. */
  const createEntries = (folder: string | null): MenuItem[] => [
    { label: 'Импорт…', run: () => void importInto('media', folder) },
    { label: 'Импорт аудио…', run: () => void importInto('audio', folder) },
    { label: 'Создать шот', run: choose(() => newShot(folder)) },
    { label: 'Создать папку', run: choose(() => newFolder(folder)) },
  ];
  const pasteEntry = (folder: string | null, name?: string): MenuItem[] => {
    const live = clip.filter((r) => tabItems(doc, 'all').includes(r));
    if (!live.length) return [];
    const already = live.every((r) => (folderOfItem(doc, r)?.id ?? null) === folder);
    return [{ label: folder ? `Вставить в папку «${name}»` : 'Вставить в корень', disabled: already, run: choose(() => model.moveToFolder(live, folder)) }];
  };
  const copyEntry = (ref: string): MenuItem => ({ label: 'Копировать', run: choose(() => setClip([ref])) });

  const deleteFolder = (id: string) => {
    const f = doc.browser.folders.find((x) => x.id === id);
    if (!f) return;
    if (folderCount(doc, f) > 0 || doc.browser.folders.some((x) => x.parent === id)) setConfirmDel(id);
    else model.removeFolder(id);
  };

  /* ─── перетаскивание ─── */
  const dragItems = (e: DragEvent, refs: string[]) => {
    e.dataTransfer.setData(DRAG_ITEMS, JSON.stringify(refs));
    e.dataTransfer.effectAllowed = 'copyMove';
    if (refs.length === 1 && refKind(refs[0]!) === 'media') e.dataTransfer.setData('application/x-innerlight-media', refValue(refs[0]!));
    if (refs.length === 1 && refKind(refs[0]!) === 'audio') e.dataTransfer.setData('application/x-innerlight-audio', refValue(refs[0]!));
  };
  const ours = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_ITEMS) || e.dataTransfer.types.includes(DRAG_FOLDER);
  const droppedRefs = (e: DragEvent): string[] => { try { return JSON.parse(e.dataTransfer.getData(DRAG_ITEMS) || '[]') as string[]; } catch { return []; } };
  /** Цель сброса: папка (id), корень (null) или шот-родитель для вложения. */
  const dropOn = (target: { folder: string | null } | { nestInto: string }) => (e: DragEvent) => {
    setDrop(null);
    const folder = e.dataTransfer.getData(DRAG_FOLDER);
    const refs = droppedRefs(e);
    if (!folder && !refs.length) return; // файл с диска — его берёт обработчик самой панели
    e.preventDefault(); e.stopPropagation();
    if ('nestInto' in target) { for (const r of refs) if (refKind(r) === 'shot') model.nestShot(target.nestInto, refValue(r)); return; }
    if (folder) { if (doc.browser.folders.find((f) => f.id === folder)?.parent !== target.folder) model.moveFolder(folder, target.folder); return; }
    const moving = refs.filter((r) => (folderOfItem(doc, r)?.id ?? null) !== target.folder);
    if (moving.length) model.moveToFolder(moving, target.folder);
  };
  const over = (key: string) => (e: DragEvent) => { if (!ours(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; if (drop !== key) setDrop(key); };
  const leave = (key: string) => () => setDrop((d) => (d === key ? null : d));

  // файлы с диска, брошенные на браузер, — это импорт в проект (на дорожки не кладутся)
  const dropFiles = (e: DragEvent) => {
    e.preventDefault(); setDrop(null);
    const paths = [...e.dataTransfer.files].map((f) => window.innerlight.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    if (tab === 'shots') setTab('all');
    const sound = paths.filter(isAudioPath), media = paths.filter((p) => !isAudioPath(p));
    void (async () => {
      if (sound.length) await model.importAudio(sound, undefined, true);
      if (media.length) await model.importMedia(media, undefined, null, true);
    })();
  };

  /* ─── строки: у всех одна высота, отступ задаёт только глубина ─── */
  const missing = (file: string) => model.missing.includes(file);
  const mediaInfo = (m: MediaT) => (m.kind === 'image' ? `${m.w}×${m.h}` : `${m.dur ? `${fmtDur(m.dur)} · ` : ''}${m.w}×${m.h}${m.kind === 'gif' ? ' · GIF' : ''}`);
  const pickRow = (key: string) => setActiveKey(key);
  const rowCls = (key: string, extra = '') => `br-row ${extra} ${activeKey === key ? 'sel' : ''} ${drop === `r:${key}` ? 'drop' : ''}`;
  const lead = (twist: React.ReactNode) => twist ?? <span className="br-twist" aria-hidden="true" />;

  /** Карточка файла в плитках: кадр и имя; без кадра — значок типа, а не пустой квадрат. */
  const tileThumb = (media: MediaT | undefined, glyph: 'film' | 'image' | 'wave') => (
    <div className="br-thumb" aria-hidden="true">
      {media && media.kind !== 'image' && model.project ? <ClipThumbnail dir={model.project.dir} media={media} /> : media?.kind === 'image' && model.project ? <ClipThumbnail dir={model.project.dir} media={media} /> : <Glyph name={glyph} />}
    </div>
  );

  const mediaRow = (media: MediaT, depth: number): React.ReactNode => {
    const ref = mediaRef(media.id);
    const used = doc.shots.some((sh) => usedMedia(doc, sh).some((m) => m.id === media.id));
    const place = model.activeComposition ? `Добавить ${media.name} в прекомп` : `Добавить ${media.name} на видеодорожку`;
    const tiles = view === 'tiles';
    return (
      <div key={ref} className={`${rowCls(ref, tiles ? 'card' : '')} ${flash === ref ? 'flash' : ''}`} style={{ '--depth': depth } as CSSProperties} data-ref={ref} data-kind="media" role="treeitem" aria-selected={activeKey === ref} draggable onDragStart={(e) => dragItems(e, [ref])}
        onClick={() => pickRow(ref)}
        onContextMenu={(e) => { pickRow(ref); open(e, media.name, [
          { label: model.activeComposition ? 'В прекомп' : 'На видеодорожку', run: choose(() => model.placeLibraryMedia(media.id)) }, '-',
          copyEntry(ref), ...(used ? [] : [{ label: 'Удалить', danger: true, run: choose(() => model.dispatch([{ type: 'remove_media', media: media.id }], `удалить ${media.name}`)) }]), '-', ...moveEntries([ref]),
        ]); }}
        title={`${media.name}\n${mediaInfo(media)}\n${isLinkedFile(media.file) ? `ссылка на файл: ${media.file}` : `в проекте: ${media.file}`}`}>
        {tiles ? tileThumb(media, glyphOfMedia(media)) : <>{lead(null)}<Glyph name={glyphOfMedia(media)} /></>}
        <span className="br-name">{media.name}</span>
        {missing(media.file) && <small className="quiet">нет файла</small>}
        <button className="br-add" aria-label={place} title={model.activeComposition ? 'Добавить слой в открытую композицию' : 'Добавить клип на видеодорожку главной композиции'} onClick={(e) => { e.stopPropagation(); model.placeLibraryMedia(media.id); }}>{model.activeComposition ? 'В прекомп' : 'На дорожку'}</button>
      </div>
    );
  };

  const audioRow = (asset: { ref: string; name: string; file: string }, depth: number): React.ReactNode => (
    <div key={asset.ref} className={rowCls(asset.ref, view === 'tiles' ? 'card' : '')} style={{ '--depth': depth } as CSSProperties} data-ref={asset.ref} data-kind="audio" role="treeitem" aria-selected={activeKey === asset.ref} draggable={!model.activeComposition} onDragStart={(e) => dragItems(e, [asset.ref])}
      onClick={() => pickRow(asset.ref)}
      onContextMenu={(e) => { pickRow(asset.ref); open(e, asset.name, [
        { label: 'На аудиодорожку', disabled: !!model.activeComposition, run: choose(() => model.placeLibraryAudio({ file: asset.file, name: asset.name })) }, '-', copyEntry(asset.ref), '-', ...moveEntries([asset.ref]),
      ]); }}
      title={`${asset.name}${model.fileDur(asset.file) ? `\n${fmtDur(model.fileDur(asset.file)!)}` : ''}\n${isLinkedFile(asset.file) ? `ссылка на файл: ${asset.file}` : `в проекте: ${asset.file}`}`}>
      {view === 'tiles' ? tileThumb(undefined, 'wave') : <>{lead(null)}<Glyph name="wave" /></>}
      <span className="br-name">{asset.name}</span>
      {missing(asset.file) && <small className="quiet">нет файла</small>}
      <button className="br-add" disabled={!!model.activeComposition} title={model.activeComposition ? 'Аудио в композиции пока не поддерживается' : undefined} aria-label={`Добавить ${asset.name} на аудиодорожку`} onClick={(e) => { e.stopPropagation(); void model.placeLibraryAudio({ file: asset.file, name: asset.name }); }}>На аудио</button>
    </div>
  );

  /** Шот или ссылка на шот. key — путь по дереву: один шот может лежать в папке и внутри других шотов. via — шот-родитель ссылки. */
  const shotRow = (shot: ShotT, key: string, via: ShotT | null, depth: number): React.ReactNode => {
    const ref = shotRef(shot.id);
    const span = shotSpan(doc, shot);
    const children = nestedShots(doc, shot.id);
    const used = usedMedia(doc, shot);
    const sound = linkedAudio(doc, shot);
    const isOpen = expanded.has(key);
    const targets = nestTargets(doc, shot.id);
    const shotKeyActive = activeKey !== null && !activeKey.startsWith('f:') && !activeKey.startsWith('media:') && !activeKey.startsWith('audio:') && !activeKey.includes('|');
    const clicked = shotKeyActive && activeKey!.split('/').at(-1) === shot.id ? activeKey : null;
    const highlighted = model.isSelected({ kind: 'shot', id: shot.id }) && (activeKey === null || shotKeyActive) && (clicked ? clicked === key : key === shot.id && !(activeKey !== null && !clicked));
    const hasInside = children.length > 0 || used.length > 0 || sound.length > 0;
    const pick = () => { setActiveKey(key); model.focusShot(shot.id); };
    const menuOf = (e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) => { pick(); open(e, shot.name, [
      { label: 'Открыть', run: choose(() => model.openShot(shot.id)) },
      { label: 'Настройки шота…', run: choose(() => setSettingsFor(shot.id)) },
      { label: 'Переименовать', run: choose(() => setRenaming(key)) },
      '-', copyEntry(ref),
      ...(via ? [{ label: `Убрать из шота «${via.name}»`, run: choose(() => model.unnestShot(via.id, shot.id)) }] : [{ label: 'Удалить', danger: true, run: choose(() => model.dispatch([{ type: 'remove_shot', shot: shot.id }], `удалить ${shot.name}`)) }]),
      '-', { heading: 'Вложить в' },
      ...(targets.length ? targets.map((t) => ({ label: t.name, run: choose(() => { model.nestShot(t.id, shot.id); setExpanded((p) => new Set(p).add(`${t.id}`)); }) })) : [{ label: 'Некуда', disabled: true, run: () => {} }]),
      ...(via ? [] : (['-', ...moveEntries([ref])] as MenuItem[])),
    ]); };
    const twist = hasInside
      ? <button className="br-twist" aria-label={`${isOpen ? 'Свернуть' : 'Раскрыть'} ${shot.name}`} aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); toggleShot(key); }} onDoubleClick={(e) => e.stopPropagation()}><Glyph name="chevron" /></button>
      : null;
    const commitName = (v: string) => { setRenaming(null); const n = v.trim(); if (n && n !== shot.name) model.dispatch([{ type: 'set_shot', shot: shot.id, name: n }], 'имя шота'); };
    const nameCell = renaming === key
      ? <input type="text" className="br-rename" aria-label={`Новое имя шота ${shot.name}`} autoFocus defaultValue={shot.name} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => commitName(e.currentTarget.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = shot.name; e.currentTarget.blur(); } }} />
      : <span className="br-name">{shot.name}</span>;
    const tools = renaming === key ? null : (
      <span className="br-acts">
        <button className="br-act" aria-label={`Переименовать ${shot.name}`} title="Переименовать" onClick={(e) => { e.stopPropagation(); setRenaming(key); }} onDoubleClick={(e) => e.stopPropagation()}><Glyph name="pencil" /></button>
        <button className="br-act" aria-label={`Действия с шотом ${shot.name}`} aria-haspopup="menu" title="Действия" onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); menuOf({ clientX: r.left, clientY: r.bottom + 2, preventDefault() {}, stopPropagation() {} }); }} onDoubleClick={(e) => e.stopPropagation()}><Glyph name="dots" /></button>
      </span>
    );
    const title = `${shot.name}${via ? ` (ссылка из «${via.name}»)` : ''}\n${shotTrackName(doc, shot)} · ${fmtTime(span.start)}–${fmtTime(span.end)}\nДвойной щелчок — открыть шот`;
    return (
      <div key={key} className="br-node">
        <div className={`br-row ${via ? 'link' : 'shot'} ${highlighted ? 'sel' : ''} ${drop === `r:${key}` ? 'drop' : ''}`} style={{ '--depth': depth } as CSSProperties} data-ref={ref} data-kind="shot" role="treeitem" aria-expanded={hasInside ? isOpen : undefined} aria-selected={highlighted} aria-label={`Шот ${shot.name}`} title={title}
          draggable onDragStart={(e) => dragItems(e, [ref])} onClick={pick} onDoubleClick={() => model.openShot(shot.id)} onContextMenu={menuOf}
          onDragOver={over(`r:${key}`)} onDragLeave={leave(`r:${key}`)} onDrop={dropOn({ nestInto: shot.id })}>
          {lead(twist)}
          <Glyph name={via ? 'link' : 'shot'} />
          {nameCell}
          <small className="quiet br-tail">{fmtDur(span.end - span.start)}</small>
          {tools}
          {via && <button className="br-x" aria-label={`Убрать из шота ${via.name}: ${shot.name}`} title="Убрать из шота — удаляется только связь; сам шот и исходные файлы остаются" onClick={(e) => { e.stopPropagation(); model.unnestShot(via.id, shot.id); }} onDoubleClick={(e) => e.stopPropagation()}>×</button>}
        </div>
        {isOpen && hasInside && (
          <div className="br-group" role="group" aria-label={`Содержимое ${shot.name}`}>
            {children.map((c) => shotRow(c, `${key}/${c.id}`, shot, depth + 1))}
            {used.map((m) => {
              const lk = `${key}|media:${m.id}`;
              return (
                <button key={m.id} className={rowCls(lk, 'file')} style={{ '--depth': depth + 1 } as CSSProperties} aria-label={`Медиа ${m.name} шота ${shot.name}`} title={`${m.name}\n${isLinkedFile(m.file) ? 'ссылка на файл' : 'файл в проекте'}: ${m.file}`}
                  onContextMenu={(e) => { pickRow(lk); open(e, m.name, [{ label: 'Показать в «Медиа»', run: choose(() => { if (tab === 'shots') setTab('all'); setFlash(mediaRef(m.id)); }) }]); }}
                  onClick={() => { pickRow(lk); if (tab === 'shots') setTab('all'); setFlash(mediaRef(m.id)); }}>
                  {lead(null)}<Glyph name={glyphOfMedia(m)} /><span className="br-name">{m.name}</span>{missing(m.file) && <small className="quiet">нет файла</small>}
                </button>
              );
            })}
            {sound.map((c) => {
              const lk = `${key}|audio:${c.id}`;
              return (
                <button key={c.id} className={rowCls(lk, 'file')} style={{ '--depth': depth + 1 } as CSSProperties} aria-label={`Звук ${c.name} шота ${shot.name}`} title={c.file ?? c.name}
                  onClick={() => { pickRow(lk); if (c.file) { if (tab === 'shots') setTab('all'); setFlash(audioRef(c.file)); } }}>
                  {lead(null)}<Glyph name="wave" /><span className="br-name">{c.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderRef = (ref: string, depth: number): React.ReactNode => {
    if (refKind(ref) === 'media') { const m = doc.media.find((x) => x.id === refValue(ref)); return m ? mediaRow(m, depth) : null; }
    if (refKind(ref) === 'audio') { const a = audioAssets(doc).find((x) => x.ref === ref); return a ? audioRow(a, depth) : null; }
    const s = doc.shots.find((x) => x.id === refValue(ref));
    return s ? shotRow(s, s.id, null, depth) : null;
  };

  /** Элементы одного уровня: в плитках файлы идут карточками, шоты остаются строками. */
  const items = (refs: string[], depth: number): React.ReactNode => {
    if (view !== 'tiles') return refs.map((r) => renderRef(r, depth));
    const cards = refs.filter((r) => refKind(r) !== 'shot');
    return (
      <>
        {cards.length > 0 && <div className="br-tiles" style={{ '--depth': depth } as CSSProperties}>{cards.map((r) => renderRef(r, depth))}</div>}
        {refs.filter((r) => refKind(r) === 'shot').map((r) => renderRef(r, depth))}
      </>
    );
  };

  const level = (parent: BrowserFolderT | null, refs: string[], depth: number): React.ReactNode => (
    <>
      {foldersOf(doc, tab, parent?.id ?? null).map((f) => folderBlock(f, depth))}
      {items(refs, depth)}
    </>
  );

  const folderBlock = (f: BrowserFolderT, depth: number): React.ReactNode => {
    const isClosed = closed.includes(f.id);
    const key = `f:${f.id}`;
    const color = f.color ?? DEFAULT_FOLDER_COLOR;
    return (
      <div key={f.id} className="br-node" data-folder={f.id}>
        <div className={rowCls(key, 'folder')} style={{ '--depth': depth } as CSSProperties} role="treeitem" aria-expanded={!isClosed} aria-selected={activeKey === key} aria-label={`Папка ${f.name}`} draggable={rename !== f.id}
          onDragStart={(e) => { e.dataTransfer.setData(DRAG_FOLDER, f.id); e.dataTransfer.effectAllowed = 'move'; }}
          onDragOver={over(`r:${key}`)} onDragLeave={leave(`r:${key}`)} onDrop={dropOn({ folder: f.id })}
          onClick={() => { setActiveKey(key); toggleFolder(f.id); }} onDoubleClick={(e) => { e.stopPropagation(); setRename(f.id); }}
          onContextMenu={(e) => { setActiveKey(key); open(e, f.name, [
            ...createEntries(f.id), '-',
            ...pasteEntry(f.id, f.name),
            { label: 'Переименовать', run: choose(() => setRename(f.id)) },
            { heading: 'Цвет папки' }, { colors: f.color, pick: (c) => { setMenu(null); model.setFolderColor(f.id, c); } }, '-',
            { label: 'Удалить', danger: true, run: choose(() => deleteFolder(f.id)) }, '-',
            { heading: 'Переложить папку в' },
            { label: 'Корень', disabled: f.parent === null, run: choose(() => model.moveFolder(f.id, null)) },
            ...folderList(doc, f.id).filter(({ folder }) => !isInside(doc.browser.folders, folder.id, f.id)).map(({ folder, depth: d }) => ({ label: `${'\u00a0\u00a0'.repeat(d)}${folder.name}`, disabled: f.parent === folder.id, run: choose(() => model.moveFolder(f.id, folder.id)) })),
          ]); }}>
          <span className="br-twist" aria-hidden="true"><span className={`br-chev ${isClosed ? 'shut' : ''}`}><Glyph name="chevron" /></span></span>
          <span className="br-ficon" style={{ color }}><Glyph name="folder" /></span>
          {rename === f.id
            ? <input type="text" className="br-rename" aria-label={`Имя папки ${f.name}`} autoFocus defaultValue={f.name} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => { model.renameFolder(f.id, e.currentTarget.value); setRename(null); }}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = f.name; e.currentTarget.blur(); } }} />
            : <span className="br-name br-fname">{f.name}</span>}
          <small className="quiet br-tail br-count">{folderCount(doc, f, tab)}</small>
        </div>
        {!isClosed && <div className="br-group" role="group" aria-label={`Содержимое папки ${f.name}`}>{level(f, folderItems(doc, f, tab), depth + 1)}</div>}
      </div>
    );
  };

  /* ─── поиск: находит и вложенное, показывает путь в дереве ─── */
  const nameOf = (ref: string) => (refKind(ref) === 'media' ? doc.media.find((m) => m.id === refValue(ref))?.name : refKind(ref) === 'audio' ? audioAssets(doc).find((a) => a.ref === ref)?.name : doc.shots.find((x) => x.id === refValue(ref))?.name) ?? '';
  const q = query.trim();
  const hits = q ? searchTree(doc, tab, q, nameOf) : [];
  const hitRow = (h: Hit) => {
    const glyph = h.kind === 'folder' ? 'folder' : h.kind === 'shot' ? 'shot' : h.kind === 'link' ? 'link' : h.kind === 'audio' ? 'wave' : glyphOfMedia(doc.media.find((m) => m.id === h.id) ?? ({ kind: 'video' } as MediaT));
    const isShot = h.kind === 'shot' || h.kind === 'link';
    const folder = h.kind === 'folder' ? doc.browser.folders.find((f) => f.id === h.id) : undefined;
    return (
      <div key={h.key} className={rowCls(`hit:${h.key}`, 'hit')} style={{ '--depth': 0 } as CSSProperties} role="treeitem" aria-selected={activeKey === `hit:${h.key}`} aria-label={`Найдено: ${h.name}`} data-kind={h.kind === 'link' ? 'shot' : h.kind} data-path={h.path.join(' › ')}
        title={`${h.path.length ? `${h.path.join(' › ')} › ` : ''}${h.name}`}
        onClick={() => { setActiveKey(`hit:${h.key}`); if (isShot) model.focusShot(h.id); }}
        onDoubleClick={() => { if (isShot) model.openShot(h.id); }}>
        <span className="br-twist" aria-hidden="true" />
        <span className="br-ficon" style={folder ? { color: folder.color ?? DEFAULT_FOLDER_COLOR } : undefined}><Glyph name={glyph as keyof typeof GLYPHS} /></span>
        <span className="br-name">{h.name}</span>
        <small className="quiet br-path">{h.path.length ? h.path.join(' › ') : 'корень'}</small>
      </div>
    );
  };

  const total = tabItems(doc, 'all').length;
  const rootLoose = looseItems(doc, tab);
  const empty = !total && !doc.browser.folders.length;
  const sizeStyle = { '--s': `${size}px` } as CSSProperties;
  const confirming = confirmDel ? doc.browser.folders.find((f) => f.id === confirmDel) : undefined;

  return (
    <section className="browser" aria-label="Браузер проекта" style={sizeStyle}>
      <div className="br-head">
        <div className="br-tabs" role="tablist" aria-label="Вкладки браузера">
          {(['all', 'media', 'shots'] as const).map((t) => (
            <button key={t} role="tab" id={`br-tab-${t}`} aria-selected={tab === t} aria-controls="br-body" className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{TAB_LABEL[t]}</button>
          ))}
        </div>
        <label className="br-search"><Glyph name="search" /><input type="search" aria-label="Поиск в браузере" placeholder="Поиск" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setQuery(''); }} /></label>
        <button className={`br-viewbtn ${viewPop ? 'on' : ''}`} aria-label="Вид и масштаб" aria-haspopup="true" aria-expanded={viewPop} title="Вид и масштаб" onClick={() => setViewPop((v) => !v)}><Glyph name={view === 'tiles' ? 'grid' : 'list'} /><Glyph name="chevron" /></button>
        {viewPop && (
          <>
            <div className="br-pop-back" onMouseDown={() => setViewPop(false)} />
            <div className="br-pop" role="dialog" aria-label="Вид и масштаб" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setViewPop(false); } }}>
              <div className="br-pop-row">
                <button className={`ico ${view === 'list' ? 'on' : ''}`} aria-pressed={view === 'list'} aria-label="Список" title="Список" onClick={() => setView('list')}><Glyph name="list" /> Список</button>
                <button className={`ico ${view === 'tiles' ? 'on' : ''}`} aria-pressed={view === 'tiles'} aria-label="Плитки" title="Плитки" onClick={() => setView('tiles')}><Glyph name="grid" /> Плитки</button>
              </div>
              <label className="br-pop-row">Масштаб<input type="range" className="br-size" aria-label="Размер значков" title="Размер значков (в плитках)" min={SIZE_MIN} max={SIZE_MAX} step={4} value={size} onChange={(e) => setSize(Number(e.target.value))} /></label>
            </div>
          </>
        )}
      </div>
      <div className={`br-body ${drop === 'root' ? 'drop' : ''}`} id="br-body" role="tabpanel" aria-labelledby={`br-tab-${tab}`} ref={body}
        onClick={(e) => { if (e.target === e.currentTarget) setActiveKey(null); }}
        onDragOver={(e) => { if (ours(e)) over('root')(e); else if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
        onDragLeave={leave('root')}
        onDrop={(e) => { if (ours(e)) dropOn({ folder: null })(e); else dropFiles(e); }}
        onContextMenu={(e) => { setActiveKey(null); open(e, 'Браузер', [...createEntries(null), ...(clip.length ? (['-', ...pasteEntry(null)] as MenuItem[]) : [])]); }}>
        {q
          ? (hits.length ? <div role="list" aria-label="Результаты поиска">{hits.map(hitRow)}</div> : <p className="quiet small br-empty">Ничего не нашлось по «{query}».</p>)
          : empty
          ? <p className="quiet small br-empty">Пока пусто. Правая кнопка мыши на этом месте — «Импорт…», «Создать шот», «Создать папку». Файлы остаются там, где лежат (или копируются, если так выбрано в настройках проекта).</p>
          : <div role="tree" aria-label="Браузер проекта">{level(null, rootLoose, 0)}</div>}
      </div>
      {settingsFor && doc.shots.some((x) => x.id === settingsFor) && <ShotSettings model={model} id={settingsFor} onClose={() => setSettingsFor(null)} />}
      {confirming && (
        <div className="palette-back" onMouseDown={() => setConfirmDel(null)}>
          <div className="palette br-settings" role="alertdialog" aria-label={`Удалить папку ${confirming.name}`} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setConfirmDel(null); } }}>
            <h3 style={{ margin: '0 0 8px' }}>Удалить папку «{confirming.name}»?</h3>
            <p className="quiet small" style={{ margin: 0 }}>В ней {folderCount(doc, confirming)} элем. Они не пропадут: шоты и файлы останутся в проекте и перейдут на уровень выше. Отменить — Mod+Z.</p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button autoFocus onClick={() => setConfirmDel(null)}>Отмена</button>
              <button className="primary" onClick={() => { const id = confirming.id; setConfirmDel(null); model.removeFolder(id); }}>Удалить папку</button>
            </div>
          </div>
        </div>
      )}
      {menu && (
        <div className="ctx-backdrop" onMouseDown={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} onKeyDown={(e) => { if (e.key === 'Escape') setMenu(null); }}>
          <BrowserMenu menu={menu} close={() => setMenu(null)} />
        </div>
      )}
    </section>
  );
}

/** Папка `inner` лежит внутри `outer` (или это она сама). */
function isInside(folders: BrowserFolderT[], inner: string, outer: string): boolean {
  for (let cur: string | null = inner; cur;) { if (cur === outer) return true; cur = folders.find((f) => f.id === cur)?.parent ?? null; }
  return false;
}

function BrowserMenu({ menu, close }: { menu: MenuState; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const w = winOf(el);
    el.style.left = `${Math.max(4, Math.min(menu.x, w.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(menu.y, w.innerHeight - r.height - 4))}px`;
    el.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = ref.current;
      if (!el) return;
      const btns = [...el.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)')];
      const i = btns.indexOf(el.ownerDocument.activeElement as HTMLElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); btns[(i + 1) % btns.length]?.focus({ preventScroll: true }); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); btns[(i - 1 + btns.length) % btns.length]?.focus({ preventScroll: true }); }
    };
    allWindows.addEventListener('keydown', onKey, true);
    return () => allWindows.removeEventListener('keydown', onKey, true);
  }, [close]);
  return (
    <div className="ctx-menu br-menu" role="menu" aria-label={`Меню: ${menu.label}`} ref={ref} style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      {menu.items.map((it, i) => it === '-'
        ? <div key={`s${i}`} className="ctx-sep" role="separator" />
        : 'heading' in it
          ? <div key={`h${i}`} className="br-menu-head" role="presentation">{it.heading}</div>
          : 'colors' in it
            ? <div key={`c${i}`} className="br-colors" role="group" aria-label="Цвет папки">
                {FOLDER_COLORS.map((c) => <button key={c} role="menuitem" className={`br-swatch ${it.colors === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Цвет ${c}`} title={c} onClick={() => it.pick(c)} />)}
                <button role="menuitem" className="br-swatch reset" aria-label="Сбросить цвет" title="Сбросить цвет" disabled={!it.colors} onClick={() => it.pick(null)}>×</button>
              </div>
            : <button key={`${i}:${it.label}`} role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.disabled} onClick={it.run}><span className="ctx-label">{it.label}</span></button>)}
    </div>
  );
}

/**
 * Настройки шота: название и длительность — свойства самого шота (set_shot). Размер кадра и частота — те, что уже есть:
 * у шота-композиции это поля композиции (set_local_comp, те же, что в инспекторе), у обычного шота они общие с проектом
 * (открывается существующее окно «Настройки проекта»). Второй копии этих данных нет.
 */
function ShotSettings({ model, id, onClose }: { model: AppModel; id: string; onClose: () => void }) {
  const doc = model.doc!;
  const shot = doc.shots.find((x) => x.id === id)!;
  const comp = shot.comp ? doc.compositions.find((c) => c.id === shot.comp) : undefined;
  const span = shotSpan(doc, shot);
  const dur = Math.round((span.end - span.start) * 10000) / 10000;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    allWindows.addEventListener('keydown', onKey, true);
    return () => allWindows.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const num = (label: string, value: number, min: number, commit: (v: number) => void, step = 'any') => (
    <input type="number" aria-label={label} key={`${label}:${value}`} defaultValue={value} min={min} step={step}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }}
      onBlur={(e) => { const v = Number(e.currentTarget.value); if (Number.isFinite(v) && v >= min && Math.abs(v - value) > 1e-9) commit(v); else e.currentTarget.value = String(value); }} />
  );
  return (
    <div className="palette-back" onMouseDown={onClose}>
      <div className="palette br-settings" role="dialog" aria-label={`Настройки шота ${shot.name}`} onMouseDown={(e) => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 12px' }}>Настройки шота</h3>
        <div className="kv">
          <span className="quiet">Название</span>
          <input type="text" aria-label="Название шота" key={shot.name} defaultValue={shot.name}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }}
            onBlur={(e) => { const n = e.currentTarget.value.trim(); if (n && n !== shot.name) model.dispatch([{ type: 'set_shot', shot: shot.id, name: n }], 'имя шота'); else e.currentTarget.value = shot.name; }} />
          <span className="quiet">Длительность, с</span>
          {num('Длительность шота, с', dur, 0.01, (v) => model.dispatch([{ type: 'set_shot', shot: shot.id, end: retime(doc, shot.end, span.start + v) }], 'длительность шота'))}
          {comp ? <>
            <span className="quiet">Ширина, px</span>{num('Ширина кадра, px', comp.w, 16, (v) => model.dispatch([{ type: 'set_local_comp', comp: comp.id, w: Math.round(v) }], 'ширина композиции'), '1')}
            <span className="quiet">Высота, px</span>{num('Высота кадра, px', comp.h, 16, (v) => model.dispatch([{ type: 'set_local_comp', comp: comp.id, h: Math.round(v) }], 'высота композиции'), '1')}
            <span className="quiet">FPS</span>{num('FPS шота', comp.fps, 1, (v) => model.dispatch([{ type: 'set_local_comp', comp: comp.id, fps: v }], 'fps композиции'))}
          </> : <>
            <span className="quiet">Размер кадра</span><span aria-label="Размер кадра шота">{doc.comp.w}×{doc.comp.h}</span>
            <span className="quiet">FPS</span><span aria-label="FPS шота">{doc.comp.fps}</span>
          </>}
        </div>
        {!comp && <p className="quiet small" style={{ margin: '10px 0 0' }}>У этого шота своего кадра нет: размер и частота общие с проектом. <button className="mini" onClick={() => { onClose(); model.projectSetup = 'edit'; model.changed(); }}>Настройки проекта…</button></p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}><button className="primary" onClick={onClose}>Готово</button></div>
      </div>
    </div>
  );
}
