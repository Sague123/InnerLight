/**
 * Один компактный ряд управления вьюпортом — в шапке док-панели, рядом с вкладкой «Вьюпорт».
 * Вид, раскладка и гизмо — только в «Сцене»; редкое и переключатели — в меню ⋯. Это только показ: документ не меняется.
 * На узкой панели второй ряд не появляется: часть кнопок уходит в ⋯.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { keyLabel } from '../actions.js';
import { allWindows, winOf } from '../host-windows.js';
import type { AppModel, ViewKind } from '../model.js';
import type { PreviewQuality } from '../render/preview-cache.js';
import { useModel } from './App.js';
import { Icon } from './Icons.js';
import { VIEWS } from './Viewport.js';

/** Ширина группы панелей, начиная с которой в ряду помещается всё (wide) и всё, кроме fps (mid). */
const WIDE = 560, MID = 450;
type Tier = 'wide' | 'mid' | 'narrow';
const tierOf = (w: number): Tier => (w >= WIDE ? 'wide' : w >= MID ? 'mid' : 'narrow');

type Item =
  | { kind: 'sep' }
  | { kind: 'label'; label: string }
  | { kind: 'item'; label: string; run: () => void; checked?: boolean; radio?: boolean; keys?: string; disabled?: boolean; title?: string };

/**
 * Меню под кнопкой. Живёт в body окна кнопки (шапка обрезает содержимое, а панель бывает в отдельном окне ОС).
 * Esc и выбор закрывают; щелчок мимо закрывает и проходит дальше — выбор объекта и навигацию меню не перехватывает.
 */
function Menu({ anchor, label, items, onClose }: { anchor: HTMLElement; label: string; items: Item[]; onClose: (refocus: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const win = winOf(anchor);
  useLayoutEffect(() => {
    const el = box.current!, a = anchor.getBoundingClientRect();
    setPos({ left: Math.max(6, Math.min(a.left, win.innerWidth - el.offsetWidth - 6)), top: a.bottom + 2, maxHeight: win.innerHeight - a.bottom - 12 });
  }, [anchor, win, items.length]);
  const placed = !!pos;
  // фокус — на отмеченный пункт, чтобы работали стрелки и цифры
  useEffect(() => {
    if (!placed) return;
    const el = box.current!;
    (el.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ?? el.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
  }, [placed]);
  useEffect(() => {
    const down = (e: MouseEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !anchor.contains(t)) onClose(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(false); };
    const away = () => onClose(false);
    allWindows.addEventListener('mousedown', down, true);
    allWindows.addEventListener('keydown', esc);
    win.addEventListener('blur', away);
    win.addEventListener('resize', away);
    return () => { allWindows.removeEventListener('mousedown', down, true); allWindows.removeEventListener('keydown', esc); win.removeEventListener('blur', away); win.removeEventListener('resize', away); };
  }, [anchor, win, onClose]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation(); // клавиши меню — не горячие клавиши проекта
    const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')];
    const i = all.indexOf(box.current!.ownerDocument.activeElement as HTMLElement);
    const go = (k: number) => { e.preventDefault(); all[(k + all.length) % all.length]?.focus(); };
    if (e.key === 'Escape') { e.preventDefault(); onClose(true); }
    else if (e.key === 'Tab') onClose(true);
    else if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else {
      // однозначная клавиша пункта (1–5 в списке видов)
      const hit = items.find((it) => it.kind === 'item' && !it.disabled && it.keys === e.key);
      if (hit?.kind === 'item') { e.preventDefault(); hit.run(); onClose(true); }
    }
  };
  const mac = window.innerlight.platform === 'darwin';
  return createPortal(
    <div ref={box} className="dropdown vp-menu" role="menu" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}
      style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight } : { left: 0, top: 0, opacity: 0 }}>
      {items.map((it, i) => it.kind === 'sep' ? <div key={i} className="sep" role="separator" />
        : it.kind === 'label' ? <div key={i} className="mlabel" role="presentation">{it.label}</div>
        : (
          <button key={i} className="mitem" role={it.checked === undefined ? 'menuitem' : it.radio ? 'menuitemradio' : 'menuitemcheckbox'}
            aria-checked={it.checked} disabled={it.disabled} title={it.title} onClick={() => { it.run(); onClose(true); }}>
            <span className="tick" aria-hidden="true">{it.checked ? '✓' : ''}</span>
            <span className="mtext">{it.label}</span>
            {it.keys && <kbd aria-hidden="true">{keyLabel(it.keys, mac)}</kbd>}
          </button>
        ))}
    </div>,
    anchor.ownerDocument.body,
  );
}

