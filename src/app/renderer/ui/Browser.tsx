import { useEffect, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { isLinkedFile } from '../../../core/media.js';
import type { BrowserFolderT, MediaT, ShotT } from '../../../core/schema.js';
import { loadPref, savePref, type AppModel } from '../model.js';
import {
  audioAssets, audioRef, clampSize, fmtTime, folderCount, folderItems, folderList, foldersOf, folderOfItem, linkedAudio, looseItems, mediaRef,
  nestedShots, nestTargets, refKind, refValue, shotRef, shotSpan, shotTrackName, SIZE_DEFAULT, SIZE_MAX, SIZE_MIN, tabItems, usedMedia,
  type BrowserTab, type BrowserView,
} from '../browser.js';
import { isAudioPath, retime } from '../timeline-math.js';
import { ClipThumbnail } from './ClipThumbnail.js';

/** Что тянем внутри браузера: ссылки на элементы (JSON-массив) или папку. Для таймлайна по-прежнему ставятся x-innerlight-media / -audio. */
const DRAG_ITEMS = 'application/x-innerlight-browser-items';
const DRAG_FOLDER = 'application/x-innerlight-browser-folder';

interface MenuEntry { label: string; run: () => void; disabled?: boolean }
type MenuItem = MenuEntry | '-' | { heading: string };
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
  note: <><path d="M6 11.5V3.5l6-1.5v8" /><circle cx="4.5" cy="11.5" r="1.6" /><circle cx="10.5" cy="10" r="1.6" /></>,
};
function Glyph({ name }: { name: keyof typeof GLYPHS }) {
  return <svg className="br-glyph" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{GLYPHS[name]}</svg>;
}
/** Длительность для подписи: «00:06.12» (мин:сек.сотые). */
const fmtDur = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;

const KIND_LABEL: Record<MediaT['kind'], string> = { video: 'Видео', gif: 'GIF', image: 'Изображение' };

