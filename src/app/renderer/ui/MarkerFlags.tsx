import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { resolveTime, timeContext } from '../../../core/time.js';
import { allWindows } from '../host-windows.js';
import { useHostWindow } from './DockWindows.js';
import type { AppModel } from '../model.js';
import { formatTime, retime } from '../timeline-math.js';
import { parseTime } from '../graph-math.js';
import { isAutoMarker, markersByTime, markersInRange } from '../marker-ops.js';
import { Icon } from './Icons.js';

interface Edit { id: string; anchor: { left: number; right: number; top: number; bottom: number } }
const W = 220;

/**
 * Флажки меток на линейке (общие для «Монтажа» и «Сцены»): клик, Ctrl/Cmd, Shift-диапазон, перетаскивание со снапом,
 * двойной клик — имя и точное время. x — место на линейке, timeFrom — нуль поля времени (начало шота или 0).
 */
export function MarkerFlags({ model, x, top, mini = false, timeFrom = 0, range }: { model: AppModel; x: (t: number) => number; top: number; mini?: boolean; timeFrom?: number; range?: [number, number] }) {
  const doc = model.doc!;
  const [drag, setDrag] = useState<{ id: string; t: number } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const win = useHostWindow();
  const list = markersByTime(doc);
  const down = (e: React.MouseEvent, id: string, t: number) => {
    e.stopPropagation(); e.preventDefault();
    const ref = { kind: 'marker' as const, id };
    if (e.button !== 0) { if (!model.isSelected(ref)) model.select(ref); return; }
    model.pick(ref, model.pickMode(e), list.map((v) => ({ kind: 'marker' as const, id: v.marker.id })));
    // Delete после выбора метки удаляет метки, а не выделенные раньше ключи
    if (model.selectedKeys.length) { model.selectedKeys = []; model.changed(); }
    const m = list.find((v) => v.marker.id === id)!.marker, x0 = e.clientX;
    let cur = t, moved = false;
    const move = (ev: MouseEvent) => {
      // дрожание руки при клике метку не двигает
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      cur = Math.max(0, model.snapAt(t + (ev.clientX - x0) / model.zoom, { free: ev.shiftKey, division: 2, exclude: { markers: new Set([id]) } }));
      setDrag({ id, t: cur });
    };
    const up = () => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up);
      setDrag(null); model.endSnap();
      if (moved && Math.abs(cur - t) > 1e-6) model.dispatch([{ type: 'set_marker', marker: id, time: retime(model.doc!, m.time, cur) as never }], 'сдвиг метки');
    };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
  };
  return <>
    {list.map(({ marker: m, t }) => {
      if (range && (t < range[0] - 1e-6 || t > range[1] + 1e-6)) return null;
      const auto = isAutoMarker(m), sel = model.isSelected({ kind: 'marker', id: m.id });
      return <div key={m.id} className={`marker ${auto ? 'auto' : 'manual'} ${mini ? 'mini' : ''} ${sel ? 'sel' : ''}`} data-marker={m.id} data-selected={sel || undefined}
        title={`${auto ? 'Авто-метка' : 'Ручная метка'} «${m.name}» · ${formatTime(t - timeFrom)} · двойной клик — имя и время; тяни — сдвинуть (привязанное поедет вместе)`}
        style={{ left: x(drag?.id === m.id ? drag.t : t), top, borderColor: m.color, '--mk': m.color } as React.CSSProperties}
        onContextMenu={(e) => model.openMenu(e, 'marker', { kind: 'marker', id: m.id })}
        onMouseDown={(e) => down(e, m.id, t)}
        onDoubleClick={(e) => { e.stopPropagation(); setEdit({ id: m.id, anchor: e.currentTarget.getBoundingClientRect() }); }}>{mini ? '' : m.name || '•'}</div>;
    })}
    {edit && doc.markers.some((m) => m.id === edit.id) && createPortal(<MarkerPopover key={`${edit.id}|${JSON.stringify(doc.markers.find((m) => m.id === edit.id))}`} model={model} edit={edit} timeFrom={timeFrom} onClose={() => setEdit(null)} />, win.document.body)}
  </>;
}

