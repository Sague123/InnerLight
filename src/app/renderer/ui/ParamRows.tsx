import { FontPick } from './FontPicker.js';
import { Icon as ControlIcon } from './Icons.js';
import { IMAGE_LAYER_TYPES, SECOND_INPUT_STATUS_TEXT, parseEffectPath, scopeDocLayers, secondInputNotesAt, secondInputStatusAt } from '../../../core/second-input.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { evalContext, evaluateParam, exprRuntimeError } from '../../../core/evaluate.js';
import { checkExpr } from '../../../core/expr.js';
import { getSpec, isAnimatable, type NodeKind, type ParamSpec } from '../../../core/registry.js';
import type { BehaviorT, ParamT, ProjectDoc, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { addKeyCommand, applyPending, comps, deleteKeysCommands, editOneKey, moveKeysCommands, shiftBy, type KeyRef } from '../keys-edit.js';
import { axisTicks, clock, editVec, fmt, fromShown, hexOf, linkedByDefault, norm, parseColor, rgbOf, scrubValue, shownStep, toShown, unitOf } from '../inspector-math.js';
import { particleTextSource } from '../../../core/particles.js';
import './scene-tools.css';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { formatTime, shotSpans, snapTime, valueRange } from '../timeline-math.js';
import { parseTime } from '../graph-math.js';
import { pathLocked } from './key-gestures.js';
import { allWindows } from '../host-windows.js';
import { useHostWindow } from './DockWindows.js';

/** Подписи значений списков (в документе остаются английские ключи). */
export const OPTION_LABEL: Record<string, string> = {
  directional: 'Направленный', point: 'Точечный', spot: 'Прожектор', area: 'Площадной', ambient: 'Общий (ambient)',
  add: 'Сложение', screen: 'Экран', lighten: 'Светлее', over: 'Поверх', max: 'Максимум', alpha: 'Обычное', multiply: 'Умножение',
  radial: 'Радиальная', horizontal: 'По горизонтали', vertical: 'По вертикали', both: 'Обе оси',
  smooth: 'Плавный', turbulent: 'Турбулентный', ridged: 'Гребни', waves: 'Волны',
  letter: 'Буквы', word: 'Слова', line: 'Строки', sprite: 'Точки', streak: 'Штрихи', mesh: 'Меши', box: 'Куб', sphere: 'Сфера', text: 'Текст',
  beat: 'Доля', kick: 'Бочка', snare: 'Снейр', hat: 'Хэт', bass: 'Бас', markers: 'Метки', times: 'Моменты', start: 'Начало / каждый цикл',
  linear: 'Линейно', ease: 'Плавно', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом',
  left: 'Влево', right: 'Вправо', up: 'Вверх', down: 'Вниз', center: 'По центру',
};

const round = (x: number) => Math.round(x * 10000) / 10000;
const AXIS = ['#FF6B6B', '#6BD66B', '#4C8DFF'];

/* ───────────── Поля ввода ───────────── */

interface NumProps {
  value: number; onCommit: (v: number) => void; label: string;
  step?: number; min?: number; max?: number;
  /** Буква оси слева внутри поля (X, Y, Z). */
  prefix?: string;
  /** Единица справа внутри поля (%, дБ, с). */
  suffix?: string;
  /** Пока число тянут — показать результат без записи в историю. */
  onPreview?: (v: number) => void;
  /** Тянуть закончили без изменения — убрать предпросмотр. */
  onEnd?: () => void;
}

/**
 * Число: ввод с клавиатуры (Enter / уход из поля — записать, Escape — отмена) и перетаскивание за само поле
 * (Shift — точнее, Alt — грубее). Перетаскивание — одна запись истории, когда отпустили.
 */
export function NumField({ value, onCommit, label, step = 0.01, min, max, prefix, suffix, onPreview, onEnd }: NumProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = Number(draft.replace(',', '.'));
    setDraft(null);
    if (Number.isFinite(v) && v !== value) onCommit(min !== undefined && max !== undefined ? Math.min(max, Math.max(min, v)) : v);
  };
  const down = (e: React.PointerEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    if (e.button !== 0 || el.ownerDocument.activeElement === el) return; // в поле уже печатают — обычный курсор
    const body = el.ownerDocument.body; // поле может быть в окне вынесенной панели
    const x0 = e.clientX, start = value;
    let moved = false, cur = start;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) { moved = true; el.blur(); body.classList.add('resizing-x'); }
      cur = scrubValue(start, dx, step, { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), shift: ev.shiftKey, alt: ev.altKey });
      setScrub(cur);
      onPreview?.(cur);
    };
    const up = () => {
      allWindows.removeEventListener('pointermove', move);
      allWindows.removeEventListener('pointerup', up);
      body.classList.remove('resizing-x');
      if (!moved) return;
      setScrub(null);
      if (cur !== start) onCommit(cur); else onEnd?.();
    };
    allWindows.addEventListener('pointermove', move);
    allWindows.addEventListener('pointerup', up);
  };
  return (
    <span className="nf">
      {prefix && <i className="pre" aria-hidden="true">{prefix}</i>}
      <input type="number" aria-label={label} step={step} min={min} max={max} className={scrub !== null ? 'scrubbing' : ''}
        value={scrub !== null ? String(scrub) : draft ?? shownText(value)}
        onPointerDown={down}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(null); }} />
      {suffix && <i className="suf" aria-hidden="true">{suffix}</i>}
    </span>
  );
}

/** Число в поле: до трёх знаков после запятой, у больших (от 100) — один, чтобы не было «273.953 %». */
const shownText = (v: number) => String(Math.abs(v) >= 100 ? Math.round(v * 10) / 10 : Math.round(v * 1000) / 1000);

/** Обычное числовое поле (без единиц и осей) — для служебных форм инспектора. */
export const Num = (p: Omit<NumProps, 'prefix' | 'suffix'>) => <NumField {...p} />;

