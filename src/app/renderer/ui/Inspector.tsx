import { clipSpan } from '../../../core/audio.js';
import { TIME_PRESETS, timePresetCommands, type TimePreset } from '../time-presets.js';
import { useEffect, useState, type ReactNode } from 'react';
import { evaluateParam, evalContext, exprRuntimeError } from '../../../core/evaluate.js';
import { checkExpr } from '../../../core/expr.js';
import { checkValue, getSpec, isAnimatable, listSpecs, type NodeKind, type ParamSpec } from '../../../core/registry.js';
import type { BehaviorT, InstanceT, LayerT, ParamT, ProjectDoc, TimeRefT, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { EXPORT_FORMATS } from '../../shared/project-setup.js';
import type { AppModel } from '../model.js';
import { formatTime, shotAt } from '../timeline-math.js';
import { AUTO_MARKER_STYLE, autoMarkers, existingAuto, type AutoMarkerSource } from '../../../core/auto-markers.js';
import { loadPref, savePref } from '../model.js';
import { itemsOf, Picker } from './Picker.js';
import { LIGHT_PRESETS } from '../light-presets.js';
import { MATERIAL_PRESETS } from '../../../core/material-presets.js';
import { BUILTIN_HDRI } from '../render/assets.js';
import { isLinkedFile, mediaOf } from '../../../core/media.js';

/** Инспектор строится из реестра: любой новый тип слоя или эффекта сразу получает поля. */
export function Inspector({ model }: { model: AppModel }) {
  const doc = model.doc!, s = model.selection;
  // переход к параметру из палитры
  useEffect(() => {
    const p = model.focusPath;
    if (!p) return;
    const el = document.querySelector(`[data-path="${CSS.escape(p)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    (el.querySelector('input, select') as HTMLElement | null)?.focus();
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 900);
    model.focusPath = null;
  });
  if (model.activeComposition) {
    const composition = doc.compositions.find((c) => c.id === model.activeComposition);
    const layer = s?.kind === 'layer' ? composition?.layers.find((item) => item.id === s.id) : undefined;
    if (composition && layer) return <Panel title={layer.name} sub={getSpec('layer', layer.type)?.label}>
      <Params model={model} kind="layer" type={layer.type} base={`compositions/${composition.id}/layers/${layer.id}`} params={layer.params} />
    </Panel>;
    if (composition) return <Panel title={composition.name} sub={`${composition.kind.toUpperCase()}-композиция`}>
      <div className="section"><div className="label">Настройки композиции</div>
        <label className="composition-setting"><span>Длительность, с</span><Num label="Длительность композиции" value={composition.duration} min={0.01} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, duration: v }], 'длительность композиции')} /></label>
        <label className="composition-setting"><span>Частота кадров, FPS</span><Num label="FPS композиции" value={composition.fps} min={1} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, fps: v }], 'fps композиции')} /></label>
        <label className="composition-setting"><span>Ширина, px</span><Num label="Ширина композиции" value={composition.w} min={16} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, w: Math.round(v) }], 'ширина композиции')} /></label>
        <label className="composition-setting"><span>Высота, px</span><Num label="Высота композиции" value={composition.h} min={16} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, h: Math.round(v) }], 'высота композиции')} /></label>
      </div><p className="quiet">Выберите объект на локальном таймлайне.</p></Panel>;
  }
  if (s?.kind === 'shot') { const shot = doc.shots.find((x) => x.id === s.id); if (shot) return <ShotPanel model={model} id={shot.id} />; }
  if (s?.kind === 'layer') { const layer = doc.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id); if (layer) return <LayerPanel model={model} shot={s.shot} layer={layer} />; }
  if (s?.kind === 'audio') { const tr = doc.audio.find((a) => a.id === s.id); if (tr) return <AudioPanel model={model} id={tr.id} />; }
  if (s?.kind === 'videoTrack') { const vt = doc.videoTracks.find((a) => a.id === s.id); if (vt) return <VideoTrackPanel model={model} id={vt.id} />; }
  if (s?.kind === 'audioTrack') { const at = doc.audioTracks.find((a) => a.id === s.id); if (at) return <AudioTrackPanel model={model} id={at.id} />; }
  if (s?.kind === 'marker') { const m = doc.markers.find((x) => x.id === s.id); if (m) return <MarkerPanel model={model} id={m.id} />; }
  return <ProjectPanel model={model} />;
}

/** Подписи значений списков (в документе остаются английские ключи). */
const OPTION_LABEL: Record<string, string> = {
  normal: 'Обычный', overlay: 'Перекрытие',
  directional: 'Направленный', point: 'Точечный', spot: 'Прожектор', area: 'Площадной', ambient: 'Общий (ambient)',
  add: 'Сложение', screen: 'Экран', lighten: 'Светлее', over: 'Поверх', max: 'Максимум', alpha: 'Обычное', multiply: 'Умножение',
  radial: 'Радиальная', horizontal: 'По горизонтали', vertical: 'По вертикали', both: 'Обе оси',
  smooth: 'Плавный', turbulent: 'Турбулентный', ridged: 'Гребни', waves: 'Волны',
  letter: 'Буквы', word: 'Слова', line: 'Строки', sprite: 'Точки', streak: 'Штрихи', mesh: 'Меши', box: 'Куб', sphere: 'Сфера', text: 'Текст',
  beat: 'Доля', kick: 'Бочка', snare: 'Снейр', hat: 'Хэт', bass: 'Бас', markers: 'Метки', times: 'Моменты',
  linear: 'Линейно', ease: 'Плавно', 'ease-in': 'Разгон', 'ease-out': 'Торможение', anticipate: 'С замахом', overshoot: 'С перелётом',
  left: 'Влево', right: 'Вправо', up: 'Вверх', down: 'Вниз', center: 'По центру',
};
/** Подписи, которые зависят от набора вариантов (одно и то же слово в разных параметрах значит разное). */
const OPTION_SET_LABEL: Record<string, Record<string, string>> = {
  'frame|scene': { frame: 'Весь кадр', scene: 'Плоскость в 3D' },
  'none|fit|fill|stretch': { none: 'Исходный размер', fit: 'Вписать', fill: 'Заполнить', stretch: 'Растянуть' },
  'hold|loop|stop': { hold: 'Стоп-кадр', loop: 'По кругу', stop: 'Исчезнуть' },
};
const optionLabel = (options: readonly string[], o: string) => OPTION_SET_LABEL[options.join('|')]?.[o] ?? OPTION_LABEL[o] ?? o;

export function Num({ value, onCommit, step = 0.01, min, max, label }: { value: number; onCommit: (v: number) => void; step?: number; min?: number; max?: number; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = Number(draft.replace(',', '.'));
    setDraft(null);
    if (Number.isFinite(v) && v !== value) onCommit(v);
  };
  return (
    <span className="number-control">
      <span className="number-drag" role="button" tabIndex={0} aria-label={`Изменить ${label} перетаскиванием`}
        title="Тянуть для изменения; число можно ввести с клавиатуры"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const node = e.currentTarget, initial = e.clientX;
          let next = value;
          node.setPointerCapture(e.pointerId);
          const move = (event: PointerEvent) => {
            const raw = value + (event.clientX - initial) * step;
            next = Math.max(min ?? -Infinity, Math.min(max ?? Infinity, Math.round(raw * 10000) / 10000));
            setDraft(String(next));
          };
          const done = (event: Event) => {
            node.removeEventListener('pointermove', move);
            node.removeEventListener('pointerup', done);
            node.removeEventListener('lostpointercapture', done);
            setDraft(null);
            if (event.type === 'pointerup' && next !== value) onCommit(next);
          };
          node.addEventListener('pointermove', move);
          node.addEventListener('pointerup', done);
          node.addEventListener('lostpointercapture', done);
        }}>↔</span>
      <input type="number" aria-label={label} step={step} min={min} max={max}
        value={draft ?? String(Math.round(value * 1000) / 1000)}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(null); }} />
    </span>
  );
}

function Text({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  return <input type="text" aria-label={label} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

export function ValueEditor({ spec, value, onCommit, label, xyOnly = false }: { spec: ParamSpec; value: ValueT; onCommit: (v: ValueT) => void; label: string; xyOnly?: boolean }) {
  switch (spec.type) {
    case 'number': return <Num label={label} value={Number(value)} min={spec.min} max={spec.max} step={spec.step ?? 0.01} onCommit={onCommit} />;
    case 'vec2': case 'vec3': {
      const arr = (Array.isArray(value) ? value : spec.default) as number[];
      return <div className={`vec ${spec.type === 'vec2' || xyOnly ? 'two' : ''}`}>{arr.slice(0, xyOnly ? 2 : undefined).map((x, i) => { const field = <Num label={`${label} ${'XYZ'[i]}`} value={x} onCommit={(v) => onCommit(arr.map((y, j) => (j === i ? v : y)))} />; return xyOnly ? <span className="axis-value" key={i}><span className="axis-label">{'XYZ'[i]}</span>{field}</span> : <Num key={i} label={`${label} ${'XYZ'[i]}`} value={x} onCommit={(v) => onCommit(arr.map((y, j) => (j === i ? v : y)))} />; })}</div>;
    }
    case 'color': return <input type="color" aria-label={label} defaultValue={String(value)} key={String(value)} onBlur={(e) => e.target.value.toUpperCase() !== String(value).toUpperCase() && onCommit(e.target.value.toUpperCase())} />;
    case 'bool': return <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onCommit(e.target.checked)} />;
    case 'enum': return <select aria-label={label} value={String(value)} onChange={(e) => onCommit(e.target.value)}>{(spec.options ?? []).map((o) => <option key={o} value={o}>{optionLabel(spec.options ?? [], o)}</option>)}</select>;
    case 'text': return <Text label={label} value={String(value)} onCommit={onCommit} />;
    default: return <span className="mono small quiet">{Array.isArray(value) ? value.join(', ') || '—' : String(value)}</span>;
  }
}

/** Поле параметра: ◆ — ключ в текущем кадре; правка при наличии ключей ставит ключ (как в AE); ⋯ — меню параметра. */
function ParamField({ model, path, name, spec, param }: { model: AppModel; path: string; name: string; spec: ParamSpec; param: ParamT | undefined }) {
  const [menu, setMenu] = useState(false);
  const [exprOpen, setExprOpen] = useState(false);
  const doc = model.doc!;
  const t = model.time;
  const animated = !!param?.keys.length;
  const shown = param ? (animated ? evaluateParam(evalContext(doc), param, t, path) : param.value) : (spec.default as ValueT);
  const keyHere = model.keyHere(path);
  const { prev, next } = neighborKeys(model, param);
  const anim = isAnimatable(spec);
  const toggleKey = () => model.dispatch([keyHere ? { type: 'delete_key', target: path, key: keyHere.id } : { type: 'set_key', target: path, key: { time: { s: round(t) }, v: shown } }], 'ключ');
  const marks = `${param?.behaviors.length ? ' ∿' : ''}${param?.expr ? ' ƒ' : ''}`;
  return (
    <div className="param" data-path={path}>
      <div className="field" onContextMenu={(e) => { e.preventDefault(); setMenu(true); }}>
        {anim
          ? <button className={`key ${animated ? 'on' : ''}`} aria-label={keyHere ? 'Убрать ключ' : 'Поставить ключ'} title={keyHere ? 'Убрать ключ в этом моменте' : 'Поставить ключ в этом моменте'} onClick={toggleKey}>{keyHere ? '◆' : '◇'}</button>
          : <span />}
        <span className={`name ${model.graphPath === path ? 'graph' : ''}`} title={`${spec.label}${spec.unit ? `, ${spec.unit}` : ''} — правый клик: меню`}>{spec.label}{marks}</span>
        <ValueEditor spec={spec} value={shown} xyOnly={name === 'position' && doc.compositions.some((c) => c.id === model.activeComposition && c.kind === '2d')} onCommit={(v) => name === 'timeMode'
          // смена режима «Времени» пересчитывает кривую (скорость ↔ ремап), картинка во времени та же
          ? model.dispatch([{ type: 'set_time_mode', target: path.replace(/\/params\/timeMode$/, ''), mode: v }], v === 'remap' ? 'время: ремап' : 'время: скорость')
          : model.commitParam(path, v, spec.label)} label={spec.label || name} />
        <button className="ghost more" aria-label={`Меню параметра ${spec.label}`} onClick={() => setMenu(!menu)}>⋯</button>
      </div>
      {animated && <div className="key-navigation row">
        <button className="ghost small" aria-label={`Предыдущий ключ · ${spec.label}`} disabled={prev === undefined} onClick={() => model.seek(prev!)}>‹</button>
        <button className="ghost small" aria-label={`Следующий ключ · ${spec.label}`} disabled={next === undefined} onClick={() => model.seek(next!)}>›</button>
      </div>}
      {name === 'timeMode' && <TimeHelp model={model} owner={path.replace(/\/params\/timeMode$/, '')} />}
      {menu && <ParamMenu model={model} path={path} spec={spec} param={param} shown={shown} onClose={() => setMenu(false)} onExpr={() => setExprOpen(true)} />}
      {(exprOpen || param?.expr) && <ExprEditor model={model} path={path} param={param} onClose={() => setExprOpen(false)} />}
      {param?.behaviors.map((b) => <BehaviorRow key={b.id} model={model} path={path} b={b} />)}
    </div>
  );
}

function neighborKeys(model: AppModel, param: ParamT | undefined) {
  const tc = timeContext(model.doc!);
  const t = model.time, eps = 0.5 / model.doc!.comp.fps;
  const times = (param?.keys ?? []).map((k) => resolveTime(tc, k.time)).sort((a, b) => a - b);
  return { prev: times.findLast((x) => x < t - eps), next: times.find((x) => x > t + eps) };
}

/** Меню любого параметра — одинаковое: ключи, привязка к долям, поведения, выражение, graph editor, сброс. */
function ParamMenu({ model, path, spec, param, shown, onClose, onExpr }: { model: AppModel; path: string; spec: ParamSpec; param: ParamT | undefined; shown: ValueT; onClose: () => void; onExpr: () => void }) {
  const doc = model.doc!;
  const tc = timeContext(doc);
  const { prev, next } = neighborKeys(model, param);
  const anim = isAnimatable(spec);
  const clip = model.animationClip;
  const go = (fn: () => unknown) => () => { fn(); onClose(); };
  const behave = (type: string, params: Record<string, ValueT>, reason: string) => go(() => model.dispatch([{ type: 'add_behavior', target: path, behavior: { type, params } }], reason));
  const vec = spec.type !== 'number';
  const toBeats = () => {
    const keys = (param?.keys ?? []).map((k) => ({ id: k.id, v: k.v, ease: k.ease, time: { beat: Math.round(((resolveTime(tc, k.time) - doc.grid.downbeat) * doc.grid.bpm) / 60 * 4) / 4 } }));
    model.dispatch([{ type: 'set_keys', target: path, keys }], 'ключи к долям');
  };
  return (
    <div className="menu" role="menu" onMouseLeave={onClose}>
      {anim && <>
        <button role="menuitem" onClick={go(() => model.commitParams([{ path, value: shown }], 'ключ', true))}>◆ Ключ в этом кадре</button>
        <button role="menuitem" disabled={prev === undefined} onClick={go(() => model.seek(prev!))}>← К предыдущему ключу</button>
        <button role="menuitem" disabled={next === undefined} onClick={go(() => model.seek(next!))}>К следующему ключу →</button>
        <button role="menuitem" disabled={!param?.keys.length} onClick={go(toBeats)}>Привязать ключи к долям (¼)</button>
        <button role="menuitem" onClick={go(() => model.openGraph(path))}>Открыть в graph editor</button>
        <button role="menuitem" disabled={!param?.keys.length && !param?.behaviors.length && !param?.expr} onClick={go(() => model.dispatch([
          { type: 'set_param', target: path, value: checkValue(spec, shown) ? param!.value : shown },
          { type: 'set_keys', target: path, keys: [] },
          ...(param?.behaviors ?? []).map((b) => ({ type: 'remove_behavior', target: path, behavior: b.id })),
          ...(param?.expr ? [{ type: 'set_expr', target: path, expr: null }] : []),
        ], 'удалить анимацию'))}>Удалить анимацию</button>
        <button role="menuitem" disabled={!param?.keys.length && !param?.behaviors.length && !param?.expr} onClick={go(() => model.copyAnimation([path]))}>Копировать анимацию</button>
        <button role="menuitem" disabled={clip?.kind !== 'parameters' || clip.entries.length !== 1 || clip.entries[0]?.type !== spec.type} onClick={go(() => model.pasteAnimation(path))}>Вставить анимацию</button>
        <button role="menuitem" disabled={!model.keyClip} onClick={go(() => model.pasteKeys(path))}>Вставить ключи</button>
        <div className="menu-sep" />
        <button role="menuitem" onClick={behave('trigger', { source: 'beat', amount: vec ? 0.15 : 0.12, mode: spec.type === 'number' && spec.min === 0 ? 'multiply' : 'add', release: 0.2 }, 'пульс на долю')}>∿ Пульс на долю</button>
        <button role="menuitem" onClick={behave('trigger', { source: 'kick', amount: 0.2, mode: 'add', release: 0.25 }, 'реакция на бочку')}>∿ Реакция на бочку</button>
        <button role="menuitem" onClick={behave('trigger', { source: 'snare', amount: 0.2, mode: 'add', release: 0.2 }, 'реакция на снейр')}>∿ Реакция на снейр</button>
        <button role="menuitem" onClick={behave('trigger', { source: 'markers', amount: 0.3, mode: 'add', release: 0.3 }, 'реакция на метки')}>∿ Реакция на метки</button>
        <button role="menuitem" onClick={behave('wiggle', { freq: 2, amount: 0.1 }, 'дрожание')}>∿ Дрожание (wiggle)</button>
        <button role="menuitem" onClick={go(onExpr)}>ƒ Выражение…</button>
      </>}
      <div className="menu-sep" />
      <button role="menuitem" onClick={go(() => { model.animationClip = { kind: 'value', type: spec.type, value: structuredClone(shown) }; model.toast('Значение скопировано'); })}>Копировать значение</button>
      <button role="menuitem" disabled={clip?.kind !== 'value' || clip.type !== spec.type} onClick={go(() => {
        if (clip?.kind !== 'value') return;
        if (checkValue(spec, clip.value)) return;
        if (path.endsWith('/params/timeMode')) model.dispatch([{ type: 'set_time_mode', target: path.replace(/\/params\/timeMode$/, ''), mode: clip.value }], 'режим времени');
        else model.commitParam(path, clip.value, 'вставить значение');
      })}>Вставить значение</button>
      <button role="menuitem" onClick={go(() => model.claude.toggleMark(path))}>{model.claude.marks.includes(path) ? 'Снять пометку для Claude' : 'Отдать Claude этот параметр'}</button>
      <button role="menuitem" disabled={!param} onClick={go(() => model.dispatch([{ type: 'reset_param', target: path }], `сброс «${spec.label}»`))}>Сбросить к умолчанию</button>
    </div>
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
          <button className="ghost small" aria-label="Убрать выражение" onClick={() => { if (param?.expr) model.dispatch([{ type: 'set_expr', target: path, expr: null }], 'убрать выражение'); setDraft(null); onClose(); }}>✕</button>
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
        <span className="row"><button className="ghost small" onClick={() => setOpen(!open)}>{open ? '▴' : '▾'}</button><button className="ghost small" aria-label="Удалить поведение" onClick={() => model.dispatch([{ type: 'remove_behavior', target: path, behavior: b.id }])}>✕</button></span>
      </div>
      {open && spec && Object.entries(spec.params).map(([k, ps]) => (
        <div key={k} className="field sub"><span /><span className="name">{ps.label}</span>
          <ValueEditor spec={ps} value={(p[k] ?? ps.default) as ValueT} label={ps.label} onCommit={(v) => model.dispatch([{ type: 'set_behavior', target: path, behavior: b.id, params: { ...p, [k]: v } }], ps.label)} />
        </div>
      ))}
    </div>
  );
}

/** Под режимом «Времени»: как работает и пресеты в один клик. */
function TimeHelp({ model, owner }: { model: AppModel; owner: string }) {
  const run = (p: TimePreset) => {
    const cmds = timePresetCommands(model.doc!, owner, p, model.time);
    if (!cmds) { model.toast(p === 'freeze' ? 'Поставь плейхед внутрь шота' : 'Здесь этот пресет не к месту', 'error'); return; }
    model.dispatch(cmds, `время: ${TIME_PRESETS.find((x) => x.id === p)!.label.toLowerCase()}`);
  };
  return (
    <div className="time-help">
      <p className="quiet small">Скорость: 100 % — как есть, 0 — стоп-кадр, минус — назад. Ремап — какой момент показывать. Смена режима пересчитывает кривую: прямые отрезки точно, плавные — приближённо.</p>
      <div className="row wrap small">{TIME_PRESETS.map((p) => <button key={p.id} className="small" title={p.title} onClick={() => run(p.id)}>{p.label}</button>)}</div>
    </div>
  );
}

export function Params({ model, kind, type, base, params, skip = [], before }: { model: AppModel; kind: NodeKind; type: string; base: string; params: Record<string, ParamT>; skip?: string[]; before?: ReactNode }) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(new Set<string>());
  const [picking, setPicking] = useState(false);
  const spec = getSpec(kind, type);
  if (!spec) return <p className="quiet">Неизвестный тип «{type}»</p>;
  // «Время»: видна кривая только своего режима (скорость или ремап)
  const mode = params.timeMode?.value === 'remap' ? 'remap' : 'speed';
  const entries = Object.entries(spec.params).filter(([n]) => !skip.includes(n) && !(spec.params.timeMode && n === (mode === 'remap' ? 'speed' : 'remap')));
  const cropEntries = kind === 'layer' && type === 'media' ? entries.filter(([name]) => name.startsWith('crop')) : [];
  const regularEntries = entries.filter(([name]) => !cropEntries.some(([crop]) => crop === name));
  const main = regularEntries.filter(([, p]) => p.tier === 'main');
  const focus = entries.some(([n]) => `${base}/params/${n}` === model.focusPath);
  const normalized = query.trim().toLowerCase();
  const shown = normalized ? regularEntries.filter(([name, p]) => `${name} ${p.label}`.toLowerCase().includes(normalized))
    : all || focus || picking || !main.length ? regularEntries : main;
  const paths = (names: string[]) => names.map((n) => `${base}/params/${n}`);
  const chosen = entries.filter(([n, p]) => picked.has(n) && isAnimatable(p));
  const keyGroup = () => {
    const entries = chosen.flatMap(([n]) => {
      const path = `${base}/params/${n}`, value = model.paramValue(path);
      return value === undefined ? [] : [{ path, value }];
    });
    model.commitParams(entries, 'ключи в инспекторе', true);
  };
  return (
    <>
      {before}
      {entries.length > 1 && <div className="row wrap param-tools">
        <input type="search" aria-label="Поиск параметров" placeholder="Поиск параметров" value={query} onChange={(e) => setQuery(e.target.value)} />
        {entries.some(([, p]) => isAnimatable(p)) && <button className={picking ? 'small on' : 'small'} onClick={() => setPicking(!picking)}>Выбрать параметры</button>}
        {(kind === 'layer' || kind === 'shot') && <select value="" aria-label="Буфер параметров" onChange={(e) => {
          const id = e.target.value;
          if (id === 'copy') model.copyAnimation(paths(chosen.length ? chosen.map(([n]) => n) : Object.keys(params)));
          if (id === 'settings') model.copyAnimation(paths(Object.keys(spec.params)), true);
          if (id === 'paste') model.pasteAnimation();
        }}>
          <option value="">Буфер параметров…</option>
          <option value="copy">Копировать анимацию</option>
          <option value="settings">Копировать настройки объекта</option>
          <option value="paste" disabled={model.animationClip?.kind !== 'parameters'}>Вставить в выделение</option>
        </select>}
      </div>}
      {picking && <button className="small" disabled={!chosen.length} onClick={keyGroup}>◆ Ключ выбранным параметрам</button>}
      {shown.map(([name, p]) => <div key={name} className={picking ? 'group-param' : undefined}>
        {picking && isAnimatable(p) && <input type="checkbox" aria-label={`Выбрать параметр ${p.label}`} checked={picked.has(name)}
          onChange={(e) => { const next = new Set(picked); if (e.target.checked) next.add(name); else next.delete(name); setPicked(next); }} />}
        <ParamField model={model} path={`${base}/params/${name}`} name={name} spec={p} param={params[name]} />
      </div>)}
      {cropEntries.length > 0 && <details className="crop-group" open={normalized ? true : undefined}>
        <summary>Кадрирование</summary>
        {cropEntries.filter(([name, field]) => !normalized || `${name} ${field.label} кадрирование`.toLowerCase().includes(normalized)).map(([name, field]) =>
          <ParamField key={name} model={model} path={`${base}/params/${name}`} name={name} spec={field} param={params[name]} />)}
      </details>}
      {!normalized && !picking && main.length > 0 && main.length < regularEntries.length && <button className="ghost small" onClick={() => setAll(!all)}>{all ? 'Только основное ▴' : `Все параметры (${entries.length}) ▾`}</button>}
    </>
  );
}

function Panel({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return <div><div className="row" style={{ justifyContent: 'space-between' }}><h3>{title}</h3>{sub && <span className="quiet small">{sub}</span>}</div>{children}</div>;
}

function ProjectPanel({ model }: { model: AppModel }) {
  const doc = model.doc!, g = doc.grid;
  const src = g.source === 'manual' ? 'вручную' : `из анализа «${doc.audio.find((a) => a.id === g.source)?.name ?? g.source}»`;
  return (
    <Panel title="Проект" sub={model.project?.name}>
      <div className="kv">
        <span className="quiet">Длина, с</span><Num label="Длина клипа" value={doc.comp.duration} step={0.1} min={0.1} onCommit={(v) => model.setDuration(v)} />
        <span className="quiet">Кадров в секунду</span><Num label="FPS" value={doc.comp.fps} step={1} min={1} onCommit={(v) => model.dispatch([{ type: 'set_comp', fps: v }], 'fps')} />
        <span className="quiet">Размер кадра</span>
        <div className="vec two"><Num label="Ширина" value={doc.comp.w} step={1} onCommit={(v) => model.dispatch([{ type: 'set_comp', w: Math.round(v) }])} /><Num label="Высота" value={doc.comp.h} step={1} onCommit={(v) => model.dispatch([{ type: 'set_comp', h: Math.round(v) }])} /></div>
        <span className="quiet">Экспорт</span><span>{EXPORT_FORMATS.find((f) => f.id === doc.settings.exportFormat)?.label}</span>
        <span className="quiet">Файлы</span><span>{doc.settings.media === 'link' ? 'ссылкой' : 'копией в папку проекта'}</span>
      </div>
      <button style={{ marginTop: 8 }} onClick={() => { model.projectSetup = 'edit'; model.changed(); }}>Настройки проекта… (кадр, частота, экспорт)</button>
      <div className="section">
        <h3>Сетка</h3>
        <p className="quiet small" style={{ marginTop: -4 }}>Сейчас: {src}</p>
        <div className="kv">
          <span className="quiet">BPM</span><Num label="BPM" value={g.bpm} step={0.01} min={20} max={400} onCommit={(v) => model.dispatch([{ type: 'set_grid', bpm: v }], 'BPM')} />
          <span className="quiet">Первая доля, с</span><Num label="Первая доля" value={g.downbeat} step={0.001} min={0} onCommit={(v) => model.dispatch([{ type: 'set_grid', downbeat: v }], 'первая доля')} />
          <span className="quiet">Долей в такте</span><Num label="Долей в такте" value={g.beatsPerBar} step={1} min={1} max={16} onCommit={(v) => model.dispatch([{ type: 'set_grid', beatsPerBar: Math.round(v) }])} />
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <button onClick={() => model.tap()} title="Нажимай в такт: T">Tap tempo · T</button>
          <button onClick={() => model.dispatch([{ type: 'set_grid', downbeat: round(model.time) }], 'первая доля')}>Первая доля = плейхед</button>
        </div>
      </div>
      <p className="quiet small section">Выдели шот, слой, дорожку или метку на таймлайне, чтобы настроить их здесь.</p>
    </Panel>
  );
}

function ShotPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, shot = doc.shots.find((x) => x.id === id)!;
  const tc = timeContext(doc);
  const tr = shot.transition;
  const set = (transition: { type: string; dur: number } | null) => model.dispatch([{ type: 'set_transition', shot: id, transition }], 'переход');
  return (
    <Panel title={shot.name} sub="шот">
      <div className="kv">
        <span className="quiet">Название</span><Text label="Название шота" value={shot.name} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, name: v }])} />
        <span className="quiet">Начало</span><TimeField model={model} label="Начало" value={shot.start} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, start: v }], 'начало шота')} />
        <span className="quiet">Конец</span><TimeField model={model} label="Конец" value={shot.end} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, end: v }], 'конец шота')} />
        <span className="quiet">Переход в конце</span>
        <select aria-label="Переход" value={tr?.type ?? ''} onChange={(e) => set(e.target.value ? { type: e.target.value, dur: tr?.dur ?? 0.3 } : null)}>
          <option value="">— склейка</option>
          {listSpecs('transition').filter((s) => s.type !== 'cut').map((s) => <option key={s.type} value={s.type}>{s.label}</option>)}
        </select>
        {tr && <><span className="quiet">Длина перехода, с</span><Num label="Длина перехода" value={tr.dur} step={0.05} min={0.05} onCommit={(v) => set({ type: tr.type, dur: v })} /></>}
        <span className="quiet">Дорожка</span>
        <select aria-label="Дорожка шота" value={shot.track} onChange={(e) => model.dispatch([{ type: 'set_shot', shot: id, track: e.target.value }], 'шот на другую дорожку')}>
          {[...doc.videoTracks].reverse().map((t) => <option key={t.id} value={t.id}>{t.name}{t.locked ? ' (замок)' : ''}</option>)}
        </select>
      </div>
      <div className="section">
        <div className="label">Наложение и время</div>
        <Params model={model} kind="shot" type="shot" base={`shots/${id}`} params={shot.params} />
        {doc.videoTracks[0]?.id === shot.track && <p className="quiet small">На нижней дорожке шот ложится на чёрный фон.</p>}
      </div>
      <div className="section">
        <div className="label">Слои · {shot.layers.length}</div>
        {shot.layers.map((l) => <div key={l.id} className="row small" style={{ justifyContent: 'space-between', marginBottom: 4 }}><span>{l.name}</span><span className="quiet">{getSpec('layer', l.type)?.label}</span></div>)}
        <button style={{ marginTop: 6 }} onClick={() => { model.setMode('scene'); }}>Открыть в «Сцене» · Tab</button>
      </div>
      <div className="section">
      </div>
      <EffectsSection model={model} target={`shots/${id}`} items={shot.post} title="Пост шота" where="пост шота" />
    </Panel>
  );
}

/** Стек выбранного слоя или пост выбранного шота в отдельной панели. */
export function EffectsPanel({ model }: { model: AppModel }) {
  const selection = model.selection;
  const doc = model.doc!;
  if (model.activeComposition) {
    const comp = doc.compositions.find((c) => c.id === model.activeComposition);
    const items = selection?.kind === 'layer' ? comp?.layers.find((l) => l.id === selection.id)?.stack ?? [] : comp?.post ?? [];
    return <div><h3>Эффекты композиции</h3>{items.filter((item) => getSpec('effect', item.type)).map((item) => <div key={item.id}>{getSpec('effect', item.type)?.label}</div>)}<p className="quiet small">Управление стеком локальной композиции ещё не подключено.</p></div>;
  }
  if (selection?.kind === 'shot') {
    const shot = doc.shots.find((item) => item.id === selection.id);
    if (shot) return <EffectsSection model={model} target={`shots/${shot.id}`} items={shot.post} title="Стек эффектов" where="пост шота" />;
  }
  if (selection?.kind === 'layer') {
    const layer = doc.shots.find((shot) => shot.id === selection.shot)?.layers.find((item) => item.id === selection.id);
    if (layer && getSpec('layer', layer.type)?.stack?.includes('effect')) {
      const items = layer.stack.filter((item) => getSpec('effect', item.type) && !getSpec('animator', item.type) && !getSpec('module', item.type));
      return <EffectsSection model={model} target={`shots/${selection.shot}/layers/${layer.id}`} items={items} all={layer.stack} title="Стек эффектов" where={layer.name} />;
    }
  }
  return <p className="quiet">Выберите шот или слой с поддержкой эффектов.</p>;
}

/** Время в своей привязке: секунды, доли или метка со сдвигом. Переключатель единиц сохраняет момент. */
function TimeField({ model, value, onCommit, label }: { model: AppModel; value: TimeRefT; onCommit: (v: TimeRefT) => void; label: string }) {
  const doc = model.doc!;
  const tc = timeContext(doc);
  const sec = resolveTime(tc, value);
  const toBeat = (x: number) => Math.round(((x - doc.grid.downbeat) * doc.grid.bpm) / 60 * 1000) / 1000;
  const unit = 's' in value ? 's' : 'beat' in value ? 'beat' : 'marker';
  const marker = 'marker' in value ? doc.markers.find((m) => m.id === value.marker) : undefined;
  return (
    <div className="timefield">
      {'s' in value && <Num label={`${label}, с`} value={value.s} step={0.01} onCommit={(v) => onCommit({ s: v })} />}
      {'beat' in value && <Num label={`${label}, доля`} value={value.beat} step={0.25} onCommit={(v) => onCommit({ beat: v })} />}
      {'marker' in value && <Num label={`${label}, сдвиг от метки`} value={value.offset} step={0.01} onCommit={(v) => onCommit({ marker: value.marker, offset: v })} />}
      <select aria-label={`${label}: привязка`} value={'marker' in value ? `m:${value.marker}` : unit} title={formatTime(sec)}
        onChange={(e) => {
          const u = e.target.value;
          if (u === 's') onCommit({ s: Math.round(sec * 10000) / 10000 });
          else if (u === 'beat') onCommit({ beat: toBeat(sec) });
          else { const m = doc.markers.find((x) => `m:${x.id}` === u); if (m) onCommit({ marker: m.id, offset: Math.round((sec - resolveTime(tc, m.time)) * 10000) / 10000 }); }
        }}>
        <option value="s">с</option>
        <option value="beat">доля</option>
        {doc.markers.map((m) => <option key={m.id} value={`m:${m.id}`}>метка «{m.name || m.id}»</option>)}
      </select>
      {marker && <span className="quiet small mono">{formatTime(sec)}</span>}
    </div>
  );
}

/** Параметры, которых у этого типа света нет (прячем, чтобы не путали). */
const LIGHT_SKIP: Record<string, string[]> = {
  directional: ['range', 'decay', 'angle', 'softness', 'size'],
  point: ['target', 'angle', 'softness', 'size'],
  spot: ['size'],
  area: ['range', 'decay', 'angle', 'softness', 'castShadow', 'shadowSoftness'],
  ambient: ['position', 'target', 'range', 'decay', 'angle', 'softness', 'size', 'castShadow', 'shadowSoftness'],
};

/** Окружение: встроенные HDRI или свой файл (копируется в папку проекта). */
function HdriRow({ model, base, value }: { model: AppModel; base: string; value: string }) {
  const set = (v: string) => model.dispatch([{ type: 'set_param', target: `${base}/params/hdri`, value: v }], 'HDRI');
  return (
    <div className="kv" style={{ marginBottom: 6 }}>
      <span className="quiet">HDRI</span>
      <select aria-label="HDRI" value={value} onChange={async (e) => {
        const v = e.target.value;
        if (v !== '__file') return set(v);
        const rel = await window.innerlight.importAsset(model.project!.dir, 'hdri');
        if (rel) set(rel);
      }}>
        <option value="">— нет (только цвет)</option>
        {BUILTIN_HDRI.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        {value && !value.startsWith('builtin:') && <option value={value}>{value.split('/').pop()}</option>}
        <option value="__file">Свой файл (.hdr, .exr, .jpg)…</option>
      </select>
    </div>
  );
}

/** Параметры, которых нет у этой модели материала. */
const MAT_SKIP: Record<string, string[]> = {
  pbr: ['toonSteps'],
  unlit: ['metalness', 'roughness', 'emissive', 'emissiveIntensity', 'transmission', 'ior', 'thickness', 'dispersion', 'clearcoat', 'clearcoatRoughness', 'iridescence', 'iridescenceIOR', 'bump', 'bumpScale', 'bumpSpeed', 'toonSteps'],
  toon: ['metalness', 'roughness', 'transmission', 'ior', 'thickness', 'dispersion', 'clearcoat', 'clearcoatRoughness', 'iridescence', 'iridescenceIOR'],
};

/** «Материал» объекта: у текста — лицевая сторона и фаска отдельно. Пресеты, текстура из файла, параметры по модели. */
function MaterialSection({ model, base, layer }: { model: AppModel; base: string; layer: LayerT }) {
  const text = layer.type === 'text3d';
  const slots: { slot: 'all' | 'face' | 'bevel'; title: string }[] = text ? [{ slot: 'face', title: 'Лицевая сторона' }, { slot: 'bevel', title: 'Фаска и борта' }] : [{ slot: 'all', title: 'Материал' }];
  const flat = text && layer.params.geometry?.value !== 'extruded';
  const mats = layer.stack.filter((i) => i.type === 'material');
  const add = (slot: string, presetId: string) => {
    const preset = MATERIAL_PRESETS.find((p) => p.id === presetId);
    const params = { ...(preset?.params ?? { color: String(layer.params.color?.value ?? '#F4F5F7') }), slot };
    model.dispatch([
      { type: 'add_stack', target: base, item: { type: 'material', params } },
      // материалу нужна объёмная геометрия
      ...(flat ? [{ type: 'set_param', target: `${base}/params/geometry`, value: 'extruded' }] : []),
    ], `материал: ${preset?.name.toLowerCase() ?? 'базовый'}`);
  };
  return (
    <div className="section mat-section">
      <div className="label">Материал</div>
      {flat && <p className="quiet small" style={{ marginTop: 0 }}>Плоский текст рисуется своим шейдером. Материал включит объём (Геометрия → extruded).</p>}
      {slots.map(({ slot, title }) => {
        const it = mats.find((m) => (m.params.slot?.value ?? 'all') === slot) ?? (slot === 'all' ? mats[0] : undefined);
        const fallback = slot === 'bevel' ? 'как у лица' : 'по умолчанию — матовый цвета слоя';
        return (
          <div key={slot} className="stack-item" data-slot={slot}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span>{title}</span>
              <span className="row">
                <select aria-label={`Пресет материала: ${title}`} value="" onChange={(e) => {
                  const id = e.target.value;
                  if (!id) return;
                  if (!it) return add(slot, id);
                  const p = MATERIAL_PRESETS.find((x) => x.id === id);
                  if (p) model.dispatch(Object.entries(p.params).map(([k, v]) => ({ type: 'set_param', target: `${base}/stack/${it.id}/params/${k}`, value: v })), `материал: ${p.name.toLowerCase()}`);
                }}>
                  <option value="">{it ? 'Пресет…' : '+ материал…'}</option>
                  {!it && <option value="base">Базовый</option>}
                  {MATERIAL_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                {it && <button className="ghost small" aria-label={`Убрать материал: ${title}`} onClick={() => model.dispatch([{ type: 'remove_stack', target: base, item: it.id }], 'материал')}>✕</button>}
              </span>
            </div>
            {!it && <p className="quiet small" style={{ margin: '4px 0 0' }}>{fallback}</p>}
            {it && <div style={{ marginTop: 6 }}>
              <div className="kv" style={{ marginBottom: 6 }}>
                <span className="quiet">Текстура</span>
                <span className="row">
                  <span className="small mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 110 }}>{String(it.params.map?.value || '—').split('/').pop()}</span>
                  <button className="ghost small" onClick={async () => { const rel = await window.innerlight.importAsset(model.project!.dir, 'image'); if (rel) model.dispatch([{ type: 'set_param', target: `${base}/stack/${it.id}/params/map`, value: rel }], 'текстура'); }}>Файл…</button>
                  {it.params.map?.value ? <button className="ghost small" aria-label="Убрать текстуру" onClick={() => model.dispatch([{ type: 'set_param', target: `${base}/stack/${it.id}/params/map`, value: '' }], 'текстура')}>✕</button> : null}
                </span>
              </div>
              <Params model={model} kind="material" type="material" base={`${base}/stack/${it.id}`} params={it.params} skip={['slot', 'map', ...(MAT_SKIP[String(it.params.model?.value ?? 'pbr')] ?? [])]} />
            </div>}
          </div>
        );
      })}
    </div>
  );
}

const KIND_NAME = { image: 'Фото', gif: 'GIF', video: 'Видео' } as const;

/** Файл слоя «Медиа»: что за файл, где лежит, найден ли; замена на другой файл проекта или «Найти файл…». */
function MediaFilePanel({ model, shot, layer }: { model: AppModel; shot: string; layer: LayerT }) {
  const doc = model.doc!;
  const m = mediaOf(doc, layer);
  if (!m) return <p className="quiet small">Файл слоя удалён из проекта.</p>;
  const missing = model.missing.includes(m.file);
  const err = model.media?.error(m) ?? null;
  const facts = [KIND_NAME[m.kind], `${m.w}×${m.h}`, m.dur ? `${m.dur.toFixed(2)} с` : null, m.fps ? `${Math.round(m.fps * 100) / 100} к/с` : null, m.alpha ? 'с прозрачностью' : null, m.audio ? 'со звуком' : null].filter(Boolean).join(' · ');
  return (
    <div className="kv" style={{ marginBottom: 10 }}>
      <span className="quiet">Файл</span>
      <select aria-label="Файл медиа" value={m.id} onChange={(e) => model.dispatch([{ type: 'set_layer', shot, layer: layer.id, source: `media:${e.target.value}` }], 'файл слоя')}>
        {doc.media.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      <span className="quiet">Что это</span><span className="small">{facts}</span>
      <span className="quiet">Где</span>
      <span className="small mono" title={m.file} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{isLinkedFile(m.file) ? 'ссылка: ' : 'в проекте: '}{m.file}</span>
      {(missing || err) && <><span className="quiet">⚠</span><span className="small" style={{ color: 'var(--danger, #ff6b6b)' }}>{missing ? 'Файл не найден' : `Не открылся: ${err}`}</span></>}
      <span />
      <button className="small" onClick={() => void model.locateFile(m.file)}>{missing ? 'Найти файл…' : 'Заменить файл…'}</button>
    </div>
  );
}

function LayerPanel({ model, shot, layer }: { model: AppModel; shot: string; layer: LayerT }) {
  const base = `shots/${shot}/layers/${layer.id}`;
  const spec = getSpec('layer', layer.type);
  const kinds = spec?.stack ?? [];
  return (
    <Panel title={layer.name} sub={spec?.label}>
      <div className="kv" style={{ marginBottom: 10 }}>
        <span className="quiet">Название</span><Text label="Название слоя" value={layer.name} onCommit={(v) => model.dispatch([{ type: 'set_layer', shot, layer: layer.id, name: v }])} />
        <span className="quiet">Включён</span><input type="checkbox" aria-label="Слой включён" checked={layer.enabled} onChange={(e) => model.dispatch([{ type: 'set_layer', shot, layer: layer.id, enabled: e.target.checked }])} />
        {layer.type === 'text3d' && <>
          <span className="quiet">Текст берётся</span>
          <select aria-label="Откуда текст" value={layer.source?.startsWith('lyric:') ? (['lyric:line', 'lyric:build'].includes(layer.source) ? layer.source : 'lyric:word') : ''}
            onChange={(e) => model.dispatch([{ type: 'set_layer', shot, layer: layer.id, source: e.target.value || null }], 'источник текста')}>
            <option value="">из поля «Текст»</option>
            <option value="lyric:line">строка песни целиком</option>
            <option value="lyric:build">строка — слова по мере пения</option>
            {layer.source?.startsWith('lyric:') && !['lyric:line', 'lyric:build'].includes(layer.source) && <option value="lyric:word" disabled>одно слово песни</option>}
          </select>
        </>}
      </div>
      {layer.type === 'text3d' && layer.source?.startsWith('lyric:') && !model.doc!.words.length && <p className="quiet small">Слов пока нет — «Текст песни…» на таймлайне.</p>}
      {layer.type === 'emitter' && <button className="primary" style={{ marginBottom: 10 }} onClick={() => model.openParticles(shot, layer.id)}>Редактор частиц…</button>}
      {layer.type === 'media' && <MediaFilePanel model={model} shot={shot} layer={layer} />}
      {layer.type === 'light' && (
        <div className="kv" style={{ marginBottom: 10 }}>
          <span className="quiet">Пресет</span>
          <select aria-label="Пресет света" value="" onChange={(e) => {
            const p = LIGHT_PRESETS.find((x) => x.id === e.target.value);
            if (!p) return;
            // первая лампа пресета ложится на этот слой (позиция остаётся), остальные — новыми слоями
            const [first, ...rest] = p.lights;
            const { position: _pos, ...params } = first!.params;
            model.dispatch([
              ...Object.entries(params).map(([k, v]) => ({ type: 'set_param', target: `${base}/params/${k}`, value: v })),
              ...rest.map((l) => ({ type: 'add_layer', shot, layer: { type: 'light', name: l.name, params: l.params } })),
            ], `пресет света: ${p.name.toLowerCase()}`);
          }}>
            <option value="">— выбрать…</option>
            {LIGHT_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}{p.lights.length > 1 ? ` (+${p.lights.length - 1})` : ''}</option>)}
          </select>
        </div>
      )}
      <Params model={model} kind="layer" type={layer.type} base={base} params={layer.params} skip={[
        ...(layer.type === 'text3d' && layer.source?.startsWith('lyric:') ? ['text'] : []),
        ...(layer.type === 'text3d' && layer.params.geometry?.value !== 'extruded' ? ['extrude', 'bevel', 'bevelShape'] : []),
        ...(layer.type === 'light' ? LIGHT_SKIP[String(layer.params.kind?.value ?? 'point')] ?? [] : []),
        ...(layer.type === 'environment' ? ['hdri'] : []),
      ]} before={layer.type === 'environment' ? <HdriRow model={model} base={base} value={String(layer.params.hdri?.value ?? '')} /> : null} />
      {kinds.includes('material') && <MaterialSection model={model} base={base} layer={layer} />}
      {kinds.some((k) => k !== 'effect' && k !== 'material') && (
        <div className="section">
          <div className="label">{layer.type === 'emitter' ? 'Модули' : 'Аниматоры'}</div>
          {layer.stack.map((it, i) => {
            const kind = kinds.find((k) => getSpec(k, it.type)) ?? 'effect';
            return kind === 'effect' || kind === 'material' ? null : <StackItem key={it.id} model={model} target={base} item={it} kind={kind} layerType={layer.type} index={i} total={layer.stack.length} />;
          })}
          <Picker label="Добавить в стек" text={layer.type === 'emitter' ? '+ модуль…' : '+ аниматор…'} items={itemsOf(kinds.filter((k) => k !== 'effect' && k !== 'material'))}
            onPick={(type) => model.dispatch([{ type: 'add_stack', target: base, item: { type } }], 'стек')} />
        </div>
      )}
      {kinds.includes('effect') && <EffectsSection model={model} target={base} items={layer.stack.filter((it) => getSpec('effect', it.type) && !getSpec('animator', it.type) && !getSpec('module', it.type))} all={layer.stack} title="Эффекты" where={layer.name} />}
    </Panel>
  );
}

export function StackItem({ model, target, item, kind, layerType, index, total, defaultOpen = false, up, down, picked, onPick }: {
  model: AppModel; target: string; item: InstanceT; kind: NodeKind; layerType?: string; index?: number; total?: number; defaultOpen?: boolean;
  /** Куда двигать стрелками (индексы во всём стеке); по умолчанию — соседние места. */
  up?: number | null; down?: number | null;
  /** Отметка для «Сохранить как пресет». */
  picked?: boolean; onPick?: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const spec = getSpec(kind, item.type);
  const upTo = up !== undefined ? up : index !== undefined && index > 0 ? index - 1 : null;
  const downTo = down !== undefined ? down : index !== undefined && index < total! - 1 ? index + 1 : null;
  const note = kind === 'effect' && item.type === 'echo' ? 'Эхо складывает копии слоя из прошлого до остальных эффектов.'
    : kind === 'effect' && item.type === 'blur' && layerType && item.params.byDepth?.value === true ? '«По глубине» работает в посте шота и на корректирующем слое.' : null;
  void layerType;
  return (
    <div className={`stack-item ${picked ? 'picked' : ''}`} data-item={item.type}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <label className="row">
          {onPick && <input type="checkbox" className="pick" aria-label={`Отметить ${spec?.label ?? item.type} для пресета`} title="Отметить для пресета" checked={!!picked} onChange={(e) => onPick(e.target.checked)} />}
          <button className={`ico ${item.enabled ? '' : 'off'}`} aria-label="Включить" aria-pressed={item.enabled} title={item.enabled ? 'Выключить' : 'Включить'} onClick={() => model.dispatch([{ type: 'set_stack', target, item: item.id, enabled: !item.enabled }])}>⏻</button>
          <span>{spec?.label ?? item.type}</span>
        </label>
        <span className="row">
          {index !== undefined && <>
            <button className="ghost small" aria-label="Выше в стеке" title="Модули и эффекты работают сверху вниз" disabled={upTo === null} onClick={() => upTo !== null && model.dispatch([{ type: 'move_stack', target, item: item.id, index: upTo }])}>↑</button>
            <button className="ghost small" aria-label="Ниже в стеке" disabled={downTo === null} onClick={() => downTo !== null && model.dispatch([{ type: 'move_stack', target, item: item.id, index: downTo }])}>↓</button>
          </>}
          <button className="ghost small" onClick={() => setOpen(!open)}>{open ? '▴' : '▾'}</button><button className="ghost small" aria-label="Удалить" onClick={() => model.dispatch([{ type: 'remove_stack', target, item: item.id }])}>✕</button>
        </span>
      </div>
      {open && <div style={{ marginTop: 6 }}>
        {note && <p className="quiet small" style={{ marginTop: 0 }}>{note}</p>}
        <Params model={model} kind={kind} type={item.type} base={`${target}/${target.includes('/layers/') ? 'stack' : 'post'}/${item.id}`} params={item.params} />
      </div>}
    </div>
  );
}

/** Эффекты объекта или поста: список по порядку, «+ Эффект» (окно с превью и пресетами), отметки → «Сохранить как пресет». */
function EffectsSection({ model, target, items, all, title, where }: { model: AppModel; target: string; items: InstanceT[]; all?: InstanceT[]; title: string; where: string }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [naming, setNaming] = useState<string | null>(null);
  const stack = all ?? items;
  const sel = items.filter((it) => picked.has(it.id));
  const save = () => {
    const presetItems = sel.map((it) => ({ type: it.type, params: Object.fromEntries(Object.entries(it.params).map(([k, p]) => [k, p.value])) }));
    model.saveFxPreset(naming ?? '', presetItems);
    setNaming(null);
    setPicked(new Set());
  };
  return (
    <div className="section fx-section">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="label" style={{ margin: 0 }}>{title}{items.length ? ` · ${items.length}` : ''}</div>
        <button className="primary small" aria-label={`Добавить эффект: ${where}`} onClick={() => { model.fxBrowser = { target, title: where }; model.changed(); }}>+ Эффект</button>
      </div>
      {(items.length > 0 || model.animationClip?.kind === 'stack') && <select className="small" aria-label="Буфер эффектов" value="" onChange={(e) => {
        if (e.target.value === 'copy') model.copyStack(target, sel.length ? sel : items);
        if (e.target.value === 'paste') model.pasteStack(target);
      }}>
        <option value="">Буфер эффектов…</option>
        <option value="copy" disabled={!items.length}>{sel.length ? 'Копировать отмеченные эффекты' : 'Копировать стек эффектов'}</option>
        <option value="paste" disabled={model.animationClip?.kind !== 'stack'}>Вставить эффекты</option>
      </select>}
      {!items.length && <p className="quiet small">Эффектов нет. Работают сверху вниз; пресеты — в окне «+ Эффект».</p>}
      {items.map((it, i) => {
        const at = stack.indexOf(it);
        return <StackItem key={it.id} model={model} target={target} item={it} kind="effect" layerType={target.includes('/layers/') ? 'layer' : undefined}
          index={at} total={stack.length} up={i > 0 ? stack.indexOf(items[i - 1]!) : null} down={i < items.length - 1 ? stack.indexOf(items[i + 1]!) : null}
          picked={picked.has(it.id)} onPick={(on) => { const n = new Set(picked); on ? n.add(it.id) : n.delete(it.id); setPicked(n); }} />;
      })}
      {sel.length > 0 && (naming === null
        ? <button className="small" onClick={() => setNaming(sel.length > 1 ? 'Мой набор' : (getSpec('effect', sel[0]!.type)?.label ?? 'Мой пресет'))}>☆ Сохранить как пресет ({sel.length})</button>
        : <div className="row" style={{ gap: 6 }}>
            <input autoFocus aria-label="Название пресета" value={naming} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') save(); if (e.key === 'Escape') setNaming(null); }} />
            <button className="primary small" onClick={save}>Сохранить</button>
            <button className="ghost small" onClick={() => setNaming(null)}>Отмена</button>
          </div>)}
    </div>
  );
}

function AudioPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, tr = doc.audio.find((a) => a.id === id)!;
  const sp = clipSpan(tr, model.fileDur(tr.file));
  const st = model.analysis[id];
  const a = tr.analysis;
  return (
    <Panel title={tr.name} sub="аудиоклип">
      <div className="kv">
        <span className="quiet">Роль</span>
        <select aria-label="Роль" value={tr.role} onChange={(e) => model.dispatch([{ type: 'set_audio', clip: id, role: e.target.value }])}><option value="music">музыка</option><option value="sfx">SFX</option><option value="voice">голос</option></select>
        <span className="quiet">Дорожка</span>
        <select aria-label="Дорожка" value={tr.track} onChange={(e) => model.moveAudioClip(id, sp.a, e.target.value)}>{doc.audioTracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <span className="quiet">Начало, с</span><Num label="Начало клипа" value={sp.a} step={0.01} onCommit={(v) => model.moveAudioClip(id, v, tr.track)} />
        <span className="quiet">Обрезка начала, с</span><Num label="Обрезка начала" value={tr.in} step={0.01} min={0} onCommit={(v) => model.trimAudioClip(id, 'in', tr.offset + v)} />
        <span className="quiet">Длина, с</span><Num label="Длина аудиоклипа" value={Number.isFinite(sp.b) ? sp.b - sp.a : 0} step={0.01} min={0.05} onCommit={(v) => model.trimAudioClip(id, 'out', sp.a + v)} />
        <span className="quiet">Появление, с</span><Num label="Появление" value={tr.fadeIn} step={0.05} min={0} onCommit={(v) => model.fadeAudioClip(id, 'in', v)} />
        <span className="quiet">Затухание, с</span><Num label="Затухание" value={tr.fadeOut} step={0.05} min={0} onCommit={(v) => model.fadeAudioClip(id, 'out', v)} />
        <span className="quiet">Громкость</span><Num label="Громкость" value={tr.gain} step={0.05} min={0} max={4} onCommit={(v) => model.dispatch([{ type: 'set_audio', clip: id, gain: v }])} />
        <span className="quiet">Без звука</span><input type="checkbox" aria-label="Без звука" checked={tr.muted} onChange={(e) => model.dispatch([{ type: 'set_audio', clip: id, muted: e.target.checked }])} />
      </div>
      <p className="quiet small">На таймлайне: тяни клип — сдвинуть (и на другую дорожку), края — обрезать, кружки сверху — появление и затухание, S — разрезать в плейхеде.</p>
      <div className="section">
        <h3>Анализ</h3>
        <p className="quiet small" style={{ marginTop: -4 }}>Запускается только вручную — для SFX обычно не нужен.</p>
        <button className="primary" disabled={st?.status === 'running' || !tr.file || !model.audio.has(tr.file)} onClick={() => void model.analyze(id)}>{st?.status === 'running' ? 'Анализ…' : a ? 'Анализировать заново' : 'Анализ аудио…'}</button>
        {a && (
          <div style={{ marginTop: 10 }}>
            <div className="kv small">
              <span className="quiet">Темп</span><span className="row" style={{ gap: 4 }}><span className="mono">{a.bpm} BPM</span>
                {/* 86 и 172, 70 и 140 по ударам часто неотличимы — темп вдвое быстрее или медленнее одной кнопкой */}
                {([[2, '×2', 'Темп вдвое быстрее'], [0.5, '÷2', 'Темп вдвое медленнее']] as const).map(([k, txt, title]) => (
                  <button key={txt} className="ghost small" title={title} aria-label={title} disabled={a.bpm * k < 20 || a.bpm * k > 400}
                    onClick={() => model.dispatch([
                      { type: 'set_analysis', clip: id, analysis: { ...a, bpm: Math.round(a.bpm * k * 100) / 100 } },
                      ...(doc.grid.source === id ? [{ type: 'apply_analysis_grid', clip: id }] : []),
                    ], k === 2 ? 'темп ×2' : 'темп ÷2')}>{txt}</button>
                ))}
              </span>
              <span className="quiet">Первая доля</span><span className="mono">{formatTime(a.downbeat + tr.offset)}</span>
              <span className="quiet">Удары</span><span>бочка {a.onsets.kick.length} · бас {a.onsets.bass?.length ?? 0} · снейр {a.onsets.snare.length} · хэты {a.onsets.hat.length}</span>
              <span className="quiet">Части</span><span>{a.sections.length}</span>
              {st?.result && <><span className="quiet">Уверенность</span><span>{Math.round(st.result.confidence * 100)} %</span></>}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className={doc.grid.source === id ? 'on' : ''} disabled={doc.grid.source === id} onClick={() => model.dispatch([{ type: 'apply_analysis_grid', clip: id }], 'сетка из анализа')}>{doc.grid.source === id ? 'Сетка из этого клипа' : 'Взять сетку из анализа'}</button>
              <button className="ghost" onClick={() => model.dispatch([{ type: 'set_analysis', clip: id, analysis: null }], 'сброс анализа')}>Сбросить</button>
            </div>
            <AutoMarkers model={model} id={id} />
            <Sensitivity model={model} id={id} busy={st?.status === 'running'} />
            <p className="quiet small">На полосах ударов под дорожкой: клик — добавить удар, перетаскивание — сдвинуть, Alt+клик или правый клик — удалить.</p>
          </div>
        )}
      </div>
    </Panel>
  );
}

/** Аудиодорожка: имя, громкость и mute — для всех клипов на ней (и в экспорте); порядок; удалить. */
function VideoTrackPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, vt = doc.videoTracks.find((t) => t.id === id)!;
  const index = doc.videoTracks.indexOf(vt);
  const shots = doc.shots.filter((c) => c.track === id).length;
  return (
    <Panel title={vt.name} sub="видеодорожка">
      <div className="kv">
        <span className="quiet">Имя</span>
        <input key={vt.name} aria-label="Имя видеодорожки" defaultValue={vt.name} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== vt.name) model.dispatch([{ type: 'set_video_track', track: id, name: v }], 'имя дорожки'); }} />
        <span className="quiet">Скрыть</span><input type="checkbox" aria-label="Скрыть видеодорожку" checked={vt.hidden} onChange={(e) => model.dispatch([{ type: 'set_video_track', track: id, hidden: e.target.checked }], 'скрыть дорожку')} />
        <span className="quiet">Solo</span><input type="checkbox" aria-label="Solo видеодорожки" checked={model.videoSolo.has(id)} onChange={() => model.toggleVideoSolo(id)} />
        <span className="quiet">Замок</span><input type="checkbox" aria-label="Замок видеодорожки" checked={vt.locked} onChange={(e) => model.dispatch([{ type: 'set_video_track', track: id, locked: e.target.checked }], 'замок дорожки')} />
      </div>
      <p className="quiet small">Шотов на дорожке: {shots}. Верхние дорожки ложатся поверх нижних с прозрачным фоном; прозрачность и режим наложения — у каждого шота. Solo — только для просмотра; «скрыть» — и в экспорте. Замок не даёт менять шоты дорожки ни тебе, ни Claude.</p>
      <div className="row">
        <button className="ghost" disabled={index === doc.videoTracks.length - 1} onClick={() => model.dispatch([{ type: 'move_video_track', track: id, index: index + 1 }], 'дорожка выше')}>↑ Выше</button>
        <button className="ghost" disabled={index === 0} onClick={() => model.dispatch([{ type: 'move_video_track', track: id, index: index - 1 }], 'дорожка ниже')}>↓ Ниже</button>
        <button className="ghost" disabled={doc.videoTracks.length < 2} title={doc.videoTracks.length < 2 ? 'Последнюю видеодорожку удалить нельзя' : undefined}
          onClick={() => { if (model.dispatch([{ type: 'remove_video_track', track: id, withShots: true }], 'удалить видеодорожку')) model.select(null); }}>Удалить{shots ? ` с шотами (${shots})` : ''}</button>
      </div>
    </Panel>
  );
}

function AudioTrackPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, at = doc.audioTracks.find((t) => t.id === id)!;
  const index = doc.audioTracks.indexOf(at);
  const clips = doc.audio.filter((c) => c.track === id).length;
  return (
    <Panel title={at.name} sub="аудиодорожка">
      <div className="kv">
        <span className="quiet">Имя</span>
        <input key={at.name} aria-label="Имя дорожки" defaultValue={at.name} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== at.name) model.dispatch([{ type: 'set_audio_track', track: id, name: v }], 'имя дорожки'); }} />
        <span className="quiet">Громкость</span><Num label="Громкость дорожки" value={at.gain} step={0.05} min={0} max={4} onCommit={(v) => model.dispatch([{ type: 'set_audio_track', track: id, gain: v }], 'громкость дорожки')} />
        <span className="quiet">Без звука</span><input type="checkbox" aria-label="Дорожка без звука" checked={at.muted} onChange={(e) => model.dispatch([{ type: 'set_audio_track', track: id, muted: e.target.checked }], 'mute дорожки')} />
        <span className="quiet">Solo</span><input type="checkbox" aria-label="Solo дорожки" checked={model.audioSolo.has(id)} onChange={() => model.toggleAudioSolo(id)} />
      </div>
      <p className="quiet small">Клипов на дорожке: {clips}. Solo — только для прослушивания, в экспорт не влияет; «без звука» — и в экспорте.</p>
      <div className="row">
        <button className="ghost" disabled={index === 0} onClick={() => model.dispatch([{ type: 'move_audio_track', track: id, index: index - 1 }], 'дорожка выше')}>↑ Выше</button>
        <button className="ghost" disabled={index === doc.audioTracks.length - 1} onClick={() => model.dispatch([{ type: 'move_audio_track', track: id, index: index + 1 }], 'дорожка ниже')}>↓ Ниже</button>
        <button className="ghost" onClick={() => { if (model.dispatch([{ type: 'remove_audio_track', track: id, withClips: true }], 'удалить аудиодорожку')) model.select(null); }}>Удалить{clips ? ` с клипами (${clips})` : ''}</button>
      </div>
    </Panel>
  );
}

/** Метки по ударам или тактам: каждый N-й, на весь клип или только в шоте под плейхедом. Ставятся заново, заменяя прежние такие же. */
function AutoMarkers({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!;
  const [src, setSrc] = useState<AutoMarkerSource>(() => loadPref<AutoMarkerSource>('autoMarkerSrc', 'kick'));
  const [every, setEvery] = useState(1);
  const [range, setRange] = useState<'all' | 'shot'>('all');
  const shot = shotAt(doc, model.time);
  const span = range === 'shot' && shot ? { from: shot.start, to: shot.end - 1e-6 } : {};
  const list = autoMarkers(doc, id, src, { ...span, every });
  const old = existingAuto(doc, src);
  const place = () => {
    const ok = model.dispatch([
      // прежние метки того же вида — долой (то, что к ним привязано, переходит в секунды)
      ...old.filter((m) => range === 'all' || !shot || (resolveTime(timeContext(doc), m.time) >= shot.start && resolveTime(timeContext(doc), m.time) < shot.end)).map((m) => ({ type: 'remove_marker', marker: m.id, detach: true })),
      ...list.map((m) => ({ type: 'add_marker', marker: { time: m.time, name: m.name, color: m.color, kind: 'auto' } })),
    ], `метки: ${AUTO_MARKER_STYLE[src].name.toLowerCase()}`);
    if (ok && list.length > 200) model.toast(`Поставлено ${list.length} меток. Реже — «каждый 4-й»; вернуть как было — Ctrl/Cmd+Z`);
  };
  const allAuto = doc.markers.filter((m) => m.kind === 'auto');
  return (
    <div className="section">
      <h3>Метки из анализа</h3>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        <select aria-label="Метки по" value={src} onChange={(e) => { setSrc(e.target.value as AutoMarkerSource); savePref('autoMarkerSrc', e.target.value); }}>
          <option value="kick">по бочке</option><option value="bass">по басу</option><option value="snare">по снейру</option><option value="bar">по тактам</option>
        </select>
        <select aria-label="Каждый" value={every} onChange={(e) => setEvery(Number(e.target.value))}>
          <option value={1}>каждый</option><option value={2}>каждый 2-й</option><option value={4}>каждый 4-й</option><option value={8}>каждый 8-й</option>
        </select>
        <select aria-label="Где ставить метки" value={range} onChange={(e) => setRange(e.target.value as 'all' | 'shot')}>
          <option value="all">весь клип</option><option value="shot" disabled={!shot}>шот под плейхедом</option>
        </select>
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <button className="primary" disabled={!list.length} onClick={place}>Поставить {list.length}</button>
        {allAuto.length > 0 && <button className="ghost" onClick={() => model.dispatch(allAuto.map((m) => ({ type: 'remove_marker', marker: m.id, detach: true })), 'авто-метки убраны')}>Убрать авто-метки ({allAuto.length})</button>}
      </div>
      <p className="quiet small">К меткам привязываются ключи, шоты и слова — сдвинешь метку, поедут и они. Повторная расстановка заменяет прежние метки того же вида.</p>
    </div>
  );
}

const BANDS = [['kick', 'Бочка', 'var(--kick)'], ['bass', 'Бас', 'var(--bass)'], ['snare', 'Снейр', 'var(--snare)'], ['hat', 'Хэты', 'var(--hat)']] as const;

/** Чувствительность по полосам: правее — больше ударов. Анализ перезапускается, когда отпускаешь ползунок. */
function Sensitivity({ model, id, busy }: { model: AppModel; id: string; busy: boolean }) {
  const saved = model.doc!.audio.find((a) => a.id === id)?.analysis?.sensitivity ?? {};
  const [draft, setDraft] = useState<Record<string, number>>({});
  const commit = (band: string, v: number) => { setDraft({}); if (v !== (saved[band as keyof typeof saved] ?? 0.5)) void model.analyze(id, { [band]: v }); };
  return (
    <div className="section">
      <h3>Чувствительность</h3>
      <div className="kv small">
        {BANDS.map(([band, label, color]) => {
          const v = draft[band] ?? saved[band] ?? 0.5;
          return [
            <span key={band + 'l'} style={{ color }}>{label}</span>,
            <span key={band + 's'} className="row" style={{ gap: 6 }}>
              <input type="range" aria-label={`Чувствительность: ${label}`} min={0} max={1} step={0.05} value={v} disabled={busy}
                onChange={(e) => setDraft({ ...draft, [band]: Number(e.target.value) })}
                onPointerUp={(e) => commit(band, Number((e.target as HTMLInputElement).value))}
                onKeyUp={(e) => commit(band, Number((e.target as HTMLInputElement).value))} />
              <span className="mono" style={{ width: 32 }}>{Math.round(v * 100)}</span>
            </span>,
          ];
        })}
      </div>
    </div>
  );
}

function MarkerPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, m = doc.markers.find((x) => x.id === id)!;
  const t = resolveTime(timeContext(doc), m.time);
  return (
    <Panel title={m.name || 'Метка'} sub="метка">
      <div className="kv">
        <span className="quiet">Название</span><Text label="Название метки" value={m.name} onCommit={(v) => model.dispatch([{ type: 'set_marker', marker: id, name: v }])} />
        <span className="quiet">Время, с</span><Num label="Время метки" value={t} step={0.01} min={0} onCommit={(v) => model.dispatch([{ type: 'set_marker', marker: id, time: { s: v } }])} />
        <span className="quiet">Цвет</span><input type="color" aria-label="Цвет метки" defaultValue={m.color} key={m.color} onBlur={(e) => model.dispatch([{ type: 'set_marker', marker: id, color: e.target.value.toUpperCase() }])} />
      </div>
      <p className="quiet small section">Ключи, шоты и слова можно привязать к метке — тогда они двигаются вместе с ней.</p>
    </Panel>
  );
}

const round = (x: number) => Math.round(x * 10000) / 10000;
export type { ProjectDoc };
