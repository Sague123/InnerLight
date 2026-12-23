import { Icon } from '../ui/Icons.js';
import { useEffect, useState } from 'react';
import type { DockviewPanelApi, IDockviewHeaderActionsProps } from 'dockview-react';
import { getSpec } from '../../../core/registry.js';
import { SPARKS_AND_DUST, STAGE_LABEL, stageOf, systemPresetCommand, type SystemView } from '../../../core/particle-system.js';
import type { LayerT } from '../../../core/schema.js';
import type { AppModel } from '../model.js';
import { StackItem } from '../ui/Inspector.js';
import { Params } from '../ui/ParamRows.js';
import { itemsOf, Picker } from '../ui/Picker.js';
import { PARTICLE_PRESETS, presetCommands } from '../particle-presets.js';
import { editorTarget, emitterOfPick, normalizePick, stageRows, type EditorPick } from './editor-state.js';
import { ParticlePreview } from './ParticlePreview.js';
import { EmitterTimeline } from './EmitterTimeline.js';
import { collectIds } from '../../../core/store.js';
import { sessionOf } from './session.js';
import { isParticlePanel } from './workspace.js';
import './particle-editor.css';

/** Свободный id слоя (для команд одной транзакции, где следующий шаг ссылается на новый слой). */
function freeLayerId(model: AppModel, base: string): string {
  const taken = collectIds(model.doc!);
  let id = base, n = 2;
  while (taken.has(id)) id = `${base}${n++}`;
  return id;
}

/** Что открыто в редакторе и что в нём выбрано — общее для всех панелей пространства «Частицы». */
interface Target { v: SystemView; pick: EditorPick; choose: (p: EditorPick) => void }

/**
 * Система, которую показывают панели: выделенный слой частиц (панели идут за выделением, как инспектор),
 * иначе — открытая последней. Выбор в редакторе и выделение слоя в проекте согласованы.
 */
function useTarget(model: AppModel): Target | null {
  // открыта композиция — она и есть «шот» редактора: то же, что рисует её вкладка
  const doc = model.composition ? model.renderDoc : model.doc;
  const sel = model.selection;
  const s = sessionOf(model);
  if (!doc) return null;
  const v = editorTarget(doc, sel?.kind === 'layer' ? { shot: sel.shot, id: sel.id } : null, model.particles?.comp === model.activeComposition ? model.particles : null);
  if (!v) return null;
  let p = normalizePick(v, s.pick);
  const selId = sel?.kind === 'layer' && sel.shot === v.shot.id ? sel.id : null;
  if (selId && v.system?.id === selId && p.kind !== 'system') p = { kind: 'system' };
  else if (selId && v.emitters.some((e) => e.id === selId) && (p.kind === 'system' || p.emitter !== selId)) p = { kind: 'emitter', emitter: selId };
  const choose = (next: EditorPick) => {
    s.setPick(next);
    const id = next.kind === 'system' ? v.system?.id : next.emitter;
    if (id && selId !== id) model.select({ kind: 'layer', shot: v.shot.id, id });
  };
  return { v, pick: p, choose };
}

/** Боковые панели не ужимаются уже, чем нужно для имён и полей: в узком окне уступает вьюпорт. */
function useMinWidth(dock: DockviewPanelApi | undefined, px: number) {
  useEffect(() => { dock?.group.api.setConstraints({ minimumWidth: px }); }, [dock, px]);
}

const Nothing = ({ text, testid }: { text: string; testid?: string }) => <div className="pe-panel pe-nothing quiet small" data-testid={testid}>{text}</div>;

/** Левая панель: система и эмиттеры сверху, модули выбранного эмиттера по стадиям снизу. */
export function ParticleTreePanel({ model, dock }: { model: AppModel; dock?: DockviewPanelApi }) {
  useMinWidth(dock, 250);
  const t = useTarget(model);
  if (!model.doc) return null;
  if (!t) return <EmptyEditor model={model} />;
  const { v, pick, choose } = t;
  const em = emitterOfPick(v, pick);
  const title = v.system?.name ?? v.emitters[0]?.name ?? 'Частицы';
  const back = model.particleReturn;
  return (
    <div className="pe-panel pe-left" data-testid="particle-editor">
      <div className="pe-bar">
        <strong className="pe-title" title={title}>{title}</strong>
        <span className="quiet small">{v.system ? `${v.emitters.length} эм.` : 'эмиттер'} · {model.composition?.name ?? v.shot.name}</span>
        <div className="grow" />
        <button className="small" onClick={() => addEmitter(model, v, choose)} title={v.system ? 'Новый эмиттер в системе' : 'Сделать систему из этого эмиттера и добавить в неё новый'}>+ Эмиттер</button>
        <button className="ghost small" aria-label="Закрыть редактор частиц" title={`Закрыть систему и вернуться в «${model.composition?.name ?? back ?? 'Сцена'}»`} onClick={() => model.closeParticles()}><Icon name="close" /></button>
      </div>
      <section className="pe-tree" aria-label="Система и эмиттеры">
        <SystemTree model={model} v={v} pick={pick} choose={choose} />
      </section>
      <section className="pe-stack" aria-label="Модули эмиттера">
        {em ? <ModuleStack model={model} v={v} em={em} pick={pick} choose={choose} /> : <p className="quiet small">Выбери эмиттер, чтобы увидеть его модули.</p>}
      </section>
    </div>
  );
}