export function Text({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  return <input type="text" aria-label={label} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

/** Текст в несколько строк: перенос — Enter, записать — уйти из поля или Ctrl/Cmd+Enter. */
export function TextArea({ value, onCommit, label, onPreview }: { value: string; onCommit: (v: string) => void; label: string; onPreview?: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  const shown = draft ?? value;
  return <textarea aria-label={label} rows={Math.min(8, Math.max(2, shown.split('\n').length))} value={shown} onChange={(e) => { setDraft(e.target.value); onPreview?.(e.target.value); }} onBlur={commit}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.blur(); }} />;
}

const Chain = ({ on }: { on: boolean }) => <ControlIcon name={on ? 'link' : 'unlink'} />;

export interface LinkState { on: boolean; toggle: () => void }

/** Рабочий диапазон ползунка не ограничивает точный ввод. Один жест — одна команда. */
function WorkSlider({ spec, value, label, onCommit, onPreview, onEnd }: { spec: ParamSpec; value: number; label: string; onCommit: (v: ValueT) => void; onPreview?: (v: ValueT) => void; onEnd?: () => void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const dragging = useRef(false);
  const last = useRef(value);
  const [lo, hi] = spec.work!;
  return <input type="range" aria-label={`Регулировать: ${label}`} title={spec.hint} min={toShown(spec, lo)} max={toShown(spec, hi)} step={shownStep(spec)}
    value={Math.max(toShown(spec, lo), Math.min(toShown(spec, hi), toShown(spec, drag ?? value)))}
    onPointerDown={() => { dragging.current = true; last.current = value; }}
    onChange={(e) => { const v = fromShown(spec, Number(e.target.value)); last.current = v; if (dragging.current) { setDrag(v); onPreview?.(v); } else onCommit(v); }}
    onPointerUp={() => { dragging.current = false; setDrag(null); if (last.current !== value) onCommit(last.current); else onEnd?.(); }}
    onPointerCancel={() => { dragging.current = false; setDrag(null); onEnd?.(); }} />;
}

/** Открыты ли поля R G B — привычка человека, а не часть проекта: следующий цвет открывается так же. */
let rgbOpen = false;

/** Цвет: образец, точный HEX (принимает и «r, g, b») и по кнопке — три поля R G B. В документ уходит тот же #RRGGBB. */
function ColorField({ label, value, onCommit }: { label: string; value: string; onCommit: (v: ValueT) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [rgb, setRgb] = useState(rgbOpen);
  const hex = value.toUpperCase();
  const put = (next: string) => { if (next !== hex) onCommit(next); };
  const commit = () => { const next = draft === null ? null : parseColor(draft); setDraft(null); if (next) put(next); };
  return (
    <span className="cf">
      <input type="color" aria-label={label} defaultValue={value} key={value} onBlur={(e) => put(e.target.value.toUpperCase())} />
      <input type="text" className="cf-hex" aria-label={`HEX: ${label}`} title={`HEX или R, G, B · сейчас ${rgbOf(hex).join(', ')}`} spellCheck={false}
        aria-invalid={draft !== null && parseColor(draft) === null} value={draft ?? hex}
        onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); if (e.key === 'Escape') setDraft(null); }} />
      <button type="button" className="cf-mode" aria-label={`RGB: ${label}`} aria-expanded={rgb} title="Поля R G B (0–255)" onClick={() => { rgbOpen = !rgb; setRgb(!rgb); }}>RGB</button>
      {rgb && <span className="cf-rgb">{rgbOf(hex).map((x, i) => (
        <NumField key={i} label={`${'RGB'[i]}: ${label}`} prefix={'RGB'[i]!} value={x} step={1} min={0} max={255}
          onCommit={(v) => put(hexOf(rgbOf(hex).map((c, j) => (j === i ? v : c))))} />
      ))}</span>}
    </span>
  );
}

export function ValueEditor({ spec, value, onCommit, onPreview, onEnd, label, link, xyOnly = false }: {
  spec: ParamSpec; value: ValueT; onCommit: (v: ValueT) => void; label: string; onPreview?: (v: ValueT) => void; onEnd?: () => void; link?: LinkState; xyOnly?: boolean;
}) {
  switch (spec.type) {
    case 'number': {
      return <>{spec.work && <WorkSlider spec={spec} value={Number(value)} label={label} onCommit={onCommit} {...(onPreview ? { onPreview } : {})} {...(onEnd ? { onEnd } : {})} />}<NumField label={label} value={toShown(spec, Number(value))} step={shownStep(spec)} suffix={unitOf(spec)}
        {...(spec.min !== undefined ? { min: toShown(spec, spec.min) } : {})} {...(spec.max !== undefined ? { max: toShown(spec, spec.max) } : {})}
        onCommit={(x) => onCommit(fromShown(spec, x))} {...(onPreview ? { onPreview: (x: number) => onPreview(fromShown(spec, x)) } : {})} {...(onEnd ? { onEnd } : {})} /></>;
    }
    case 'vec2': case 'vec3': {
      const arr = (Array.isArray(value) ? value : spec.default) as number[];
      const on = !!link?.on;
      return (
        <div className={`vec ${spec.type === 'vec2' || xyOnly ? 'two' : ''} ${link ? 'linked' : ''}`}>
          {arr.slice(0, xyOnly ? 2 : undefined).map((x, i) => (
            <NumField key={i} label={`${label} ${'XYZ'[i]}`} prefix={'XYZ'[i]!} value={round(x)} step={spec.step ?? 0.01}
              onCommit={(v) => onCommit(editVec(arr, i, v, on))} {...(onPreview ? { onPreview: (v: number) => onPreview(editVec(arr, i, v, on)) } : {})} {...(onEnd ? { onEnd } : {})} />
          ))}
          {link && <button className={`ico chain ${on ? 'on' : ''}`} aria-label={`Связать оси: ${label}`} aria-pressed={on} title={on ? 'Оси связаны: правка одной двигает остальные пропорционально' : 'Оси не связаны'} onClick={link.toggle}><Chain on={on} /></button>}
        </div>
      );
    }
    case 'color': return <ColorField label={label} value={String(value)} onCommit={onCommit} />;
    case 'bool': return <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onCommit(e.target.checked)} />;
    case 'enum': return <select aria-label={label} value={String(value)} onChange={(e) => onCommit(e.target.value)}>{(spec.options ?? []).map((o) => <option key={o} value={o}>{spec.optionLabels?.[o] ?? OPTION_LABEL[o] ?? o}</option>)}</select>;
    case 'text': return spec.multiline ? <TextArea label={label} value={String(value)} onCommit={onCommit} {...(onPreview ? { onPreview } : {})} /> : <Text label={label} value={String(value)} onCommit={onCommit} />;
    default: return <span className="mono small quiet">{Array.isArray(value) ? value.join(', ') || '—' : String(value)}</span>;
  }
}

/* ───────────── Ромб ключа ───────────── */

