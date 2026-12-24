import { useState, type CSSProperties, type ReactNode } from 'react';
import './scene-tools.css';
import type { LayerT, ShotT } from '../../../core/schema.js';
import type { AppModel } from '../model.js';
import { addLayerCommands, compAsShot, LOCAL_TYPES } from '../params.js';
import { Picker } from './Picker.js';
import { layerChoices, parseChoice } from './layer-choices.js';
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

/** Высота списка «+ Слой»: фигуры плиткой и остальные типы видны без долгой прокрутки. */
const ADD_HEIGHT = 520;

/** Вложенность по родителю (опора, система частиц): отступ строки и подсказка, в какой группе слой. */
function groupOf(layers: LayerT[], layer: LayerT): { depth: number; name?: string } {
  let depth = 0, at: LayerT | undefined = layer, name: string | undefined;
  while (at?.parent && depth < 4) {
    at = layers.find((x) => x.id === at!.parent);
    if (!at) break;
    name ??= at.name;
    depth++;
  }
  return { depth, ...(name ? { name } : {}) };
}

/** Одно действие строки. quick — видно при наведении; on/off — состояние, которое остаётся на виду и без наведения. */
interface Act { key: string; node: ReactNode; quick?: boolean; on?: boolean }

/**
 * Компактная строка слоя: значок цвета типа, имя, справа только действующие состояния; быстрые «переименовать,
 * дублировать, скрыть» — поверх конца имени при наведении. У выделенной строки все действия второй строкой.
 */
function LayerLine({ layer, group, selected, renaming, acts, name, onPick, onMenu }: {
  layer: LayerT; group: { depth: number; name?: string }; selected: boolean; renaming: boolean; acts: Act[]; name: ReactNode;
  onPick: (e: React.MouseEvent) => void; onMenu: (e: React.MouseEvent) => void;
}) {
  const color = TYPE_COLOR[layer.type] ?? '#8A8F98';
  const state = acts.filter((a) => a.on), quick = acts.filter((a) => a.quick && !a.on);
  return (
    <div className={`item lrow ${selected ? 'sel' : ''} ${layer.enabled ? '' : 'disabled'}`} data-layer={layer.id} data-depth={group.depth}
      style={{ borderLeftColor: color, '--depth': group.depth } as CSSProperties} onClick={onPick} onContextMenu={onMenu}>
      <span className="tag" title={`${TYPE_NAME[layer.type] ?? layer.type}${group.name ? ` · в группе «${group.name}»` : ''}`}><Icon name={iconKey(layer.type, layer.params.kind?.value)} color={color} size={15} /></span>
      <span className="lmain">
        {name}
        {!selected && !renaming && quick.length > 0 && <span className="tools quick" onClick={(e) => e.stopPropagation()}>{quick.map((a) => <span key={a.key}>{a.node}</span>)}</span>}
      </span>
      {!selected && state.length > 0 && <span className="tools state" onClick={(e) => e.stopPropagation()}>{state.map((a) => <span key={a.key}>{a.node}</span>)}</span>}
      {selected && <span className="tools acts" onClick={(e) => e.stopPropagation()}>{acts.map((a) => <span key={a.key}>{a.node}</span>)}</span>}
    </div>
  );
}

function RenameInput({ label, value, onDone }: { label: string; value: string; onDone: (name: string | null) => void }) {
  return <input type="text" autoFocus aria-label={label} defaultValue={value} onClick={(e) => e.stopPropagation()} onFocus={(e) => e.target.select()}
    onBlur={(e) => { const n = e.target.value.trim(); onDone(n && n !== value ? n : null); }}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = value; e.currentTarget.blur(); } }} />;
}