type MenuId = 'view' | 'layout' | 'zoom' | 'more';

export function ViewportBar({ model }: { model: AppModel }) {
  useModel(model);
  const [fps, setFps] = useState(model.viewportFps);
  useEffect(() => model.onFps(setFps), [model]);
  const [, bump] = useState(0);
  useEffect(() => model.onFrameView(() => bump((n) => n + 1)), [model]);
  const root = useRef<HTMLDivElement>(null);
  const [tier, setTier] = useState<Tier>('wide');
  useLayoutEffect(() => {
    const el = root.current!, group = (el.closest('.dv-groupview') as HTMLElement | null) ?? el;
    const read = () => setTier(tierOf(group.getBoundingClientRect().width));
    read();
    const ro = new (winOf(el) as Window & typeof globalThis).ResizeObserver(read);
    ro.observe(group);
    return () => ro.disconnect();
  }, []);
  const [open, setOpen] = useState<{ id: MenuId; anchor: HTMLElement } | null>(null);
  const close = useRef((refocus: boolean) => {
    setOpen((o) => { if (refocus) o?.anchor.focus(); return null; });
  }).current;
  const toggle = (id: MenuId) => (e: React.MouseEvent<HTMLElement>) => { const anchor = e.currentTarget; setOpen((o) => (o?.id === id ? null : { id, anchor })); };
  const menuProps = (id: MenuId) => ({ 'aria-haspopup': 'menu' as const, 'aria-expanded': open?.id === id, onClick: toggle(id) });

  const mac = window.innerlight.platform === 'darwin';
  const scene = model.mode === 'scene';
  const view: ViewKind = scene ? model.view : 'camera';
  const viewName = VIEWS.find((v) => v[0] === view)![1];
  const api = model.paneApi.get(model.activePane);
  const percent = api?.frame.percent() ?? null;
  const auto = model.previewQuality === 'auto' && model.previewScale < 1 ? ` · ${model.previewScale === 0.5 ? '½' : '¼'}` : '';
  const narrow = tier === 'narrow';
  const focused = !!model.dock?.focused();
  const set = (fn: () => void) => () => { fn(); model.changed(); };
  const gizmo = (g: 'translate' | 'rotate') => set(() => { model.gizmo = g; });
  const pilot = set(() => { model.pilotPane = model.pilotPane === null ? model.activePane : null; });
  const path = set(() => { model.pathEdit = !model.pathEdit; model.pathPick = null; });

  const layouts: Item[] = ([1, 2, 4] as const).map((k) => ({ kind: 'item', radio: true, checked: model.paneLayout === k, label: `Вьюпортов: ${k}`, keys: `Alt+${k}`, run: () => model.setPaneLayout(k) }));
  const zoomItems: Item[] = [
    { kind: 'item', label: 'Вписать', title: 'Весь кадр по центру, по размеру панели', run: () => api?.frame.fit() },
    { kind: 'item', label: '100%', title: 'Один пиксель кадра на один пиксель экрана', run: () => api?.frame.actual() },
  ];
  const items = (): Item[] => {
    if (open?.id === 'view') return VIEWS.map(([v, label, key]) => ({ kind: 'item', radio: true, checked: view === v, label, keys: key, run: () => model.setView(v) }));
    if (open?.id === 'layout') return layouts;
    if (open?.id === 'zoom') return zoomItems;
    const out: Item[] = [];
    if (scene) {
      if (narrow) out.push({ kind: 'label', label: 'Раскладка' }, ...layouts, { kind: 'sep' });
      out.push(
        { kind: 'item', label: 'Сетка', checked: model.showGrid, title: 'Сетка координат в свободных видах', run: () => model.toggleGrid() },
        { kind: 'item', label: 'Safe zones', checked: model.safeZones, run: set(() => { model.safeZones = !model.safeZones; }) },
        { kind: 'item', label: 'Пилот камеры', checked: model.pilotPane !== null, disabled: view !== 'free' && model.pilotPane === null,
          title: 'Лететь камерой шота в свободном виде (ПКМ + WASD), K — ключ позиции и цели в этом кадре', run: pilot },
        { kind: 'item', label: 'Правка пути', checked: model.pathEdit, keys: 'P', title: 'Ключи позиции выделенного объекта и их ручки тянутся прямо во вьюпорте (Alt — разорвать ручки)', run: path },
        { kind: 'sep' },
        { kind: 'item', label: 'Подлететь к выделенному', keys: 'F', run: () => api?.focusSelected() },
        { kind: 'item', label: 'Показать всю сцену', run: () => api?.frameAll() },
        { kind: 'sep' },
      );
    }
    if (narrow && percent !== null) out.push({ kind: 'label', label: `Масштаб кадра · ${percent}%` }, ...zoomItems.slice(1), { kind: 'sep' });
    out.push({ kind: 'label', label: `Качество превью · ${fps} fps${auto}` });
    for (const [q, label] of [['auto', 'Авто'], ['full', 'Полное'], ['half', '½ разрешения'], ['quarter', '¼ разрешения']] as [PreviewQuality, string][])
      out.push({ kind: 'item', radio: true, checked: model.previewQuality === q, label, run: () => model.setPreviewQuality(q) });
    out.push({ kind: 'item', label: model.prerender ? 'Остановить пререндер' : 'Пререндер в память', keys: 'Mod+Enter', run: () => (model.prerender ? model.stopPrerender() : model.startPrerender()) });
    return out;
  };

  /** Значок включённого режима: виден только пока режим включён, щелчок выключает. */
  const chip = (label: string, icon: Parameters<typeof Icon>[0]['name'], off: () => void, extra?: ReactNode) => (
    <button className="vp-chip" aria-label={`Выключить: ${label}`} title={`${label} — включено. Щелчок выключает`} onClick={off}>
      <Icon name={icon} size={14} />{!narrow && <span>{label}{extra}</span>}<Icon name="close" size={10} />
    </button>
  );

  return (
    <div className="vp-head" ref={root} role="toolbar" aria-label="Вид" data-tier={tier}>
      {scene && <>
        <button className="vp-view" aria-label={`Вид: ${viewName}`} title={`Вид активного вьюпорта: ${viewName} · клавиши 1–5`} {...menuProps('view')}>
          <Icon name={view === 'camera' ? 'camera' : 'object3d'} size={14} /><span>{viewName}</span><Icon name="down" size={10} />
        </button>
        {!narrow && <button className="vp-layout" aria-label="Раскладка вьюпортов" title={`Раскладка: ${model.paneLayout} · Alt+1 / Alt+2 / Alt+4`} {...menuProps('layout')}>
          <Icon name="grid" size={14} /><span className="mono">{model.paneLayout}</span>
        </button>}
        <span className="vp-sep" />
        <button className={`vp-icon ${model.gizmo === 'translate' ? 'on' : ''}`} aria-label="Перемещение" aria-pressed={model.gizmo === 'translate'} title="Перемещение · W" onClick={gizmo('translate')}><Icon name="pan" /></button>
        <button className={`vp-icon ${model.gizmo === 'rotate' ? 'on' : ''}`} aria-label="Поворот" aria-pressed={model.gizmo === 'rotate'} title="Поворот (у света и камеры — цель) · E" onClick={gizmo('rotate')}><Icon name="rotate" /></button>
        {model.pilotPane !== null && chip('Пилот', 'camera', pilot)}
        {model.pathEdit && chip('Путь', 'bezier', path)}
        {model.solo.size > 0 && chip('Solo', 'solo', set(() => { model.solo = new Set(); }), ` · ${model.solo.size}`)}
      </>}
      <span className="vp-grow" />
      {tier === 'wide' && <span className="vp-fps mono" title="Кадров в секунду в превью">{fps} fps{auto}</span>}
      {percent !== null && <>
        {!narrow && <button className="vp-zoom mono" title="Масштаб кадра в превью: вписать или 100%. Колесо — масштаб у курсора, средняя кнопка мыши — двигать; на трекпаде щипок — масштаб, два пальца — сдвиг" {...menuProps('zoom')}>{percent}%</button>}
        <button className="vp-icon" aria-label="Вписать" title="Вписать: весь кадр по центру, по размеру панели" onClick={() => api?.frame.fit()}><Icon name="fit" size={14} /></button>
      </>}
      <button className="vp-icon" aria-label="Ещё настройки вида" title="Ещё: показ, навигация, качество превью" {...menuProps('more')}><Icon name="more" /></button>
      <button className={`vp-icon ${focused ? 'on' : ''}`} aria-label="Только вьюпорт" aria-pressed={focused}
        title={`${focused ? 'Вернуть панели' : 'Только вьюпорт'} · ${keyLabel('Mod+\\', mac)}`} onClick={() => model.toggleFocusLayout()}><Icon name="scale" size={14} /></button>
      {open && <Menu key={open.id} anchor={open.anchor} label={{ view: 'Вид', layout: 'Раскладка', zoom: 'Масштаб', more: 'Ещё настройки вида' }[open.id]} items={items()} onClose={close} />}
    </div>
  );
}