/** Пустой — ключей нет; бледный — ключи есть, но не здесь; сплошной — ключ в этом кадре. */
export function Diamond({ state }: { state: 'none' | 'keys' | 'here' }) {
  return (
    <ControlIcon name="keyframe" className={`dia ${state}`} />
  );
}

/* ───────────── Строка параметра ───────────── */

export type Anchor = { x: number; top: number; bottom: number };

/**
 * Маленькое меню у кнопки или у курсора — не посреди окна. Закрывается кликом снаружи, Escape и выбором пункта.
 * Под опорой, а если внизу тесно — над ней; правым краем у опоры, но не за пределами окна.
 */
export function Popover({ anchor, width = 232, label, onClose, children }: { anchor: Anchor; width?: number; label: string; onClose: () => void; children: (close: () => void) => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const { innerWidth, innerHeight } = useHostWindow(); // меню — в окне панели, если панель вынесена
  useEffect(() => {
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    allWindows.addEventListener('mousedown', out);
    allWindows.addEventListener('keydown', esc, true);
    return () => { allWindows.removeEventListener('mousedown', out); allWindows.removeEventListener('keydown', esc, true); };
  }, [onClose]);
  const left = Math.max(8, Math.min(anchor.x - width, innerWidth - width - 8));
  // открываем вниз, если там хватает места, иначе вверх; высота ограничена свободным местом, длинное меню прокручивается
  const below = innerHeight - anchor.bottom - 12, above = anchor.top - 12;
  const style: React.CSSProperties = below > 330 || below >= above ? { left, top: anchor.bottom + 4, width, maxHeight: Math.max(160, below) } : { left, bottom: innerHeight - anchor.top + 4, width, maxHeight: Math.max(160, above) };
  return <div className="menu local" role="menu" aria-label={label} ref={box} style={style}>{children(onClose)}</div>;
}

/**
 * Строка параметра: подпись слева, значения в общей сетке, справа — значок кривой и ромб ключа.
 * Ромб ставит/убирает ключ в этом кадре (правка при ключах тоже ставит ключ, как в AE).
 * Меню — правый клик по строке или «⋯»; у анимированного параметра кривая раскрывается под строкой.
 */
/** Пипетка цвета из вьюпорта: клик по кадру берёт цвет слоя до этого эффекта (камера-вид, любой зум и сдвиг). */
function Eyedropper({ model, path, label }: { model: AppModel; path: string; label: string }) {
  const on = model.eyedropper?.path === path;
  return (
    <button className={`ghost eyedropper ${on ? 'on' : ''}`} aria-label={`Пипетка: ${label}`} aria-pressed={on}
      title={on ? 'Кликните по кадру во вьюпорте (Esc — отмена)' : 'Взять цвет из кадра: цвет слоя до этого эффекта'}
      onClick={() => model.toggleEyedropper(path, label)}>{on ? 'Кликните по кадру…' : 'Пипетка'}</button>
  );
}

/**
 * Слой-источник формы частиц «Текст»: текстовые слои той же сцены по именам, в документ пишется id.
 * Старые значения (id или имя, пустое — первый текст) читаются так же, как в симуляции (particleTextSource).
 */
function TextSourcePick({ model, path, spec, value }: { model: AppModel; path: string; spec: ParamSpec; value: string }) {
  const all = paramRef(model.doc!, path)?.shot.layers ?? [];
  const texts = all.filter((l) => l.type === 'text3d' || l.type === 'text2d');
  const source = particleTextSource(all, value), auto = particleTextSource(all, '');
  const ok = !!source && texts.includes(source);
  const twin = (name: string) => texts.filter((l) => l.name === name).length > 1;
  return (
    <div className="layer-pick text-source">
      <select aria-label={spec.label} title={spec.hint} value={value === '' ? '' : ok ? source.id : value} onChange={(e) => model.commitParam(path, e.target.value, spec.label)}>
        <option value="">{auto ? `Авто: ${auto.name}` : 'Авто — текста нет'}</option>
        {value !== '' && !ok && <option value={value}>{source ? `${source.name} — не текст` : `«${value}» — нет такого слоя`}</option>}
        {texts.map((l) => <option key={l.id} value={l.id}>{l.name}{l.type === 'text2d' ? ' · 2D' : ' · 3D'}{twin(l.name) ? ` (${l.id})` : ''}{l.enabled ? '' : ' (выключен)'}</option>)}
      </select>
      {!ok && <div className="quiet small" role="status">Нет текстового слоя-источника — частицы рождаются в точке эмиттера.</div>}
    </div>
  );
}

/** Выбор слоя-источника для эффекта со вторым входом (контракт — src/core/second-input.ts): слои той же сцены, кроме владельца; причину отказа видно сразу. */
function LayerPick({ model, path, spec, value }: { model: AppModel; path: string; spec: ParamSpec; value: string }) {
  const doc = model.doc!;
  const at = parseEffectPath(path);
  const layers = at ? scopeDocLayers(doc, at.scope).filter((l) => l.id !== at.owner && IMAGE_LAYER_TYPES.has(l.type)) : [];
  const fxPath = path.replace(/\/params\/reference$/, '');
  const status = secondInputStatusAt(doc, fxPath);
  const notes = secondInputNotesAt(doc, fxPath);
  return (
    <div className="layer-pick">
      <select aria-label={spec.label} title={spec.hint} value={value} onChange={(e) => model.commitParam(path, e.target.value, spec.label)}>
        <option value="">— не выбран —</option>
        {value && !layers.some((l) => l.id === value) && <option value={value}>{value} (слоя нет)</option>}
        {layers.map((l) => <option key={l.id} value={l.id}>{l.name}{l.enabled ? '' : ' (выключен)'}{(l.params.guide as { value?: unknown } | undefined)?.value === true ? ' · только источник' : ''}</option>)}
      </select>
      {status && status !== 'ok' && <div className="quiet small" role="status" aria-label={`${spec.label}: ${status}`}>{SECOND_INPUT_STATUS_TEXT[status]}</div>}
      {status === 'ok' && (() => { const note = model.hlaeFxNote(fxPath); return note && <div className="quiet small" role="status" aria-label="Состояние в этом кадре">{note}</div>; })()}
      {notes.map((n) => <div key={n.text} className={`quiet small ${n.level}`} role="status" aria-label={`${spec.label}: ${n.level === 'warn' ? 'предупреждение' : 'примечание'}`}>{n.level === 'warn' ? '⚠' : 'ℹ'} {n.text}</div>)}
    </div>
  );
}

export function ParamRow({ model, path, name, spec, param }: { model: AppModel; path: string; name: string; spec: ParamSpec; param: ParamT | undefined }) {
  const [menu, setMenu] = useState<Anchor | null>(null);
  const [exprOpen, setExprOpen] = useState(false);
  const doc = model.doc!;
  const t = model.time;
  const animated = !!param?.keys.length;
  const shown = param ? (animated ? evaluateParam(evalContext(doc), param, t, path) : param.value) : (spec.default as ValueT);
  const keyHere = model.keyHere(path);
  const anim = isAnimatable(spec);
  const curve = animated && model.curveOpen.has(path);
  const toggleKey = () => model.dispatch([keyHere ? { type: 'delete_key', target: path, key: keyHere.id } : { type: 'set_key', target: path, key: { time: { s: round(t) }, v: shown } }], 'ключ');
  const marks = `${param?.behaviors.length ? ' ∿' : ''}${param?.expr ? ' ƒ' : ''}`;
  const arr = Array.isArray(shown) ? (shown as number[]) : [];
  const link: LinkState | undefined = spec.link && arr.length ? {
    on: model.linkedAxes.get(path) ?? linkedByDefault(arr),
    toggle: () => { model.linkedAxes.set(path, !(model.linkedAxes.get(path) ?? linkedByDefault(arr))); model.changed(); },
  } : undefined;
  const openAt = (e: React.MouseEvent, anchor: 'button' | 'point') => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu(anchor === 'button' ? { x: r.right, top: r.top, bottom: r.bottom } : { x: e.clientX + 120, top: e.clientY, bottom: e.clientY });
  };
  return (
    <div className={`param ${animated ? 'animated' : ''} ${curve ? 'curve-open' : ''}`} data-path={path}>
      <div className="prow" onContextMenu={(e) => { if (!anim) return; e.preventDefault(); openAt(e, 'point'); }}>
        <span className={`pl ${model.graphPath === path ? 'graph' : ''}`} title={`${spec.label}${spec.unit ? `, ${spec.unit}` : ''}${spec.hint ? ` — ${spec.hint}` : ''}${anim ? ' — правый клик: меню' : ''}`}>
          <span className="pn">{spec.label}</span>{marks && <span className="quiet">{marks}</span>}
          {spec.unit && (spec.type === 'vec2' || spec.type === 'vec3') && <span className="pu">{spec.unit}</span>}
        </span>
        <div className="pv">
          {spec.pick === 'viewport' && <Eyedropper model={model} path={path} label={spec.label} />}
          {spec.ref === 'textLayer'
            ? <TextSourcePick model={model} path={path} spec={spec} value={String(shown)} />
            : spec.ref === 'layer'
            ? <LayerPick model={model} path={path} spec={spec} value={String(shown)} />
            : spec.ref === 'font' ? <FontPick model={model} value={String(shown)} label={spec.label} onPick={(id) => model.commitParam(path, id, spec.label)} />
            : <ValueEditor spec={spec} value={shown} label={spec.label} xyOnly={path.endsWith('/position') && path.startsWith('compositions/') && model.doc!.compositions.some(c => c.id === model.activeComposition && c.kind === '2d')} {...(link ? { link } : {})}
            onCommit={(v) => model.commitParam(path, v, spec.label)}
            {...(spec.type === 'number' || spec.type === 'vec2' || spec.type === 'vec3' || spec.multiline ? { onPreview: (v: ValueT) => model.previewParam(path, v), onEnd: () => model.endPreview() } : {})} />}
          {name === 'markers' && spec.type === 'text' && <button className="ghost small" aria-label={`Взять выбранные метки: ${spec.label}`} disabled={!model.selectedMarkerIds.length}
            title="Вписать id меток, выделенных на таймлайне" onClick={() => model.commitParam(path, model.selectedMarkerIds.join(','), spec.label)}>выбранные ({model.selectedMarkerIds.length})</button>}
        </div>
        {anim ? <button className="ghost more" aria-label={`Меню параметра ${spec.label}`} aria-haspopup="menu" aria-expanded={!!menu} onClick={(e) => (menu ? setMenu(null) : openAt(e, 'button'))}><ControlIcon name="more" /></button> : <span />}
        {anim
          ? <button className={`pgraph ${curve ? 'on' : ''}`} disabled={!animated} aria-label={curve ? `Свернуть кривую: ${spec.label}` : `Показать кривую: ${spec.label}`} aria-expanded={animated ? curve : undefined}
              title={!animated ? 'График появится, когда у параметра есть ключи' : curve ? 'Свернуть кривую' : `Показать кривую (ключей: ${param!.keys.length})`} onClick={() => model.toggleCurve(path)}><ControlIcon name="curve" size={14} /></button>
          : <span />}
        {anim
          ? <button className="pkey" aria-label={keyHere ? 'Убрать ключ' : 'Поставить ключ'} title={keyHere ? 'Убрать ключ в этом моменте' : 'Поставить ключ в этом моменте'} onClick={toggleKey}><Diamond state={keyHere ? 'here' : animated ? 'keys' : 'none'} /></button>
          : <span />}
      </div>
      {menu && <ParamMenu model={model} path={path} spec={spec} param={param} shown={shown} anchor={menu} onClose={() => setMenu(null)} onExpr={() => setExprOpen(true)} />}
      {curve && param && <ParamCurve model={model} path={path} spec={spec} param={param} />}
      {(exprOpen || param?.expr) && <ExprEditor model={model} path={path} param={param} onClose={() => setExprOpen(false)} />}
      {param?.behaviors.map((b) => <BehaviorRow key={b.id} model={model} path={path} b={b} />)}
    </div>
  );
}

