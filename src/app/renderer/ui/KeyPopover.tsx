import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { getSpec } from '../../../core/registry.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { KeyT, ProjectDoc, ValueT } from '../../../core/schema.js';
import { pathColor } from '../fx-colors.js';
import { parseTime } from '../graph-math.js';
import { allWindows } from '../host-windows.js';
import { fromShown, shownStep, toShown, unitOf } from '../inspector-math.js';
import { editOneKey } from '../keys-edit.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { formatTime } from '../timeline-math.js';
import { useHostWindow } from './DockWindows.js';
import { Icon } from './Icons.js';
import { pathLocked } from './key-gestures.js';

/** Что правим: ключ (id) или значение параметра в плейхеде (id нет). */
export interface KeyEdit { path: string; id: string | null; anchor: { left: number; right: number; top: number; bottom: number }; /** Нуль времени в поле: начало шота в «Сцене», 0 — на монтажной шкале. */ origin: number }
const W = 220;

/** «Deep Glow · Интенсивность» — подпись параметра вместе с эффектом. */
export function paramTitle(doc: ProjectDoc, path: string): string {
  const r = paramRef(doc, path);
  if (!r?.spec) return '';
  const label = r.name === 'remap' ? 'Time Remap' : r.spec.label;
  return r.inst ? `${getSpec(r.kind, r.type)?.label ?? r.type} · ${label}` : label;
}

/** К чему привязано время ключа (TimeRef): правка сохраняет привязку. */
function bindText(doc: ProjectDoc, k: KeyT | undefined): string | null {
  const t = k?.time;
  if (!t) return null;
  if ('beat' in t) return `доля ${Math.round(t.beat * 100) / 100}`;
  if ('marker' in t) return `метка «${doc.markers.find((m) => m.id === t.marker)?.name || t.marker}»`;
  return null;
}

/** Открыть и показать редактор ключа. node вставляется в разметку владельца; само окошко живёт в body окна панели. */
export function useKeyPopover(model: AppModel): { open: (e: KeyEdit) => void; node: ReactNode } {
  const [edit, setEdit] = useState<(KeyEdit & { back: HTMLElement | null }) | null>(null);
  const win = useHostWindow();
  const doc = model.doc;
  const key = edit?.id && doc ? paramRef(doc, edit.path)?.param?.keys.find((k) => k.id === edit.id) : undefined;
  const gone = !!edit && (!doc || !paramRef(doc, edit.path)?.spec || (!!edit.id && !key));
  useEffect(() => { if (gone) setEdit(null); }, [gone]);
  const close = () => { const back = edit?.back; setEdit(null); if (back?.isConnected) back.focus({ preventScroll: true }); };
  return {
    open: (e) => {
      if (pathLocked(model, e.path)) { model.toast('Дорожка замкнута — сними замок, чтобы менять ключи', 'error'); return; }
      setEdit({ ...e, back: win.document.activeElement as HTMLElement | null });
    },
    // правка извне (undo, перетаскивание) — поля берут новые значения
    node: edit && !gone && doc ? createPortal(<KeyPopover key={`${edit.path}|${edit.id}|${JSON.stringify(key ?? null)}`} model={model} edit={edit} onClose={close} />, win.document.body) : null,
  };
}

