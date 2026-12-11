import { useState } from 'react';
import { getSpec, listSpecs } from '../../../core/registry.js';
import type { LayerT } from '../../../core/schema.js';
import type { AppModel } from '../model.js';
import { starterParams } from '../params.js';
import { shotAt } from '../timeline-math.js';

const TAG: Record<string, string> = { camera: 'CAM', text3d: 'TXT', light: 'LGT', environment: 'ENV', emitter: 'PRT', model: 'MDL', adjustment: 'ADJ', code: 'COD' };

/** Шот «Сцены»: выделенный или под плейхедом. */
export function sceneShot(model: AppModel) {
  const doc = model.doc!;
  const s = model.selection;
  // в «Сцене» шот — тот, что под плейхедом; если плейхед вне шотов — выделенный
  const id = shotAt(doc, model.time)?.shot.id ?? (s?.kind === 'shot' ? s.id : s?.kind === 'layer' ? s.shot : undefined);
  return doc.shots.find((x) => x.id === id);
}

/** Слои шота: видимость (в проекте), solo (только вид), порядок, переименование, дубль, удаление. */
export function Layers({ model }: { model: AppModel }) {
  const shot = sceneShot(model);
  const [rename, setRename] = useState<string | null>(null);
  if (!shot) return <div><h3>Слои</h3><p className="quiet small">Поставь плейхед в шот или выдели шот на таймлайне.</p></div>;
  const s = model.selection;
  /** Дубль слоя со всей анимацией — одной записью истории. */
  const duplicate = (l: LayerT) => {
    const doc = model.doc!;
    const taken = new Set(doc.shots.flatMap((x) => x.layers.map((y) => y.id)));
    let id = `${l.id}c`, n = 2;
    while (taken.has(id)) id = `${l.id}c${n++}`;
    const base = `shots/${shot.id}/layers/${id}`;
    const cmds: unknown[] = [{ type: 'add_layer', shot: shot.id, index: shot.layers.indexOf(l) + 1, layer: { id, type: l.type, name: `${l.name} копия`, parent: l.parent, source: l.source, params: Object.fromEntries(Object.entries(l.params).map(([k, p]) => [k, p.value])) } }];
    for (const [k, p] of Object.entries(l.params)) {
      if (p.keys.length) cmds.push({ type: 'set_keys', target: `${base}/params/${k}`, keys: p.keys.map((x) => ({ time: x.time, v: x.v, ease: x.ease })) });
      for (const b of p.behaviors) cmds.push({ type: 'add_behavior', target: `${base}/params/${k}`, behavior: { type: b.type, params: b.params } });
      if (p.expr) cmds.push({ type: 'set_expr', target: `${base}/params/${k}`, expr: p.expr });
    }
    for (const it of l.stack) cmds.push({ type: 'add_stack', target: base, item: { type: it.type, params: Object.fromEntries(Object.entries(it.params).map(([k, p]) => [k, p.value])) } });
    if (model.dispatch(cmds, 'дубль слоя')) model.select({ kind: 'layer', shot: shot.id, id });
  };
  return (
    <div className="layers">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <button className="ghost" style={{ padding: '2px 4px', fontWeight: 600 }} onClick={() => model.select({ kind: 'shot', id: shot.id })} title="Свойства и пост шота">{shot.name}</button>
        <select aria-label="Добавить слой" value="" onChange={(e) => {
          const type = e.target.value;
          if (type && model.dispatch([{ type: 'add_layer', shot: shot.id, layer: { type, name: getSpec('layer', type)!.label, params: starterParams(type) } }], 'слой')) {
            const added = model.doc!.shots.find((x) => x.id === shot.id)!.layers.at(-1)!;
            model.select({ kind: 'layer', shot: shot.id, id: added.id });
          }
        }}>
          <option value="">+ Слой</option>
          {listSpecs('layer').filter((sp) => sp.type !== 'code').map((sp) => <option key={sp.type} value={sp.type}>{sp.label}</option>)}
        </select>
      </div>
      {shot.layers.map((l, i) => {
        const sel = s?.kind === 'layer' && s.id === l.id;
        return (
          <div key={l.id} className={`item ${sel ? 'sel' : ''}`} onClick={() => model.select({ kind: 'layer', shot: shot.id, id: l.id })} data-layer={l.id}>
            <span className="tag">{TAG[l.type] ?? l.type}</span>
            {rename === l.id
              ? <input type="text" autoFocus aria-label="Имя слоя" defaultValue={l.name} onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => { if (e.target.value && e.target.value !== l.name) model.dispatch([{ type: 'set_layer', shot: shot.id, layer: l.id, name: e.target.value }]); setRename(null); }}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRename(null); }} />
              : <span className="lname" style={{ opacity: l.enabled ? 1 : 0.45 }} onDoubleClick={() => setRename(l.id)} title="Двойной клик — переименовать">{l.name}</span>}
            <span className="tools" onClick={(e) => e.stopPropagation()}>
              <button className={`ico ${l.enabled ? '' : 'off'}`} aria-label="Видимость" title="Видимость (в проекте)" onClick={() => model.dispatch([{ type: 'set_layer', shot: shot.id, layer: l.id, enabled: !l.enabled }])}>{l.enabled ? '●' : '○'}</button>
              <button className={`ico ${model.solo.has(l.id) ? 'on' : ''}`} aria-label="Solo" title="Solo — только во вьюпорте" onClick={() => model.toggleSolo(l.id)}>S</button>
              {sel && <>
                <button className="ico" aria-label="Выше" disabled={i === 0} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i - 1 }])}>↑</button>
                <button className="ico" aria-label="Ниже" disabled={i === shot.layers.length - 1} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i + 1 }])}>↓</button>
                <button className="ico" aria-label="Дублировать" onClick={() => duplicate(l)}>⧉</button>
                <button className="ico" aria-label="Удалить слой" disabled={l.type === 'camera' && shot.layers.filter((x) => x.type === 'camera').length === 1} onClick={() => { model.dispatch([{ type: 'remove_layer', shot: shot.id, layer: l.id }]); model.select({ kind: 'shot', id: shot.id }); }}>✕</button>
              </>}
            </span>
          </div>
        );
      })}
      <p className="quiet small" style={{ marginTop: 10 }}>Клик во вьюпорте — выбрать слой, двойной клик по тексту — править текст. W / E — перемещение / поворот, 1–4 — виды.</p>
    </div>
  );
}
