import { useState } from 'react';
import { allActions } from '../actions.js';
import { hotkeyGroups } from '../hotkeys.js';
import { prettyCombo, type Os } from '../keys-label.js';
import type { AppModel } from '../model.js';

/** Горячие клавиши: список и поиск. Переназначение, проверка конфликтов и сброс — отдельный шаг (PLAN.md, этап 16½). */
export function HotkeysDialog({ model }: { model: AppModel }) {
  const [os, setOs] = useState<Os>(window.innerlight.platform === 'darwin' ? 'mac' : 'win');
  const [q, setQ] = useState('');
  const close = () => { model.hotkeysOpen = false; model.changed(); };
  const groups = hotkeyGroups(allActions(), os, q);
  return (
    <div className="palette-back" onMouseDown={close}>
      <div className="palette help hotkeys" role="dialog" aria-label="Горячие клавиши" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Горячие клавиши</h3>
          <span className="chips" role="group" aria-label="Система" style={{ margin: 0 }}>
            <button className={os === 'mac' ? 'on' : ''} aria-pressed={os === 'mac'} onClick={() => setOs('mac')}>macOS</button>
            <button className={os === 'win' ? 'on' : ''} aria-pressed={os === 'win'} onClick={() => setOs('win')}>Windows</button>
          </span>
        </div>
        <input type="search" autoFocus className="search" aria-label="Поиск по клавишам" placeholder="Поиск: название действия или клавиша, например Ctrl+Z, пробел, масштаб…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="help-body">
          {groups.map((g) => (
            <section key={g.group}>
              <h4>{g.group}</h4>
              {g.rows.map((r) => (
                <div key={r.id} className="help-row">
                  <span className="keys">{r.keys.map((k, i) => <kbd key={i}>{prettyCombo(k, os)}</kbd>)}</span>
                  <span>{r.label}</span>
                </div>
              ))}
            </section>
          ))}
          {!groups.length && <p className="quiet small">Ничего не нашлось по «{q}».</p>}
          <p className="quiet small">Приёмы мышью и трекпадом — в «Справка → Управление». Любое действие находится по названию в палитре: <kbd>{prettyCombo('Mod+K', os)}</kbd>.</p>
        </div>
      </div>
    </div>
  );
}
