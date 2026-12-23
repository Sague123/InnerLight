import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useHostDocument } from './DockWindows.js';
import type { SnapConfig } from '../snap.js';
import type { AppModel } from '../model.js';
import { Icon } from './Icons.js';
import { allWindows, winOf } from '../host-windows.js';

const GRIDS: [SnapConfig['grid'], string][] = [['frames', 'Кадры'], ['seconds', 'Секунды'], ['beats', 'Доли'], ['bars', 'Такты']];

/** Настройки магнита (ПКМ): сетка, объекты и временное «только края клипов». */
function SnapMenu({ model }: { model: AppModel }) {
  const hostDoc = useHostDocument(); // панель может быть в окне на другом мониторе — всплывающее там же
  const at = model.snapMenu!, c = model.snapCfg;
  useEffect(() => {
    const close = (e: Event) => { if (!(e.target as Element | null)?.closest?.('.snap-menu')) { model.snapMenu = null; model.changed(); } };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); model.snapMenu = null; model.changed(); } };
    allWindows.addEventListener('mousedown', close, true); allWindows.addEventListener('keydown', esc, true);
    return () => { allWindows.removeEventListener('mousedown', close, true); allWindows.removeEventListener('keydown', esc, true); };
  }, [model]);
  const only = c.onlyEdges;
  const obj = (key: 'edges' | 'markers' | 'playhead', label: string) => (
    <label className={only && key !== 'edges' ? 'off' : ''}><input type="checkbox" checked={only ? key === 'edges' : c[key]} disabled={only} onChange={(e) => model.setSnapCfg({ [key]: e.target.checked })} /> {label}</label>
  );
  return createPortal(
    <div className="snap-menu" role="dialog" aria-label="Настройки магнита" style={{ left: at.x, top: at.y }}>
      <div className="snap-group" role="radiogroup" aria-label="Сетка">
        <b>Сетка</b>
        {GRIDS.map(([id, label]) => <label key={id} className={only ? 'off' : ''}><input type="radio" name="snap-grid" checked={c.grid === id} disabled={only} onChange={() => model.setSnapCfg({ grid: id })} /> {label}</label>)}
      </div>
      <div className="snap-group">
        <b>Объекты</b>
        {obj('edges', 'Края клипов')}
        {obj('markers', 'Метки')}
        {obj('playhead', 'Плейхед')}
      </div>
      <label className="snap-only" title="Временно выключает сетку и остальные цели; при снятии флажка прежние настройки возвращаются">
        <input type="checkbox" checked={only} onChange={(e) => model.setSnapCfg({ onlyEdges: e.target.checked })} /> Только края клипов
      </label>
      <div className="snap-hint quiet small">Shift при перетаскивании — без привязки</div>
    </div>, hostDoc.body);
}

/** Узкая вертикальная полоска инструментов «Монтажа»: Выбор, Лезвие, Метка, Магнит. */
export function ToolStrip({ model }: { model: AppModel }) {
  const tools = [['select', 'Выбор', 'Выбор: обычный режим мыши'], ['blade', 'Лезвие', 'Лезвие: клик по клипу режет его в плейхеде'], ['marker', 'Метка', 'Поставить метку (M)']] as const;
  return (
    <div className="tool-strip" role="toolbar" aria-orientation="vertical" aria-label="Инструменты таймлайна">
      {tools.map(([id, label, hint]) => (
        <button key={id} className={model.timelineTool === id ? 'on' : 'ghost'} aria-label={label} aria-pressed={model.timelineTool === id} title={hint}
          onClick={() => { model.timelineTool = id; model.changed(); }}><Icon name={id} /></button>))}
      <button className={model.snap ? 'on' : 'ghost'} aria-label="Магнит" aria-pressed={model.snap} title="Магнит: клик — включить или выключить, ПКМ — настройки"
        onClick={() => { model.snap = !model.snap; model.changed(); }}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); model.snapMenu = { x: r.right + 6, y: Math.max(8, Math.min(r.top, winOf(e.currentTarget).innerHeight - 300)) }; model.changed(); }}><Icon name="magnet" /></button>
      {model.snapMenu && <SnapMenu model={model} />}
    </div>
  );
}