/** Центр: большое изолированное 3D-превью системы. */
export function ParticleViewPanel({ model }: { model: AppModel }) {
  const t = useTarget(model);
  if (!t) return <Nothing text="Открой систему частиц: двойной клик по слою частиц или «Эмиттеры и модули»." testid="particle-view" />;
  return <ParticlePreview model={model} view={t.v} />;
}

/** Справа: параметры выбранного модуля (или эмиттера, или системы) — то, что раньше было инспектором. */
export function ParticleParamsPanel({ model, dock }: { model: AppModel; dock?: DockviewPanelApi }) {
  useMinWidth(dock, 260);
  const t = useTarget(model);
  if (!t) return <Nothing text="Здесь будут параметры выбранного модуля." testid="particle-params" />;
  return <div className="pe-panel pe-inspector" aria-label="Параметры выбранного" data-testid="particle-params"><PickInspector model={model} v={t.v} pick={t.pick} /></div>;
}

/** Снизу: таймлайн эмиттеров. */
export function ParticleTimelinePanel({ model }: { model: AppModel }) {
  const t = useTarget(model);
  if (!t) return <Nothing text="Таймлайн эмиттеров появится, когда открыта система частиц." testid="particle-timeline" />;
  return <EmitterTimeline model={model} view={t.v} pick={t.pick} choose={t.choose} />;
}

/** Новый эмиттер: в систему; у одиночного эмиттера — сначала система вокруг него. Одна запись истории. */
function addEmitter(model: AppModel, v: SystemView, choose: (p: EditorPick) => void) {
  const id = freeLayerId(model, 'em');
  const emitter = { id, name: `Эмиттер ${v.emitters.length + 1}`, modules: [{ type: 'spawnRate' }, { type: 'shape', params: { kind: 'sphere', size: [0.5, 0.5, 0.5] } }, { type: 'init' }, { type: 'overLife' }, { type: 'render' }] };
  if (v.system) {
    if (model.dispatch([{ type: 'add_emitter', ...model.place(v.shot.id), system: v.system.id, emitter }], 'новый эмиттер')) choose({ kind: 'emitter', emitter: id });
    return;
  }
  const only = v.emitters[0]!;
  const sys = freeLayerId(model, 'ps');
  const ok = model.dispatch([
    { type: 'add_particle_system', ...model.place(v.shot.id), index: v.shot.layers.indexOf(only), system: { id: sys, name: `${only.name}: система` }, emitters: [] },
    model.layerCommand(v.shot.id, only.id, { parent: sys }),
    { type: 'add_emitter', ...model.place(v.shot.id), system: sys, emitter },
  ], 'система частиц из эмиттера');
  if (ok) choose({ kind: 'emitter', emitter: id });
}

