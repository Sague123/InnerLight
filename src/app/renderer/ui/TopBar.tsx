import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { allActions } from '../actions.js';
import { prettyCombo } from '../keys-label.js';
import { buildMenus, buildMoreMenu, selectable, tierFor, type ActionLookup, type Menu, type MenuHost, type MenuItem, type Tier } from '../menus.js';
import type { AppModel } from '../model.js';
import { visibleWorkspaces } from '../panels.js';
import { PanelsBody } from './PanelsMenu.js';
import { Icon } from './Icons.js';
import { HeaderRanges } from './HeaderRanges.js';
import { allWindows } from '../host-windows.js';

/** Знак InnerLight: кольцо и луч света, как на иконке приложения. */
function Logo() {
  return (
    <svg className="logo-mark" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <circle cx="12" cy="12" r="6.2" fill="#b4642c" fillOpacity="0.35" stroke="#ffd4a6" strokeWidth="2" />
      <rect x="11" y="2.5" width="2" height="19" rx="1" fill="#fff4e8" />
    </svg>
  );
}

/** Окно как его видит меню; действия — те же, что у клавиш и палитры. */
function hostOf(m: AppModel): { host: MenuHost; action: ActionLookup } {
  const host: MenuHost = {
    previewQuality: m.previewQuality, snap: m.snap, showGrid: m.showGrid, safeZones: m.safeZones,
    openProjectSettings: () => { m.projectSetup = 'edit'; m.changed(); },
    revealProject: () => void window.innerlight.reveal(m.project!.dir),
  };
  const action: ActionLookup = (id) => {
    const a = allActions().find((x) => x.id === id)!;
    return { keys: a.keys, enabled: !a.when || a.when(m), run: () => a.run(m) };
  };
  return { host, action };
}

/** Ширина панели: от неё зависит, что уходит в «Ещё». */
function useTier(ref: React.RefObject<HTMLElement | null>, extra = 0): Tier {
  const [tier, setTier] = useState<Tier>('wide');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // лишние вкладки пространств («Частицы», свои) занимают место — меню уходят в «Ещё» раньше
    const read = () => setTier(tierFor(el.getBoundingClientRect().width - extra));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, extra]);
  return tier;
}

/**
 * Окно под кнопкой: встаёт под ней слева, не выходит за край окна, закрывается по клику снаружи,
 * Esc, смене размера окна. Содержимое — меню (`Dropdown`) или окно «Панели».
 */
function Popup({ anchor, onClose, className, boxRef, children, ...rest }: { anchor: HTMLElement; onClose: (refocus: boolean) => void; className: string; boxRef?: React.RefObject<HTMLDivElement | null>; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  const own = useRef<HTMLDivElement>(null);
  const box = boxRef ?? own;
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const place = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const a = anchor.getBoundingClientRect();
    setPos({ left: Math.max(6, Math.min(a.left, window.innerWidth - el.offsetWidth - 6)), top: a.bottom + 2, maxHeight: window.innerHeight - a.bottom - 12 });
  }, [anchor]);
  // содержимое может вырасти (раскрыли раздел, добавилось пространство) — место пересчитывается
  useLayoutEffect(() => {
    place();
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [place]);

  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || anchor.contains(t)) return;
      if ((t as HTMLElement).closest?.('[data-menu-button]')) return; // соседняя кнопка сама переключит меню
      onClose(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(true); };
    const away = () => onClose(false);
    allWindows.addEventListener('mousedown', down, true);
    allWindows.addEventListener('keydown', esc);
    allWindows.addEventListener('blur', away);
    allWindows.addEventListener('resize', away);
    return () => { allWindows.removeEventListener('mousedown', down, true); allWindows.removeEventListener('keydown', esc); allWindows.removeEventListener('blur', away); allWindows.removeEventListener('resize', away); };
  }, [anchor, onClose]);

  return (
    <div ref={box} className={className} {...rest} style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight } : { left: 0, top: 0, opacity: 0 }}>
      {children}
    </div>
  );
}

