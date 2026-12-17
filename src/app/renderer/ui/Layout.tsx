import type { AppModel } from '../model.js';

/** Раскладка окна — не документ: хранится в настройках окна, у каждого своя. */
export interface LayoutState {
  left: number; right: number; timeline: number;
  leftOpen: boolean; rightOpen: boolean; timelineOpen: boolean;
  /** Таймлайн во всю ширину (как в монтажке) или только под превью (панели на всю высоту). */
  timelineFull: boolean;
}
export const DEFAULT_LAYOUT: LayoutState = { left: 250, right: 368, timeline: 300, leftOpen: true, rightOpen: true, timelineOpen: true, timelineFull: true };
export const LIMITS = { left: [170, 560], right: [240, 640], timeline: [140, 900] } as const;
/** Высота свёрнутого таймлайна — только панель инструментов. */
export const TIMELINE_COLLAPSED = 42;

export const clampLayout = (k: keyof typeof LIMITS, v: number) => Math.round(Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], v)));

/** Переменные CSS сетки рабочей области. */
export function layoutVars(l: LayoutState): Record<string, string> {
  return {
    '--left': l.leftOpen ? `${l.left}px` : '0px',
    '--right': l.rightOpen ? `${l.right}px` : '0px',
    '--tl-h': l.timelineOpen ? `${l.timeline}px` : `${TIMELINE_COLLAPSED}px`,
  };
}

type Edge = 'left' | 'right' | 'timeline';

/**
 * Разделитель между панелями: тянуть — размер (сразу, без перерисовки React), двойной клик — свернуть/развернуть.
 * Размер запоминается, когда отпускаешь мышь.
 */
export function Splitter({ model, edge }: { model: AppModel; edge: Edge }) {
  const l = model.layout;
  const open = edge === 'left' ? l.leftOpen : edge === 'right' ? l.rightOpen : l.timelineOpen;
  const openKey = `${edge}Open` as const;
  const label = edge === 'left' ? 'левой панели' : edge === 'right' ? 'правой панели' : 'таймлайна';
  const onDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const ws = (e.currentTarget as HTMLElement).closest('.workspace') as HTMLElement;
    const start = l[edge], x0 = e.clientX, y0 = e.clientY;
    let cur = start;
    // свёрнутую панель тянем из нуля
    const base = open ? start : edge === 'timeline' ? TIMELINE_COLLAPSED : 0;
    const varName = edge === 'timeline' ? '--tl-h' : `--${edge}`;
    document.body.classList.add(edge === 'timeline' ? 'resizing-y' : 'resizing-x');
    const move = (ev: MouseEvent) => {
      const d = edge === 'left' ? ev.clientX - x0 : edge === 'right' ? x0 - ev.clientX : y0 - ev.clientY;
      cur = clampLayout(edge, base + d);
      ws.style.setProperty(varName, `${cur}px`);
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing-x', 'resizing-y');
      if (cur !== start || !open) model.setLayout({ [edge]: cur, [openKey]: true });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return (
    <div className={`splitter ${edge}`} role="separator" aria-orientation={edge === 'timeline' ? 'horizontal' : 'vertical'} aria-label={`Граница ${label}`}
      title={`Тяни — размер ${label}; двойной клик — ${open ? 'свернуть' : 'развернуть'}`}
      onMouseDown={onDown} onDoubleClick={() => model.setLayout({ [openKey]: !open })} />
  );
}

/** Кнопки панелей в шапке: показать/скрыть, таймлайн во всю ширину, сброс. */
export function LayoutButtons({ model }: { model: AppModel }) {
  const l = model.layout;
  return (
    <span className="layout-buttons" role="group" aria-label="Раскладка">
      <button className={`ghost ${l.leftOpen ? 'on' : ''}`} aria-pressed={l.leftOpen} aria-label="Левая панель" title="Левая панель" onClick={() => model.setLayout({ leftOpen: !l.leftOpen })}>▐◧</button>
      <button className={`ghost ${l.timelineOpen ? 'on' : ''}`} aria-pressed={l.timelineOpen} aria-label="Таймлайн" title="Таймлайн развернуть/свернуть" onClick={() => model.setLayout({ timelineOpen: !l.timelineOpen })}>⬓</button>
      <button className={`ghost ${l.rightOpen ? 'on' : ''}`} aria-pressed={l.rightOpen} aria-label="Правая панель" title="Правая панель" onClick={() => model.setLayout({ rightOpen: !l.rightOpen })}>◨▌</button>
    </span>
  );
}
