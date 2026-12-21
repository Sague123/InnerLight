import { Icon as ControlIcon } from './Icons.js';
import { useState } from 'react';
import type { AppModel } from '../model.js';
import { kindOf, menuPanels, panelTitle } from '../panels.js';
import { useModel } from './App.js';

/**
 * Содержимое окна «Панели»: что открыто, ещё одна такая же панель, рабочие пространства, сброс раскладки.
 * Кнопку, место под ней и закрытие по Esc / клику снаружи даёт верхняя панель (ui/TopBar.tsx);
 * onDone — когда выбор закончен (переключили пространство, сбросили раскладку) и окно можно закрыть.
 */
export function PanelsBody({ model, onDone }: { model: AppModel; onDone: () => void }) {
  useModel(model);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const ids = model.dock?.ids() ?? [];
  const save = () => {
    const why = model.saveWorkspaceAs(name);
    setErr(why);
    if (!why) setName('');
  };
  return (
    <div className="panels-body" role="dialog" aria-label="Панели и рабочие пространства">
      <div className="label">Панели</div>
      {menuPanels(model.workspaces).map((p) => {
        const mine = ids.filter((id) => kindOf(id) === p.kind);
        return (
          <div key={p.kind} className="panels-row">
            <label title={p.hint}>
              <input type="checkbox" checked={mine.length > 0} onChange={() => model.dock?.toggle(p.kind)} />
              <span>{p.title}</span>
              {mine.length > 1 && <span className="quiet small"> ×{mine.length}</span>}
            </label>
            {p.multi && <button className="ghost small" aria-label={`Ещё одна панель ${p.title}`} title={`Открыть ещё одну панель «${p.title}»`} onClick={() => model.openPanel(p.kind, true)}>+</button>}
          </div>
        );
      })}
      <div className="label">Рабочие пространства</div>
      {model.workspaces.items.map((w) => (
        <div key={w.name} className="panels-row">
          <button className={`ghost ws ${w.name === model.workspaces.active ? 'on' : ''}`} onClick={() => { model.setWorkspace(w.name); onDone(); }}>{w.name}</button>
          {!w.builtin && <button className="ghost small" aria-label={`Удалить пространство ${w.name}`} title="Удалить" onClick={() => model.deleteWorkspace(w.name)}><ControlIcon name="close" /></button>}
        </div>
      ))}
      <div className="panels-row">
        <input type="text" aria-label="Имя нового пространства" placeholder="Сохранить раскладку как…" value={name} onChange={(e) => { setName(e.target.value); setErr(null); }} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
        <button className="small" onClick={save}>Сохранить</button>
      </div>
      {err && <div className="small" style={{ color: 'var(--danger)' }}>{err}</div>}
      <div className="section">
        <button className="small" onClick={() => { model.resetLayout(); onDone(); }} title={`Вернуть «${model.workspaces.active}» к стандартной раскладке`}>Сбросить раскладку «{model.workspaces.active}»</button>
      </div>
      <div className="quiet small" style={{ marginTop: 6 }}>Тяни вкладку за заголовок — в другую панель, к краю или наружу (плавающее окно).</div>
    </div>
  );
}
export { panelTitle };
