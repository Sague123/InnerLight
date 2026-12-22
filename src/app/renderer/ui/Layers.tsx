import { useState } from 'react';
import { getSpec } from '../../../core/registry.js';
import type { LayerT, ShotT } from '../../../core/schema.js';
import type { AppModel } from '../model.js';
import { addLayerCommands, compAsShot, LOCAL_TYPES } from '../params.js';
import { itemsOf, Picker } from './Picker.js';
import { Icon, iconKey, TYPE_COLOR, TYPE_NAME } from './type-icons.js';
import { addLayerHere } from '../actions.js';
import { tileMatches } from './Library.js';
import { isParticleLayer } from '../particles/editor-state.js';


/** Шот «Сцены»: выделенный или под плейхедом. */
export function sceneShot(model: AppModel) {
  const doc = model.doc!;
  if (model.activeComposition) {
    const comp = doc.compositions.find((c) => c.id === model.activeComposition);
    if (comp) return compAsShot(doc, comp);
  }
  const s = model.selection;
  // в «Сцене» шот — тот, что под плейхедом; если плейхед вне шотов — выделенный
  const id = model.shotHere()?.shot.id ?? (s?.kind === 'shot' ? s.id : s?.kind === 'layer' ? s.shot : undefined);
  return doc.shots.find((x) => x.id === id);
}

/** Слои открытой композиции: порядок, имя, видимость, solo, дубль, удаление. */
function CompLayers({ model, shot, rename, setRename }: { model: AppModel; shot: ShotT; rename: string | null; setRename: (id: string | null) => void }) {
  const comp = model.doc!.compositions.find((c) => c.id === model.activeComposition)!;
  const run = (cmd: Record<string, unknown>, reason: string) => model.dispatch([{ comp: comp.id, ...cmd }], reason);
  const ref = (l: LayerT) => ({ kind: 'layer' as const, shot: shot.id, id: l.id }), order = shot.layers.map(ref);
  const add = (type: string) => {
    addLayerHere(model, type);
  };
  return <div className="layers" data-area="layers">
    <h3>Объекты композиции</h3>
    <Picker label="Добавить объект" text="+ Объект" items={itemsOf(['layer'], (type) => LOCAL_TYPES[comp.kind].includes(type))} onPick={add} />
    {shot.layers.map((layer, index) => <div key={layer.id} className={`row ${model.isSelected(ref(layer)) ? 'sel' : ''}`} data-layer={layer.id} onContextMenu={(e) => model.openMenu(e, 'layer', ref(layer))}>
      {rename === layer.id
        ? <input aria-label={`Новое имя ${layer.name}`} autoFocus defaultValue={layer.name}
            onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== layer.name) run({ type: 'set_local_layer', layer: layer.id, name }, 'имя объекта'); setRename(null); }}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRename(null); }} />
        : <button className="ghost grow" style={{ textAlign: 'left' }} onClick={(e) => model.pick(ref(layer), model.pickMode(e), order)}
            onDoubleClick={() => { const nested = model.nestedOf(layer); if (nested) model.switchComposition(nested); else if (isParticleLayer(layer.type)) model.openParticles(shot.id, layer.id); else setRename(layer.id); }}
            title={isParticleLayer(layer.type) ? 'Двойной клик — редактор частиц; имя — кнопкой «Aa»' : undefined}>{layer.name}</button>}
      <button className="ghost" aria-label={`Переименовать ${layer.name}`} onClick={() => setRename(layer.id)}>Aa</button>
      <button className={layer.enabled ? 'ghost' : 'on'} aria-label={`Видимость ${layer.name}`} aria-pressed={layer.enabled} onClick={() => run({ type: 'set_local_layer', layer: layer.id, enabled: !layer.enabled }, 'видимость объекта')}><Icon name={layer.enabled ? 'eye' : 'eyeOff'} /></button>
      <button className={model.solo.has(layer.id) ? 'on' : 'ghost'} aria-label={`Solo ${layer.name}`} aria-pressed={model.solo.has(layer.id)} title="Solo только во вьюпорте" onClick={() => model.toggleSolo(layer.id)}><Icon name="solo" /></button>
      <button className="ghost" aria-label={`Дублировать ${layer.name}`} onClick={() => run({ type: 'duplicate_local_layer', layer: layer.id }, 'дублировать объект')}><Icon name="copy" /></button>
      <button className="ghost" aria-label={`Выше ${layer.name}`} disabled={index === 0} onClick={() => run({ type: 'move_local_layer_order', layer: layer.id, index: index - 1 }, 'порядок объектов')}><Icon name="up" /></button>
      <button className="ghost" aria-label={`Ниже ${layer.name}`} disabled={index === shot.layers.length - 1} onClick={() => run({ type: 'move_local_layer_order', layer: layer.id, index: index + 1 }, 'порядок объектов')}><Icon name="down" /></button>
      <button className="ghost" aria-label={`Удалить объект ${layer.name}`} onClick={() => { if (run({ type: 'remove_local_layer', layer: layer.id }, 'удалить объект')) model.select(null); }}><Icon name="close" /></button>
    </div>)}
  </div>;
}