/**
 * Локальное меню параметра — возле строки, не посреди окна. Три главных пункта; остальное (соседние ключи, привязка к долям,
 * поведения, выражение, пометка для Claude) — в «Ещё…».
 */
function ParamMenu({ model, path, spec, param, shown, anchor, onClose, onExpr }: { model: AppModel; path: string; spec: ParamSpec; param: ParamT | undefined; shown: ValueT; anchor: Anchor; onClose: () => void; onExpr: () => void }) {
  return (
    <Popover anchor={anchor} label={`Меню: ${spec.label}`} onClose={onClose}>
      {(close) => <ParamMenuItems model={model} path={path} spec={spec} param={param} shown={shown} close={close} onExpr={onExpr} />}
    </Popover>
  );
}

function ParamMenuItems({ model, path, spec, param, shown, close, onExpr }: { model: AppModel; path: string; spec: ParamSpec; param: ParamT | undefined; shown: ValueT; close: () => void; onExpr: () => void }) {
  const doc = model.doc!;
  const tc = timeContext(doc);
  const [more, setMore] = useState(false);
  const [armed, setArmed] = useState(false);
  const times = (param?.keys ?? []).map((k) => resolveTime(tc, k.time)).sort((a, b) => a - b);
  const t = model.time, eps = 0.5 / doc.comp.fps;
  const prev = [...times].reverse().find((x) => x < t - eps), next = times.find((x) => x > t + eps);
  const keyHere = model.keyHere(path);
  const has = !!param?.keys.length;
  const curve = model.curveOpen.has(path);
  const go = (fn: () => unknown) => () => { fn(); close(); };
  const animatedParam = has || !!param?.behaviors.length || !!param?.expr;
  // перечисляем только то, что сброс реально удалит у этого параметра
  const lostParts = [param?.keys.length ? `ключи (${param.keys.length})` : '', param?.expr ? 'выражение' : '', param?.behaviors.length ? `поведения (${param.behaviors.length})` : ''].filter(Boolean);
  const lost = `Убрать ${lostParts.join(', ')}? Нажми ещё раз`;
  const behave = (type: string, params: Record<string, ValueT>, reason: string) => go(() => model.dispatch([{ type: 'add_behavior', target: path, behavior: { type, params } }], reason));
  const vec = spec.type !== 'number';
  const toBeats = () => {
    const keys = (param?.keys ?? []).map((k) => ({ id: k.id, v: k.v, ease: k.ease, time: { beat: Math.round(((resolveTime(tc, k.time) - doc.grid.downbeat) * doc.grid.bpm) / 60 * 4) / 4 } }));
    model.dispatch([{ type: 'set_keys', target: path, keys }], 'ключи к долям');
  };
  return (
    <>
      <button role="menuitem" onClick={go(() => model.dispatch([keyHere ? { type: 'delete_key', target: path, key: keyHere.id } : { type: 'set_key', target: path, key: { time: { s: round(t) }, v: shown } }], 'ключ'))}>
        <Diamond state={keyHere ? 'here' : 'none'} />{keyHere ? 'Убрать ключ' : 'Поставить ключ'}
      </button>
      <button role="menuitem" disabled={!has} title={has ? undefined : 'Сначала поставь ключ — без ключей кривой нет'} onClick={go(() => model.toggleCurve(path, !curve))}>
        <ControlIcon name="curve" />{curve ? 'Скрыть кривую' : 'Показать кривую'}
      </button>
      <button role="menuitem" className={armed ? 'danger' : undefined} disabled={!param} onClick={() => {
        // у анимированного параметра сброс уберёт ключи, поведения и выражение — только после второго щелчка
        if (animatedParam && !armed) { setArmed(true); return; }
        model.dispatch([{ type: 'reset_param', target: path }], `сброс «${spec.label}»`);
        close();
      }} title="Вернуть значение по умолчанию; ключи, поведения и выражение уберутся">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 7a4.5 4.5 0 1 0 1.4-3.3M2.5 1.8v2.6h2.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>{armed ? lost : 'Сбросить'}
      </button>
      <div className="menu-sep" />
      <button role="menuitem" disabled={!has} onClick={go(() => model.openGraph(path))}><span className="mi-sp" />Открыть в Graph Editor</button>
      <button role="menuitem" aria-expanded={more} onClick={() => setMore(!more)}><span className="mi-sp" />Ещё… <span className="quiet"><ControlIcon name={more ? 'up' : 'down'} size={12} /></span></button>
      {more && <>
        <button role="menuitem" disabled={prev === undefined} onClick={go(() => model.seek(prev!))}>← К предыдущему ключу</button>
        <button role="menuitem" disabled={next === undefined} onClick={go(() => model.seek(next!))}>К следующему ключу →</button>
        <button role="menuitem" disabled={!has} onClick={go(toBeats)}>Привязать ключи к долям (¼)</button>
        <div className="menu-sep" />
        <button role="menuitem" onClick={behave('trigger', { source: 'beat', amount: vec ? 0.15 : 0.12, mode: spec.type === 'number' && spec.min === 0 ? 'multiply' : 'add', release: 0.2 }, 'пульс на долю')}>∿ Пульс на долю</button>
        <button role="menuitem" onClick={behave('trigger', { source: 'kick', amount: 0.2, mode: 'add', release: 0.25 }, 'реакция на бочку')}>∿ Реакция на бочку</button>
        <button role="menuitem" onClick={behave('trigger', { source: 'snare', amount: 0.2, mode: 'add', release: 0.2 }, 'реакция на снейр')}>∿ Реакция на снейр</button>
        <button role="menuitem" onClick={behave('trigger', { source: 'markers', amount: 0.3, mode: 'add', release: 0.3 }, 'реакция на метки')}>∿ Реакция на метки</button>
        <button role="menuitem" onClick={behave('wiggle', { freq: 2, amount: 0.1 }, 'дрожание')}>∿ Дрожание (wiggle)</button>
        <button role="menuitem" onClick={go(onExpr)}>ƒ Выражение…</button>
        <div className="menu-sep" />
        <button role="menuitem" onClick={go(() => model.claude.toggleMark(path))}>{model.claude.marks.includes(path) ? 'Снять пометку для Claude' : 'Отдать Claude этот параметр'}</button>
      </>}
    </>
  );
}

