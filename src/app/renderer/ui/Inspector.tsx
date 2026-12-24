import { fxColor } from '../fx-colors.js';
import { Icon as ControlIcon } from './Icons.js';
import { clipSpan } from '../../../core/audio.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getSpec, listSpecs, stackKind, type NodeKind } from '../../../core/registry.js';
import type { InstanceT, LayerT, LocalCompositionT, ProjectDoc, TimeRefT } from '../../../core/schema.js';
import { rangeOf } from '../../../core/range.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { formatTime, rangeEdge, shotAt } from '../timeline-math.js';
import { AUTO_MARKER_STYLE, autoMarkers, existingAuto, type AutoMarkerSource } from '../../../core/auto-markers.js';
import { loadPref, savePref } from '../model.js';
import { itemsOf, Picker, FX_CATEGORY, FX_WORDS } from './Picker.js';
import { tileMatches } from './Library.js';
import { isParticleLayer } from '../particles/editor-state.js';
import { LIGHT_PRESETS } from '../light-presets.js';
import { SHAPE_SKIP, type ShapeKind } from '../../../core/shape.js';
import { MATERIAL_PRESETS } from '../../../core/material-presets.js';
import { BUILTIN_HDRI } from '../render/assets.js';
import { clipLine, dbLabel, dbToGain, DB_FLOOR, DB_MAX, extOf, gainToDb } from '../inspector-math.js';
import { Num, NumField, Params, Popover, Text } from './ParamRows.js';
import { TextPresetBlock } from './TextPresets.js';
import { TEXT_PRESETS } from '../../../core/text/presets.js';
import { isTextAnimator } from '../../../core/text/specs.js';
import { queryAllWindows } from '../host-windows.js';

export { Params, Num, ValueEditor } from './ParamRows.js';

/** Инспектор строится из реестра: любой новый тип слоя или эффекта сразу получает поля. */
export function Inspector({ model }: { model: AppModel }) {
  const doc = model.doc!, s = model.selection;
  // переход к параметру из палитры
  useEffect(() => {
    const p = model.focusPath;
    if (!p) return;
    // инспектор может быть в окне вынесенной панели
    const el = queryAllWindows(`[data-path="${CSS.escape(p)}"]`);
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
    if (composition && layer) return <LayerPanel model={model} shot={model.compositionShot!} layer={layer} />;
    if (composition) return <Panel model={model} crumbs={[{text: composition.name}]} sub={`${composition.kind.toUpperCase()}-композиция`}>
      <div className="section"><div className="label">Настройки композиции</div>
        <label className="composition-setting"><span>Длительность, с</span><Num label="Длительность композиции" value={composition.duration} min={0.01} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, duration: v }], 'длительность композиции')} /></label>
        <label className="composition-setting"><span>Частота кадров, FPS</span><Num label="FPS композиции" value={composition.fps} min={1} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, fps: v }], 'fps композиции')} /></label>
        <label className="composition-setting"><span>Ширина, px</span><Num label="Ширина композиции" value={composition.w} min={16} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, w: Math.round(v) }], 'ширина композиции')} /></label>
        <label className="composition-setting"><span>Высота, px</span><Num label="Высота композиции" value={composition.h} min={16} onCommit={(v) => model.dispatch([{ type: 'set_local_comp', comp: composition.id, h: Math.round(v) }], 'высота композиции')} /></label>
      </div>
      {!!composition.audio?.length && <CompAudio model={model} comp={composition} />}
      <p className="quiet">Выберите объект на локальном таймлайне.</p></Panel>;
  }
  if (s?.kind === 'shot') { const shot = doc.shots.find((x) => x.id === s.id); if (shot) return <ShotPanel model={model} id={shot.id} />; }
  if (s?.kind === 'layer') { const layer = doc.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id); if (layer) return <LayerPanel model={model} shot={s.shot} layer={layer} />; }
  if (s?.kind === 'audio') { const tr = doc.audio.find((a) => a.id === s.id); if (tr) return <AudioPanel model={model} id={tr.id} />; }
  if (s?.kind === 'videoTrack' && doc.videoTracks.some(t => t.id === s.id)) return <VideoTrackPanel model={model} id={s.id} />;
  if (s?.kind === 'audioTrack' && doc.audioTracks.some(t => t.id === s.id)) return <AudioTrackPanel model={model} id={s.id} />;
  if (s?.kind === 'marker') { const m = doc.markers.find((x) => x.id === s.id); if (m) return <MarkerPanel model={model} id={m.id} />; }
  // дорожка карточку в инспекторе не открывает: её настройки — в карточке клипа, а здесь «Главная»
  return <ProjectPanel model={model} />;
}

/** Звук, который лежит в композиции вместе с клипами: играет в её времени, скорость экземпляра меняет и его. */
function CompAudio({ model, comp }: { model: AppModel; comp: LocalCompositionT }) {
  return <div className="group">
    <div className="label">Звук композиции · {comp.audio!.length}</div>
    {comp.audio!.map((c) => <Row key={c.id} label={c.name} title={c.file ?? undefined}>
      <div className="comp-sound">
        <NumField label={`Громкость: ${c.name}`} value={c.gain} step={0.05} min={0} max={4} onCommit={(gain) => model.dispatch([{ type: 'set_local_audio', comp: comp.id, clip: c.id, gain }], 'громкость')} />
        <button className={c.muted ? 'on' : 'ghost'} aria-label={`Без звука: ${c.name}`} aria-pressed={c.muted} onClick={() => model.dispatch([{ type: 'set_local_audio', comp: comp.id, clip: c.id, muted: !c.muted }], c.muted ? 'включить звук' : 'выключить звук')}>M</button>
        <button className="ghost" aria-label={`Удалить звук: ${c.name}`} onClick={() => model.dispatch([{ type: 'remove_local_audio', comp: comp.id, clip: c.id }], 'удалить звук композиции')}><ControlIcon name="close" /></button>
      </div>
    </Row>)}
  </div>;
}

