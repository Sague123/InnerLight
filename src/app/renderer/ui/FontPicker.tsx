import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fontAsset, fontList, fontName, fontUses } from '../../../core/text/fonts.js';
import type { SystemFamily } from '../../../node/fonts.js';
import type { AppModel } from '../model.js';
import { textFonts, type FontState } from '../render/text-fonts.js';
import { importFonts, removeFont, replaceFont, useSystemFont } from '../text-actions.js';
import { allWindows, winOf } from '../host-windows.js';
import { useHostDocument } from './DockWindows.js';
import { Icon } from './Icons.js';
import { tileMatches } from './Library.js';

const SAMPLE = 'Аа Жж 123';
export const FONT_STATE: Record<Exclude<FontState, 'ok'>, string> = {
  loading: 'читается…', missing: 'файл шрифта не найден — показан запасной', broken: 'файл шрифта не читается — показан запасной',
  changed: 'на этом компьютере другая версия шрифта — вид может отличаться',
};

/** Список шрифтов для замены: всё, что можно показать, кроме самого шрифта. */
export function FontSelect({ model, except, label, value, onPick }: { model: AppModel; except: string; label: string; value: string; onPick: (id: string) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onPick(e.target.value)}>
      {fontList(model.doc!).filter((f) => f.id !== except).map((f) => <option key={f.id} value={f.id}>{f.family}{f.source === 'local' ? ' (этот компьютер)' : ''}</option>)}
    </select>
  );
}

/** Шрифт слоя: кнопка с образцом; панель — встроенные, шрифты проекта, установленные в системе, импорт, замена и удаление. */
export function FontPick({ model, value, label, onPick }: { model: AppModel; value: string; label: string; onPick: (id: string) => void }) {
  const doc = model.doc!, hostDoc = useHostDocument(), asset = fontAsset(doc, value), state = textFonts.state(doc, value);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<React.CSSProperties>({});
  const box = useRef<HTMLDivElement>(null), pop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !pop.current?.contains(t)) setOpen(false); };
    allWindows.addEventListener('mousedown', out);
    return () => allWindows.removeEventListener('mousedown', out);
  }, [open]);
  const toggle = (e: React.MouseEvent) => {
    const el = e.currentTarget as HTMLElement, r = el.getBoundingClientRect(), { innerWidth, innerHeight } = winOf(el);
    const left = Math.max(8, Math.min(r.right - 340, innerWidth - 348)), below = innerHeight - r.bottom - 12, above = r.top - 12;
    setPos(below > 420 || below >= above ? { left, top: r.bottom + 4, maxHeight: Math.max(200, below) } : { left, bottom: innerHeight - r.top + 4, maxHeight: Math.max(200, above) });
    setOpen(!open);
  };
  return (
    <div className="font-pick" ref={box}>
      <button className="font-now" aria-label={label} aria-haspopup="dialog" aria-expanded={open} title="Выбрать шрифт" onClick={toggle}>
        <span style={{ fontFamily: `${textFonts.cssFamily(doc, value, hostDoc)}, Inter, sans-serif` }}>{fontName(doc, value)}</span><Icon name="down" size={12} />
      </button>
      {state !== 'ok' && state !== 'loading' && <div className="small warn" role="status" aria-label="Состояние шрифта">⚠ {FONT_STATE[state]}</div>}
      {asset?.source === 'local' && <div className="quiet small" role="note" aria-label="Шрифт только здесь">⚠ Только на этом компьютере: {asset.note}. Вместе с проектом не переедет.</div>}
      {open && createPortal(
        <div className="picker-pop font-pop" role="dialog" aria-label="Шрифты" style={pos} ref={pop} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setOpen(false); }}>
          <FontPanel model={model} value={value} hostDoc={hostDoc} onPick={(id) => { setOpen(false); if (id !== value) onPick(id); }} />
        </div>, hostDoc.body)}
    </div>
  );
}