function ExprEditor({ model, path, param, onClose }: { model: AppModel; path: string; param: ParamT | undefined; onClose: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const src = draft ?? param?.expr ?? 'value';
  const syntax = checkExpr(src);
  const doc = model.doc!;
  const runtime = !syntax && param?.expr === src ? exprRuntimeError(evalContext(doc), src, param.value, model.time, path) : null;
  const apply = () => { if (!syntax && src !== param?.expr) model.dispatch([{ type: 'set_expr', target: path, expr: src }], 'выражение'); setDraft(null); };
  return (
    <div className="expr">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small quiet">ƒ выражение · value, t, local, beat, pulse(), kick(), wiggle()…</span>
        <span className="row">
          <button className="ghost small" disabled={!!syntax || src === param?.expr} onClick={apply}>Применить</button>
          <button className="ghost small" aria-label="Убрать выражение" onClick={() => { if (param?.expr) model.dispatch([{ type: 'set_expr', target: path, expr: null }], 'убрать выражение'); setDraft(null); onClose(); }}><ControlIcon name="close" /></button>
        </span>
      </div>
      <textarea aria-label="Выражение" className="mono" spellCheck={false} rows={2} value={src}
        onChange={(e) => setDraft(e.target.value)} onBlur={apply}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) apply(); e.stopPropagation(); }} />
      {(syntax || runtime) && <div className="small err">{syntax ?? runtime}</div>}
    </div>
  );
}