/** Контекст: «Главная › Шот › Слой». Каждый шаг, кроме последнего, — переход вверх. */
function Crumbs({ model, items, sub }: { model: AppModel; items: { text: string; select?: Parameters<AppModel['select']>[0] }[]; sub?: string | undefined }) {
  return (
    <nav className="crumbs" aria-label="Контекст инспектора">
      <ol>
        {items.map((it, i) => {
          const last = i === items.length - 1;
          return (
            <li key={i} aria-current={last ? 'page' : undefined}>
              {last ? <span className="cur" title={it.text}>{it.text}</span> : <button className="ghost" onClick={() => model.select(it.select ?? null)}>{it.text}</button>}
              {!last && <span className="sep" aria-hidden="true">›</span>}
            </li>
          );
        })}
      </ol>
      {sub && <span className="quiet small sub">{sub}</span>}
    </nav>
  );
}

/** Карточка инспектора: контекст сверху, дальше содержимое. */
function Panel({ model, crumbs, sub, children }: { model: AppModel; crumbs: { text: string; select?: Parameters<AppModel['select']>[0] }[]; sub?: string | undefined; children: ReactNode }) {
  return <div className="insp"><Crumbs model={model} items={crumbs} sub={sub} />{children}</div>;
}

/** Строка «подпись слева — значения в сетке» для полей вне параметров документа. */
function Row({ label, children, title, keys }: { label: ReactNode; children: ReactNode; title?: string; keys?: boolean }) {
  // keys — значения встают в ту же колонку, что у параметров (справа остаётся место под ⋯ и ромб)
  return <div className={`prow plain ${keys ? 'keys' : ''}`}><span className="pl" title={title}><span className="pn">{label}</span></span><div className="pv">{children}</div></div>;
}

/** «Главная»: параметры клипа-композиции — кадр, FPS, длительность, вход и выход отрезка — и сетка. */
function ProjectPanel({ model }: { model: AppModel }) {
  const doc = model.doc!, g = doc.grid;
  const src = g.source === 'manual' ? 'вручную' : `из анализа «${doc.audio.find((a) => a.id === g.source)?.name ?? g.source}»`;
  const range = rangeOf(doc);
  const setEdge = (edge: 'in' | 'out', v: number) => {
    const r = rangeEdge(doc, edge, v, false);
    if ('error' in r) return model.toast(r.error, 'error');
    model.dispatch([{ type: 'set_range', range: r }], edge === 'in' ? 'вход отрезка' : 'выход отрезка');
  };
  return (
    <Panel model={model} crumbs={[{ text: 'Главная' }]} sub={model.project?.name}>
      <div className="group">
        <Row label="Кадр" title="Размер кадра, пиксели">
          <div className="vec two">
            <NumField label="Ширина" prefix="W" value={doc.comp.w} step={1} min={16} onCommit={(v) => model.dispatch([{ type: 'set_comp', w: Math.round(v) }], 'размер кадра')} />
            <NumField label="Высота" prefix="H" value={doc.comp.h} step={1} min={16} onCommit={(v) => model.dispatch([{ type: 'set_comp', h: Math.round(v) }], 'размер кадра')} />
          </div>
        </Row>
        <Row label="FPS"><NumField label="FPS" value={doc.comp.fps} step={1} min={1} onCommit={(v) => model.dispatch([{ type: 'set_comp', fps: v }], 'fps')} /></Row>
        <Row label="Длительность"><NumField label="Длина клипа" value={doc.comp.duration} step={0.1} min={0.1} suffix="с" onCommit={(v) => model.setDuration(v)} /></Row>
        <Row label="Вход / выход" title="Отрезок для плеера и экспорта: I / O на таймлайне">
          <div className="vec two">
            <NumField label="Вход отрезка" prefix="от" value={Math.round((range?.a ?? 0) * 100) / 100} step={0.05} min={0} onCommit={(v) => setEdge('in', v)} />
            <NumField label="Выход отрезка" prefix="до" value={Math.round((range?.b ?? doc.comp.duration) * 100) / 100} step={0.05} min={0} onCommit={(v) => setEdge('out', v)} />
          </div>
        </Row>
        {doc.comp.range && <div className="row end"><button className="ghost small" onClick={() => model.dispatch([{ type: 'set_range', range: null }], 'отрезок снят')}>Весь клип</button></div>}
      </div>
      <div className="group">
        <div className="label"><span>Сетка</span> <span className="quiet" style={{ textTransform: 'none', letterSpacing: 0 }}>· {src}</span></div>
        <Row label="BPM"><NumField label="BPM" value={g.bpm} step={0.01} min={20} max={400} onCommit={(v) => model.dispatch([{ type: 'set_grid', bpm: v }], 'BPM')} /></Row>
        <Row label="Первая доля"><NumField label="Первая доля" value={g.downbeat} step={0.001} min={0} suffix="с" onCommit={(v) => model.dispatch([{ type: 'set_grid', downbeat: v }], 'первая доля')} /></Row>
        <Row label="Долей в такте"><NumField label="Долей в такте" value={g.beatsPerBar} step={1} min={1} max={16} onCommit={(v) => model.dispatch([{ type: 'set_grid', beatsPerBar: Math.round(v) }])} /></Row>
        <div className="row" style={{ marginTop: 6 }}>
          <button onClick={() => model.tap()} title="Нажимай в такт: T">Tap tempo · T</button>
          <button onClick={() => model.dispatch([{ type: 'set_grid', downbeat: round(model.time) }], 'первая доля')}>Первая доля = плейхед</button>
        </div>
      </div>
      <p className="quiet small">Выдели шот, слой или аудиоклип на таймлайне, чтобы настроить его здесь.</p>
    </Panel>
  );
}

function ShotPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, shot = doc.shots.find((x) => x.id === id)!;
  const tr = shot.transition;
  const set = (transition: { type: string; dur: number } | null) => model.dispatch([{ type: 'set_transition', shot: id, transition }], 'переход');
  return (
    <Panel model={model} crumbs={[{ text: 'Главная' }, { text: shot.name }]} sub="шот">
      <div className="group">
        <Row label="Название"><Text label="Название шота" value={shot.name} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, name: v }])} /></Row>
        <Row label="Начало"><TimeField model={model} label="Начало" value={shot.start} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, start: v }], 'начало шота')} /></Row>
        <Row label="Конец"><TimeField model={model} label="Конец" value={shot.end} onCommit={(v) => model.dispatch([{ type: 'set_shot', shot: id, end: v }], 'конец шота')} /></Row>
        <Row label="Переход">
          <select aria-label="Переход" value={tr?.type ?? ''} onChange={(e) => set(e.target.value ? { type: e.target.value, dur: tr?.dur ?? 0.3 } : null)}>
            <option value="">— склейка</option>
            {listSpecs('transition').filter((s) => s.type !== 'cut').map((s) => <option key={s.type} value={s.type}>{s.label}</option>)}
          </select>
        </Row>
        {tr && <Row label="Длина перехода"><NumField label="Длина перехода" value={tr.dur} step={0.05} min={0.05} suffix="с" onCommit={(v) => set({ type: tr.type, dur: v })} /></Row>}
      </div>
      <div className="group params">
        <Params model={model} kind="shot" type="shot" base={`shots/${id}`} params={shot.params} />
      </div>
      <div className="group">
        <div className="label">{shot.comp ? 'Композиция' : `Слои · ${shot.layers.length}`}</div>
        {shot.layers.map((l) => <button key={l.id} className="ghost layer-link" onClick={() => model.select({ kind: 'layer', shot: id, id: l.id })}><span>{l.name}</span><span className="quiet">{getSpec('layer', l.type)?.label}</span></button>)}
        {shot.comp && doc.compositions.some((c) => c.id === shot.comp)
          ? <button style={{ marginTop: 6 }} aria-label="Открыть композицию клипа" onClick={() => model.switchComposition(shot.comp)}>Открыть «{doc.compositions.find((c) => c.id === shot.comp)!.name}»</button>
          : <button style={{ marginTop: 6 }} onClick={() => { model.setMode('scene'); }}>Открыть в «Сцене» · Tab</button>}
      </div>
      <EffectsSection model={model} target={`shots/${id}`} items={shot.post} title="Пост шота" where="пост шота" />
    </Panel>
  );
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
  // у плоского текста без материалов раздел свёрнут: он только мешает дойти до эффектов
  const [open, setOpen] = useState(!(flat && !mats.length));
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
      <button className="ghost small sec-head" aria-expanded={open} onClick={() => setOpen(!open)}><ControlIcon name={open ? 'down' : 'right'} size={12} /> Материал{mats.length ? ` · ${mats.length}` : ''}</button>
      {open && flat && <p className="quiet small" style={{ marginTop: 0 }}>Плоский текст рисуется своим шейдером. Материал включит объём (Геометрия → extruded).</p>}
      {open && slots.map(({ slot, title }) => {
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
                {it && <button className="ghost small" aria-label={`Убрать материал: ${title}`} onClick={() => model.dispatch([{ type: 'remove_stack', target: base, item: it.id }], 'материал')}><ControlIcon name="close" /></button>}
              </span>
            </div>
            {!it && <p className="quiet small" style={{ margin: '4px 0 0' }}>{fallback}</p>}
            {it && <div style={{ marginTop: 6 }}>
              <div className="kv" style={{ marginBottom: 6 }}>
                <span className="quiet">Текстура</span>
                <span className="row">
                  <span className="small mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 110 }}>{String(it.params.map?.value || '—').split('/').pop()}</span>
                  <button className="ghost small" onClick={async () => { const rel = await window.innerlight.importAsset(model.project!.dir, 'image'); if (rel) model.dispatch([{ type: 'set_param', target: `${base}/stack/${it.id}/params/map`, value: rel }], 'текстура'); }}>Файл…</button>
                  {it.params.map?.value ? <button className="ghost small" aria-label="Убрать текстуру" onClick={() => model.dispatch([{ type: 'set_param', target: `${base}/stack/${it.id}/params/map`, value: '' }], 'текстура')}><ControlIcon name="close" /></button> : null}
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

/** Параметры, которых у слоя сейчас нет по смыслу: инспектор их прячет, в документе они остаются. */
function layerSkip(layer: LayerT): string[] {
  const v = (name: string) => layer.params[name]?.value;
  switch (layer.type) {
    case 'text3d': return [...(layer.source?.startsWith('lyric:') ? ['text'] : []), ...(v('geometry') !== 'extruded' ? ['extrude', 'bevel', 'bevelShape'] : [])];
    case 'text2d': return [
      ...(layer.source?.startsWith('lyric:') ? ['text'] : []), ...(v('fill') === false ? ['fillColor', 'fillOpacity', 'accentColor'] : []),
      ...(v('stroke') !== true ? ['strokeColor', 'strokeWidth', 'strokeOpacity', 'strokeAlign', 'strokeJoin'] : []),
      ...(v('wrap') === 'none' && v('fit') === 'none' && v('align') !== 'justify' ? ['boxWidth'] : []), ...(v('fit') === 'none' ? ['maxSize'] : []),
    ];
    case 'light': return LIGHT_SKIP[String(v('kind') ?? 'point')] ?? [];
    case 'environment': return ['hdri'];
    case 'shape': return [
      ...SHAPE_SKIP[(v('kind') as ShapeKind | undefined) ?? 'rect'] ?? [],
      ...(v('fill') === false ? ['fillColor', 'fillOpacity'] : []),
      ...(v('stroke') !== true ? ['strokeColor', 'strokeOpacity', ...(v('kind') === 'line' ? [] : ['strokeWidth', 'strokeAlign', 'strokeJoin'])] : []),
    ];
    default: return [];
  }
}

/** Параметры аниматора текста, которые при этих настройках ни на что не влияют (с ключами — видны всегда). */
function animatorSkip(item: InstanceT): string[] {
  if (!isTextAnimator(item.type)) return [];
  const v = (name: string) => item.params[name]?.value, src = String(v('source') ?? v('sync') ?? ''), hide: string[] = [];
  if (src !== 'beat') hide.push('division');
  if (src !== 'markers') hide.push('markers');
  if (src !== 'times') hide.push('times');
  if (!['kick', 'snare', 'hat', 'bass'].includes(src)) hide.push('track');
  if (['start', 'end'].includes(src)) hide.push('per', 'land');
  if (!v('scramble') && !item.params.scramble?.keys.length && !item.params.scramble?.behaviors.length) hide.push('glyphs', 'scrambleRate');
  if (item.type === 'textRange' && v('shape') !== 'square') hide.push('feather');
  return hide.filter((n) => !item.params[n]?.keys.length && !item.params[n]?.behaviors.length);
}

/** Эффекты слоя шота или композиции (base — путь слоя). */
function LayerEffects({ model, base, layer, title }: { model: AppModel; base: string; layer: LayerT; title: string }) {
  if (!getSpec('layer', layer.type)?.stack?.includes('effect')) return null;
  const items = layer.stack.filter((it) => getSpec('effect', it.type) && !getSpec('animator', it.type) && !getSpec('module', it.type));
  return <EffectsSection model={model} target={base} items={items} all={layer.stack} title={title} where={layer.name} />;
}

function LayerPanel({ model, shot, layer }: { model: AppModel; shot: string; layer: LayerT }) {
  const base = model.layerPath(shot, layer.id), comp = model.composition;
  const spec = getSpec('layer', layer.type);
  const kinds = spec?.stack ?? [];
  const shotName = model.doc!.shots.find((x) => x.id === shot)?.name ?? shot;
  const set = (change: Record<string, unknown>, reason?: string) => model.dispatch([model.layerCommand(shot, layer.id, change)], reason);
  const nested = model.nestedOf(layer);
  // композицию нельзя вложить саму в себя: в списке только те, что не содержат открытую
  const reaches = (id: string, to: string): boolean => id === to || (model.doc!.compositions.find((c) => c.id === id)?.layers ?? []).some((l) => { const n = model.nestedOf(l); return !!n && reaches(n, to); });
  return (
    <Panel model={model} crumbs={comp ? [{ text: comp.name, select: null }, { text: layer.name }] : [{ text: 'Главная' }, { text: shotName, select: { kind: 'shot', id: shot } }, { text: layer.name }]} sub={spec?.label}>
      <div className="group">
        <Row keys label="Название"><Text label="Название слоя" value={layer.name} onCommit={(v) => set({ name: v })} /></Row>
        <Row keys label="Включён"><input type="checkbox" aria-label="Слой включён" checked={layer.enabled} onChange={(e) => set({ enabled: e.target.checked })} /></Row>
        {layer.type === 'comp' && <>
          <Row keys label="Композиция">
            <select aria-label="Какая композиция" value={nested ?? ''} onChange={(e) => set({ source: e.target.value ? `comp:${e.target.value}` : null }, 'композиция слоя')}>
              <option value="">— не выбрана</option>
              {model.doc!.compositions.filter((c) => !comp || !reaches(c.id, comp.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Row>
          {nested && <Row keys label=""><button aria-label="Открыть композицию" onClick={() => model.switchComposition(nested)}>Открыть во вкладке</button></Row>}
        </>}
        {(layer.type === 'text3d' || layer.type === 'text2d') && (
          <Row keys label="Текст берётся">
            <select aria-label="Откуда текст" value={layer.source?.startsWith('lyric:') ? (['lyric:line', 'lyric:build'].includes(layer.source) ? layer.source : 'lyric:word') : ''}
              onChange={(e) => set({ source: e.target.value || null }, 'источник текста')}>
              <option value="">из поля «Текст»</option>
              <option value="lyric:line">строка песни целиком</option>
              <option value="lyric:build">строка — слова по мере пения</option>
              {layer.source?.startsWith('lyric:') && !['lyric:line', 'lyric:build'].includes(layer.source) && <option value="lyric:word" disabled>одно слово песни</option>}
            </select>
          </Row>
        )}
      </div>
      {(layer.type === 'text3d' || layer.type === 'text2d') && layer.source?.startsWith('lyric:') && !model.doc!.words.length && <p className="quiet small">Слов пока нет — «Текст песни…» на таймлайне.</p>}
      {layer.type === 'text2d' && <TextPresetBlock model={model} shot={shot} layer={layer} />}
      {isParticleLayer(layer.type) && <button className="primary" style={{ marginBottom: 10 }} onClick={() => model.openParticles(shot, layer.id)}>Редактор частиц…</button>}
      {layer.type === 'light' && (
        <div className="group">
          <Row keys label="Пресет">
            <select aria-label="Пресет света" value="" onChange={(e) => {
              const p = LIGHT_PRESETS.find((x) => x.id === e.target.value);
              if (!p) return;
              // первая лампа пресета ложится на этот слой (позиция остаётся), остальные — новыми слоями
              const [first, ...rest] = p.lights;
              const { position: _pos, ...params } = first!.params;
              model.dispatch([
                ...Object.entries(params).map(([k, v]) => ({ type: 'set_param', target: `${base}/params/${k}`, value: v })),
                ...rest.map((l) => ({ ...(comp ? { type: 'add_local_layer', comp: comp.id } : { type: 'add_layer', shot }), layer: { type: 'light', name: l.name, params: l.params } })),
              ], `пресет света: ${p.name.toLowerCase()}`);
            }}>
              <option value="">— выбрать…</option>
              {LIGHT_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}{p.lights.length > 1 ? ` (+${p.lights.length - 1})` : ''}</option>)}
            </select>
          </Row>
        </div>
      )}
      <div className="group params"><Params key={layer.id} model={model} kind="layer" type={layer.type} base={base} params={layer.params} skip={layerSkip(layer)} before={layer.type === 'environment' ? <HdriRow model={model} base={base} value={String(layer.params.hdri?.value ?? '')} /> : null} /></div>
      {kinds.includes('material') && <MaterialSection model={model} base={base} layer={layer} />}
      {kinds.some((k) => k !== 'effect' && k !== 'material') && (
        <div className="section">
          <div className="label">{layer.type === 'emitter' ? 'Модули' : 'Аниматоры'}</div>
          {layer.stack.map((it, i) => {
            const kind = stackKind(layer.type, it.type) ?? 'effect';
            return kind === 'effect' || kind === 'material' ? null : <StackItem key={it.id} model={model} target={base} item={it} kind={kind} layerType={layer.type} index={i} total={layer.stack.length} />;
          })}
          <Picker label="Добавить в стек" text={layer.type === 'emitter' ? '+ модуль…' : '+ аниматор…'} items={itemsOf(kinds.filter((k) => k !== 'effect' && k !== 'material'), (type) => stackKind(layer.type, type) !== null)}
            onPick={(type) => model.dispatch([{ type: 'add_stack', target: base, item: { type } }], 'стек')} />
        </div>
      )}
      <LayerEffects model={model} base={base} layer={layer} title="Эффекты" />
    </Panel>
  );
}

export function StackItem({ model, target, item, kind, layerType, index, total, defaultOpen = false, up, down, picked, onPick }: {
  model: AppModel; target: string; item: InstanceT; kind: NodeKind; layerType?: string; index?: number; total?: number; defaultOpen?: boolean;
  /** Куда двигать (индексы во всём стеке); по умолчанию — соседние места. */
  up?: number | null; down?: number | null;
  /** Отметка для «Сохранить как пресет». */
  picked?: boolean; onPick?: (on: boolean) => void;
}) {
  const key = `${target}/${item.id}`;
  const open = model.fxOpen.get(key) ?? defaultOpen;
  const setOpen = (v: boolean) => { model.fxOpen.set(key, v); model.changed(); };
  const [menu, setMenu] = useState<{ x: number; top: number; bottom: number } | null>(null);
  const spec = getSpec(kind, item.type);
  const label = spec?.label ?? item.type;
  const preset = TEXT_PRESETS.find((p) => p.id === item.preset?.split('/')[0]);
  const upTo = up !== undefined ? up : index !== undefined && index > 0 ? index - 1 : null;
  const downTo = down !== undefined ? down : index !== undefined && index < total! - 1 ? index + 1 : null;
  const note = kind === 'effect' && item.type === 'echo' ? 'Эхо складывает копии слоя из прошлого до остальных эффектов.'
    : kind === 'effect' && item.type === 'blur' && layerType && item.params.byDepth?.value === true ? '«По глубине» работает в посте шота и на корректирующем слое.' : null;
  const move = (to: number | null) => { if (to !== null) model.dispatch([{ type: 'move_stack', target, item: item.id, index: to }]); };
  return (
    <div className={`fxcard ${open ? 'open' : ''} ${item.enabled ? '' : 'off'} ${picked ? 'picked' : ''} ${kind === 'effect' && model.pickedFx?.endsWith(`/${item.id}`) && model.pickedFx.startsWith(target) ? 'chosen' : ''}`} data-item={item.type} style={kind === 'effect' ? { '--c': fxColor(item.type) } as React.CSSProperties : undefined}>
      <div className="fxhead">
        <button className="fxname" aria-expanded={open} title={open ? 'Свернуть' : 'Развернуть'} onClick={() => setOpen(!open)}>{label}</button>
        {/* переключатель включает и выключает эффект; сворачивание — отдельная кнопка и его не касается */}
        <button className="sw" role="switch" aria-checked={item.enabled} aria-label={`Включён: ${label}`} title={item.enabled ? 'Выключить эффект' : 'Включить эффект'}
          onClick={() => model.dispatch([{ type: 'set_stack', target, item: item.id, enabled: !item.enabled }], item.enabled ? `выключить ${label.toLowerCase()}` : `включить ${label.toLowerCase()}`)}><i /></button>
        <button className="ghost chev" aria-label={`${open ? 'Свернуть' : 'Развернуть'}: ${label}`} aria-expanded={open} title={open ? 'Свернуть параметры' : 'Развернуть параметры'} onClick={() => setOpen(!open)}>
          <ControlIcon name={open ? 'up' : 'down'} size={12} />
        </button>
        <button className="ghost more" aria-label={`Действия: ${label}`} aria-haspopup="menu" aria-expanded={!!menu} title="Порядок, отметка для пресета, удаление"
          onClick={(e) => { if (menu) return setMenu(null); const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right, top: r.top, bottom: r.bottom }); }}><ControlIcon name="more" /></button>
      </div>
      {menu && (
        <Popover anchor={menu} width={232} label={`Действия: ${label}`} onClose={() => setMenu(null)}>
          {(close) => <>
            <button role="menuitem" disabled={upTo === null} onClick={() => { move(upTo); close(); }}><ControlIcon name="up" /> Выше (работает раньше)</button>
            <button role="menuitem" disabled={downTo === null} onClick={() => { move(downTo); close(); }}><ControlIcon name="down" /> Ниже</button>
            {onPick && <button role="menuitem" onClick={() => { onPick(!picked); close(); }}>{picked ? '☆ Снять отметку для пресета' : '☆ Отметить для пресета'}</button>}
            <div className="menu-sep" />
            <button role="menuitem" onClick={() => { model.dispatch([{ type: 'remove_stack', target, item: item.id }], `убрать ${label.toLowerCase()}`); close(); }}>Удалить</button>
          </>}
        </Popover>
      )}
      {open && <div className="fxbody">
        {preset && <p className="quiet small" style={{ marginTop: 0 }} title="При повторном применении пресета значения этого аниматора вернутся к пресету; ваши ключи и поведения останутся">Из пресета «{preset.name}»</p>}
        {note && <p className="quiet small" style={{ marginTop: 0 }}>{note}</p>}
        <Params model={model} kind={kind} type={item.type} base={`${target}/${target.includes('/layers/') ? 'stack' : 'post'}/${item.id}`} params={item.params} skip={animatorSkip(item)} />
      </div>}
    </div>
  );
}

/** Эффекты объекта или поста: список по порядку, в шапке — «+ Эффект» (маленькая панель рядом с кнопкой) и «Создать пресет». */
function EffectsSection({ model, target, items, all, title, where }: { model: AppModel; target: string; items: InstanceT[]; all?: InstanceT[]; title: string; where: string }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [naming, setNaming] = useState<string | null>(null);
  const stack = all ?? items;
  // отмеченные; если ничего не отмечено — все эффекты секции
  const sel = items.filter((it) => picked.has(it.id));
  const toSave = sel.length ? sel : items;
  const save = () => {
    const presetItems = toSave.map((it) => ({ type: it.type, params: Object.fromEntries(Object.entries(it.params).map(([k, p]) => [k, p.value])) }));
    model.saveFxPreset(naming ?? '', presetItems);
    setNaming(null);
    setPicked(new Set());
  };
  const add = (type: string) => model.addEffects(target, [{ type }], getSpec('effect', type)?.label.toLowerCase() ?? 'эффект');
  return (
    <div className="group fx-section">
      <div className="fx-title">
        <div className="fx-h" title={`${title}: эффекты работают сверху вниз`}>{title}{items.length && !sel.length ? <span className="quiet"> · {items.length}</span> : null}</div>
        <Picker label={`Добавить эффект: ${where}`} text="+ Эффект" className="fx-cmd" align="right" items={itemsOf(['effect'], (type) => target.includes('/layers/') || !!getSpec('effect', type)?.fx?.targets.includes('shot-post'))} onPick={add}
          footer={(close) => <button className="ghost small" onClick={() => { close(); model.fxBrowser = { target, title: where }; model.changed(); }}>Превью и пресеты…</button>} />
        <button className="fx-cmd fx-save" disabled={!items.length} aria-label={`Создать пресет${sel.length ? ` (${sel.length})` : ''}`} aria-expanded={naming !== null}
          title={!items.length ? 'Создать пресет: сначала добавь эффект' : sel.length ? `Создать пресет из отмеченных эффектов (${sel.length})` : 'Создать пресет из всех эффектов стека; чтобы взять часть — отметь их в меню «⋯»'}
          onClick={() => setNaming(toSave.length > 1 ? 'Мой набор' : (getSpec('effect', toSave[0]!.type)?.label ?? 'Мой пресет'))}>
          <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.5v7M4 6l3 3 3-3M2 9.5v2h10v-2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <span className="t">Создать пресет</span>{sel.length ? <span className="n">{sel.length}</span> : null}
        </button>
      </div>
      {naming !== null && items.length > 0 && <div className="fx-naming">
        <input autoFocus aria-label="Название пресета" value={naming} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') save(); if (e.key === 'Escape') setNaming(null); }} />
        <button className="fx-cmd" onClick={save}>Сохранить</button>
        <button className="fx-icon" aria-label="Отмена" title="Отмена (Esc)" onClick={() => setNaming(null)}><ControlIcon name="close" size={12} /></button>
      </div>}
      {!items.length && <p className="quiet small">Эффектов нет. Работают сверху вниз.</p>}
      {items.map((it, i) => {
        const at = stack.indexOf(it);
        return <StackItem key={it.id} model={model} target={target} item={it} kind="effect" layerType={target.includes('/layers/') ? 'layer' : undefined}
          index={at} total={stack.length} up={i > 0 ? stack.indexOf(items[i - 1]!) : null} down={i < items.length - 1 ? stack.indexOf(items[i + 1]!) : null}
          picked={picked.has(it.id)} onPick={(on) => { const n = new Set(picked); on ? n.add(it.id) : n.delete(it.id); setPicked(n); }} />;
      })}
    </div>
  );
}

/** Миниатюра клипа: волна файла (или пустая рамка, пока файл не загружен). */
function Wave({ model, file }: { model: AppModel; file: string | null }) {
  const pk = file ? model.audio.peaks(file) : null;
  const W = 76, H = 48;
  if (!pk) return <svg className="thumb" width={W} height={H} aria-hidden="true"><rect x="0.5" y="0.5" width={W - 1} height={H - 1} rx="5" fill="none" stroke="var(--line)" /></svg>;
  const bars = 38, per = pk.data.length / bars;
  return (
    <svg className="thumb" width={W} height={H} aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => {
        let m = 0;
        for (let j = Math.floor(i * per); j < Math.min(pk.data.length, Math.ceil((i + 1) * per)); j++) m = Math.max(m, pk.data[j]!);
        const h = Math.max(1.5, Math.min(1, m) * (H - 8));
        return <rect key={i} x={i * 2 + 0.5} y={(H - h) / 2} width="1.2" height={h} fill="var(--accent)" opacity="0.85" />;
      })}
    </svg>
  );
}

/** Подпись кнопки «показать файл» — как называется файловый менеджер системы. */
const finderName = () => (window.innerlight.platform === 'darwin' ? 'Finder' : window.innerlight.platform === 'win32' ? 'Проводнике' : 'папке');

/**
 * Карточка клипа: файл, одна строка о нём и два действия рядом — показать файл в системе и заменить его.
 * Видео, фото и GIF появятся с этапом 17; сейчас клип с файлом — аудиоклип, поэтому строка — формат, частота, каналы, длина.
 */
function ClipCard({ model, id }: { model: AppModel; id: string }) {
  const tr = model.doc!.audio.find((a) => a.id === id)!;
  const facts = model.audio.facts(tr.file);
  return (
    <div className="clipcard">
      <Wave model={model} file={tr.file} />
      <div className="meta">
        <strong className="cname" title={tr.name}>{tr.name}</strong>
        <span className="quiet small cline">{tr.file ? clipLine({ ext: extOf(tr.file), ...facts }) : 'файл не задан'}</span>
      </div>
      <div className="acts">
        <button className="ghost" disabled={!tr.file} title={`Показать файл в ${finderName()}`} onClick={() => model.showClipFile(tr.file)}>Показать в {finderName()}</button>
        <button className="ghost" title="Выбрать другой файл вместо этого; настройки клипа сохранятся" onClick={() => void model.replaceAudioFile(id)}>Заменить</button>
      </div>
    </div>
  );
}

/** Громкость в дБ: 0 дБ — как в файле, −60 и ниже — тишина. В документе остаётся множитель. */
function GainField({ label, gain, onCommit, onPreview }: { label: string; gain: number; onCommit: (g: number) => void; onPreview?: (g: number) => void }) {
  return <NumField label={label} value={gainToDb(gain)} step={0.5} min={DB_FLOOR} max={Math.round(DB_MAX * 100) / 100} suffix="дБ" onCommit={(db) => onCommit(dbToGain(db))} {...(onPreview ? { onPreview: (db: number) => onPreview(dbToGain(db)) } : {})} />;
}

function AudioPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, tr = doc.audio.find((a) => a.id === id)!;
  const sp = clipSpan(tr, model.fileDur(tr.file));
  const st = model.analysis[id];
  const a = tr.analysis;
  const track = doc.audioTracks.find((t) => t.id === tr.track);
  return (
    <Panel model={model} crumbs={[{ text: 'Главная' }, { text: tr.name }]} sub="аудиоклип">
      <ClipCard model={model} id={id} />
      <div className="group">
        <Row label="Роль">
          <select aria-label="Роль" value={tr.role} onChange={(e) => model.dispatch([{ type: 'set_audio', clip: id, role: e.target.value }])}><option value="music">музыка</option><option value="sfx">SFX</option><option value="voice">голос</option></select>
        </Row>
        <Row label="Дорожка"><select aria-label="Дорожка" value={tr.track} onChange={(e) => model.moveAudioClip(id, sp.a, e.target.value)}>{doc.audioTracks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Row>
        <Row label="Начало"><NumField label="Начало клипа" value={sp.a} step={0.01} suffix="с" onCommit={(v) => model.moveAudioClip(id, v, tr.track)} /></Row>
        <Row label="Обрезка"><NumField label="Обрезка начала" value={tr.in} step={0.01} min={0} suffix="с" onCommit={(v) => model.trimAudioClip(id, 'in', tr.offset + v)} /></Row>
        <Row label="Длина"><NumField label="Длина аудиоклипа" value={Number.isFinite(sp.b) ? sp.b - sp.a : 0} step={0.01} min={0.05} suffix="с" onCommit={(v) => model.trimAudioClip(id, 'out', sp.a + v)} /></Row>
        <Row label="Появление"><NumField label="Появление" value={tr.fadeIn} step={0.05} min={0} suffix="с" onCommit={(v) => model.fadeAudioClip(id, 'in', v)} /></Row>
        <Row label="Затухание"><NumField label="Затухание" value={tr.fadeOut} step={0.05} min={0} suffix="с" onCommit={(v) => model.fadeAudioClip(id, 'out', v)} /></Row>
        <Row label="Громкость" title="Усиление клипа в дБ; 0 дБ — как в файле"><GainField label="Громкость" gain={tr.gain} onCommit={(g) => model.dispatch([{ type: 'set_audio', clip: id, gain: g }], 'громкость клипа')} /></Row>
        <Row label="Без звука"><input type="checkbox" aria-label="Без звука" checked={tr.muted} onChange={(e) => model.dispatch([{ type: 'set_audio', clip: id, muted: e.target.checked }])} /></Row>
      </div>
      {track && <TrackSection model={model} id={track.id} />}
      <p className="quiet small">На таймлайне: тяни клип — сдвинуть (и на другую дорожку), края — обрезать, кружки сверху — появление и затухание, S — разрезать в плейхеде.</p>
      <div className="group">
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

/**
 * Настройки дорожки клипа — внутри карточки клипа (карточки дорожки в инспекторе нет): имя, громкость в дБ, mute, solo, порядок, удаление.
 * Касаются всех клипов на дорожке (и экспорта).
 */
function TrackSection({ model, id }: { model: AppModel; id: string }) {
  const [open, setOpen] = useState(false);
  const doc = model.doc!, at = doc.audioTracks.find((t) => t.id === id)!;
  const index = doc.audioTracks.indexOf(at);
  const clips = doc.audio.filter((c) => c.track === id).length;
  return (
    <div className="group tracksec">
      <button className="ghost sec-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>Дорожка «{at.name}»</span><span className="quiet small">{clips} {clips === 1 ? 'клип' : 'клипов'} · {dbLabel(at.gain)}{at.muted ? ' · без звука' : ''}</span>
      </button>
      {open && <>
        <Row label="Имя">
          <input key={at.name} aria-label="Имя дорожки" defaultValue={at.name} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
            onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== at.name) model.dispatch([{ type: 'set_audio_track', track: id, name: v }], 'имя дорожки'); }} />
        </Row>
        <Row label="Громкость"><GainField label="Громкость дорожки" gain={at.gain} onCommit={(g) => model.dispatch([{ type: 'set_audio_track', track: id, gain: g }], 'громкость дорожки')} /></Row>
        <Row label="Без звука"><input type="checkbox" aria-label="Дорожка без звука" checked={at.muted} onChange={(e) => model.dispatch([{ type: 'set_audio_track', track: id, muted: e.target.checked }], 'mute дорожки')} /></Row>
        <Row label="Solo"><input type="checkbox" aria-label="Solo дорожки" checked={model.audioSolo.has(id)} onChange={() => model.toggleAudioSolo(id)} /></Row>
        <p className="quiet small">Solo — только для прослушивания, в экспорт не влияет; «без звука» — и в экспорте.</p>
        <div className="row">
          <button className="ghost" disabled={index === 0} onClick={() => model.dispatch([{ type: 'move_audio_track', track: id, index: index - 1 }], 'дорожка выше')}><ControlIcon name="up" /> Выше</button>
          <button className="ghost" disabled={index === doc.audioTracks.length - 1} onClick={() => model.dispatch([{ type: 'move_audio_track', track: id, index: index + 1 }], 'дорожка ниже')}><ControlIcon name="down" /> Ниже</button>
          <button className="ghost" onClick={() => { if (clips && !window.confirm('Удалить непустую дорожку вместе с её содержимым? Это действие можно отменить.')) return; if (model.dispatch([{ type: 'remove_audio_track', track: id, withClips: true }], 'удалить аудиодорожку')) model.select(null); }}>Удалить{clips ? ` с клипами (${clips})` : ''}</button>
        </div>
      </>}
    </div>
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
    <div className="group">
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
    <div className="group">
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
    <Panel model={model} crumbs={[{ text: 'Главная' }, { text: m.name || 'Метка' }]} sub="метка">
      <div className="group">
        <Row label="Название"><Text label="Название метки" value={m.name} onCommit={(v) => model.dispatch([{ type: 'set_marker', marker: id, name: v }])} /></Row>
        <Row label="Время"><NumField label="Время метки" value={t} step={0.01} min={0} suffix="с" onCommit={(v) => model.dispatch([{ type: 'set_marker', marker: id, time: { s: v } }])} /></Row>
        <Row label="Цвет"><input type="color" aria-label="Цвет метки" defaultValue={m.color} key={m.color} onBlur={(e) => model.dispatch([{ type: 'set_marker', marker: id, color: e.target.value.toUpperCase() }])} /></Row>
      </div>
      <p className="quiet small">Ключи, шоты и слова можно привязать к метке — тогда они двигаются вместе с ней.</p>
    </Panel>
  );
}

