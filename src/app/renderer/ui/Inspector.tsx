import { useState, type ReactNode } from 'react';
import { evaluateParam, evalContext } from '../../../core/evaluate.js';
import { getSpec, isAnimatable, listSpecs, type NodeKind, type ParamSpec } from '../../../core/registry.js';
import type { InstanceT, LayerT, ParamT, ProjectDoc, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { formatTime } from '../timeline-math.js';

/** Инспектор строится из реестра: любой новый тип слоя или эффекта сразу получает поля. */
export function Inspector({ model }: { model: AppModel }) {
  const doc = model.doc!, s = model.selection;
  if (s?.kind === 'shot') { const shot = doc.shots.find((x) => x.id === s.id); if (shot) return <ShotPanel model={model} id={shot.id} />; }
  if (s?.kind === 'layer') { const layer = doc.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id); if (layer) return <LayerPanel model={model} shot={s.shot} layer={layer} />; }
  if (s?.kind === 'audio') { const tr = doc.audio.find((a) => a.id === s.id); if (tr) return <AudioPanel model={model} id={tr.id} />; }
  if (s?.kind === 'marker') { const m = doc.markers.find((x) => x.id === s.id); if (m) return <MarkerPanel model={model} id={m.id} />; }
  return <ProjectPanel model={model} />;
}

function Num({ value, onCommit, step = 0.01, min, max, label }: { value: number; onCommit: (v: number) => void; step?: number; min?: number; max?: number; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = Number(draft.replace(',', '.'));
    setDraft(null);
    if (Number.isFinite(v) && v !== value) onCommit(v);
  };
  return (
    <input type="number" aria-label={label} step={step} min={min} max={max}
      value={draft ?? String(Math.round(value * 1000) / 1000)}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(null); }} />
  );
}

