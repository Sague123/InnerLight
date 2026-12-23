/**
 * Жесты с ключами: выделить, тянуть группу, растянуть (Alt), рамка, новый ключ двойным щелчком.
 * Один код для строк «Монтажа», строк «Сцены» и графика: привязки, TimeRef, предпросмотр и «один жест — одна запись истории» общие.
 */
import { useSyncExternalStore } from 'react';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { KeyT } from '../../../core/schema.js';
import { allWindows } from '../host-windows.js';
import { addKeyCommand, findKeys, keySpan, moveKeysCommands, scaleAround, shiftBy, type KeyRef } from '../keys-edit.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';

export type Cmd = Record<string, unknown>;
export const kid = (path: string, id: string) => `${path}|${id}`;
export const EASE_LABEL: Record<KeyT['ease'], string> = { bezier: 'По ручкам', linear: 'Линейно', ease: 'Плавно', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом', hold: 'Ступенька' };
export interface Box { x0: number; y0: number; x1: number; y1: number }

/** Правка, которую сейчас тянут мышью (в любом из таймлайнов или на графике). */
export const useKeyPending = (model: AppModel) => useSyncExternalStore(model.onKeyPending, () => model.keyPending);

/** Дорожка клипа замкнута: ключи видно и можно выделить, но не двигать. */
export const pathLocked = (model: AppModel, path: string) => {
  const id = /^shots\/([^/]+)/.exec(path)?.[1], track = id && model.doc?.shots.find((s) => s.id === id)?.track;
  return !!track && !!model.doc!.videoTracks.find((t) => t.id === track)?.locked;
};
const shotOf = (model: AppModel, path: string) => paramRef(model.doc!, path)?.shot.id ?? null;
/** Куда прилипнет время ключа: метки, края, другие ключи шота, плейхед, отрезок — иначе шестнадцатые доли. */
export const snapKey = (model: AppModel, path: string | null, t: number, free: boolean, o: { offsets?: number[]; exclude?: { keys: ReadonlySet<string> } } = {}) =>
  model.snapAt(t, { free, division: 4, keys: path ? shotOf(model, path) : null, ...o });

export function setKeys(model: AppModel, refs: KeyRef[]) { model.selectedKeys = refs; model.changed(); }

/** Общий жест: пока тянут — предпросмотр (строки, кривая, вьюпорт), отпустили — одна запись истории. */
export function keyGesture(model: AppModel, onMove: (ev: MouseEvent) => Cmd[] | null, label: string, hooks: { start?: () => void; end?: () => void } = {}) {
  let last: Cmd[] | null = null;
  hooks.start?.();
  const move = (ev: MouseEvent) => { last = onMove(ev); model.setKeyPending(last); if (last?.length) model.previewCommands(last); else model.endPreview(); };
  const up = () => {
    allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up);
    model.endSnap();
    model.setKeyPending(null);
    hooks.end?.();
    if (last?.length) { model.dragDoc = null; model.dispatch(last, label); } else model.endPreview();
  };
  allWindows.addEventListener('mousemove', move);
  allWindows.addEventListener('mouseup', up);
}

/**
 * Ключ под мышью: выделить (Shift или Ctrl/Cmd — добавить/убрать), потом тянуть всю группу по времени.
 * Alt за крайний ключ группы — растянуть или сжать её от другого края. dv — сдвиг значения (график).
 * clamp — не выпускать ключи за края их клипов («Монтаж»: там край клипа виден, и ключ за ним пропал бы).
 */