function BehaviorRow({ model, path, b }: { model: AppModel; path: string; b: BehaviorT }) {
  const [open, setOpen] = useState(false);
  const spec = getSpec('behavior', b.type);
  const p = b.params as Record<string, ValueT>;
  const summary = b.type === 'trigger' ? `${String(p.source ?? 'beat')} · ${p.amount ?? ''}` : b.type === 'wiggle' ? `${p.freq ?? 2} Гц · ${p.amount ?? 0.1}` : '';
  return (
    <div className="behavior">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <label className="row small"><input type="checkbox" aria-label="Поведение включено" checked={b.enabled} onChange={(e) => model.dispatch([{ type: 'set_behavior', target: path, behavior: b.id, enabled: e.target.checked }])} />∿ {spec?.label.split(' (')[0] ?? b.type} <span className="quiet">{summary}</span></label>
        <span className="row"><button className="ghost small" onClick={() => setOpen(!open)}><ControlIcon name={open ? 'up' : 'down'} size={12} /></button><button className="ghost small" aria-label="Удалить поведение" onClick={() => model.dispatch([{ type: 'remove_behavior', target: path, behavior: b.id }])}><ControlIcon name="close" /></button></span>
      </div>
      {open && spec && Object.entries(spec.params).map(([k, ps]) => (
        <div key={k} className="prow sub"><span className="pl"><span className="pn">{ps.label}</span></span>
          <div className="pv"><ValueEditor spec={ps} value={(p[k] ?? ps.default) as ValueT} label={ps.label} onCommit={(v) => model.dispatch([{ type: 'set_behavior', target: path, behavior: b.id, params: { ...p, [k]: v } }], ps.label)} /></div>
        </div>
      ))}
    </div>
  );
}

/* ───────────── Кривая под параметром ───────────── */

const PL = 34, PR = 26, PT = 10, PB = 16, H = 96;
type Cmd = Record<string, unknown>;

/**
 * Кривая параметра прямо в инспекторе. Читает те же ключи документа, что и graph editor, и правит их теми же командами:
 * ключ тянется по времени и значению (одна запись истории — один Undo), двойной клик по пустому месту — новый ключ,
 * Delete — убрать выделенный, клик и протяжка по пустому месту — переместить плейхед.
 * Выделение ключей общее с graph editor.
 */
