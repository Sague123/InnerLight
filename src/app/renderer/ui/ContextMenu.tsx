import { useEffect, useRef } from 'react';
import { keyLabel, menuEntries, type MenuTarget } from '../actions.js';
import type { AppModel } from '../model.js';
import { allWindows, winOf } from '../host-windows.js';

/** Контекстное меню: пункты места собираются из действий (те же, что в палитре и на клавишах). */
export function ContextMenu({ model, x, y, target }: { model: AppModel; x: number; y: number; target: MenuTarget }) {
  const ref = useRef<HTMLDivElement>(null);
  const items = menuEntries(model, target);
  const mac = window.innerlight.platform === 'darwin';
  // не выпускать меню за край окна
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect(), w = winOf(el);
    el.style.left = `${Math.max(4, Math.min(x, w.innerWidth - r.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(y, w.innerHeight - r.height - 4))}px`;
    el.querySelector<HTMLElement>('[role=menuitem]')?.focus();
  }, [x, y, items.length]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = ref.current;
      if (!el) return;
      const btns = [...el.querySelectorAll<HTMLElement>('[role=menuitem]')];
      const i = btns.indexOf(el.ownerDocument.activeElement as HTMLElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); model.closeMenu(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); btns[(i + 1) % btns.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); btns[(i - 1 + btns.length) % btns.length]?.focus(); }
    };
    allWindows.addEventListener('keydown', onKey, true);
    return () => allWindows.removeEventListener('keydown', onKey, true);
  }, [model]);
  if (!items.length) return null;
  return (
    <div className="ctx-backdrop" onMouseDown={() => model.closeMenu()} onContextMenu={(e) => { e.preventDefault(); if (e.timeStamp - model.menuStamp > 300) model.closeMenu(); }}>
      <div className="ctx-menu" role="menu" aria-label="Контекстное меню" data-target={target} ref={ref} style={{ left: x, top: y }} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
        {items.map((it, i) => it === '-'
          ? <div key={`s${i}`} className="ctx-sep" role="separator" />
          : (
            <button key={it.id} role="menuitem" data-action={it.id} onClick={() => { model.closeMenu(); it.run(model); }}>
              <span className="ctx-label">{it.label}</span>
              {it.keys[0] && <span className="ctx-key">{keyLabel(it.keys[0], mac)}</span>}
            </button>
          ))}
      </div>
    </div>
  );
}