export function startKeyDrag(model: AppModel, e: React.MouseEvent, path: string, k: KeyT, o: { clamp?: boolean; dv?: (ev: MouseEvent) => { path: string; ci: number; dv: number }; start?: () => void; end?: () => void } = {}) {
  e.stopPropagation();
  if (e.button !== 0) return;
  e.preventDefault();
  const doc = model.doc!, tc = timeContext(doc), me = { path, id: k.id };
  const same = (r: KeyRef) => r.path === path && r.id === k.id;
  let refs = model.selectedKeys;
  const on = refs.some(same);
  if (e.shiftKey || e.metaKey || e.ctrlKey) {
    refs = on ? refs.filter((r) => !same(r)) : [...refs, me];
    setKeys(model, refs);
    if (on) return;
  } else { refs = on ? [...refs.filter((r) => !same(r)), me] : [me]; setKeys(model, refs); }
  if (pathLocked(model, path)) return;
  const t0 = resolveTime(tc, k.time), x0 = e.clientX, y0 = e.clientY;
  const found = findKeys(doc, refs), times = found.map((f) => f.t);
  const lo = Math.min(...times), hi = Math.max(...times);
  const scale = e.altKey && refs.length > 1 && hi - lo > 1e-6 && (Math.abs(t0 - lo) < 1e-6 || Math.abs(t0 - hi) < 1e-6);
  const pivot = Math.abs(t0 - lo) < 1e-6 ? hi : lo;
  // насколько группу можно сдвинуть, чтобы ни один ключ не ушёл за край своего клипа
  let min = -Infinity, max = Infinity;
  if (o.clamp) for (const f of found) { const s = keySpan(doc, f.path); if (s) { min = Math.max(min, Math.min(0, s[0] - f.t)); max = Math.min(max, Math.max(0, s[1] - f.t)); } }
  const exclude = { keys: new Set(refs.map((r) => `${r.path}#${r.id}`)) }, offsets = times.map((t) => t - t0);
  let moved = false;
  keyGesture(model, (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 2 && Math.abs(ev.clientY - y0) < 2) return null;
    moved = true;
    // тянем группу: к цели может прилипнуть любой её ключ, сами тянутые ключи целями не считаются
    const nt = snapKey(model, path, t0 + (ev.clientX - x0) / model.zoom, ev.shiftKey, { offsets, exclude });
    const map = scale ? scaleAround(pivot, Math.max(0.001, (Math.max(t0 + min, Math.min(t0 + max, nt)) - pivot) / (t0 - pivot))) : shiftBy(Math.max(min, Math.min(max, nt - t0)));
    return moveKeysCommands(doc, refs, map, o.dv?.(ev));
  }, scale ? 'растянуть ключи' : refs.length > 1 ? 'сдвиг ключей' : 'ключ', { ...(o.start ? { start: o.start } : {}), ...(o.end ? { end: o.end } : {}) });
}

/** Рамка по пустому месту: выделить ключи внутри (Shift — добавить). Щелчок без рамки — снять выделение. */
export function startKeyBox(model: AppModel, e: React.MouseEvent, at: (ev: { clientX: number; clientY: number }) => { px: number; py: number }, setBox: (b: Box | null) => void, inside: (r: Box) => KeyRef[]) {
  if (e.button !== 0) return;
  e.stopPropagation();
  const p0 = at(e), add = e.shiftKey || e.metaKey || e.ctrlKey;
  let b: Box = { x0: p0.px, y0: p0.py, x1: p0.px, y1: p0.py };
  const move = (ev: MouseEvent) => { const p = at(ev); b = { ...b, x1: p.px, y1: p.py }; setBox(b); };
  const up = () => {
    allWindows.removeEventListener('mousemove', move); allWindows.removeEventListener('mouseup', up);
    setBox(null);
    const r = { x0: Math.min(b.x0, b.x1), x1: Math.max(b.x0, b.x1), y0: Math.min(b.y0, b.y1), y1: Math.max(b.y0, b.y1) };
    if (r.x1 - r.x0 < 3 && r.y1 - r.y0 < 3) { if (!add && model.selectedKeys.length) setKeys(model, []); return; }
    const cur = add ? model.selectedKeys : [];
    setKeys(model, [...cur, ...inside(r).filter((x) => !cur.some((c) => c.path === x.path && c.id === x.id))]);
  };
  allWindows.addEventListener('mousemove', move);
  allWindows.addEventListener('mouseup', up);
}

/** Новый ключ на параметре в момент t (значение — то, что там сейчас) и сразу выделить его. */
export function addKeyAt(model: AppModel, path: string, t: number) {
  const doc = model.doc!;
  if (pathLocked(model, path)) { model.toast('Дорожка замкнута — сними замок, чтобы менять ключи', 'error'); return; }
  const cmd = addKeyCommand(doc, path, t);
  if (!cmd) return;
  const before = new Set(paramRef(doc, path)?.param?.keys.map((k) => k.id) ?? []);
  if (!model.dispatch([cmd], 'ключ')) return;
  const added = paramRef(model.doc!, path)?.param?.keys.find((k) => !before.has(k.id));
  if (added) setKeys(model, [{ path, id: added.id }]);
}