function FontPanel({ model, value, hostDoc, onPick }: { model: AppModel; value: string; hostDoc: Document; onPick: (id: string) => void }) {
  const doc = model.doc!;
  const [q, setQ] = useState('');
  const [system, setSystem] = useState<SystemFamily[] | null>(null);
  const [busy, setBusy] = useState(false);
  /** Открытая замена: какой шрифт меняем и убираем ли его потом. */
  const [swap, setSwap] = useState<{ id: string; remove: boolean; to: string } | null>(null);
  const loadSystem = (refresh = false) => { setSystem(null); void window.innerlight.systemFonts(refresh).then(setSystem, (e) => { setSystem([]); model.toast(`Шрифты системы не прочитались: ${(e as Error).message}`, 'error'); }); };
  useEffect(() => loadSystem(), []);
  const take = async (fn: () => Promise<string | null>) => { setBusy(true); try { const id = await fn(); if (id) onPick(id); } finally { setBusy(false); } };
  const hit = (name: string) => !q || tileMatches({ name, mark: '' }, q);
  const list = fontList(doc), own = list.filter((f) => f.source !== 'bundled'), sys = (system ?? []).filter((f) => hit(f.family));
  const row = (f: (typeof list)[number]) => {
    const state = textFonts.state(doc, f.id), uses = new Set(fontUses(doc, f.id).map((u) => `${u.owner}/${u.layer}`)).size;
    return (
      <div key={f.id} className={`font-row ${f.id === value ? 'hi' : ''}`} data-font={f.id}>
        <button className="font-main" aria-label={`Шрифт ${f.family}`} aria-pressed={f.id === value} onClick={() => onPick(f.id)}>
          <span className="font-name">{f.family}{f.source === 'local' ? <span className="quiet small"> · только здесь</span> : null}</span>
          <span className="font-sample" style={{ fontFamily: `${textFonts.cssFamily(doc, f.id, hostDoc)}, Inter, sans-serif` }}>{SAMPLE}</span>
          {state !== 'ok' && <span className="small warn">{FONT_STATE[state]}</span>}
        </button>
        {uses > 0 && <button className="ghost small" aria-label={`Заменить везде: ${f.family}`} title={`Заменить во всех текстах (${uses})`} onClick={() => setSwap({ id: f.id, remove: false, to: list.find((x) => x.id !== f.id)!.id })}><Icon name="link" size={13} /> {uses}</button>}
        {f.source !== 'bundled' && <button className="ghost small" aria-label={`Убрать из проекта: ${f.family}`} title={uses ? 'Используется: сначала выбери замену' : 'Убрать из проекта'}
          onClick={() => (uses ? setSwap({ id: f.id, remove: true, to: list.find((x) => x.id !== f.id)!.id }) : removeFont(model, f.id))}><Icon name="delete" size={13} /></button>}
      </div>
    );
  };
  if (swap) return (
    <div className="font-swap">
      <strong>{swap.remove ? `«${fontName(doc, swap.id)}» используется` : `Заменить «${fontName(doc, swap.id)}» во всех текстах`}</strong>
      <p className="small quiet">Текстов с этим шрифтом: {new Set(fontUses(doc, swap.id).map((u) => `${u.owner}/${u.layer}`)).size}. {swap.remove ? 'Выбери, чем его заменить, — потом он уйдёт из проекта.' : ''} Отменяется одним Ctrl/Cmd+Z.</p>
      <FontSelect model={model} except={swap.id} label="Заменить на" value={swap.to} onPick={(to) => setSwap({ ...swap, to })} />
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
        <button className="ghost" onClick={() => setSwap(null)}>Назад</button>
        <button className="primary" onClick={() => { if (swap.remove ? removeFont(model, swap.id, swap.to) : replaceFont(model, swap.id, swap.to)) setSwap(null); }}>{swap.remove ? 'Заменить и убрать' : 'Заменить везде'}</button>
      </div>
    </div>
  );
  return (
    <>
      <input type="search" autoFocus aria-label="Шрифты: поиск" placeholder="Поиск шрифта…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="picker-list" aria-busy={busy}>
        <div className="label">Встроенные</div>
        {list.filter((f) => f.source === 'bundled' && hit(f.family)).map(row)}
        {own.length > 0 && <div className="label">В проекте</div>}
        {own.filter((f) => hit(f.family)).map(row)}
        <div className="label row" style={{ justifyContent: 'space-between' }}>Установленные на этом компьютере<button className="ghost small" aria-label="Обновить список" title="Перечитать установленные шрифты" onClick={() => loadSystem(true)}><Icon name="rotate" size={12} /></button></div>
        {!system && <p className="quiet small" style={{ padding: '0 8px' }}>Читаю список…</p>}
        {system && !sys.length && <p className="quiet small" style={{ padding: '0 8px' }}>{q ? 'Ничего не нашлось' : 'Подходящих шрифтов не найдено'}</p>}
        {sys.slice(0, 200).map((f) => (
          <div key={f.family} className="font-row" data-system={f.family}>
            <button className="font-main" disabled={busy} aria-label={`Установленный шрифт ${f.family}`} title={f.copyable ? 'Копируется в папку проекта' : f.note} onClick={() => void take(() => useSystemFont(model, f.family))}>
              <span className="font-name">{f.family}{f.cyrillic ? '' : <span className="quiet small"> · без кириллицы</span>}</span>
              <span className="font-sample" style={{ fontFamily: `"${f.family.replace(/["\\]/g, '')}", Inter, sans-serif` }}>{SAMPLE}</span>
              {!f.copyable && <span className="small warn">копировать нельзя — только на этом компьютере</span>}
            </button>
          </div>
        ))}
        {sys.length > 200 && <p className="quiet small" style={{ padding: '0 8px' }}>Показаны первые 200 — уточни поиск.</p>}
      </div>
      <div className="picker-foot"><button className="ghost" disabled={busy} onClick={() => void take(() => importFonts(model))}><Icon name="upload" size={13} /> Импорт файла TTF, OTF…</button></div>
    </>
  );
}
