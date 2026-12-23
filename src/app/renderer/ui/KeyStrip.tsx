import { Icon } from './Icons.js';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHostDocument } from './DockWindows.js';
import type { KeyT } from '../../../core/schema.js';
import { handleModeCommands, comps, easeCommands, editKeyCommands, type FoundKey, type KeyRef } from '../keys-edit.js';
import { KEY_TYPES, parseTime } from '../graph-math.js';
import { paramRef } from '../params.js';
import { formatTime } from '../timeline-math.js';
import type { AppModel } from '../model.js';
import { allWindows, winOf } from '../host-windows.js';

const EASE_LABEL: Record<KeyT['ease'], string> = { bezier: 'Безье', linear: 'Линейный', ease: 'Плавный', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом', hold: 'Ступенька' };
/** Остальные пресеты изгиба — в том же меню, ниже основных четырёх. */
const MORE: KeyT['ease'][] = ['ease-in', 'ease-out', 'anticipate', 'overshoot'];
const AXES = ['X', 'Y', 'Z', 'W'];

/**
 * Компактная строка над графиком: тип ключа, время, значение, режим ручек. Есть только когда что-то выделено.
 * Тип — кнопка с маленьким меню рядом; клик мимо меню закрывает его и не трогает выделение.
 */
export function KeyStrip({ model, found, refs, origin = 0, originHint, compact = false, stacked = false }: {
  model: AppModel; found: FoundKey[]; refs: KeyRef[];
  /** Нуль времени в строке: в «Сцене» — начало шота (время локальное), в «Монтаже» — начало монтажной шкалы. */
  origin?: number; originHint?: string;
  /** Тесная панель («Монтаж»): без «К ключу» и «Удалить», короче подписи. */
  compact?: boolean;
  /** Столбиком с подписями — слева от графика внутри таймлайна. */
  stacked?: boolean;
}) {
  const hostDoc = useHostDocument(); // панель может быть в окне на другом мониторе — всплывающее там же
  const doc = model.doc!;
  const primary = found.at(-1)!;
  const [open, setOpen] = useState(false);
  const [ci, setCi] = useState(0);
  const [draft, setDraft] = useState<{ field: 'time' | 'value'; text: string } | null>(null);
  const btn = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  /** Меню рядом с кнопкой, но вне прокручиваемой панели: position: fixed по месту кнопки. */
  const [at, setAt] = useState<React.CSSProperties | null>(null);
  const toggle = () => {
    if (!open && btn.current) {
      // место снизу меньше меню (панель таймлайна у нижнего края окна) — открыть вверх
      const { innerHeight } = winOf(btn.current); // окно, где кнопка (может быть окном панели)
      const r = btn.current.getBoundingClientRect(), below = innerHeight - r.bottom - 12, above = r.top - 12, up = below < 250 && above > below;
      setAt(up ? { left: r.left, bottom: innerHeight - r.top + 4, maxHeight: Math.min(280, above) } : { left: r.left, top: r.bottom + 4, maxHeight: Math.min(280, below) });
    }
    setOpen(!open);
  };

  // меню: клик мимо и Escape закрывают только его — до остального интерфейса (в том числе снятия выделения) событие не доходит
  useEffect(() => {
    if (!open) return;
    const swallowClick = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (menu.current?.contains(t) || btn.current?.contains(t)) return;
      e.stopPropagation(); e.preventDefault();
      setOpen(false);
      // за mousedown придёт click — тоже глушим, один раз
      allWindows.addEventListener('click', swallowClick, { capture: true, once: true });
      setTimeout(() => allWindows.removeEventListener('click', swallowClick, true), 400);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    // и mousedown («Сцена»), и pointerdown («Монтаж») — графы слушают разные события
    allWindows.addEventListener('mousedown', onDown, true);
    allWindows.addEventListener('pointerdown', onDown, true);
    allWindows.addEventListener('keydown', onKey, true);
    return () => { allWindows.removeEventListener('mousedown', onDown, true); allWindows.removeEventListener('pointerdown', onDown, true); allWindows.removeEventListener('keydown', onKey, true); };
  }, [open]);

  const eases = new Set(found.map((f) => f.key.ease));
  const common = eases.size === 1 ? [...eases][0]! : null;
  const broken = found.filter((f) => f.key.broken).length;
  const mode = broken === 0 ? 'linked' : broken === found.length ? 'independent' : 'mixed';
  const ref = paramRef(doc, primary.path);
  const n = comps(primary.key.v).length || 1;
  const c = Math.min(ci, n - 1);
  const val = comps(primary.key.v)[c] ?? 0;
  const axis = (i: number) => (ref?.spec?.type === 'color' ? 'RGB'[i] : AXES[i]) ?? String(i + 1);
  const unit = ref?.spec?.unit;

  const applyEase = (ease: KeyT['ease']) => { setOpen(false); const cmds = easeCommands(doc, refs, ease); if (cmds.length) model.dispatch(cmds, 'тип ключа'); };
  const commit = () => {
    const d = draft;
    setDraft(null);
    if (!d) return;
    if (d.field === 'time') {
      const t = parseTime(d.text);
      if (t === null) return;
      model.dispatch(editKeyCommands(doc, refs, { path: primary.path, id: primary.key.id }, { time: t + origin }), 'время ключа');
    } else {
      const v = Number(d.text.replace(',', '.'));
      if (!Number.isFinite(v)) return;
      model.dispatch(editKeyCommands(doc, refs, { path: primary.path, id: primary.key.id }, { value: v, ci: c }), 'значение ключа');
    }
  };
  const fieldKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation(); // Delete, стрелки и буквы — внутри поля, а не командам окна
    if (e.key === 'Enter') { commit(); e.currentTarget.blur(); }
    else if (e.key === 'Escape') { setDraft(null); e.currentTarget.blur(); }
  };

  const name = (text: string) => stacked && <span className="ks-l">{text}</span>;
  return (
    <div className={`key-strip ${compact ? 'compact' : ''} ${stacked ? 'stacked' : ''}`} role="toolbar" aria-label="Быстрые настройки ключа">
      {name('Тип кривой')}
      <span className="type-wrap">
        <button ref={btn} className={`type-btn ${open ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={open} title="Тип ключа — кривая до следующего ключа"
          onClick={toggle}>
          {common ? EASE_LABEL[common] : 'Разные'} <Icon name="down" size={12} />
        </button>
        {open && createPortal(
          <div ref={menu} className="type-menu" role="menu" aria-label="Тип ключа" style={at ?? undefined}>
            {KEY_TYPES.map((t) => (
              <button key={t.ease} role="menuitemradio" aria-checked={common === t.ease} className={common === t.ease ? 'cur' : ''} onClick={() => applyEase(t.ease)}>
                <span className="tick">{common === t.ease ? '✓' : ''}</span>{t.label}
              </button>
            ))}
            <div className="sep" role="separator" />
            {MORE.map((k) => (
              <button key={k} role="menuitemradio" aria-checked={common === k} className={`more ${common === k ? 'cur' : ''}`} onClick={() => applyEase(k)}>
                <span className="tick">{common === k ? '✓' : ''}</span>{EASE_LABEL[k]}
              </button>
            ))}
          </div>, hostDoc.body)}
      </span>
      {name('Время')}
      <input className="strip-field mono" aria-label="Время ключа" title={`${found.length > 1 ? 'Время основного ключа; правка сдвигает всю группу' : 'Время ключа'}: мм:сс.хх${originHint ? ` · ${originHint}` : ''}`}
        value={draft?.field === 'time' ? draft.text : formatTime(primary.t - origin)}
        onFocus={(e) => { setDraft({ field: 'time', text: formatTime(primary.t - origin) }); e.currentTarget.select(); }}
        onChange={(e) => setDraft({ field: 'time', text: e.target.value })} onBlur={commit} onKeyDown={fieldKey} />
      {n === 1 && name('Значение')}
      {n > 1 && (
        <select className="strip-comp" aria-label="Компонента значения" value={c} onChange={(e) => setCi(Number(e.target.value))}>
          {Array.from({ length: n }, (_, i) => <option key={i} value={i}>{axis(i)}</option>)}
        </select>
      )}
      <input className="strip-field mono" aria-label="Значение ключа" title={found.length > 1 ? 'Значение основного ключа; правка сдвигает те же компоненты всех ключей параметра' : 'Значение ключа'}
        value={draft?.field === 'value' ? draft.text : String(Math.round(val * 10000) / 10000)}
        onFocus={(e) => { setDraft({ field: 'value', text: String(Math.round(val * 10000) / 10000) }); e.currentTarget.select(); }}
        onChange={(e) => setDraft({ field: 'value', text: e.target.value })} onBlur={commit} onKeyDown={fieldKey} />
      {unit && !stacked && <span className="quiet small">{unit}</span>}
      {name('Ручки')}
      <select className={`strip-handles ${compact ? 'compact' : ''}`} aria-label="Режим ручек" value={mode} title="Связанные ручки держат кривую гладкой через ключ; независимые двигаются каждая сама по себе (Alt при перетаскивании — разорвать на лету)"
        onChange={(e) => model.dispatch(handleModeCommands(doc, refs, e.target.value === 'independent'), e.target.value === 'independent' ? 'ручки независимы' : 'ручки связаны')}>
        {mode === 'mixed' && <option value="mixed" disabled>Ручки: разные</option>}
        <option value="linked">{compact ? 'Связаны' : 'Ручки: связаны'}</option>
        <option value="independent">{compact ? 'Независимы' : 'Ручки: независимые'}</option>
      </select>
      {!stacked && <div className="grow" />}
      <span className="strip-count" aria-label="Выбрано ключей">Выбрано: {found.length}</span>
      {!compact && <>
        <button className="ghost" onClick={() => model.seek(primary.t)}>К ключу</button>
        <button className="ghost" aria-label="Удалить ключ" title="Delete" onClick={() => model.deleteSelected()}>Удалить</button>
      </>}
    </div>
  );
}
