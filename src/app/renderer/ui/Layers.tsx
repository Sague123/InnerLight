import { useState } from 'react';
import { getSpec } from '../../../core/registry.js';
import type { LayerT } from '../../../core/schema.js';
import type { AppModel } from '../model.js';
import { addLayerCommands } from '../params.js';
import { itemsOf, Picker } from './Picker.js';
import { Icon, iconKey, TYPE_COLOR, TYPE_NAME } from './type-icons.js';
import { tileMatches } from './Library.js';


/** Шот «Сцены»: выделенный или под плейхедом. */
export function sceneShot(model: AppModel) {
  const doc = model.doc!;
  const s = model.selection;
  // в «Сцене» шот — тот, что под плейхедом; если плейхед вне шотов — выделенный
  const id = model.shotHere()?.shot.id ?? (s?.kind === 'shot' ? s.id : s?.kind === 'layer' ? s.shot : undefined);
  return doc.shots.find((x) => x.id === id);
}

/** Слои шота: видимость (в проекте), solo (только вид), порядок, переименование, дубль, удаление. */
export function Layers({ model }: { model: AppModel }) {
  const shot = sceneShot(model);
  const [rename, setRename] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [types, setTypes] = useState<Set<string>>(new Set());
  if (!shot) return <div><h3>Слои</h3><p className="quiet small">Поставь плейхед в шот или выдели шот на таймлайне.</p></div>;
  const s = model.selection;
  const touched = model.store!.touchedBy('claude');
  /** Дубль слоёв со всей анимацией — одной записью истории; копия встаёт сразу над исходным слоем. */
  const duplicateMany = (ls: LayerT[]) => {
    const doc = model.doc!;
    const taken = new Set(doc.shots.flatMap((x) => x.layers.map((y) => y.id)));
    const cmds: unknown[] = [], made: string[] = [];
    // с конца, чтобы индексы вставки не съезжали
    for (const l of [...ls].sort((a, b) => shot.layers.indexOf(b) - shot.layers.indexOf(a))) {
      let id = `${l.id}c`, n = 2;
      while (taken.has(id)) id = `${l.id}c${n++}`;
      taken.add(id); made.push(id);
      const base = `shots/${shot.id}/layers/${id}`;
      cmds.push({ type: 'add_layer', shot: shot.id, index: shot.layers.indexOf(l) + 1, layer: { id, type: l.type, name: `${l.name} копия`, parent: l.parent, source: l.source, params: Object.fromEntries(Object.entries(l.params).map(([k, p]) => [k, p.value])) } });
      for (const [k, p] of Object.entries(l.params)) {
        if (p.keys.length) cmds.push({ type: 'set_keys', target: `${base}/params/${k}`, keys: p.keys.map((x) => ({ time: x.time, v: x.v, ease: x.ease })) });
        for (const b of p.behaviors) cmds.push({ type: 'add_behavior', target: `${base}/params/${k}`, behavior: { type: b.type, params: b.params } });
        if (p.expr) cmds.push({ type: 'set_expr', target: `${base}/params/${k}`, expr: p.expr });
      }
      for (const it of l.stack) cmds.push({ type: 'add_stack', target: base, item: { type: it.type, params: Object.fromEntries(Object.entries(it.params).map(([k, p]) => [k, p.value])) } });
    }
    if (!model.dispatch(cmds, ls.length > 1 ? `дубль слоёв (${ls.length})` : 'дубль слоя')) return;
    model.select({ kind: 'layer', shot: shot.id, id: made[0]! });
    made.slice(1).forEach((id) => model.pick({ kind: 'layer', shot: shot.id, id }, 'toggle'));
  };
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
    <div className="layers" data-area="layers">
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
          <div key={l.id} className={`item ${sel ? 'sel' : ''}`} onClick={(e) => { model.pick({ kind: 'layer', shot: shot.id, id: l.id }, model.pickMode(e), order); }} data-layer={l.id} style={{ borderLeftColor: color }}>
            <span className="tag" title={TYPE_NAME[l.type] ?? l.type}><Icon name={iconKey(l.type, l.params.kind?.value)} color={color} size={16} /></span>
            {rename === l.id
              ? <input type="text" autoFocus aria-label="Имя слоя" defaultValue={l.name} onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => { if (e.target.value && e.target.value !== l.name) model.dispatch([{ type: 'set_layer', shot: shot.id, layer: l.id, name: e.target.value }]); setRename(null); }}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRename(null); }} />
              : <span className="lname" style={{ opacity: l.enabled ? 1 : 0.45 }} onDoubleClick={() => (l.type === 'emitter' ? model.openParticles(shot.id, l.id) : setRename(l.id))} title={l.type === 'emitter' ? 'Двойной клик — редактор частиц' : 'Двойной клик — переименовать'}>{l.name}</span>}
            <span className="tools" onClick={(e) => e.stopPropagation()}>
              <button className={`ico ${hidden ? 'off' : ''}`} aria-label="Скрыть во вьюпорте" aria-pressed={hidden} title="Скрыть во вьюпорте (в кадр и экспорт попадает)" onClick={() => targets(l).forEach((r) => model.toggleHidden(r.id, !hidden))}><Icon name={hidden ? 'eyeOff' : 'eye'} size={13} /></button>
              <button className={`ico ${l.enabled ? '' : 'off'}`} aria-label="Видимость" aria-pressed={!l.enabled} title={l.enabled ? 'Выключить слой (из кадра и экспорта)' : 'Включить слой'} onClick={() => { const ts = targets(l); model.dispatch(ts.map((r) => ({ type: 'set_layer', shot: shot.id, layer: r.id, enabled: !l.enabled })), ts.length > 1 ? `слои: ${l.enabled ? 'выключить' : 'включить'} (${ts.length})` : undefined); }}><Icon name="power" size={13} /></button>
              <button className={`ico ${model.solo.has(l.id) ? 'on' : ''}`} aria-label="Solo" title="Solo — во вьюпорте только этот слой (можно несколько)" onClick={() => targets(l).forEach((r) => model.toggleSolo(r.id, !model.solo.has(l.id)))}>S</button>
              <button className={`ico ${model.claude.isMarked(`shots/${shot.id}/layers/${l.id}`) ? 'claude-mark' : ''}`} aria-label="Пометить для Claude" title="Claude можно менять этот слой" onClick={() => model.claude.toggleMark(`shots/${shot.id}/layers/${l.id}`)}>C</button>
              {touched.has(`shots/${shot.id}/layers/${l.id}`) && <button className="ico claude-mark" aria-label="Откатить правки Claude в слое" title="Откатить правки Claude в этом слое (твои правки останутся)" onClick={() => { const r = model.store!.revertAuthorOn('claude', `shots/${shot.id}/layers/${l.id}`); if (!r.ok) model.toast(r.error.message, 'error'); else if (r.kept.length) model.toast(`Оставил то, что ты менял после Claude: ${r.kept.length}`); }}>↺</button>}
              {sel && <>
                {nSel < 2 && <button className="ico" aria-label="Выше" disabled={i === 0} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i - 1 }])}>↑</button>}
                {nSel < 2 && <button className="ico" aria-label="Ниже" disabled={i === shot.layers.length - 1} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i + 1 }])}>↓</button>}
                <button className="ico" aria-label="Дублировать" title={nSel > 1 ? `Дублировать выделенные (${nSel})` : 'Дублировать'} onClick={() => duplicateMany(targets(l).map((r) => shot.layers.find((x) => x.id === r.id)!).filter(Boolean))}>⧉</button>
                <button className="ico" aria-label="Удалить слой" title={nSel > 1 ? `Удалить выделенные (${nSel})` : 'Удалить слой'} disabled={!canDelete(targets(l))} onClick={() => { model.deleteSelection(); if (nSel < 2) model.select({ kind: 'shot', id: shot.id }); }}>✕</button>
              </>}
            </span>
          </div>
        );
      })}
      <p className="quiet small" style={{ marginTop: 10 }}>Клик во вьюпорте — выбрать слой, F — подлететь, W / E — перемещение / поворот, 1–5 — виды. Все клавиши — F1.</p>
    </div>
  );
}