function SystemTree({ model, v, pick, choose }: { model: AppModel; v: SystemView; pick: EditorPick; choose: (p: EditorPick) => void }) {
  const [rename, setRename] = useState<string | null>(null);
  const shot = v.shot.id, place = model.place(shot);
  const commit = (l: LayerT, name: string) => { setRename(null); if (name.trim() && name !== l.name) model.dispatch([model.layerCommand(shot, l.id, { name: name.trim() })], 'имя эмиттера'); };
  const label = (l: LayerT) => rename === l.id
    ? <input type="text" autoFocus defaultValue={l.name} aria-label="Имя" onBlur={(e) => commit(l, e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(l, (e.target as HTMLInputElement).value); if (e.key === 'Escape') setRename(null); }} />
    : <span className="pe-name" onDoubleClick={() => setRename(l.id)} title="Двойной клик — переименовать">{l.name}</span>;
  const sw = (l: LayerT, what: string) => <button className="sw" role="switch" aria-checked={l.enabled} aria-label={`Включён: ${l.name}`} title={l.enabled ? `Выключить ${what}` : `Включить ${what}`}
    onClick={(e) => { e.stopPropagation(); model.dispatch([model.layerCommand(shot, l.id, { enabled: !l.enabled })], `${l.enabled ? 'выключить' : 'включить'} ${what}`); }}><i /></button>;
  return (
    <ul className="pe-list" role="tree" aria-label="Система частиц">
      {v.system && (
        <li role="treeitem" aria-selected={pick.kind === 'system'} className={`pe-row sys ${pick.kind === 'system' ? 'sel' : ''} ${v.system.enabled ? '' : 'off'}`} onClick={() => choose({ kind: 'system' })}>
          {sw(v.system, 'систему')}
          {label(v.system)}
          <span className="pe-acts">
            <button className="ghost" title="Дублировать систему со всеми эмиттерами" aria-label="Дублировать систему" onClick={(e) => { e.stopPropagation(); model.dispatch([{ type: 'duplicate_particle_system', ...place, system: v.system!.id }], 'дубль системы частиц'); }}>⧉</button>
            <button className="ghost" title="Удалить систему с эмиттерами" aria-label="Удалить систему" onClick={(e) => { e.stopPropagation(); model.dispatch([{ type: 'remove_particle_system', ...place, system: v.system!.id }], 'удалить систему частиц'); }}><Icon name="close" /></button>
          </span>
        </li>
      )}
      {v.emitters.map((e, i) => {
        const on = pick.kind !== 'system' && pick.emitter === e.id;
        return (
          <li key={e.id} role="treeitem" aria-selected={on} aria-level={v.system ? 2 : 1} className={`pe-row em ${v.system ? 'nested' : ''} ${on ? 'sel' : ''} ${e.enabled ? '' : 'off'}`} onClick={() => choose({ kind: 'emitter', emitter: e.id })} data-emitter={e.id}>
            {sw(e, 'эмиттер')}
            {label(e)}
            <span className="pe-acts">
              {v.system && <>
                <button className="ghost" disabled={i === 0} title="Выше" aria-label={`Эмиттер выше: ${e.name}`} onClick={(ev) => { ev.stopPropagation(); model.dispatch([{ type: 'move_emitter', ...place, emitter: e.id, index: i - 1 }], 'порядок эмиттеров'); }}>↑</button>
                <button className="ghost" disabled={i === v.emitters.length - 1} title="Ниже" aria-label={`Эмиттер ниже: ${e.name}`} onClick={(ev) => { ev.stopPropagation(); model.dispatch([{ type: 'move_emitter', ...place, emitter: e.id, index: i + 1 }], 'порядок эмиттеров'); }}>↓</button>
              </>}
              <button className="ghost" title="Дублировать эмиттер" aria-label={`Дублировать эмиттер: ${e.name}`} onClick={(ev) => { ev.stopPropagation(); model.dispatch([{ type: 'duplicate_emitter', ...place, emitter: e.id }], 'дубль эмиттера'); }}>⧉</button>
              <button className="ghost" title="Удалить эмиттер" aria-label={`Удалить эмиттер: ${e.name}`} onClick={(ev) => { ev.stopPropagation(); model.dispatch(['comp' in place ? { type: 'remove_local_layer', ...place, layer: e.id } : { type: 'remove_layer', shot, layer: e.id }], 'удалить эмиттер'); }}><Icon name="close" /></button>
            </span>
          </li>
        );
      })}
      {!v.emitters.length && <li className="quiet small pe-empty">В системе нет эмиттеров — «+ Эмиттер» сверху.</li>}
    </ul>
  );
}

