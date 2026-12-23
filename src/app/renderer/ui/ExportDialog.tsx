import { fontIssues } from '../text-actions.js';
import { FONT_STATE } from './FontPicker.js';
import { useEffect, useRef, useState } from 'react';
import { clipFrames, exportFrames, rangeOf } from '../../../core/range.js';
import { resolveShutter, type ShutterRule } from '../../../core/motion/shutter-rule.js';
import { EXPORT_FORMATS } from '../../shared/project-setup.js';
import type { AppModel } from '../model.js';
import { formatTime } from '../timeline-math.js';

type Format = 'mp4' | 'prores' | 'png';
interface Opts { format: Format; scale: number; mb: number; shutter: number }
const KEY = 'innerlight.export';
const load = (): Opts => {
  try { return { format: 'mp4', scale: 1, mb: 1, shutter: 180, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Opts>) }; } catch { return { format: 'mp4', scale: 1, mb: 1, shutter: 180 }; }
};

/** Экспорт: формат, размер, motion blur; прогресс с оценкой времени и отменой. */
export function ExportDialog({ model, onClose }: { model: AppModel; onClose: () => void }) {
  // формат — по умолчанию из настроек проекта; размер и motion blur — как в прошлый раз
  const [o, setO] = useState<Opts>(() => ({ ...load(), format: model.doc!.settings.exportFormat }));
  const [run, setRun] = useState<{ frame: number; frames: number; started: number } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; out?: string; error?: string } | null>(null);
  const started = useRef(0);
  // конфликт затворов (локальный Motion Blur слоёв + глобальный): выбор обязателен и не запоминается между экспортами
  const [rule, setRule] = useState<ShutterRule | undefined>(undefined);
  const doc = model.doc!;
  useEffect(() => window.innerlight.onExportProgress((p) => setRun({ ...p, started: started.current })), []);
  const set = (p: Partial<Opts>) => { const n = { ...o, ...p }; setO(n); try { localStorage.setItem(KEY, JSON.stringify(n)); } catch { /* нет хранилища */ } };
  const w = Math.round((doc.comp.w * o.scale) / 2) * 2, h = Math.round((doc.comp.h * o.scale) / 2) * 2;
  // отрезок: если задан — по умолчанию экспортируется он (выбор живёт, пока открыто окно)
  const range = rangeOf(doc);
  const [useRange, setUseRange] = useState(false); // диапазон In/Out — только по явному выбору
  const span = exportFrames(doc, useRange && !!range);
  const frames = span.count;
  const shutter = resolveShutter(doc, o.mb, rule);
  const start = async (out?: string) => {
    if (shutter.error) { setResult({ ok: false, error: shutter.error }); return; }
    model.pause();
    await model.flush();
    started.current = performance.now();
    setResult(null);
    setRun({ frame: 0, frames, started: started.current });
    const r = await window.innerlight.startExport({ dir: model.project!.dir, ...o, range: useRange && !!range, ...(rule ? { shutterRule: rule } : {}), ...(out ? { out } : {}) });
    setRun(null);
    if (r.cancelled && !r.error) return;
    setResult(r);
    if (r.ok) model.toast(`Экспорт готов: ${r.out}`);
  };
  (window as unknown as { __exportStart?: (out: string) => Promise<void> }).__exportStart = start; // для автотестов
  const eta = run && run.frame > 2 ? ((performance.now() - run.started) / run.frame) * (run.frames - run.frame) / 1000 : null;
  return (
    <div className="palette-back" onMouseDown={() => !run && onClose()}>
      <div className="palette export" role="dialog" aria-label="Экспорт" onMouseDown={(e) => e.stopPropagation()}>
        <h3 style={{ margin: '0 0 12px' }}>Экспорт</h3>
        <div className="kv">
          <span className="quiet">Что</span>
          <select aria-label="Что экспортировать" value={useRange && range ? 'range' : 'all'} disabled={!!run || !range} onChange={(e) => setUseRange(e.target.value === 'range')}
            title={range ? undefined : 'Отрезок не задан: поставь вход и выход на таймлайне (I / O)'}>
            <option value="all">Весь клип — {formatTime(0)}–{formatTime(clipFrames(doc) / doc.comp.fps)}</option>
            {range && <option value="range">Отрезок — {formatTime(range.a)}–{formatTime(range.b)}</option>}
          </select>
          <span className="quiet">Формат</span>
          <select aria-label="Формат" value={o.format} disabled={!!run} onChange={(e) => set({ format: e.target.value as Format })}>
            {EXPORT_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
          <span className="quiet">Размер</span>
          <select aria-label="Размер" value={o.scale} disabled={!!run} onChange={(e) => set({ scale: Number(e.target.value) })}>
            <option value={1}>100 % — {doc.comp.w}×{doc.comp.h}</option>
            <option value={0.5}>50 % — черновик</option>
            <option value={0.25}>25 % — быстрый черновик</option>
          </select>
          <span className="quiet">Motion blur</span>
          <select aria-label="Motion blur" value={o.mb} disabled={!!run} onChange={(e) => set({ mb: Number(e.target.value) })}>
            <option value={1}>выкл.</option>
            <option value={4}>4 подкадра</option>
            <option value={8}>8 подкадров</option>
            <option value={16}>16 подкадров (медленно)</option>
          </select>
          {o.mb > 1 && <><span className="quiet">Затвор, °</span>
            <input type="number" aria-label="Угол затвора" min={1} max={360} value={o.shutter} disabled={!!run} onChange={(e) => set({ shutter: Math.max(1, Math.min(360, Number(e.target.value) || 180)) })} /></>}
        </div>
        {o.mb > 1 && shutter.layers.length > 0 && (
          <fieldset className="shutter-conflict" role="radiogroup" aria-label="Конфликт затворов" disabled={!!run}>
            <legend className="small">Конфликт затворов: в проекте есть локальный Motion Blur ({shutter.layers.length}), и включён глобальный</legend>
            <label className="small"><input type="radio" name="shutter-rule" checked={rule === 'local'} onChange={() => setRule('local')} /> Использовать локальный Motion Blur слоёв (глобальный затвор выключается)</label>
            <label className="small"><input type="radio" name="shutter-rule" checked={rule === 'global'} onChange={() => setRule('global')} /> Использовать глобальный затвор (локальный Motion Blur слоёв не применяется)</label>
            {!rule && <span className="err small">Выберите один — иначе движение было бы размыто дважды.</span>}
          </fieldset>
        )}
        <p className="quiet small">{w}×{h}, {doc.comp.fps} к/с, {frames} кадров ({(frames / doc.comp.fps).toFixed(1)} с{span.first ? `, с ${formatTime(span.first / doc.comp.fps)}` : ''}){o.mb > 1 ? ` · рендер ×${o.mb}` : ''}. Звук сводится из дорожек проекта с их сдвигом и громкостью.</p>
        {fontIssues(model).map((x) => <p key={x.id} className="small warn" role="status">⚠ Шрифт «{x.family}»: {FONT_STATE[x.state]}. Так же будет и в видео (текстов: {x.uses}).</p>)}
        {run && (
          <div className="progress" aria-label="Прогресс экспорта">
            <div className="bar"><div style={{ width: `${(run.frame / run.frames) * 100}%` }} /></div>
            <div className="row small" style={{ justifyContent: 'space-between' }}>
              <span>кадр {run.frame} из {run.frames}</span>
              <span className="quiet">{eta !== null ? `осталось ~${Math.ceil(eta)} с` : 'запуск…'}</span>
            </div>
          </div>
        )}
        {result && !result.ok && <p className="err small">Не получилось: {result.error}</p>}
        {result?.ok && <p className="small">Готово: <span className="mono">{result.out}</span></p>}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          {run ? <button onClick={() => void window.innerlight.cancelExport()}>Отменить</button> : <>
            {result?.ok && result.out && <button className="ghost" onClick={() => void window.innerlight.showFile(result.out!)}>Показать файл</button>}
            <button className="ghost" onClick={onClose}>Закрыть</button>
            <button className="primary" disabled={!!shutter.error} onClick={() => void start()}>Экспортировать…</button>
          </>}
        </div>
      </div>
    </div>
  );
}