function ParamCurve({ model, path, spec, param }: { model: AppModel; path: string; spec: ParamSpec; param: ParamT }) {
  const doc: ProjectDoc = model.doc!;
  const wrap = useRef<HTMLDivElement>(null), svg = useRef<SVGSVGElement>(null), head = useRef<SVGGElement>(null);
  const [w, setW] = useState(300);
  const [pending, setPending] = useState<Cmd[] | null>(null);
  /** Компонента вектора, за точку которой взялись: её значение и правится под графиком. */
  const [axis, setAxis] = useState(0);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(160, Math.round(el.clientWidth))));
    ro.observe(el);
    setW(Math.max(160, Math.round(el.clientWidth)));
    return () => ro.disconnect();
  }, []);
  const tc = timeContext(doc);
  const ref = paramRef(doc, path);
  const p = applyPending(param, path, pending);
  const keys = p.keys.map((k) => ({ k, t: resolveTime(tc, k.time), c: comps(k.v) })).sort((a, b) => a.t - b.t);
  const span = shotSpans(doc).find((s) => s.shot.id === ref?.shot.id);
  const T0 = Math.min(span?.start ?? keys[0]!.t, ...keys.map((k) => k.t)), T1raw = Math.max(span?.end ?? keys.at(-1)!.t, ...keys.map((k) => k.t));
  const T1 = T1raw - T0 < 1e-6 ? T0 + 1 : T1raw;
  const ctx = evalContext(doc);
  const bare: ParamT = { ...p, behaviors: [], expr: null };
  const n = Math.max(1, comps(bare.value).length);
  const pw = w - PL - PR, ph = H - PT - PB;
  const samples: number[][] = [];
  const N = Math.min(160, Math.max(24, Math.round(pw / 2)));
  for (let i = 0; i <= N; i++) samples.push(comps(evaluateParam(ctx, bare, T0 + ((T1 - T0) * i) / N, path)));
  const all = [...samples.flat(), ...keys.flatMap((k) => k.c)];
  const dLo = Math.min(...all), dHi = Math.max(...all);
  const [lo, hi] = valueRange(all);
  const X = (t: number) => PL + ((t - T0) / (T1 - T0)) * pw;
  const Y = (v: number) => PT + (1 - norm(v, lo, hi)) * ph;
  const shownV = (v: number) => `${fmt(toShown(spec, v), shownStep(spec))}${spec.display === 'percent' ? '%' : ''}`;
  const ticks = dHi - dLo < 1e-9 ? [dLo] : axisTicks(dLo, dHi);
  const sel = new Set(model.selectedKeys.map((r) => `${r.path}|${r.id}`));
  const atMouse = (ev: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    return { t: T0 + ((ev.clientX - r.left - PL) / pw) * (T1 - T0), v: lo + (1 - (ev.clientY - r.top - PT) / ph) * (hi - lo) };
  };
  const snap = (t: number, free: boolean) => (free || !model.snap ? Math.round(t * 1000) / 1000 : snapTime(doc.grid, t, 4));

  // плейхед двигается и во время проигрывания
  useEffect(() => model.onTick((t) => { head.current?.setAttribute('transform', `translate(${PL + ((Math.min(T1, Math.max(T0, t)) - T0) / (T1 - T0)) * pw} 0)`); }), [model, T0, T1, pw]);

  /** Пока тянут — предпросмотр (pending), отпустили — одна запись истории. */
  const gesture = (onMove: (ev: PointerEvent) => Cmd[] | null, label: string) => {
    let last: Cmd[] | null = null;
    const move = (ev: PointerEvent) => { last = onMove(ev); setPending(last); };
    const up = () => {
      allWindows.removeEventListener('pointermove', move); allWindows.removeEventListener('pointerup', up);
      setPending(null);
      if (last?.length) model.dispatch(last, label);
    };
    allWindows.addEventListener('pointermove', move);
    allWindows.addEventListener('pointerup', up);
  };
  const select = (refs: KeyRef[]) => { model.selectedKeys = refs; model.changed(); };
  const startKey = (e: React.PointerEvent, key: ParamT['keys'][number], t0: number, ci: number) => {
    e.stopPropagation(); e.preventDefault();
    wrap.current?.focus();
    setAxis(ci);
    const me: KeyRef = { path, id: key.id };
    let refs = model.selectedKeys;
    const has = (r: KeyRef) => r.path === path && r.id === key.id;
    if (e.shiftKey) { refs = refs.some(has) ? refs.filter((r) => !has(r)) : [...refs, me]; select(refs); if (!refs.some(has)) return; }
    else if (!refs.some(has)) { refs = [me]; select(refs); }
    const x0 = e.clientX, y0 = e.clientY, v0 = comps(key.v)[ci] ?? 0;
    gesture((ev) => {
      if (Math.abs(ev.clientX - x0) < 2 && Math.abs(ev.clientY - y0) < 2) return null;
      const nt = snap(t0 + ((ev.clientX - x0) / pw) * (T1 - T0), ev.shiftKey);
      const nv = lo + (1 - (Y(v0) + (ev.clientY - y0) - PT) / ph) * (hi - lo);
      return moveKeysCommands(doc, refs, shiftBy(nt - t0), { path, ci, dv: nv - v0 });
    }, refs.length > 1 ? 'сдвиг ключей' : 'ключ');
  };
  const scrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    wrap.current?.focus();
    model.seek(atMouse(e).t);
    const move = (ev: PointerEvent) => model.seek(atMouse(ev).t);
    const up = () => { allWindows.removeEventListener('pointermove', move); allWindows.removeEventListener('pointerup', up); };
    allWindows.addEventListener('pointermove', move);
    allWindows.addEventListener('pointerup', up);
  };
  const addKey = (e: React.MouseEvent) => {
    const t = snap(atMouse(e).t, e.shiftKey);
    const cmd = addKeyCommand(doc, path, Math.max(0, t));
    if (!cmd) return;
    const before = new Set(param.keys.map((k) => k.id));
    if (model.dispatch([cmd], 'ключ')) {
      const added = paramRef(model.doc!, path)?.param?.keys.find((k) => !before.has(k.id));
      if (added) select([{ path, id: added.id }]);
    }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    const refs = model.selectedKeys.filter((r) => r.path === path);
    if (!refs.length) return;
    e.preventDefault(); e.stopPropagation();
    model.selectedKeys = model.selectedKeys.filter((r) => r.path !== path);
    model.dispatch(deleteKeysCommands(doc, refs), refs.length > 1 ? `удалить ключи (${refs.length})` : 'удалить ключ');
  };
  const ht = Math.min(T1, Math.max(T0, model.time));
  // нуль времени — как в graph editor: в «Монтаже» начало монтажной шкалы, в «Сцене» начало шота
  const origin = model.mode === 'montage' ? 0 : span?.start ?? 0;
  const mine = model.selectedKeys.filter((r) => r.path === path);
  const picked = mine.length === 1 ? keys.find((x) => x.k.id === mine[0]!.id) : undefined;
  return (
    <div className="pcurve" ref={wrap} tabIndex={0} onKeyDown={onKey} role="group" aria-label={`Кривая: ${spec.label}`}>
      <button className="pc-open" aria-label={`Открыть график: ${spec.label}`} title={`Открыть в Graph Editor. На этой кривой: двойной клик — новый ключ, Delete — убрать (ключей: ${param.keys.length})`} onClick={() => model.openGraph(path)}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M5 2H2.5v7.5H10V7M7 2h3v3M10 2 5.5 6.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      <svg ref={svg} width={w} height={H} role="img" aria-label={`График: ${spec.label}`} onPointerDown={scrub} onDoubleClick={addKey}>
        {ticks.map((v) => <g key={v}><line x1={PL} x2={w - PR} y1={Y(v)} y2={Y(v)} className="pc-grid" /><text x={PL - 5} y={Y(v) + 3.5} textAnchor="end" className="pc-lab">{shownV(v)}</text></g>)}
        <line x1={PL} x2={PL} y1={PT} y2={H - PB} className="pc-grid" />
        {[T0, (T0 + T1) / 2, T1].map((t, i) => <text key={i} x={X(t)} y={H - 4} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'} className="pc-lab">{clock(t - origin)}</text>)}
        {Array.from({ length: n }, (_, ci) => (
          <polyline key={ci} className="pc-line" fill="none" stroke={n === 1 ? 'var(--accent)' : AXIS[ci]} strokeWidth="1.75" strokeLinejoin="round"
            points={samples.map((s, i) => `${X(T0 + ((T1 - T0) * i) / N).toFixed(1)},${Y(s[ci] ?? 0).toFixed(1)}`).join(' ')} />
        ))}
        <g ref={head} transform={`translate(${X(ht)} 0)`} className="pc-head"><line y1={PT} y2={H - PB} /><path d={`M-4 ${PT - 6}h8l-4 6z`} /></g>
        {keys.flatMap(({ k, t, c }) => c.map((cv, ci) => {
          const on = sel.has(`${path}|${k.id}`);
          return (
            <rect key={`${k.id}:${ci}`} role="button" aria-label={`Ключ на кривой ${spec.label}${c.length > 1 ? ` ${'XYZ'[ci]}` : ''}`} aria-pressed={on}
              className={`pc-key ${on ? 'sel' : ''} ${k.ease === 'hold' ? 'hold' : ''}`} x={-4.5} y={-4.5} width={9} height={9} rx={k.ease === 'hold' ? 1 : k.ease === 'linear' ? 1 : 4.5}
              transform={`translate(${X(t)} ${Y(cv)})${k.ease === 'linear' ? ' rotate(45)' : ''}`} style={{ ...(c.length > 1 ? { stroke: AXIS[ci] } : {}) }}
              onPointerDown={(e) => startKey(e, k, t, ci)} onDoubleClick={(e) => { e.stopPropagation(); model.seek(t); }}>
              <title>{`${clock(t)} · ${shownV(cv)}`}</title>
            </rect>
          );
        }))}
      </svg>
      {picked && <KeyFields key={`${picked.k.id}|${axis}|${origin}|${JSON.stringify(picked.k)}|${picked.t}`} model={model} path={path} spec={spec} id={picked.k.id} t={picked.t} v={picked.k.v} axis={axis} origin={origin} back={() => wrap.current?.focus()} />}
    </div>
  );
}

/**
 * Точный ввод выбранного ключа под мини-графиком: время и значение (у вектора — выбранной компоненты).
 * Enter — одна команда (один Undo) через editOneKey: id, изгиб, ручки и привязка времени сохраняются. Esc и уход из строки — отмена.
 */
function KeyFields({ model, path, spec, id, t, v, axis, origin, back }: { model: AppModel; path: string; spec: ParamSpec; id: string; t: number; v: ValueT; axis: number; origin: number; back: () => void }) {
  const color = spec.type === 'color';
  const arr = Array.isArray(v) ? (v as number[]) : null;
  const ci = arr ? Math.min(axis, arr.length - 1) : 0;
  const numeric = !!arr || typeof v === 'number';
  const unit = unitOf(spec);
  const time0 = formatTime(t - origin);
  const value0 = numeric ? String(toShown(spec, arr ? arr[ci]! : (v as number))) : String(v);
  const [time, setTime] = useState(time0), [value, setValue] = useState(value0), [error, setError] = useState<string | null>(null);
  const locked = pathLocked(model, path);
  const name = arr ? `Значение ${'XYZW'[ci]}` : 'Значение';
  const reset = () => { setTime(time0); setValue(value0); setError(null); };
  const apply = () => {
    const doc = model.doc!, fps = doc.comp.fps;
    const edit: { v?: ValueT; time?: number } = {};
    // поле не трогали — в документе остаётся точное число, а не округлённое для показа
    if (value !== value0) {
      if (color) {
        const m = /^#?([0-9a-f]{6})$/i.exec(value.trim());
        if (!m) return setError('Цвет — шесть знаков: #RRGGBB');
        edit.v = `#${m[1]!.toUpperCase()}`;
      } else {
        const n = value.trim() === '' ? NaN : fromShown(spec, Number(value.replace(',', '.')));
        if (!Number.isFinite(n)) return setError('Нужно число');
        edit.v = arr ? arr.map((x, i) => (i === ci ? n : x)) : n;
      }
    }
    if (time !== time0) {
      const parsed = parseTime(time);
      if (parsed === null) return setError('Время: мм:сс.хх или секунды');
      edit.time = Math.round((parsed + origin) * fps) / fps; // в кадр
      const taken = paramRef(doc, path)?.param?.keys.some((k) => k.id !== id && Math.abs(resolveTime(timeContext(doc), k.time) - edit.time!) < 0.5 / fps);
      if (taken) return setError('В этом кадре уже есть ключ');
    }
    const r = editOneKey(doc, { path, id }, edit);
    if ('error' in r) return setError(r.error);
    if (r.cmds.length && !model.dispatch(r.cmds, `${spec.label} · ключ`)) return;
    reset();
    back(); // фокус обратно на кривую: дальше работают Delete и отмена
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation(); // Delete и буквы — внутри поля, а не командам кривой и окна
    if (e.key === 'Enter') { e.preventDefault(); apply(); }
    else if (e.key === 'Escape') { e.preventDefault(); reset(); back(); }
  };
  return (
    <div className="pc-fields" role="group" aria-label="Выбранный ключ" onKeyDown={onKeyDown} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) reset(); }}>
      <label title={`Время ключа (мм:сс.хх), с точностью до кадра${origin ? '; от начала шота' : ''}. Enter — применить, Esc — отмена`}>
        <span>Время</span>
        <input className="mono" aria-label="Время ключа" disabled={locked} value={time} onFocus={(e) => e.currentTarget.select()} onChange={(e) => { setTime(e.target.value); setError(null); }} />
      </label>
      <label title={`${name} ключа${unit ? `, ${unit}` : ''}. Enter — применить, Esc — отмена`}>
        <span>{arr ? 'XYZW'[ci] : <><span className="full">Значение</span><span className="short">Знач.</span></>}</span>
        <input className="mono" aria-label={`${name} ключа`} inputMode={color ? 'text' : 'decimal'} disabled={locked || (!numeric && !color)} value={value} onFocus={(e) => e.currentTarget.select()} onChange={(e) => { setValue(e.target.value); setError(null); }} />
      </label>
      {error && <p className="kp-error small" role="alert">{error}</p>}
    </div>
  );
}