const round = (x: number) => Math.round(x * 10000) / 10000;
export type { ProjectDoc };

/** Стек выбранного слоя или пост выбранного шота в отдельной панели. */
export function EffectsPanel({ model }: { model: AppModel }) {
  const selection = model.selection;
  const doc = model.doc!;
  if (model.activeComposition) {
    const comp = doc.compositions.find((c) => c.id === model.activeComposition);
    const layer = selection?.kind === 'layer' ? comp?.layers.find((l) => l.id === selection.id) : undefined;
    if (comp && layer) return <LayerEffects model={model} base={`compositions/${comp.id}/layers/${layer.id}`} layer={layer} title="Стек эффектов" />;
    if (comp) return <EffectsSection model={model} target={`compositions/${comp.id}`} items={comp.post} title="Стек эффектов" where={`пост «${comp.name}»`} />;
  }
  if (selection?.kind === 'shot') {
    const shot = doc.shots.find((item) => item.id === selection.id);
    if (shot) return <EffectsSection model={model} target={`shots/${shot.id}`} items={shot.post} title="Стек эффектов" where="пост шота" />;
  }
  if (selection?.kind === 'layer') {
    const layer = doc.shots.find((shot) => shot.id === selection.shot)?.layers.find((item) => item.id === selection.id);
    if (layer && getSpec('layer', layer.type)?.stack?.includes('effect')) return <LayerEffects model={model} base={`shots/${selection.shot}/layers/${layer.id}`} layer={layer} title="Стек эффектов" />;
  }
  return <p className="quiet">Выберите шот или слой с поддержкой эффектов.</p>;
}