/** Слои шота: видимость (в проекте), solo (только вид), порядок, переименование, дубль, удаление. */
export function Layers({ model }: { model: AppModel }) {
  const shot = sceneShot(model);
  const [rename, setRename] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [types, setTypes] = useState<Set<string>>(new Set());
  if (!shot) return <div><h3>Слои</h3><p className="quiet small">Поставь плейхед в шот или выдели шот на таймлайне.</p></div>;
  if (model.activeComposition) return <CompLayers model={model} shot={shot} rename={rename} setRename={setRename} />;
  const s = model.selection;
  const touched = model.store!.touchedBy('claude');
  /** Последнюю камеру шота удалять нельзя. */
  const canDelete = (rs: { id: string }[]) => {
    const cams = shot.layers.filter((x) => x.type === 'camera');
    return !(cams.length && cams.every((c) => rs.some((r) => r.id === c.id)));
  };
  const visible = shot.layers.filter((l) => (!types.size || types.has(l.type)) && (!q || tileMatches({ name: l.name, mark: TYPE_NAME[l.type] ?? l.type, words: l.type }, q)));
  const order = visible.map((l) => ({ kind: 'layer' as const, shot: shot.id, id: l.id }));
  /** Действие над слоем l касается всех выделенных слоёв, если l среди них; одной записью истории. */
  const targets = (l: LayerT) => model.layerTargets(shot.id, l.id).filter((r) => r.shot === shot.id);
  const nSel = model.selectedLayers.length;
  return (
    <div className="layers" data-area="layers" onContextMenu={(e) => model.openMenu(e, 'layers')}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <button className="ghost" style={{ padding: '2px 4px', fontWeight: 600 }} onClick={() => model.select({ kind: 'shot', id: shot.id })} title="Свойства и пост шота">{shot.name}</button>
        <Picker label="Добавить слой" text="+ Слой" items={itemsOf(['layer'])} onPick={(type) => {
          if (type === 'media') return void model.importMedia(undefined, { t: model.time }, 'frame');
          const { id, commands } = addLayerCommands(model.doc!, shot.id, type, getSpec('layer', type)!.label);
          if (model.dispatch(commands, 'слой')) model.select({ kind: 'layer', shot: shot.id, id });
        }} />
      </div>
      {shot.layers.length > 3 && <input type="search" className="search" aria-label="Поиск слоя" placeholder="Поиск слоя…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setQ(''); }} />}
      <div className="chips type-chips" role="group" aria-label="Фильтр по типу">
        {[...new Set(shot.layers.map((l) => l.type))].map((t) => (
          <button key={t} className={types.has(t) ? 'on' : ''} aria-pressed={types.has(t)} title={`Только: ${TYPE_NAME[t] ?? t}`}
            onClick={() => { const n = new Set(types); n.has(t) ? n.delete(t) : n.add(t); setTypes(n); }}>
            <Icon name={iconKey(t)} color={TYPE_COLOR[t]} size={12} /> {TYPE_NAME[t] ?? t}
          </button>
        ))}
      </div>
      {shot.layers.map((l, i) => {
        if (types.size && !types.has(l.type)) return null;
        if (q && !tileMatches({ name: l.name, mark: TYPE_NAME[l.type] ?? l.type, words: l.type }, q)) return null;
        const sel = model.isSelected({ kind: 'layer', shot: shot.id, id: l.id });
        const color = TYPE_COLOR[l.type] ?? '#8A8F98';
        const hidden = model.hiddenLayers.has(l.id);
        return (
          <div key={l.id} className={`item ${sel ? 'sel' : ''}`} onClick={(e) => { model.pick({ kind: 'layer', shot: shot.id, id: l.id }, model.pickMode(e), order); }} onContextMenu={(e) => model.openMenu(e, 'layer', { kind: 'layer', shot: shot.id, id: l.id })} data-layer={l.id} style={{ borderLeftColor: color }}>
            <span className="tag" title={TYPE_NAME[l.type] ?? l.type}><Icon name={iconKey(l.type, l.params.kind?.value)} color={color} size={16} /></span>
            {rename === l.id
              ? <input type="text" autoFocus aria-label="Имя слоя" defaultValue={l.name} onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => { if (e.target.value && e.target.value !== l.name) model.dispatch([{ type: 'set_layer', shot: shot.id, layer: l.id, name: e.target.value }]); setRename(null); }}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRename(null); }} />
              : <span className="lname" style={{ opacity: l.enabled ? 1 : 0.45 }} onDoubleClick={() => { const nested = model.nestedOf(l); if (nested) model.switchComposition(nested); else if (isParticleLayer(l.type)) model.openParticles(shot.id, l.id); else setRename(l.id); }} title={isParticleLayer(l.type) ? 'Двойной клик — редактор частиц' : 'Двойной клик — переименовать'}>{l.name}</span>}
            <span className="tools" onClick={(e) => e.stopPropagation()}>
              <button className={`ico ${hidden ? 'off' : ''}`} aria-label="Скрыть во вьюпорте" aria-pressed={hidden} title="Скрыть во вьюпорте (в кадр и экспорт попадает)" onClick={() => targets(l).forEach((r) => model.toggleHidden(r.id, !hidden))}><Icon name={hidden ? 'eyeOff' : 'eye'} size={13} /></button>
              <button className={`ico ${l.enabled ? '' : 'off'}`} aria-label="Видимость" aria-pressed={!l.enabled} title={l.enabled ? 'Выключить слой (из кадра и экспорта)' : 'Включить слой'} onClick={() => { const ts = targets(l); model.dispatch(ts.map((r) => ({ type: 'set_layer', shot: shot.id, layer: r.id, enabled: !l.enabled })), ts.length > 1 ? `слои: ${l.enabled ? 'выключить' : 'включить'} (${ts.length})` : undefined); }}><Icon name="power" size={13} /></button>
              <button className={`ico ${model.solo.has(l.id) ? 'on' : ''}`} aria-label="Solo" title="Solo — во вьюпорте только этот слой (можно несколько)" onClick={() => targets(l).forEach((r) => model.toggleSolo(r.id, !model.solo.has(l.id)))}><Icon name="solo" /></button>
              <button className={`ico ${model.claude.isMarked(`shots/${shot.id}/layers/${l.id}`) ? 'claude-mark' : ''}`} aria-label="Пометить для Claude" title="Claude можно менять этот слой" onClick={() => model.claude.toggleMark(`shots/${shot.id}/layers/${l.id}`)}>C</button>
              {touched.has(`shots/${shot.id}/layers/${l.id}`) && <button className="ico claude-mark" aria-label="Откатить правки Claude в слое" title="Откатить правки Claude в этом слое (твои правки останутся)" onClick={() => { const r = model.store!.revertAuthorOn('claude', `shots/${shot.id}/layers/${l.id}`); if (!r.ok) model.toast(r.error.message, 'error'); else if (r.kept.length) model.toast(`Оставил то, что ты менял после Claude: ${r.kept.length}`); }}>↺</button>}
              {sel && <>
                {nSel < 2 && <button className="ico" aria-label="Выше" disabled={i === 0} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i - 1 }])}><Icon name="up" /></button>}
                {nSel < 2 && <button className="ico" aria-label="Ниже" disabled={i === shot.layers.length - 1} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i + 1 }])}><Icon name="down" /></button>}
                <button className="ico" aria-label="Дублировать" title={nSel > 1 ? `Дублировать выделенные (${nSel})` : 'Дублировать'} onClick={() => model.duplicateLayers(shot.id, targets(l).map((r) => r.id))}><Icon name="duplicate" /></button>
                <button className="ico" aria-label="Удалить слой" title={nSel > 1 ? `Удалить выделенные (${nSel})` : 'Удалить слой'} disabled={!canDelete(targets(l))} onClick={() => { model.deleteSelection(); if (nSel < 2) model.select({ kind: 'shot', id: shot.id }); }}><Icon name="close" /></button>
              </>}
            </span>
          </div>
        );
      })}
      <p className="quiet small" style={{ marginTop: 10 }}>Клик во вьюпорте — выбрать слой, F — подлететь, W / E — перемещение / поворот, 1–5 — виды. Все клавиши — F1.</p>
    </div>
  );
}