/* ───────────── Список параметров ───────────── */

/** Параметры типа из реестра. Когда их много — сверху поиск; для трёх-четырёх он только мешает. */
export const SEARCH_FROM = 10;

export function Params({ model, kind, type, base, params, skip = [], before }: { model: AppModel; kind: NodeKind; type: string; base: string; params: Record<string, ParamT>; skip?: string[]; before?: ReactNode }) {
  const [all, setAll] = useState(false);
  const [q, setQ] = useState('');
  const spec = getSpec(kind, type);
  if (!spec) return <p className="quiet">Неизвестный тип «{type}»</p>;
  const entries = Object.entries(spec.params).filter(([n]) => !skip.includes(n));
  const main = entries.filter(([, p]) => p.tier === 'main');
  const focus = entries.some(([n]) => `${base}/params/${n}` === model.focusPath);
  const search = entries.length >= SEARCH_FROM;
  const needle = q.trim().toLowerCase();
  // у короткого списка (до четырёх параметров) прятать нечего: показываем все, кнопка «Все параметры» не нужна
  const short = entries.length <= 4;
  const shown = needle ? entries.filter(([n, p]) => p.label.toLowerCase().includes(needle) || n.toLowerCase().includes(needle)) : all || focus || short || !main.length ? entries : main;
  return (
    <>
      {before}
      {search && <input type="search" className="psearch" aria-label="Найти параметр" placeholder={`Найти параметр (${entries.length})`} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />}
      {shown.map(([name, p]) => <ParamRow key={name} model={model} path={`${base}/params/${name}`} name={name} spec={p} param={params[name]} />)}
      {needle && !shown.length && <p className="quiet small">Ничего не нашлось по «{q}».</p>}
      {!needle && !short && main.length > 0 && main.length < entries.length && <button className="ghost small" onClick={() => setAll(!all)}>{all ? 'Только основное' : `Все параметры (${entries.length})`} <ControlIcon name={all ? 'up' : 'down'} size={12} /></button>}
    </>
  );
}