/** Слои открытой композиции: порядок, имя, видимость, solo, дубль, удаление. */
function CompLayers({ model, shot, rename, setRename }: { model: AppModel; shot: ShotT; rename: string | null; setRename: (id: string | null) => void }) {
  const comp = model.doc!.compositions.find((c) => c.id === model.activeComposition)!;
  const run = (cmd: Record<string, unknown>, reason: string) => model.dispatch([{ comp: comp.id, ...cmd }], reason);
  const ref = (l: LayerT) => ({ kind: 'layer' as const, shot: shot.id, id: l.id }), order = shot.layers.map(ref);
  const add = (value: string) => {
    const c = parseChoice(value);
    addLayerHere(model, c.type, c.params, c.name);
  };
  return <div className="layers" data-area="layers">
    <div className="lhead">
      <h3>Объекты композиции</h3>
      <Picker label="Добавить объект" text="+ Объект" items={layerChoices((type) => LOCAL_TYPES[comp.kind].includes(type), comp.kind === '3d')} height={ADD_HEIGHT} align="right" onPick={add} />
    </div>
    {shot.layers.map((layer, index) => {
      const open = () => { const nested = model.nestedOf(layer); if (nested) model.switchComposition(nested); else if (isParticleLayer(layer.type)) model.openParticles(shot.id, layer.id); else setRename(layer.id); };
      const solo = model.solo.has(layer.id);
      const acts: Act[] = [
        { key: 'rename', quick: true, node: <button className="ico" aria-label={`Переименовать ${layer.name}`} title="Переименовать" onClick={() => setRename(layer.id)}><Icon name="pencil" size={13} /></button> },
        { key: 'dup', quick: true, node: <button className="ico" aria-label={`Дублировать ${layer.name}`} title="Дублировать" onClick={() => run({ type: 'duplicate_local_layer', layer: layer.id }, 'дублировать объект')}><Icon name="duplicate" size={13} /></button> },
        { key: 'eye', quick: true, on: !layer.enabled, node: <button className={`ico ${layer.enabled ? '' : 'off'}`} aria-label={`Видимость ${layer.name}`} aria-pressed={layer.enabled} title={layer.enabled ? 'Скрыть (из кадра и экспорта)' : 'Показать'} onClick={() => run({ type: 'set_local_layer', layer: layer.id, enabled: !layer.enabled }, 'видимость объекта')}><Icon name={layer.enabled ? 'eye' : 'eyeOff'} size={13} /></button> },
        { key: 'solo', on: solo, node: <button className={`ico ${solo ? 'on' : ''}`} aria-label={`Solo ${layer.name}`} aria-pressed={solo} title="Solo только во вьюпорте" onClick={() => model.toggleSolo(layer.id)}><Icon name="solo" size={13} /></button> },
        { key: 'up', node: <button className="ico" aria-label={`Выше ${layer.name}`} title="Выше" disabled={index === 0} onClick={() => run({ type: 'move_local_layer_order', layer: layer.id, index: index - 1 }, 'порядок объектов')}><Icon name="up" size={13} /></button> },
        { key: 'down', node: <button className="ico" aria-label={`Ниже ${layer.name}`} title="Ниже" disabled={index === shot.layers.length - 1} onClick={() => run({ type: 'move_local_layer_order', layer: layer.id, index: index + 1 }, 'порядок объектов')}><Icon name="down" size={13} /></button> },
        { key: 'del', node: <button className="ico" aria-label={`Удалить объект ${layer.name}`} title="Удалить" onClick={() => { if (run({ type: 'remove_local_layer', layer: layer.id }, 'удалить объект')) model.select(null); }}><Icon name="close" size={13} /></button> },
      ];
      return <LayerLine key={layer.id} layer={layer} group={groupOf(shot.layers, layer)} selected={model.isSelected(ref(layer))} renaming={rename === layer.id} acts={acts}
        onPick={(e) => model.pick(ref(layer), model.pickMode(e), order)} onMenu={(e) => model.openMenu(e, 'layer', ref(layer))}
        name={rename === layer.id
          ? <RenameInput label={`Новое имя ${layer.name}`} value={layer.name} onDone={(name) => { if (name) run({ type: 'set_local_layer', layer: layer.id, name }, 'имя объекта'); setRename(null); }} />
          : <button className="lname" onDoubleClick={open} title={isParticleLayer(layer.type) ? `${layer.name} — двойной клик: редактор частиц` : layer.name}>{layer.name}</button>} />;
    })}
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
      <div className="lhead">
        <button className="ghost" style={{ padding: '2px 4px', fontWeight: 600 }} onClick={() => model.select({ kind: 'shot', id: shot.id })} title="Свойства и пост шота">{shot.name}</button>
        <Picker label="Добавить слой" text="+ Слой" items={layerChoices(() => true, true)} height={ADD_HEIGHT} align="right" onPick={(value) => {
          const c = parseChoice(value);
          if (c.type === 'media') return void model.importMedia(undefined, { t: model.time }, 'frame');
          const { id, commands } = addLayerCommands(model.doc!, shot.id, c.type, c.name);
          const added = commands.at(c.type === 'comp' ? 1 : 0) as { layer: { params: Record<string, unknown> } };
          Object.assign(added.layer.params, c.params);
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
        const hidden = model.hiddenLayers.has(l.id), solo = model.solo.has(l.id);
        const path = `shots/${shot.id}/layers/${l.id}`;
        const marked = model.claude.isMarked(path);
        const acts: Act[] = [
          { key: 'rename', quick: true, node: <button className="ico" aria-label="Переименовать" title="Переименовать" onClick={() => setRename(l.id)}><Icon name="pencil" size={13} /></button> },
          { key: 'dup', quick: true, node: <button className="ico" aria-label="Дублировать" title={sel && nSel > 1 ? `Дублировать выделенные (${nSel})` : 'Дублировать'} onClick={() => model.duplicateLayers(shot.id, targets(l).map((r) => r.id))}><Icon name="duplicate" size={13} /></button> },
          { key: 'eye', quick: true, on: hidden, node: <button className={`ico ${hidden ? 'off' : ''}`} aria-label="Скрыть во вьюпорте" aria-pressed={hidden} title="Скрыть во вьюпорте (в кадр и экспорт попадает)" onClick={() => targets(l).forEach((r) => model.toggleHidden(r.id, !hidden))}><Icon name={hidden ? 'eyeOff' : 'eye'} size={13} /></button> },
          { key: 'power', on: !l.enabled, node: <button className={`ico ${l.enabled ? '' : 'off'}`} aria-label="Видимость" aria-pressed={!l.enabled} title={l.enabled ? 'Выключить слой (из кадра и экспорта)' : 'Включить слой'} onClick={() => { const ts = targets(l); model.dispatch(ts.map((r) => ({ type: 'set_layer', shot: shot.id, layer: r.id, enabled: !l.enabled })), ts.length > 1 ? `слои: ${l.enabled ? 'выключить' : 'включить'} (${ts.length})` : undefined); }}><Icon name="power" size={13} /></button> },
          { key: 'solo', on: solo, node: <button className={`ico ${solo ? 'on' : ''}`} aria-label="Solo" aria-pressed={solo} title="Solo — во вьюпорте только этот слой (можно несколько)" onClick={() => targets(l).forEach((r) => model.toggleSolo(r.id, !solo))}><Icon name="solo" size={13} /></button> },
          { key: 'claude', on: marked, node: <button className={`ico ${marked ? 'claude-mark' : ''}`} aria-label="Пометить для Claude" aria-pressed={marked} title="Claude можно менять этот слой" onClick={() => model.claude.toggleMark(path)}>C</button> },
          ...(touched.has(path) ? [{ key: 'revert', on: true, node: <button className="ico claude-mark" aria-label="Откатить правки Claude в слое" title="Откатить правки Claude в этом слое (твои правки останутся)" onClick={() => { const r = model.store!.revertAuthorOn('claude', path); if (!r.ok) model.toast(r.error.message, 'error'); else if (r.kept.length) model.toast(`Оставил то, что ты менял после Claude: ${r.kept.length}`); }}>↺</button> }] : []),
          ...(sel ? [
            ...(nSel < 2 ? [
              { key: 'up', node: <button className="ico" aria-label="Выше" title="Выше" disabled={i === 0} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i - 1 }])}><Icon name="up" size={13} /></button> },
              { key: 'down', node: <button className="ico" aria-label="Ниже" title="Ниже" disabled={i === shot.layers.length - 1} onClick={() => model.dispatch([{ type: 'move_layer', shot: shot.id, layer: l.id, index: i + 1 }])}><Icon name="down" size={13} /></button> },
            ] : []),
            { key: 'del', node: <button className="ico" aria-label="Удалить слой" title={nSel > 1 ? `Удалить выделенные (${nSel})` : 'Удалить слой'} disabled={!canDelete(targets(l))} onClick={() => { model.deleteSelection(); if (nSel < 2) model.select({ kind: 'shot', id: shot.id }); }}><Icon name="close" size={13} /></button> },
          ] : []),
        ];
        return <LayerLine key={l.id} layer={l} group={groupOf(shot.layers, l)} selected={sel} renaming={rename === l.id} acts={acts}
          onPick={(e) => model.pick({ kind: 'layer', shot: shot.id, id: l.id }, model.pickMode(e), order)} onMenu={(e) => model.openMenu(e, 'layer', { kind: 'layer', shot: shot.id, id: l.id })}
          name={rename === l.id
            ? <RenameInput label="Имя слоя" value={l.name} onDone={(name) => { if (name) model.dispatch([{ type: 'set_layer', shot: shot.id, layer: l.id, name }]); setRename(null); }} />
            : <span className="lname" onDoubleClick={() => { const nested = model.nestedOf(l); if (nested) model.switchComposition(nested); else if (isParticleLayer(l.type)) model.openParticles(shot.id, l.id); else setRename(l.id); }} title={isParticleLayer(l.type) ? `${l.name} — двойной клик: редактор частиц` : `${l.name} — двойной клик: переименовать`}>{l.name}</span>} />;
      })}
      <p className="quiet small" style={{ marginTop: 10 }}>Клик во вьюпорте — выбрать слой, F — подлететь, W / E — перемещение / поворот, 1–5 — виды. Все клавиши — F1.</p>
    </div>
  );
}
