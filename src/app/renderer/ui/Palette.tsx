import { BASE_FX_PRESETS } from '../../../core/effect-presets.js';
import { getSpec } from '../../../core/registry.js';
import { useState } from 'react';
import { allActions, keyLabel, paramEntries, targetShot } from '../actions.js';
import type { AppModel } from '../model.js';

interface Item { id: string; label: string; hint: string; run: () => void }

/** Mod+K: поиск любого действия или параметра по названию. Слова запроса ищутся в любом порядке. */
export function Palette({ model }: { model: AppModel }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const mac = window.innerlight.platform === 'darwin';
  const close = () => { model.paletteOpen = false; model.changed(); };
  const shot = targetShot(model);
  const selected = model.selection;
  const layer = selected?.kind === 'layer' && model.doc?.shots.find((s) => s.id === selected.shot)?.layers.find((l) => l.id === selected.id);
  const effectTarget = layer && selected?.kind === 'layer' && getSpec('layer', layer.type)?.stack?.includes('effect')
    ? `shots/${selected.shot}/layers/${selected.id}` : shot ? `shots/${shot}` : null;
  const items: Item[] = [
    ...allActions().filter((a) => a.id !== 'palette.open' && (!a.when || a.when(model))).map((a) => ({ id: a.id, label: a.label, hint: a.keys[0] ? keyLabel(a.keys[0], mac) : a.group, run: () => a.run(model) })),
    ...paramEntries(model).map((p) => ({
      id: p.path, label: `Параметр: ${p.label}`, hint: 'инспектор',
      run: () => { model.setMode('scene'); model.focusPath = p.path; model.select({ kind: 'layer', shot: p.shot, id: p.layer }); },
    })),
    ...(effectTarget ? [...Object.values(BASE_FX_PRESETS).flat(), ...model.fxPresets].map((preset) => ({
      id: `preset.${preset.id}`, label: `Пресет эффектов · ${preset.name}`, hint: 'эффекты',
      run: () => { model.addEffects(effectTarget, preset.items, preset.name); },
    })) : []),
  ];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = items.filter((it) => words.every((w) => it.label.toLowerCase().includes(w))).slice(0, 14);
  const run = (it: Item | undefined) => { if (!it) return; close(); it.run(); };
  return (
    <div className="palette-back" onMouseDown={close}>
      <div className="palette" role="dialog" aria-label="Поиск действий" onMouseDown={(e) => e.stopPropagation()}>
        <input type="text" autoFocus aria-label="Что сделать?" placeholder="Что сделать? Например: свет, bloom, позиция, сверху…" value={q}
          onChange={(e) => { setQ(e.target.value); setI(0); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') close();
            if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(found.length - 1, i + 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(0, i - 1)); }
            if (e.key === 'Enter') run(found[i]);
          }} />
        <div role="listbox">
          {found.map((it, k) => (
            <div key={it.id} role="option" aria-selected={k === i} className={`opt ${k === i ? 'on' : ''}`} onMouseEnter={() => setI(k)} onClick={() => run(it)}>
              <span>{it.label}</span><span className="quiet small mono">{it.hint}</span>
            </div>
          ))}
          {!found.length && <div className="opt quiet">Ничего не нашлось</div>}
        </div>
      </div>
    </div>
  );
}