function Text({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { if (draft !== null && draft !== value) onCommit(draft); setDraft(null); };
  return <input type="text" aria-label={label} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

function ValueEditor({ spec, value, onCommit, label }: { spec: ParamSpec; value: ValueT; onCommit: (v: ValueT) => void; label: string }) {
  switch (spec.type) {
    case 'number': return <Num label={label} value={Number(value)} min={spec.min} max={spec.max} step={spec.step ?? 0.01} onCommit={onCommit} />;
    case 'vec2': case 'vec3': {
      const arr = (Array.isArray(value) ? value : spec.default) as number[];
      return <div className={`vec ${spec.type === 'vec2' ? 'two' : ''}`}>{arr.map((x, i) => <Num key={i} label={`${label} ${'XYZ'[i]}`} value={x} onCommit={(v) => onCommit(arr.map((y, j) => (j === i ? v : y)))} />)}</div>;
    }
    case 'color': return <input type="color" aria-label={label} defaultValue={String(value)} key={String(value)} onBlur={(e) => e.target.value.toUpperCase() !== String(value).toUpperCase() && onCommit(e.target.value.toUpperCase())} />;
    case 'bool': return <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onCommit(e.target.checked)} />;
    case 'enum': return <select aria-label={label} value={String(value)} onChange={(e) => onCommit(e.target.value)}>{(spec.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}</select>;
    case 'text': return <Text label={label} value={String(value)} onCommit={onCommit} />;
    default: return <span className="mono small quiet">{Array.isArray(value) ? value.join(', ') || '—' : String(value)}</span>;
  }
}

/**
 * Поле параметра. Если у параметра есть ключи, правка ставит ключ в текущем моменте (как в AE с включённым секундомером);
 * ◆ — поставить ключ в текущем моменте и начать анимацию.
 */
function ParamField({ model, path, name, spec, param }: { model: AppModel; path: string; name: string; spec: ParamSpec; param: ParamT | undefined }) {
  const doc = model.doc!;
  const t = model.time;
  const animated = !!param?.keys.length;
  const shown = param ? (animated ? evaluateParam(evalContext(doc), param, t, path) : param.value) : (spec.default as ValueT);
  const keyHere = param?.keys.find((k) => Math.abs(resolveTime(timeContext(doc), k.time) - t) < 1 / doc.comp.fps / 2);
  const commit = (v: ValueT) => model.dispatch([animated ? { type: 'set_key', target: path, key: { ...(keyHere ? { id: keyHere.id } : {}), time: { s: round(t) }, v } } : { type: 'set_param', target: path, value: v }], spec.label);
  const toggleKey = () => model.dispatch([keyHere ? { type: 'delete_key', target: path, key: keyHere.id } : { type: 'set_key', target: path, key: { time: { s: round(t) }, v: shown } }], 'ключ');
  return (
    <div className="field" title={param?.behaviors.length ? `поведения: ${param.behaviors.map((b) => b.type).join(', ')}` : undefined}>
      {isAnimatable(spec)
        ? <button className={`key ${animated ? 'on' : ''}`} aria-label={keyHere ? 'Убрать ключ' : 'Поставить ключ'} title={keyHere ? 'Убрать ключ в этом моменте' : 'Поставить ключ в этом моменте'} onClick={toggleKey}>{keyHere ? '◆' : '◇'}</button>
        : <span />}
      <span className="name">{spec.label}{param?.behaviors.length ? ' ∿' : ''}</span>
      <ValueEditor spec={spec} value={shown} onCommit={commit} label={spec.label || name} />
    </div>
  );
}

function Params({ model, kind, type, base, params }: { model: AppModel; kind: NodeKind; type: string; base: string; params: Record<string, ParamT> }) {
  const [all, setAll] = useState(false);
  const spec = getSpec(kind, type);
  if (!spec) return <p className="quiet">Неизвестный тип «{type}»</p>;
  const entries = Object.entries(spec.params);
  const main = entries.filter(([, p]) => p.tier === 'main');
  const shown = all || !main.length ? entries : main;
  return (
    <>
      {shown.map(([name, p]) => <ParamField key={name} model={model} path={`${base}/params/${name}`} name={name} spec={p} param={params[name]} />)}
      {main.length > 0 && main.length < entries.length && <button className="ghost small" onClick={() => setAll(!all)}>{all ? 'Только основное ▴' : `Все параметры (${entries.length}) ▾`}</button>}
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
        <span className="quiet">Длина, с</span><Num label="Длина клипа" value={doc.comp.duration} step={0.1} min={0.1} onCommit={(v) => model.dispatch([{ type: 'set_comp', duration: v }], 'длина клипа')} />
        <span className="quiet">Кадров в секунду</span><Num label="FPS" value={doc.comp.fps} step={1} min={1} onCommit={(v) => model.dispatch([{ type: 'set_comp', fps: v }], 'fps')} />
        <span className="quiet">Размер кадра</span>
        <div className="vec two"><Num label="Ширина" value={doc.comp.w} step={1} onCommit={(v) => model.dispatch([{ type: 'set_comp', w: Math.round(v) }])} /><Num label="Высота" value={doc.comp.h} step={1} onCommit={(v) => model.dispatch([{ type: 'set_comp', h: Math.round(v) }])} /></div>
      </div>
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
        <span className="quiet">Начало, с</span><Num label="Начало" value={resolveTime(tc, shot.start)} step={0.01} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, start: { s: v } }])} />
        <span className="quiet">Конец, с</span><Num label="Конец" value={resolveTime(tc, shot.end)} step={0.01} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, end: { s: v } }])} />
        <span className="quiet">Переход в конце</span>
        <select aria-label="Переход" value={tr?.type ?? ''} onChange={(e) => set(e.target.value ? { type: e.target.value, dur: tr?.dur ?? 0.3 } : null)}>
          <option value="">— склейка</option>
          {listSpecs('transition').filter((s) => s.type !== 'cut').map((s) => <option key={s.type} value={s.type}>{s.label}</option>)}
        </select>
        {tr && <><span className="quiet">Длина перехода, с</span><Num label="Длина перехода" value={tr.dur} step={0.05} min={0.05} onCommit={(v) => set({ type: tr.type, dur: v })} /></>}
      </div>
      <div className="section">
        <div className="label">Слои · {shot.layers.length}</div>
        {shot.layers.map((l) => <div key={l.id} className="row small" style={{ justifyContent: 'space-between', marginBottom: 4 }}><span>{l.name}</span><span className="quiet">{getSpec('layer', l.type)?.label}</span></div>)}
        <button style={{ marginTop: 6 }} onClick={() => { model.setMode('scene'); }}>Открыть в «Сцене» · Tab</button>
      </div>
    </Panel>
  );
}

function LayerPanel({ model, shot, layer }: { model: AppModel; shot: string; layer: LayerT }) {
  const base = `shots/${shot}/layers/${layer.id}`;
  const spec = getSpec('layer', layer.type);
  const kinds = spec?.stack ?? [];
  const addable = kinds.flatMap((k) => listSpecs(k).map((s) => ({ kind: k, type: s.type, label: s.label })));
  return (
    <Panel title={layer.name} sub={spec?.label}>
      <div className="kv" style={{ marginBottom: 10 }}>
        <span className="quiet">Название</span><Text label="Название слоя" value={layer.name} onCommit={(v) => model.dispatch([{ type: 'set_layer', shot, layer: layer.id, name: v }])} />
        <span className="quiet">Включён</span><input type="checkbox" aria-label="Слой включён" checked={layer.enabled} onChange={(e) => model.dispatch([{ type: 'set_layer', shot, layer: layer.id, enabled: e.target.checked }])} />
      </div>
      <Params model={model} kind="layer" type={layer.type} base={base} params={layer.params} />
      {kinds.length > 0 && (
        <div className="section">
          <div className="label">Стек</div>
          {layer.stack.map((it) => <StackItem key={it.id} model={model} target={base} item={it} kind={kinds.find((k) => getSpec(k, it.type)) ?? 'effect'} />)}
          <select aria-label="Добавить в стек" value="" onChange={(e) => e.target.value && model.dispatch([{ type: 'add_stack', target: base, item: { type: e.target.value } }], 'стек')}>
            <option value="">+ добавить…</option>
            {addable.map((a) => <option key={`${a.kind}:${a.type}`} value={a.type}>{a.label}</option>)}
          </select>
          {kinds.includes('effect') && <p className="quiet small">Эффекты сохраняются в проекте; в превью они появятся на этапе 6.</p>}
        </div>
      )}
    </Panel>
  );
}

