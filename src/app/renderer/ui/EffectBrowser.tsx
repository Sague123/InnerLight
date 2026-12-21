import { Icon as ControlIcon } from './Icons.js';
import { useState } from 'react';
import { BASE_FX_PRESETS, type FxPreset, type FxPresetItem } from '../../../core/effect-presets.js';
import { listSpecs } from '../../../core/registry.js';
import { loadPref, savePref, type AppModel } from '../model.js';
import { fxPreview } from '../render/fx-preview.js';
import { tileMatches } from './Library.js';
import { FX_CATEGORY, FX_WORDS } from './Picker.js';

const CATS = ['Свет', 'Размытие', 'Искажение', 'Стилизация', 'Цвет и плёнка', 'Время', 'Keying & Matte'] as const;
/** Эффекты, которые двигаются сами (без ключей). */
const LIVE = new Set(['displace', 'glitch', 'grain', 'echo']);

/** Для плитки эффект показан заметнее, чем по умолчанию: превью маленькое. */
const DEMO: Record<string, Record<string, unknown>> = {
  glow: { intensity: 1.4, radius: 0.5, threshold: 0.3, color: '#FF7AC0' }, bloom: { intensity: 1.2, threshold: 0.4 }, flash: { amount: 0.5 },
  blur: { amount: 0.6 }, zoomBlur: { amount: 0.6, center: [0.3, 0.5] }, chromatic: { amount: 2, mode: 'horizontal' },
  goo: { viscosity: 0.9, threshold: 0.45 }, displace: { amount: 0.5, scale: 1.2, noise: 'waves' }, mirror: { segments: 6 },
  glitch: { strength: 0.9, blockSize: 0.15, rgbShift: 1.2 }, pixelate: { size: 20 }, echo: { copies: 4, delay: 0.06, decay: 0.6 },
  grade: { saturation: 0.2, contrast: 1.4, temperature: -1 }, grain: { amount: 0.7, size: 1 }, vignette: { amount: 0.9, softness: 0.2, color: '#3A1030' },
  letterbox: { ratio: 3, color: '#000000' },
};

function Preview({ items }: { items: FxPresetItem[] }) {
  const url = fxPreview(items);
  return <span className="fx-thumb">{url ? <img src={url} alt="" draggable={false} /> : null}</span>;
}

/** Выбор эффекта как в библиотеке: категории, поиск, фильтр, плитки с живым превью и пресетами; «Мои» — свои пресеты. */
export function EffectBrowser({ model }: { model: AppModel }) {
  const fb = model.fxBrowser!;
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string | null>(loadPref<string | null>('fxCat', null));
  const [live, setLive] = useState(false);
  const pick = (c: string | null) => { setCat(c); savePref('fxCat', c); };
  const close = () => { model.fxBrowser = null; model.changed(); };
  const add = (items: FxPresetItem[], reason: string) => { if (model.addEffects(fb.target, items, reason)) close(); };
  const specs = listSpecs('effect').filter((s) => {
    if (!fb.target.includes('/layers/') && !s.fx?.targets.includes('shot-post')) return false;
    if (live && !LIVE.has(s.type)) return false;
    if (q) return tileMatches({ name: s.label, mark: s.type, words: `${FX_WORDS[s.type] ?? ''} ${(BASE_FX_PRESETS[s.type] ?? []).map((p) => p.name).join(' ')}` }, q);
    return !cat || cat === 'Мои' ? cat !== 'Мои' : FX_CATEGORY[s.type] === cat;
  });
  const mine = model.fxPresets.filter((p) => !q || tileMatches({ name: p.name, mark: '', words: p.items.map((i) => i.type).join(' ') }, q));
  const showMine = cat === 'Мои' || (!!q && mine.length > 0);
  return (
    <div className="palette-back" onMouseDown={close}>
      <div className="palette fx-browser" role="dialog" aria-label="Эффекты" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Эффекты · {fb.title}</h3>
          <button className="ghost small" aria-label="Закрыть" onClick={close}><ControlIcon name="close" /></button>
        </div>
        <input type="search" autoFocus className="search" aria-label="Поиск эффекта" placeholder="Поиск: свечение, глитч, неон, kaleido…" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && specs[0]) add([{ type: specs[0].type, params: {} }], specs[0].label.toLowerCase()); }} />
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <div className="chips" role="group" aria-label="Категории эффектов">
            <button className={!cat && !q ? 'on' : ''} aria-pressed={!cat} onClick={() => { pick(null); setQ(''); }}>Все</button>
            {CATS.map((c) => <button key={c} className={cat === c && !q ? 'on' : ''} aria-pressed={cat === c} onClick={() => { pick(c); setQ(''); }}>{c}</button>)}
            <button className={cat === 'Мои' && !q ? 'on' : ''} aria-pressed={cat === 'Мои'} onClick={() => { pick('Мои'); setQ(''); }}>Мои · {model.fxPresets.length}</button>
          </div>
          <label className="row small quiet"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />двигаются сами</label>
        </div>
        <div className="fx-body">
          {showMine && <>
            {!mine.length && <p className="quiet small">Своих пресетов пока нет. Отметь эффекты у объекта галочками и нажми «Сохранить как пресет».</p>}
            <div className="fx-tiles">
              {mine.map((p: FxPreset) => (
                <div key={p.id} className="fx-tile">
                  <button className="fx-main" onClick={() => add(p.items, `пресет «${p.name}»`)} title={p.items.map((i) => listSpecs('effect').find((s) => s.type === i.type)?.label ?? i.type).join(' + ')}>
                    <Preview items={p.items} />
                    <span className="small">{p.name}</span>
                    <span className="quiet small">{p.items.length > 1 ? `${p.items.length} эффекта` : listSpecs('effect').find((s) => s.type === p.items[0]?.type)?.label}</span>
                  </button>
                  <button className="ghost small fx-del" aria-label={`Удалить пресет ${p.name}`} onClick={() => model.deleteFxPreset(p.id)}><ControlIcon name="close" /></button>
                </div>
              ))}
            </div>
          </>}
          {cat !== 'Мои' || q ? (
            <div className="fx-tiles">
              {!specs.length && !showMine && <p className="quiet small">Ничего не нашлось по «{q}».</p>}
              {specs.map((s) => (
                <div key={s.type} className="fx-tile" data-fx={s.type}>
                  <button className="fx-main" onClick={() => add([{ type: s.type, params: {} }], s.label.toLowerCase())}>
                    <Preview items={[{ type: s.type, params: DEMO[s.type] ?? {} }]} />
                    <span className="small">{s.label}</span>
                    <span className="quiet small">{FX_CATEGORY[s.type]}</span>
                  </button>
                  <div className="fx-presets">
                    {(BASE_FX_PRESETS[s.type] ?? []).map((p) => (
                      <button key={p.id} className="chip-sm" title={`Пресет: ${p.name}`} onClick={() => { if (model.addBuiltInFxPreset(fb.target, p.id, `${s.label.toLowerCase()}: ${p.name.toLowerCase()}`)) close(); }}>{p.name}</button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
