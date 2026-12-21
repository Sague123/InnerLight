import { useEffect, useState } from 'react';
import { rangeOf } from '../../../core/range.js';
import { parseTime } from '../graph-math.js';
import type { AppModel } from '../model.js';
import { formatTime, retime } from '../timeline-math.js';
import { Icon } from './Icons.js';
import { KeyOperations } from './KeyOperations.js';
import { ZoomSlider } from './Zoom.js';

/** Редактируемый таймкод мм:сс.хх: Enter или уход фокуса — применить, Escape — вернуть. */
function TimeField({ label, title, value, onCommit }: { label: string; title: string; value: number | null; onCommit: (t: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value === null ? '' : formatTime(value));
  const commit = () => {
    if (draft === null) return;
    const t = parseTime(draft);
    setDraft(null);
    if (t !== null) onCommit(t);
  };
  return <input className="tc-field mono" aria-label={label} title={title} placeholder="--:--.--" value={shown}
    onFocus={(e) => { setDraft(value === null ? '' : formatTime(value)); e.currentTarget.select(); }}
    onChange={(e) => setDraft(e.target.value)} onBlur={commit}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(null); e.currentTarget.blur(); } }} />;
}

/**
 * Две пары таймкодов в шапке. Первая — видимая область таймлайна (меняет только масштаб и прокрутку, документ не трогает).
 * Вторая — In/Out пререндера: те же жёлтые ручки на линейке (comp.range), что и клавиши I / O.
 * Справа от них — масштаб и операции с ключами «Монтажа» (раньше жили в отдельном ряду под вкладкой).
 */
export function HeaderRanges({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const [, tick] = useState(0);
  useEffect(() => model.onView(() => tick((n) => n + 1)), [model]);
  const view = model.activeView;
  const [va, vb] = view?.get() ?? [0, doc.comp.duration];
  const r = rangeOf(doc);
  const fps = 1 / doc.comp.fps;
  const setView = (a: number, b: number) => { if (view && Number.isFinite(a) && Number.isFinite(b) && b - a >= 0.05 && a >= 0) view.set(a, b); };
  const setRange = (edge: 'in' | 'out', t: number) => {
    const cr = doc.comp.range;
    const a = edge === 'in' ? t : r?.a ?? 0, b = edge === 'out' ? t : r?.b ?? doc.comp.duration;
    if (!(b > a + fps - 1e-9) || a < 0 || b > doc.comp.duration + 1e-6) { model.toast('In должен быть раньше Out, оба внутри клипа', 'error'); return; }
    const next = { in: cr ? retime(doc, cr.in, a) : { s: Math.round(a * 10000) / 10000 }, out: cr ? retime(doc, cr.out, b) : { s: Math.round(b * 10000) / 10000 } };
    model.dispatch([{ type: 'set_range', range: next }], edge === 'in' ? 'вход пререндера' : 'выход пререндера');
  };
  const montage = model.mode === 'montage' && !model.activeComposition;
  const clip = model.views.montage;
  const audio = model.selection?.kind === 'audio' ? doc.audio.find((a) => a.id === (model.selection as { id: string }).id) : undefined;
  return (
    <div className="range-pairs" role="group" aria-label="Диапазоны таймлайна">
      <span className="pair" role="group" aria-label="Видимая область таймлайна">
        <i className="pair-icon" title="Видимая область таймлайна: начало и конец того, что видно. Меняет только масштаб и прокрутку, документ не трогает"><Icon name="viewspan" /></i>
        <TimeField label="Видимая область: начало" title="Начало видимой области (мм:сс.хх). Меняет только масштаб и прокрутку" value={view ? va : null} onCommit={(t) => setView(t, vb)} />
        <TimeField label="Видимая область: конец" title="Конец видимой области (мм:сс.хх). Меняет только масштаб и прокрутку" value={view ? vb : null} onCommit={(t) => setView(va, t)} />
      </span>
      <span className="pair range" role="group" aria-label="In/Out пререндера">
        <i className="pair-icon" title="In/Out пререндера: жёлтые ручки на линейке, клавиши I / O. В экспорт попадает, только если в окне экспорта выбрать «Отрезок»"><Icon name="prerange" /></i>
        <TimeField label="In пререндера" title="In пререндера (мм:сс.хх); I — в плейхед" value={r ? r.a : null} onCommit={(t) => setRange('in', t)} />
        <TimeField label="Out пререндера" title="Out пререндера (мм:сс.хх); O — в плейхед" value={r ? r.b : null} onCommit={(t) => setRange('out', t)} />
        {doc.comp.range && <button className="mini icon" aria-label="Сбросить In/Out" title="Сбросить In/Out пререндера (Alt+X)" onClick={() => model.clearRange()}><Icon name="close" /></button>}
      </span>
      {montage && clip?.fitClip && <span className="pair zoom" role="group" aria-label="Масштаб">
        <button className="mini icon" aria-label="Показать весь клип" title="Показать весь клип: выбранный клип (или клип с выделенными ключами, или под плейхедом) по ширине окна. Ключи и кривые не меняются" disabled={!clip.canFitClip?.()} onClick={() => clip.fitClip?.()}><Icon name="fit" /></button>
        <button className="mini icon" aria-label="Вся композиция" title="Вся композиция по ширине" onClick={() => clip.fitAll?.()}><Icon name="fitall" /></button>
        <ZoomSlider model={model} />
      </span>}
      {montage && model.selectedKeys.length > 0 && <KeyOperations model={model} />}
      {montage && audio && <button className="primary" disabled={model.analysis[audio.id]?.status === 'running' || !audio.file || !model.audio.has(audio.file)} onClick={() => void model.analyze(audio.id)}>{model.analysis[audio.id]?.status === 'running' ? 'Анализ…' : 'Анализ аудио…'}</button>}
    </div>
  );
}