/** Имя и точное время метки. Enter — одна запись Undo, Esc или щелчок мимо — без изменений. */
function MarkerPopover({ model, edit, timeFrom, onClose }: { model: AppModel; edit: Edit; timeFrom: number; onClose: () => void }) {
  const doc = model.doc!, m = doc.markers.find((v) => v.id === edit.id)!, win = useHostWindow();
  const t = resolveTime(timeContext(doc), m.time), t0 = formatTime(t - timeFrom);
  const [name, setName] = useState(m.name), [time, setTime] = useState(t0), [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLFormElement>(null), first = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const h = box.current!.offsetHeight, a = edit.anchor;
    setPos({ left: Math.max(8, Math.min(win.innerWidth - W - 8, a.left - 8)), top: a.top - h - 8 >= 8 ? a.top - h - 8 : a.bottom + 8 });
  }, [edit, win]);
  const ready = !!pos;
  useLayoutEffect(() => { if (ready) { first.current?.focus({ preventScroll: true }); first.current?.select(); } }, [ready]);
  useEffect(() => {
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); onClose(); } };
    allWindows.addEventListener('mousedown', out, true); allWindows.addEventListener('keydown', esc, true);
    return () => { allWindows.removeEventListener('mousedown', out, true); allWindows.removeEventListener('keydown', esc, true); };
  });
  const apply = () => {
    const cmd: Record<string, unknown> = { type: 'set_marker', marker: m.id };
    if (name !== m.name) cmd.name = name.slice(0, 100);
    if (time !== t0) {
      const p = parseTime(time);
      if (p === null) return setError('Время: мм:сс.хх');
      cmd.time = retime(doc, m.time, Math.max(0, p + timeFrom));
    }
    if (Object.keys(cmd).length > 2 && !model.dispatch([cmd], 'метка')) return;
    onClose();
  };
  return (
    <form ref={box} className="key-pop marker-pop" role="dialog" aria-label={`Правка метки: ${m.name || m.id}`} style={{ width: W, left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? undefined : 'hidden', '--c': m.color } as React.CSSProperties}
      onSubmit={(e) => { e.preventDefault(); apply(); }}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); apply(); } }} onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <header><b>{isAutoMarker(m) ? 'Авто-метка' : 'Метка'}</b><span /><button type="button" aria-label="Закрыть без изменений" title="Esc" onClick={onClose}><Icon name="close" size={12} /></button></header>
      <label><span>Имя</span><i className="kp-in"><input ref={first} aria-label="Имя метки" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></i></label>
      <label><span>Время</span><i className="kp-in"><input className="mono" aria-label="Точное время метки" value={time} onChange={(e) => { setError(null); setTime(e.target.value); }} /></i></label>
      {(timeFrom > 0 || !('s' in m.time)) && <p className="kp-note">{[timeFrom > 0 && 'Время — от начала шота', 'beat' in m.time && 'Привязана к доле'].filter(Boolean).join(' · ')}</p>}
      {error && <p className="kp-error" role="alert">{error}</p>}
      <footer><span>Esc — отмена</span><button type="submit" className="primary">Применить ↵</button></footer>
    </form>
  );
}

/**
 * Выбор меток диапазоном: Shift+протащить по линейке — метки внутри, Ctrl/Cmd — добавить к уже выбранным.
 * На линейке ключей нет, поэтому с рамкой ключей это не пересекается. Щелчок без движения — обычный щелчок (click).
 */
export function useMarkerRange(model: AppModel) {
  const [band, setBand] = useState<[number, number] | null>(null);
  const start = (e: React.MouseEvent, timeAt: (clientX: number) => number, click: () => void): boolean => {
    if (e.button !== 0 || !(e.shiftKey || e.metaKey || e.ctrlKey)) return false;
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, a = timeAt(x0), add = e.metaKey || e.ctrlKey;
    let b = a, moved = false;
    const move = (ev: MouseEvent) => { if (!moved && Math.abs(ev.clientX - x0) < 3) return; moved = true; b = timeAt(ev.clientX); setBand([a, b]); };
    const up = () => {
      allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up); setBand(null);
      if (moved) model.selectMarkers(markersInRange(model.doc!, a, b), add); else click();
    };
    allWindows.addEventListener('mousemove', move);
    allWindows.addEventListener('mouseup', up);
    return true;
  };
  return { band, start };
}

export function MarkerBand({ band, x }: { band: [number, number] | null; x: (t: number) => number }) {
  if (!band) return null;
  const a = x(Math.min(...band)), b = x(Math.max(...band));
  return <div className="marker-band" aria-label="Диапазон выбора меток" style={{ left: a, width: Math.max(1, b - a) }} />;
}