/** Меню из пунктов: стрелки, Home/End, Esc; Влево/Вправо — соседнее меню. */
function Dropdown({ anchor, items, label, onClose, onSide, onDone, model }: { anchor: HTMLElement; items: MenuItem[]; label: string; onClose: (refocus: boolean) => void; onSide?: (d: -1 | 1) => void; onDone: () => void; model: AppModel }) {
  const box = useRef<HTMLDivElement>(null);
  const ids = selectable(items);
  const focusAt = (k: number) => { const i = ids[(k + ids.length) % ids.length]; box.current?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.focus(); };
  const current = () => ids.indexOf(Number((document.activeElement as HTMLElement | null)?.dataset.i ?? -1));
  // фокус — в меню, чтобы работали стрелки
  useEffect(() => { box.current?.focus(); }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation(); // клавиши меню — не горячие клавиши проекта
    const k = e.key;
    const typing = (e.target as HTMLElement).closest('input, select, textarea');
    if (k === 'Escape') { e.preventDefault(); onClose(true); }
    else if (k === 'Tab') onClose(false);
    else if (typing) return; // в поле имени стрелки и Home/End — для текста
    else if (k === 'ArrowDown') { e.preventDefault(); focusAt(current() + 1); }
    else if (k === 'ArrowUp') { e.preventDefault(); focusAt(current() < 0 ? -1 : current() - 1); }
    else if (k === 'Home') { e.preventDefault(); focusAt(0); }
    else if (k === 'End') { e.preventDefault(); focusAt(-1); }
    else if ((k === 'ArrowLeft' || k === 'ArrowRight') && onSide) { e.preventDefault(); onSide(k === 'ArrowLeft' ? -1 : 1); }
  };

  return (
    <Popup anchor={anchor} onClose={onClose} boxRef={box} className="dropdown" role="menu" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
      {items.map((it, i) => {
        if (it.kind === 'sep') return <div key={i} className="sep" role="separator" />;
        if (it.kind === 'label') return <div key={i} className={`mlabel ${it.info ? 'info' : ''}`} role="presentation">{it.label}</div>;
        if (it.kind === 'custom') return <div key={i} className="mcustom"><PanelsBody model={model} onDone={onDone} /></div>;
        if (it.kind === 'group') {
          return (
            <button key={i} data-i={i} role="menuitem" className="mitem group" aria-expanded={it.expanded}
              onMouseEnter={(e) => e.currentTarget.focus()} onClick={it.run}>
              <span className="tick" aria-hidden="true"><Icon name={it.expanded ? 'down' : 'right'} size={12} /></span>
              <span className="mtext">{it.label}</span>
            </button>
          );
        }
        const role = it.kind === 'check' ? 'menuitemcheckbox' : it.kind === 'radio' ? 'menuitemradio' : 'menuitem';
        const disabled = it.kind !== 'radio' && !!it.disabled;
        return (
          <button key={i} data-i={i} role={role} className="mitem" disabled={disabled} aria-checked={it.kind === 'item' ? undefined : it.checked}
            onMouseEnter={(e) => { if (!disabled) e.currentTarget.focus(); }}
            onClick={() => { it.run(); if (it.kind !== 'check') onClose(false); }}>
            <span className="tick" aria-hidden="true">{it.kind === 'item' ? '' : it.checked ? (it.kind === 'radio' ? '●' : '✓') : ''}</span>
            <span className="mtext">{it.label}</span>
            {it.kind !== 'radio' && it.hint && <kbd>{it.hint}</kbd>}
          </button>
        );
      })}
    </Popup>
  );
}

type Open = 'panels' | 'settings' | 'help' | 'more';