function KeyPopover({ model, edit, onClose }: { model: AppModel; edit: KeyEdit; onClose: () => void }) {
  const doc = model.doc!, ref = paramRef(doc, edit.path)!, spec = ref.spec!;
  const win = useHostWindow();
  const k = edit.id ? ref.param?.keys.find((x) => x.id === edit.id) : undefined;
  const v0: ValueT = k ? k.v : (model.paramValue(edit.path) ?? (spec.default as ValueT));
  const color = spec.type === 'color', arr = Array.isArray(v0) ? (v0 as number[]) : [Number(v0)];
  const text0 = color ? [String(v0).toUpperCase()] : arr.map((x) => String(toShown(spec, x)));
  const t0 = k ? formatTime(resolveTime(timeContext(doc), k.time) - edit.origin) : '';
  const [vals, setVals] = useState(text0), [time, setTime] = useState(t0), [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLFormElement>(null), first = useRef<HTMLInputElement>(null);
  const title = paramTitle(doc, edit.path), bind = bindText(doc, k), unit = unitOf(spec);
  // сбоку от ключа, чтобы не закрывать его строку; тесно справа — слева; целиком в окне
  const [pos, setPos] = useState<{ left: number; top: number; side: 'l' | 'r'; ay: number } | null>(null);
  useLayoutEffect(() => {
    const h = box.current!.offsetHeight, a = edit.anchor, mid = (a.top + a.bottom) / 2;
    const side = a.right + 14 + W + 8 <= win.innerWidth ? 'r' as const : 'l' as const;
    const top = Math.max(8, Math.min(win.innerHeight - h - 8, mid - 34));
    setPos({ left: Math.max(8, side === 'r' ? a.right + 14 : a.left - 14 - W), top, side, ay: Math.max(8, Math.min(h - 8, mid - top)) });
  }, [edit, win]);
  // пока место не посчитано, окошко скрыто, а скрытое поле фокус не берёт
  const ready = !!pos;
  useLayoutEffect(() => { if (ready) { first.current?.focus({ preventScroll: true }); first.current?.select(); } }, [ready]);
  useEffect(() => {
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); onClose(); } };
    allWindows.addEventListener('mousedown', out, true); allWindows.addEventListener('keydown', esc, true);
    return () => { allWindows.removeEventListener('mousedown', out, true); allWindows.removeEventListener('keydown', esc, true); };
  });
  const apply = () => {
    let v: ValueT = v0;
    if (color) {
      const m = /^#?([0-9a-f]{6})$/i.exec(vals[0]!.trim());
      if (!m) return setError('Цвет — шесть знаков: #RRGGBB');
      if (vals[0] !== text0[0]) v = `#${m[1]!.toUpperCase()}`;
    } else {
      // поле не трогали — число остаётся точным, а не округлённым для показа
      const nums = vals.map((s, i) => (s === text0[i] ? arr[i]! : s.trim() === '' ? NaN : fromShown(spec, Number(s.replace(',', '.')))));
      if (nums.some((n) => !Number.isFinite(n))) return setError('Нужно число');
      v = Array.isArray(v0) ? nums : nums[0]!;
    }
    if (!edit.id) {
      if (JSON.stringify(v) !== JSON.stringify(v0) && !model.commitParam(edit.path, v, title)) return;
      return onClose();
    }
    let at: number | undefined;
    if (time !== t0) { const p = parseTime(time); if (p === null) return setError('Время: мм:сс.хх'); at = p + edit.origin; }
    const r = editOneKey(doc, { path: edit.path, id: edit.id }, { v, ...(at !== undefined ? { time: at } : {}) });
    if ('error' in r) return setError(r.error);
    if (r.cmds.length && !model.dispatch(r.cmds, `${title} · ключ`)) return;
    onClose();
  };
  const set = (i: number, s: string) => { setError(null); setVals(vals.map((x, j) => (j === i ? s : x))); };
  const step = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const n = Number(vals[i]!.replace(',', '.'));
    if (!Number.isFinite(n)) return;
    e.preventDefault();
    set(i, String(Math.round((n + (e.key === 'ArrowUp' ? 1 : -1) * shownStep(spec) * (e.shiftKey ? 10 : 1)) * 10000) / 10000));
  };
  const hex = /^#?[0-9a-f]{6}$/i.test(vals[0]!.trim()) ? `#${vals[0]!.trim().replace('#', '')}` : '#000000';
  return (
    <form ref={box} className={`key-pop ${pos?.side ?? 'r'}`} role="dialog" aria-label={`Правка ключа: ${title}`} data-testid="key-popover"
      style={{ width: W, left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? undefined : 'hidden', '--c': pathColor(doc, edit.path), '--ay': `${pos?.ay ?? 0}px` } as React.CSSProperties}
      onSubmit={(e) => { e.preventDefault(); apply(); }}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); apply(); } }} onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <header><b title={title}>{ref.name === 'remap' ? 'Time Remap' : spec.label}</b><span>· {edit.id ? 'ключ' : 'в плейхеде'}</span><button type="button" aria-label="Закрыть без изменений" title="Esc" onClick={onClose}><Icon name="close" size={12} /></button></header>
      {color ? <label><span>Цвет</span><i className="kp-in"><input type="color" aria-label="Выбрать цвет" value={hex} onChange={(e) => set(0, e.target.value.toUpperCase())} /><input ref={first} className="mono" aria-label="Цвет HEX" value={vals[0]} onChange={(e) => set(0, e.target.value)} /></i></label>
        : arr.map((_, i) => <label key={i}><span>{arr.length > 1 ? 'XYZW'[i] : 'Значение'}</span><i className="kp-in"><input ref={i ? undefined : first} className="mono" inputMode="decimal" aria-label={arr.length > 1 ? `Значение ${'XYZW'[i]}` : 'Новое значение'} value={vals[i]} onChange={(e) => set(i, e.target.value)} onKeyDown={(e) => step(e, i)} />{unit && <em>{unit}</em>}</i></label>)}
      {edit.id && <label title={bind ? 'Привязка сохранится: изменится сдвиг, а не вид времени' : undefined}><span>Время</span><i className="kp-in"><input className="mono" aria-label="Новое время" value={time} onChange={(e) => { setError(null); setTime(e.target.value); }} /></i></label>}
      {(bind || (edit.id && edit.origin > 0)) && <p className="kp-note">{[edit.id && edit.origin > 0 && 'Время — от начала шота', bind && `Привязан: ${bind}`].filter(Boolean).join(' · ')}</p>}
      {error && <p className="kp-error" role="alert">{error}</p>}
      <footer><span>Esc — отмена</span><button type="submit" className="primary">Применить ↵</button></footer>
    </form>
  );
}