/** Браузер проекта: вкладки «Медиа» и «Шоты», папки, список или плитки. Файлы только по ссылкам — ничего не копируется. */
export function Browser({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const [tab, setTabState] = useState<BrowserTab>(() => (loadPref<string>('browserTab', 'media') === 'shots' ? 'shots' : 'media'));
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
  const body = useRef<HTMLDivElement>(null);

  const setTab = (t: BrowserTab) => { setTabState(t); savePref('browserTab', t); };
  const setView = (v: BrowserView) => { setViewState(v); savePref('browserView', v); };
  const setSize = (n: number) => { const v = clampSize(n); setSizeState(v); savePref('browserSize', v); };
  const toggleFolder = (id: string) => { const next = closed.includes(id) ? closed.filter((x) => x !== id) : [...closed, id]; setClosed(next); savePref('browserClosed', next); };
  const toggleShot = (key: string) => setExpanded((prev) => { const next = new Set(prev); if (!next.delete(key)) next.add(key); return next; });

  // перешли по ссылке на медиа из шота — подсветка гаснет сама
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 1800); return () => clearTimeout(t); }, [flash]);
  useEffect(() => { if (flash) body.current?.querySelector(`[data-ref="${CSS.escape(flash)}"]`)?.scrollIntoView({ block: 'nearest' }); }, [flash, tab]);

  const open = (e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, label: string, items: MenuItem[]) => {
    e.preventDefault(); e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, label, items });
  };
  const choose = (fn: () => unknown) => () => { setMenu(null); void fn(); };

  /** «Переложить в…»: корень вкладки и все папки с отступом по вложенности. */
  const moveEntries = (refs: string[], tabOf: BrowserTab): MenuItem[] => {
    const here = refs.length === 1 ? folderOfItem(doc, refs[0]!)?.id ?? null : undefined;
    return [
      { heading: 'Переложить в' },
      { label: 'Корень', disabled: here === null, run: choose(() => model.moveToFolder(refs, null)) },
      ...folderList(doc, tabOf).map(({ folder, depth }) => ({ label: `${'\u00a0\u00a0'.repeat(depth)}${folder.name}`, disabled: here === folder.id, run: choose(() => model.moveToFolder(refs, folder.id)) })),
    ];
  };

  const importFiles = async (kind: 'media' | 'audio') => {
    setMenu(null);
    setTab('media');
    if (kind === 'media') await model.importMedia(undefined, undefined, null, true);
    else await model.importAudio(undefined, undefined, true);
  };
  const openImportMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 2, label: 'Импорт', items: [
      { label: 'Фото и видео…', run: () => void importFiles('media') },
      { label: 'Аудио…', run: () => void importFiles('audio') },
    ] });
  };

  const newFolder = (parent: string | null = null) => {
    const id = model.addFolder(tab, parent);
    if (!id) return;
    if (parent && closed.includes(parent)) toggleFolder(parent);
    setRename(id);
  };
  const newShot = () => { setTab('shots'); model.addShotFromBrowser(); };

  /* ─── перетаскивание ─── */
  const dragItems = (e: DragEvent, refs: string[]) => {
    e.dataTransfer.setData(DRAG_ITEMS, JSON.stringify(refs));
    e.dataTransfer.effectAllowed = 'copyMove';
    if (refs.length === 1 && refKind(refs[0]!) === 'media') e.dataTransfer.setData('application/x-innerlight-media', refValue(refs[0]!));
    if (refs.length === 1 && refKind(refs[0]!) === 'audio') e.dataTransfer.setData('application/x-innerlight-audio', refValue(refs[0]!));
  };
  const ours = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_ITEMS) || e.dataTransfer.types.includes(DRAG_FOLDER);
  const droppedRefs = (e: DragEvent): string[] => { try { return JSON.parse(e.dataTransfer.getData(DRAG_ITEMS) || '[]') as string[]; } catch { return []; } };
  /** Цель сброса: папка (id), корень вкладки (null) или шот-родитель для вложения. */
  const dropOn = (target: { folder: string | null } | { nestInto: string }) => (e: DragEvent) => {
    setDrop(null);
    const folder = e.dataTransfer.getData(DRAG_FOLDER);
    const refs = droppedRefs(e);
    if (!folder && !refs.length) return; // файл с диска — его берёт обработчик самой панели
    e.preventDefault(); e.stopPropagation();
    if ('nestInto' in target) { for (const r of refs) if (refKind(r) === 'shot') model.nestShot(target.nestInto, refValue(r)); return; }
    if (folder) { if (doc.browser.folders.find((f) => f.id === folder)?.parent !== target.folder) model.moveFolder(folder, target.folder); return; }
    const moving = refs.filter((r) => folderOfItem(doc, r)?.id !== target.folder && !(target.folder === null && !folderOfItem(doc, r)));
    if (moving.length) model.moveToFolder(moving, target.folder);
  };
  const over = (key: string) => (e: DragEvent) => { if (!ours(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; if (drop !== key) setDrop(key); };
  const leave = (key: string) => () => setDrop((d) => (d === key ? null : d));

  // файлы с диска, брошенные на браузер, — это импорт в проект (на дорожки не кладутся)
  const dropFiles = (e: DragEvent) => {
    e.preventDefault(); setDrop(null);
    const paths = [...e.dataTransfer.files].map((f) => window.innerlight.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    setTab('media');
    const sound = paths.filter(isAudioPath), media = paths.filter((p) => !isAudioPath(p));
    void (async () => {
      if (sound.length) await model.importAudio(sound, undefined, true);
      if (media.length) await model.importMedia(media, undefined, null, true);
    })();
  };

  /* ─── строки ─── */
  const missing = (file: string) => model.missing.includes(file);

  const thumb = (media: MediaT | undefined, fallback: string, tint?: string) => (
    <div className="br-thumb" style={tint ? { background: tint } : undefined} aria-hidden="true">
      {media && model.project ? <ClipThumbnail dir={model.project.dir} media={media} /> : <span className="br-mark">{fallback}</span>}
    </div>
  );

  /** «00:05.00 · 1280×720» у видео, «1280×720 · Изображение» у фото. */
  const mediaInfo = (m: MediaT) => (m.kind === 'image' ? `${m.w}×${m.h} · ${KIND_LABEL.image}` : `${m.dur ? `${fmtDur(m.dur)} · ` : ''}${m.w}×${m.h}${m.kind === 'gif' ? ' · GIF' : ''}`);

  const mediaRow = (media: MediaT) => {
    const ref = mediaRef(media.id);
    const place = model.activeComposition ? `Добавить ${media.name} в прекомп` : `Добавить ${media.name} на видеодорожку`;
    return (
      <div key={ref} className={`br-item ${flash === ref ? 'flash' : ''}`} data-ref={ref} data-kind="media" draggable onDragStart={(e) => dragItems(e, [ref])}
        onContextMenu={(e) => open(e, media.name, [
          { label: model.activeComposition ? 'В прекомп' : 'На видеодорожку', run: choose(() => model.placeLibraryMedia(media.id)) }, '-', ...moveEntries([ref], 'media'),
        ])}
        title={`${media.name}\n${isLinkedFile(media.file) ? `ссылка на файл: ${media.file}` : `в проекте: ${media.file}`}`}>
        {thumb(media, KIND_LABEL[media.kind])}
        <div className="br-meta">
          <span className="br-name">{media.name}</span>
          <small className="quiet">{mediaInfo(media)}{missing(media.file) ? ' · нет файла' : ''}</small>
        </div>
        <button className="br-add" aria-label={place} title={model.activeComposition ? 'Добавить слой в открытую композицию' : 'Добавить клип на видеодорожку главной композиции'} onClick={() => model.placeLibraryMedia(media.id)}>{model.activeComposition ? 'В прекомп' : 'На дорожку'}</button>
      </div>
    );
  };

  const audioRow = (asset: { ref: string; name: string; file: string }) => (
    <div key={asset.ref} className="br-item" data-ref={asset.ref} data-kind="audio" draggable={!model.activeComposition} onDragStart={(e) => dragItems(e, [asset.ref])}
      onContextMenu={(e) => open(e, asset.name, [
        { label: 'На аудиодорожку', disabled: !!model.activeComposition, run: choose(() => model.placeLibraryAudio({ file: asset.file, name: asset.name })) }, '-', ...moveEntries([asset.ref], 'media'),
      ])}
      title={`${asset.name}\n${isLinkedFile(asset.file) ? `ссылка на файл: ${asset.file}` : `в проекте: ${asset.file}`}`}>
      {thumb(undefined, '♪', '#1f2a2a')}
      <div className="br-meta"><span className="br-name">{asset.name}</span><small className="quiet">{model.fileDur(asset.file) ? `${fmtDur(model.fileDur(asset.file)!)} · ` : ''}Аудио{missing(asset.file) ? ' · нет файла' : ''}</small></div>
      <button className="br-add" disabled={!!model.activeComposition} title={model.activeComposition ? 'Аудио в композиции пока не поддерживается' : undefined} aria-label={`Добавить ${asset.name} на аудиодорожку`} onClick={() => void model.placeLibraryAudio({ file: asset.file, name: asset.name })}>На аудио</button>
    </div>
  );

  /** Шот: строка, раскрытие со ссылками на вложенные шоты и использованные медиа. key — путь по дереву: один шот может лежать в нескольких. */
  const shotRow = (shot: ShotT, key: string, via: ShotT | null, depth: number): React.ReactNode => {
    const ref = shotRef(shot.id);
    const span = shotSpan(doc, shot);
    const children = nestedShots(doc, shot.id);
    const used = usedMedia(doc, shot);
    const sound = linkedAudio(doc, shot);
    const isOpen = expanded.has(key);
    const targets = nestTargets(doc, shot.id);
    // подсвечена только строка, по которой кликнули: один шот может стоять в папке и внутри другого шота
    const clicked = activeKey && activeKey.split('/').at(-1) === shot.id ? activeKey : null;
    const highlighted = model.isSelected({ kind: 'shot', id: shot.id }) && (clicked ? clicked === key : key === shot.id);
    const hasInside = children.length > 0 || used.length > 0 || sound.length > 0;
    const pick = () => { setActiveKey(key); model.focusShot(shot.id); };
    const menuOf = (e: React.MouseEvent) => { pick(); open(e, shot.name, [
      { label: 'Открыть', run: choose(() => model.openShot(shot.id)) },
      { label: 'Настройки шота…', run: choose(() => setSettingsFor(shot.id)) },
      { label: 'Переименовать', run: choose(() => setRenaming(key)) },
      { label: isOpen ? 'Свернуть' : 'Раскрыть', run: choose(() => toggleShot(key)) },
      ...(via ? ['-' as const, { label: `Убрать из шота «${via.name}»`, run: choose(() => model.unnestShot(via.id, shot.id)) }] : []),
      '-', { heading: 'Вложить в' },
      ...(targets.length ? targets.map((t) => ({ label: t.name, run: choose(() => { model.nestShot(t.id, shot.id); if (!expanded.has(`${t.id}`)) setExpanded((p) => new Set(p).add(`${t.id}`)); }) })) : [{ label: 'Некуда', disabled: true, run: () => {} }]),
      '-', ...moveEntries([ref], 'shots'),
    ]); };
    const twist = (cls: string) => (
      <button className={cls} aria-label={`${isOpen ? 'Свернуть' : 'Раскрыть'} ${shot.name}`} aria-expanded={isOpen} onClick={(e) => { e.stopPropagation(); toggleShot(key); }} onDoubleClick={(e) => e.stopPropagation()}>{isOpen ? '▾' : '▸'}</button>
    );
    const commitName = (v: string) => { setRenaming(null); const n = v.trim(); if (n && n !== shot.name) model.dispatch([{ type: 'set_shot', shot: shot.id, name: n }], 'имя шота'); };
    // имя: обычная подпись или поле ввода прямо в строке; карандаш и ⋯ видны при наведении и фокусе
    const nameCell = renaming === key
      ? <input type="text" className="br-rename" aria-label={`Новое имя шота ${shot.name}`} autoFocus defaultValue={shot.name} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => commitName(e.currentTarget.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = shot.name; e.currentTarget.blur(); } }} />
      : <span className="br-name">{shot.name}</span>;
    const tools = renaming === key ? null : (
      <span className="br-acts">
        <button className="br-act" aria-label={`Переименовать ${shot.name}`} title="Переименовать" onClick={(e) => { e.stopPropagation(); setRenaming(key); }} onDoubleClick={(e) => e.stopPropagation()}><Glyph name="pencil" /></button>
        <button className="br-act" aria-label={`Действия с шотом ${shot.name}`} aria-haspopup="menu" title="Действия" onClick={(e) => { e.stopPropagation(); menuOf(e); }} onDoubleClick={(e) => e.stopPropagation()}><Glyph name="dots" /></button>
      </span>
    );
    const title = `${shot.name}\n${shotTrackName(doc, shot)} · ${fmtTime(span.start)}–${fmtTime(span.end)}\nДвойной щелчок — открыть шот`;
    const handlers = {
      draggable: true, onDragStart: (e: DragEvent) => dragItems(e, [ref]), onClick: pick, onDoubleClick: () => model.openShot(shot.id), onContextMenu: menuOf,
      onDragOver: over(`n:${key}`), onDragLeave: leave(`n:${key}`), onDrop: dropOn({ nestInto: shot.id }),
    };
    return (
      <div key={key} className={`br-shot ${via ? 'nested' : ''}`} style={{ '--depth': depth } as CSSProperties}>
        {via ? (
          // вложение — компактная строка-ссылка: значок, имя, длительность; кадр и карточка нужны только у самого шота
          <div className={`br-nest ${highlighted ? 'sel' : ''} ${drop === `n:${key}` ? 'drop' : ''}`} data-ref={ref} data-kind="shot" role="treeitem" aria-expanded={isOpen} aria-selected={highlighted} aria-label={`Шот ${shot.name}`} title={title} {...handlers}>
            {hasInside ? twist('br-twist') : <span className="br-twist" />}
            <Glyph name="link" />
            {nameCell}
            <small className="quiet">{fmtDur(span.end - span.start)}</small>
            {tools}
            <button className="br-x" aria-label={`Убрать из шота ${via.name}: ${shot.name}`} title="Убрать из шота — удаляется только связь; сам шот и исходные файлы остаются" onClick={(e) => { e.stopPropagation(); model.unnestShot(via.id, shot.id); }} onDoubleClick={(e) => e.stopPropagation()}>×</button>
          </div>
        ) : (
          <div className={`br-item ${highlighted ? 'sel' : ''} ${drop === `n:${key}` ? 'drop' : ''}`} data-ref={ref} data-kind="shot" role="treeitem" aria-expanded={isOpen} aria-selected={highlighted} aria-label={`Шот ${shot.name}`} title={title} {...handlers}>
            {twist('br-twist')}
            {thumb(used[0], String(doc.shots.indexOf(shot) + 1).padStart(2, '0'), '#20283A')}
            <div className="br-meta">
              {nameCell}
              <small className="quiet">Шот · {fmtDur(span.end - span.start)} · {doc.comp.fps} FPS{children.length ? ` · вложено: ${children.length}` : ''}</small>
            </div>
            {tools}
          </div>
        )}
        {isOpen && (
          <div className="br-sub" role="group" aria-label={`Содержимое ${shot.name}`}>
            {children.map((c) => shotRow(c, `${key}/${c.id}`, shot, depth + 1))}
            {used.map((m) => (
              <button key={m.id} className="br-link" aria-label={`Медиа ${m.name} шота ${shot.name}`} title={`${isLinkedFile(m.file) ? 'ссылка на файл' : 'файл в проекте'}: ${m.file}`}
                onClick={() => { setTab('media'); setFlash(mediaRef(m.id)); }}>
                <Glyph name="link" />
                <small className="br-src">Источник</small>
                <span className="br-name">{m.name}</span><small className="quiet">{mediaInfo(m).replace(` · ${KIND_LABEL.image}`, '')}{missing(m.file) ? ' · нет файла' : ''}</small>
              </button>
            ))}
            {sound.map((c) => (
              <button key={c.id} className="br-link" aria-label={`Звук ${c.name} шота ${shot.name}`} title={c.file ?? c.name} onClick={() => { if (c.file) { setTab('media'); setFlash(audioRef(c.file)); } }}>
                <Glyph name="note" />
                <span className="br-name">{c.name}</span><small className="quiet">звук видео</small>
              </button>
            ))}
            {!hasInside && <p className="quiet small">Пусто: нет файлов и вложенных шотов. Вложить шот — в его меню или перетаскиванием сюда.</p>}
          </div>
        )}
      </div>
    );
  };

  const renderRef = (ref: string): React.ReactNode => {
    if (refKind(ref) === 'media') { const m = doc.media.find((x) => x.id === refValue(ref)); return m ? mediaRow(m) : null; }
    if (refKind(ref) === 'audio') { const a = audioAssets(doc).find((x) => x.ref === ref); return a ? audioRow(a) : null; }
    const s = doc.shots.find((x) => x.id === refValue(ref));
    return s ? shotRow(s, s.id, null, 0) : null;
  };

  /** Содержимое корня или папки: подпапки строками, ниже элементы (списком или плиткой). */
  const level = (parent: BrowserFolderT | null, items: string[]): React.ReactNode => (
    <>
      {foldersOf(doc, tab, parent?.id ?? null).map((f) => folderBlock(f))}
      {items.length > 0 && <div className={`br-items ${view}`}>{items.map(renderRef)}</div>}
    </>
  );

  const folderBlock = (f: BrowserFolderT): React.ReactNode => {
    const isClosed = closed.includes(f.id);
    return (
      <div key={f.id} className="br-folder" data-folder={f.id}>
        <div className={`br-frow ${drop === `f:${f.id}` ? 'drop' : ''}`} role="treeitem" aria-expanded={!isClosed} aria-label={`Папка ${f.name}`} draggable={rename !== f.id}
          onDragStart={(e) => { e.dataTransfer.setData(DRAG_FOLDER, f.id); e.dataTransfer.effectAllowed = 'move'; }}
          onDragOver={over(`f:${f.id}`)} onDragLeave={leave(`f:${f.id}`)} onDrop={dropOn({ folder: f.id })}
          onClick={() => toggleFolder(f.id)} onDoubleClick={(e) => { e.stopPropagation(); setRename(f.id); }}
          onContextMenu={(e) => open(e, f.name, [
            { label: 'Переименовать', run: choose(() => setRename(f.id)) },
            { label: 'Новая подпапка', run: choose(() => newFolder(f.id)) },
            { label: 'Удалить папку', run: choose(() => model.removeFolder(f.id)) }, '-',
            { heading: 'Переложить папку в' },
            { label: 'Корень', disabled: f.parent === null, run: choose(() => model.moveFolder(f.id, null)) },
            ...folderList(doc, tab, f.id).filter(({ folder }) => !isInside(doc.browser.folders, folder.id, f.id)).map(({ folder, depth }) => ({ label: `${'\u00a0\u00a0'.repeat(depth)}${folder.name}`, disabled: f.parent === folder.id, run: choose(() => model.moveFolder(f.id, folder.id)) })),
          ])}>
          <span className="br-twist-s" aria-hidden="true">{isClosed ? '▸' : '▾'}</span>
          <span className="br-ficon"><Glyph name="folder" /></span>
          {rename === f.id
            ? <input type="text" className="br-rename" aria-label={`Имя папки ${f.name}`} autoFocus defaultValue={f.name} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => { model.renameFolder(f.id, e.currentTarget.value); setRename(null); }}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = f.name; e.currentTarget.blur(); } }} />
            : <span className="br-fname">{f.name}</span>}
          <small className="quiet br-count">{folderCount(doc, f)}</small>
        </div>
        {!isClosed && <div className="br-fbody">{level(f, folderItems(doc, f))}</div>}
      </div>
    );
  };

  const q = query.trim().toLowerCase();
  const nameOf = (ref: string) => (refKind(ref) === 'media' ? doc.media.find((m) => m.id === refValue(ref))?.name : refKind(ref) === 'audio' ? audioAssets(doc).find((a) => a.ref === ref)?.name : doc.shots.find((x) => x.id === refValue(ref))?.name) ?? '';
  const found = q ? tabItems(doc, tab).filter((r) => nameOf(r).toLowerCase().includes(q)) : [];
  const total = tabItems(doc, tab).length;
  const rootLoose = looseItems(doc, tab);
  const empty = !total && !doc.browser.folders.some((f) => f.tab === tab);
  const sizeStyle = { '--s': `${size}px` } as CSSProperties;

  return (
    <section className="browser" aria-label="Браузер проекта" style={sizeStyle}>
      <h3 className="br-title">Проект</h3>
      <div className="br-head">
        <div className="br-tabs" role="tablist" aria-label="Вкладки браузера">
          {(['media', 'shots'] as const).map((t) => (
            <button key={t} role="tab" id={`br-tab-${t}`} aria-selected={tab === t} aria-controls="br-body" className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'media' ? 'Медиа' : 'Шоты'}</button>
          ))}
        </div>
        <label className="br-search"><Glyph name="search" /><input type="search" aria-label="Поиск в браузере" placeholder="Поиск" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setQuery(''); }} /></label>
        <button className="br-import" aria-haspopup="menu" aria-expanded={menu?.label === 'Импорт'} title="Добавить файлы в проект: по ссылке или копией — как в настройках проекта" onClick={openImportMenu}><Glyph name="upload" /> Импорт</button>
      </div>
      <div className="br-tools">
        <button className={`ico ${view === 'tiles' ? 'on' : ''}`} aria-pressed={view === 'tiles'} aria-label="Плитки" title="Плитки" onClick={() => setView('tiles')}><Glyph name="grid" /></button>
        <input type="range" className="br-size" aria-label="Размер значков" title="Размер значков" min={SIZE_MIN} max={SIZE_MAX} step={4} value={size} onChange={(e) => setSize(Number(e.target.value))} />
        <button className={`ico ${view === 'list' ? 'on' : ''}`} aria-pressed={view === 'list'} aria-label="Список" title="Список" onClick={() => setView('list')}><Glyph name="list" /></button>
        <span className="br-spacer" />
        <button className="mini ghost" aria-label="Новая папка" title="Новая папка на этой вкладке" onClick={() => newFolder(null)}>+ Папка</button>
        {tab === 'shots' && <button className="mini ghost" aria-label="Новый шот" title="Новый шот на 1 такт под плейхедом" onClick={newShot}>+ Шот</button>}
      </div>
      <div className={`br-body ${drop === 'root' ? 'drop' : ''}`} id="br-body" role="tabpanel" aria-labelledby={`br-tab-${tab}`} ref={body}
        onDragOver={(e) => { if (ours(e)) over('root')(e); else if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }}
        onDragLeave={leave('root')}
        onDrop={(e) => { if (ours(e)) dropOn({ folder: null })(e); else dropFiles(e); }}
        onContextMenu={(e) => open(e, 'Браузер', [{ label: 'Новая папка', run: choose(() => newFolder(null)) }, ...(tab === 'shots' ? [{ label: 'Новый шот', run: choose(newShot) }] : [])])}>
        {q
          ? (found.length ? <div role="list" className={`br-items ${view}`}>{found.map(renderRef)}</div> : <p className="quiet small br-empty">Ничего не нашлось по «{query}».</p>)
          : empty
          ? <p className="quiet small br-empty">{tab === 'media' ? 'Пока пусто. «Импорт» добавит фото, видео и звук — файлы остаются там, где лежат (или копируются, если так выбрано в настройках проекта).' : 'Шотов пока нет. «+ Шот» создаст шот на таймлайне, он сразу появится здесь; двойной щелчок откроет его.'}</p>
          : <div role="tree" aria-label={tab === 'media' ? 'Медиа проекта' : 'Шоты проекта'}>{level(null, rootLoose)}</div>}
      </div>
      {settingsFor && doc.shots.some((x) => x.id === settingsFor) && <ShotSettings model={model} id={settingsFor} onClose={() => setSettingsFor(null)} />}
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
    el.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight - r.height - 4))}px`;
    el.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus();
  }, [menu]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = ref.current;
      if (!el) return;
      const btns = [...el.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)')];
      const i = btns.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); btns[(i + 1) % btns.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [close]);
  return (
    <div className="ctx-menu br-menu" role="menu" aria-label={`Меню: ${menu.label}`} ref={ref} style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      {menu.items.map((it, i) => it === '-'
        ? <div key={`s${i}`} className="ctx-sep" role="separator" />
        : 'heading' in it
          ? <div key={`h${i}`} className="br-menu-head" role="presentation">{it.heading}</div>
          : <button key={`${i}:${it.label}`} role="menuitem" disabled={it.disabled} onClick={it.run}><span className="ctx-label">{it.label}</span></button>)}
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
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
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