function ModuleStack({ model, v, em, pick, choose }: { model: AppModel; v: SystemView; em: LayerT; pick: EditorPick; choose: (p: EditorPick) => void }) {
  const target = model.layerPath(v.shot.id, em.id);
  const effects = em.stack.filter((i) => !getSpec('module', i.type));
  const applyPreset = (id: string) => {
    const p = PARTICLE_PRESETS.find((x) => x.id === id)!;
    if (p.needsAnalysis && !model.doc!.audio.some((a) => a.analysis)) model.toast('Этот пресет реагирует на удары — проанализируй трек, иначе вспышек не будет');
    model.dispatch(presetCommands(target, em.stack.filter((i) => getSpec('module', i.type)).map((m) => m.id), p), `пресет частиц: ${p.name.toLowerCase()}`);
  };
  return (
    <>
      <div className="pe-emhead">
        <button className={`pe-emprops ${pick.kind === 'emitter' ? 'sel' : ''}`} onClick={() => choose({ kind: 'emitter', emitter: em.id })} title="Имя, сид, окно жизни, предел частиц">
          Свойства эмиттера · <span className="quiet">{em.name}</span>
        </button>
        <Picker label="Пресет эмиттера" text="Пресет…" className="ghost small" align="right" items={PARTICLE_PRESETS.map((p) => ({ value: p.id, label: p.name, group: 'Модули эмиттера', ...(p.needsAnalysis ? { note: 'нужен анализ' } : {}) }))} onPick={applyPreset} />
      </div>
      {stageRows(em).map(({ stage, items }) => (
        <div key={stage} className="pe-stage-group" data-stage={stage}>
          <div className="pe-stage-head">
            <span>{STAGE_LABEL[stage]}</span>
            <Picker label={`Модуль: ${STAGE_LABEL[stage]}`} text="+" className="ghost small" align="right" items={itemsOf(['module'], (t) => stageOf(t) === stage)}
              onPick={(type) => model.dispatch([{ type: 'add_module', target, module: { type } }], 'модуль частиц')} />
          </div>
          {!items.length && <div className="quiet small pe-none">нет модулей</div>}
          {items.map((it) => {
            const label = getSpec('module', it.type)?.label ?? it.type;
            const on = pick.kind === 'module' && pick.module === it.id;
            return (
              <div key={it.id} className={`pe-mod ${on ? 'sel' : ''} ${it.enabled ? '' : 'off'}`} data-module={it.type} onClick={() => choose({ kind: 'module', emitter: em.id, module: it.id })}>
                <button className="sw" role="switch" aria-checked={it.enabled} aria-label={`Включён: ${label}`} title={it.enabled ? 'Выключить модуль' : 'Включить модуль'}
                  onClick={(e) => { e.stopPropagation(); model.dispatch([{ type: 'set_stack', target, item: it.id, enabled: !it.enabled }], `${it.enabled ? 'выключить' : 'включить'} модуль`); }}><i /></button>
                <span className="pe-name">{label}</span>
                <span className="pe-acts">
                  <button className="ghost" disabled={it.index === 0} aria-label={`Модуль выше: ${label}`} title="Выше в стадии" onClick={(e) => { e.stopPropagation(); model.dispatch([{ type: 'move_module', target, item: it.id, index: it.index - 1 }], 'порядок модулей'); }}>↑</button>
                  <button className="ghost" disabled={it.index === it.of - 1} aria-label={`Модуль ниже: ${label}`} title="Ниже в стадии" onClick={(e) => { e.stopPropagation(); model.dispatch([{ type: 'move_module', target, item: it.id, index: it.index + 1 }], 'порядок модулей'); }}>↓</button>
                  <button className="ghost" aria-label={`Дублировать модуль: ${label}`} title="Дублировать" onClick={(e) => { e.stopPropagation(); model.dispatch([{ type: 'duplicate_module', target, item: it.id }], 'дубль модуля'); }}>⧉</button>
                  <button className="ghost" aria-label={`Удалить модуль: ${label}`} title="Удалить" onClick={(e) => { e.stopPropagation(); model.dispatch([{ type: 'remove_stack', target, item: it.id }], 'удалить модуль'); }}><Icon name="close" /></button>
                </span>
              </div>
            );
          })}
        </div>
      ))}
      <div className="pe-stage-group">
        <div className="pe-stage-head"><span>Эффекты слоя</span>
          <Picker label="Эффект на частицы" text="+" className="ghost small" align="right" items={itemsOf(['effect'])} onPick={(type) => model.dispatch([{ type: 'add_stack', target, item: { type } }], 'эффект частиц')} />
        </div>
        {effects.map((it) => <StackItem key={it.id} model={model} target={target} item={it} kind="effect" layerType="emitter" index={em.stack.indexOf(it)} total={em.stack.length} />)}
      </div>
    </>
  );
}