function StackItem({ model, target, item, kind }: { model: AppModel; target: string; item: InstanceT; kind: NodeKind }) {
  const [open, setOpen] = useState(false);
  const spec = getSpec(kind, item.type);
  return (
    <div style={{ marginBottom: 6, padding: 6, border: '1px solid var(--line)', borderRadius: 6 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <label className="row"><input type="checkbox" aria-label="Включить" checked={item.enabled} onChange={(e) => model.dispatch([{ type: 'set_stack', target, item: item.id, enabled: e.target.checked }])} />{spec?.label ?? item.type}</label>
        <span className="row"><button className="ghost small" onClick={() => setOpen(!open)}>{open ? '▴' : '▾'}</button><button className="ghost small" aria-label="Удалить" onClick={() => model.dispatch([{ type: 'remove_stack', target, item: item.id }])}>✕</button></span>
      </div>
      {open && <div style={{ marginTop: 6 }}><Params model={model} kind={kind} type={item.type} base={`${target}/stack/${item.id}`} params={item.params} /></div>}
    </div>
  );
}

function AudioPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, tr = doc.audio.find((a) => a.id === id)!;
  const st = model.analysis[id];
  const a = tr.analysis;
  return (
    <Panel title={tr.name} sub="аудиодорожка">
      <div className="kv">
        <span className="quiet">Роль</span>
        <select aria-label="Роль" value={tr.role} onChange={(e) => model.dispatch([{ type: 'set_audio', track: id, role: e.target.value }])}><option value="music">музыка</option><option value="sfx">SFX</option><option value="voice">голос</option></select>
        <span className="quiet">Сдвиг, с</span><Num label="Сдвиг" value={tr.offset} step={0.01} onCommit={(v) => model.dispatch([{ type: 'set_audio', track: id, offset: v }])} />
        <span className="quiet">Громкость</span><Num label="Громкость" value={tr.gain} step={0.05} min={0} max={4} onCommit={(v) => model.dispatch([{ type: 'set_audio', track: id, gain: v }])} />
        <span className="quiet">Без звука</span><input type="checkbox" aria-label="Без звука" checked={tr.muted} onChange={(e) => model.dispatch([{ type: 'set_audio', track: id, muted: e.target.checked }])} />
      </div>
      <div className="section">
        <h3>Анализ</h3>
        <p className="quiet small" style={{ marginTop: -4 }}>Запускается только вручную — для SFX обычно не нужен.</p>
        <button className="primary" disabled={st?.status === 'running' || !tr.file || !model.audio.has(tr.file)} onClick={() => void model.analyze(id)}>{st?.status === 'running' ? 'Анализ…' : a ? 'Анализировать заново' : 'Анализ аудио…'}</button>
        {a && (
          <div style={{ marginTop: 10 }}>
            <div className="kv small">
              <span className="quiet">Темп</span><span className="mono">{a.bpm} BPM</span>
              <span className="quiet">Первая доля</span><span className="mono">{formatTime(a.downbeat + tr.offset)}</span>
              <span className="quiet">Удары</span><span>бочка {a.onsets.kick.length} · снейр {a.onsets.snare.length} · хэты {a.onsets.hat.length}</span>
              <span className="quiet">Части</span><span>{a.sections.length}</span>
              {st?.result && <><span className="quiet">Уверенность</span><span>{Math.round(st.result.confidence * 100)} %</span></>}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className={doc.grid.source === id ? 'on' : ''} disabled={doc.grid.source === id} onClick={() => model.dispatch([{ type: 'apply_analysis_grid', track: id }], 'сетка из анализа')}>{doc.grid.source === id ? 'Сетка из этой дорожки' : 'Взять сетку из анализа'}</button>
              <button className="ghost" onClick={() => model.dispatch([{ type: 'set_analysis', track: id, analysis: null }], 'сброс анализа')}>Сбросить</button>
            </div>
          </div>
        )}
      </div>
    </Panel>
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