/** Одна строка сверху: знак, рабочее пространство, меню; справа — всегда виден «Экспорт». */
export function TopBar({ model }: { model: AppModel }) {
  const os = window.innerlight.platform === 'darwin' ? 'mac' : 'win';
  const bar = useRef<HTMLElement>(null);
  const tabs = visibleWorkspaces(model.workspaces, !!model.particles);
  const tier = useTier(bar, Math.max(0, tabs.length - 2) * 90);
  const [open, setOpen] = useState<Open | null>(null);
  const [section, setSection] = useState<Menu['id'] | null>(null); // раскрытый раздел в «Ещё»
  const buttons = useRef<Partial<Record<string, HTMLButtonElement | null>>>({});

  const { host, action } = hostOf(model);
  const menus = buildMenus(host, action, os);
  const saved = model.saveState === 'saved' ? 'сохранено' : model.saveState === 'saving' ? 'сохраняю…' : 'ошибка сохранения';
  const inline = tier === 'wide';
  const order: Open[] = inline ? ['panels', 'settings', 'help'] : ['more'];
  const openRef = useRef(open);
  openRef.current = open;
  const close = useCallback((refocus: boolean) => {
    const cur = openRef.current;
    setOpen(null);
    if (cur && refocus) setTimeout(() => buttons.current[cur]?.focus(), 0);
  }, []);
  // окно стало шире/уже, а открыто меню, которого уже нет, — закрыть
  useEffect(() => { if (open && !order.includes(open)) setOpen(null); });

  const toggle = (id: Open) => setOpen((cur) => (cur === id ? null : id));
  const side = (d: -1 | 1) => setOpen((cur) => order[(order.indexOf(cur!) + d + order.length) % order.length] ?? null);
  const items = open === 'more'
    ? buildMoreMenu(menus, tier === 'tight' ? [`${model.project?.name} · ${saved}`] : [], section, (id) => setSection((cur) => (cur === id ? null : id)))
    : menus.find((m) => m.id === open)?.items;
  const anchor = open ? buttons.current[open] : null;

  const menuButton = (id: Open, text: string, haspopup: 'menu' | 'dialog' = 'menu') => (
    <button key={id} ref={(el) => { buttons.current[id] = el; }} data-menu-button className={`menubtn ${open === id ? 'open' : ''}`} aria-haspopup={haspopup} aria-expanded={open === id}
      onClick={() => { if (id === 'more') setSection(null); toggle(id); }} onMouseEnter={() => { if (open && open !== id) setOpen(id); }}>{text}</button>
  );

  return (
    <header className={`top tier-${tier}`} ref={bar}>
      <div className="brand" title="InnerLight"><Logo /><strong className="brand-name">InnerLight</strong></div>
      <div className="tabs workspace-switch" role="tablist" aria-label="Рабочее пространство">
        {tabs.map((w) => {
          const on = w.name === model.workspaces.active;
          return (
            <button key={w.name} role="tab" aria-selected={on} className={on ? 'active' : ''} onClick={() => model.setWorkspace(w.name)}
              title={w.builtin
                ? `Рабочее пространство «${w.name}» — раскладка окна. 2D или 3D остаётся свойством композиции и не меняется.`
                : `Своё пространство · раскладка как у «${w.mode === 'scene' ? 'Сцены' : 'Монтажа'}». 2D или 3D остаётся свойством композиции.`}>{w.name}</button>
          );
        })}
      </div>
      <nav className="menubar" aria-label="Меню">
        {inline ? menus.map((m) => menuButton(m.id, m.label, m.custom ? 'dialog' : 'menu')) : menuButton('more', 'Ещё')}
      </nav>
      <span className="projectinfo quiet" title={model.project?.dir}>{model.project?.name} · {saved}</span>
      <div className="grow" />
      <HeaderRanges model={model} />
      <div className="tools">
        <button className="ghost icon" aria-label="Отменить" title={`Отменить (${prettyCombo('Mod+Z', os)})`} disabled={!model.store?.canUndo} onClick={() => model.undo()}><Icon name="undo" /></button>
        <button className="ghost icon" aria-label="Повторить" title={`Повторить (${prettyCombo('Shift+Mod+Z', os)})`} disabled={!model.store?.canRedo} onClick={() => model.redo()}><Icon name="redo" /></button>
      </div>
      <button className="primary export" title={`Экспорт видео (${prettyCombo('Mod+E', os)})`} onClick={() => { model.exportOpen = true; model.changed(); }}>Экспорт</button>
      {open && anchor && (open === 'panels'
        ? (
          <Popup key="panels" anchor={anchor} onClose={close} className="dropdown panels-pop">
            <PanelsBody model={model} onDone={() => close(false)} />
          </Popup>
        )
        : items && (
          <Dropdown key={open} anchor={anchor} items={items} label={open === 'more' ? 'Ещё' : menus.find((m) => m.id === open)!.label}
            onClose={close} onSide={open === 'more' ? undefined : side} onDone={() => close(false)} model={model} />
        ))}
    </header>
  );
}