function PickInspector({ model, v, pick }: { model: AppModel; v: SystemView; pick: EditorPick }) {
  const shot = v.shot.id;
  if (pick.kind === 'system' && v.system) {
    return <>
      <h3 className="pe-h">Система · {v.system.name}</h3>
      <p className="quiet small">Общее положение, поворот и масштаб всех эмиттеров. Выключенная система гасит все эмиттеры.</p>
      <Params model={model} kind="layer" type="particleSystem" base={model.layerPath(shot, v.system.id)} params={v.system.params} />
    </>;
  }
  const em = emitterOfPick(v, pick);
  if (!em) return null;
  if (pick.kind === 'module') {
    const it = em.stack.find((i) => i.id === pick.module);
    if (!it) return null;
    const stage = stageOf(it.type);
    return <>
      <h3 className="pe-h">{getSpec('module', it.type)?.label ?? it.type} <span className="quiet small">· {stage ? STAGE_LABEL[stage] : ''} · {em.name}</span></h3>
      <Params model={model} kind="module" type={it.type} base={`${model.layerPath(shot, em.id)}/stack/${it.id}`} params={it.params} />
    </>;
  }
  return <>
    <h3 className="pe-h">Эмиттер · {em.name}</h3>
    <Params model={model} kind="layer" type="emitter" base={model.layerPath(shot, em.id)} params={em.params} />
  </>;
}

/** Панель открыта, а частиц не выбрано: системы проекта списком и «Искры и пыль» в шот под плейхедом. */
function EmptyEditor({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const lonely = (layers: LayerT[]) => layers.filter((l) => l.type === 'particleSystem' || (l.type === 'emitter' && !layers.some((x) => x.id === l.parent && x.type === 'particleSystem')));
  // шот-экземпляр показывает слои композиции: они перечислены у неё
  const found = [
    ...doc.shots.filter((s) => !s.comp).flatMap((s) => lonely(s.layers).map((l) => ({ l, where: s.name, open: () => { if (model.activeComposition) model.switchComposition(null); model.openParticles(s.id, l.id); } }))),
    ...doc.compositions.flatMap((c) => lonely(c.layers).map((l) => ({ l, where: c.name, open: () => { model.switchComposition(c.id); model.openParticles(model.compositionShot!, l.id); } }))),
  ];
  const comp = model.composition, here = comp ? null : model.shotHere(), into = comp ? (comp.kind === '3d' ? comp.name : null) : here?.shot.name;
  const create = () => {
    const shot = comp ? model.compositionShot : here?.shot.id;
    if (!into || !shot) return;
    const id = freeLayerId(model, 'ps');
    if (model.dispatch([systemPresetCommand(model.place(shot), SPARKS_AND_DUST, { id })], 'система частиц: искры и пыль')) model.openParticles(shot, id);
  };
  return (
    <div className="pe-panel pe-left empty-state" data-testid="particle-editor">
      <p>Выбери систему частиц или эмиттер — в слоях или здесь.</p>
      {found.length > 0 && <ul className="pe-list">{found.map(({ l, where, open }) => (
        <li key={l.id} className="pe-row" onClick={open}><span className="pe-name">{l.name}</span><span className="quiet small">{getSpec('layer', l.type)?.label} · {where}</span></li>
      ))}</ul>}
      <button className="primary" disabled={!into} onClick={create} title={into ? `Две части: искры и пыль — в «${into}»` : 'Поставь плейхед на шот'}>Система «Искры и пыль» в {comp ? 'композицию' : 'шот'}</button>
    </div>
  );
}


/**
 * Кнопка в шапке группы с панелью частиц: открепить группу в плавающее окно поверх InnerLight или вернуть в раскладку.
 * Отдельное окно ОС (второй монитор) — общая кнопка ⧉ любой группы (ui/DockWindows.tsx, docs/panel-windows.md).
 */
export function ParticleGroupActions(p: IDockviewHeaderActionsProps) {
  const kind = p.activePanel ? p.activePanel.id.split(':')[0]! : '';
  // в окне ОС (popout) плавающая группа не нужна: окно и так двигается само
  if (!isParticlePanel(kind) || p.group.api.location.type === 'popout') return null;
  const floating = p.group.api.location.type === 'floating';
  return (
    <div className="pe-group-actions">
      <button className="ghost small" aria-label={floating ? 'Вернуть панель в раскладку' : 'Открепить панель'} title={floating ? 'Вернуть в раскладку пространства' : 'Открепить в плавающее окно (его можно двигать и тянуть за край)'}
        onClick={() => {
          // обратно — к правому краю раскладки (дальше вкладку можно перетащить куда угодно)
          if (floating) p.group.api.moveTo({ position: 'right' });
          else p.containerApi.addFloatingGroup(p.group, { x: 80, y: 80, width: 560, height: 380 });
        }}>{floating ? '⇲' : '⇱'}</button>
    </div>
  );
}