/** Время в своей привязке: секунды, доли или метка со сдвигом. Переключатель единиц сохраняет момент. */


function VideoTrackPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, vt = doc.videoTracks.find((t) => t.id === id)!;
  const index = doc.videoTracks.indexOf(vt);
  const shots = doc.shots.filter((c) => c.track === id).length;
  return (
    <Panel model={model} crumbs={[{text: vt.name}]} sub="видеодорожка">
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
        <button className="ghost" disabled={index === doc.videoTracks.length - 1} onClick={() => model.dispatch([{ type: 'move_video_track', track: id, index: index + 1 }], 'дорожка выше')}><ControlIcon name="up" /> Выше</button>
        <button className="ghost" disabled={index === 0} onClick={() => model.dispatch([{ type: 'move_video_track', track: id, index: index - 1 }], 'дорожка ниже')}><ControlIcon name="down" /> Ниже</button>
        <button className="ghost" disabled={doc.videoTracks.length < 2} title={doc.videoTracks.length < 2 ? 'Последнюю видеодорожку удалить нельзя' : undefined}
          onClick={() => { if (shots && !window.confirm('Удалить непустую дорожку вместе с её содержимым? Это действие можно отменить.')) return; if (model.dispatch([{ type: 'remove_video_track', track: id, withShots: true }], 'удалить видеодорожку')) model.select(null); }}>Удалить{shots ? ` с шотами (${shots})` : ''}</button>
      </div>
    </Panel>
  );
}

function AudioTrackPanel({ model, id }: { model: AppModel; id: string }) {
  const doc = model.doc!, at = doc.audioTracks.find((t) => t.id === id)!;
  const index = doc.audioTracks.indexOf(at);
  const clips = doc.audio.filter((c) => c.track === id).length;
  return (
    <Panel model={model} crumbs={[{text: at.name}]} sub="аудиодорожка">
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
        <button className="ghost" disabled={index === 0} onClick={() => model.dispatch([{ type: 'move_audio_track', track: id, index: index - 1 }], 'дорожка выше')}><ControlIcon name="up" /> Выше</button>
        <button className="ghost" disabled={index === doc.audioTracks.length - 1} onClick={() => model.dispatch([{ type: 'move_audio_track', track: id, index: index + 1 }], 'дорожка ниже')}><ControlIcon name="down" /> Ниже</button>
        <button className="ghost" onClick={() => { if (model.dispatch([{ type: 'remove_audio_track', track: id, withClips: true }], 'удалить аудиодорожку')) model.select(null); }}>Удалить{clips ? ` с клипами (${clips})` : ''}</button>
      </div>
    </Panel>
  );
}

