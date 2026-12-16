import { useState } from 'react';
import { minDuration } from '../timeline-math.js';
import type { AppModel } from '../model.js';
import { DEFAULT_SETUP, EXPORT_FORMATS, FPS_PRESETS, FRAME_PRESETS, presetOf, sanitizeSetup, type ProjectSetup } from '../../shared/project-setup.js';

const KEY = 'innerlight.newProject';
/** Последние настройки нового проекта — они же по умолчанию в следующий раз. */
export const lastSetup = (): ProjectSetup => {
  try { return sanitizeSetup({ ...DEFAULT_SETUP, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ProjectSetup>) }); } catch { return DEFAULT_SETUP; }
};
const remember = (s: ProjectSetup) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* нет хранилища */ } };

/**
 * Настройки проекта: кадр, частота, длина, формат экспорта по умолчанию, как брать файлы.
 * mode 'new' — перед созданием проекта (выбранное запоминается как умолчание), 'edit' — у открытого проекта (одна правка в истории).
 */
export function ProjectSettings({ model, mode, onClose }: { model: AppModel; mode: 'new' | 'edit'; onClose: () => void }) {
  const doc = mode === 'edit' ? model.doc : null;
  const [s, setS] = useState<ProjectSetup>(() => doc
    ? { w: doc.comp.w, h: doc.comp.h, fps: doc.comp.fps, duration: doc.comp.duration, media: doc.settings.media, exportFormat: doc.settings.exportFormat }
    : lastSetup());
  const [custom, setCustom] = useState(() => presetOf(s.w, s.h) === 'custom');
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<ProjectSetup>) => setS({ ...s, ...p });
  const preset = custom ? 'custom' : presetOf(s.w, s.h);
  const fpsCustom = !FPS_PRESETS.includes(s.fps);
  const min = doc ? minDuration(doc) : 0.1;

  const apply = async () => {
    const v = sanitizeSetup(s);
    if (mode === 'new') {
      remember(v);
      setBusy(true);
      try {
        const p = await window.innerlight.newProject(v, (window as unknown as { __newProjectDir?: string }).__newProjectDir);
        if (p) { onClose(); await model.open(p); }
      } catch (e) { model.toast((e as Error).message, 'error'); } finally { setBusy(false); }
      return;
    }
    const d = model.doc!;
    const comp: { w?: number; h?: number; fps?: number; duration?: number } = {};
    if (v.w !== d.comp.w) comp.w = v.w;
    if (v.h !== d.comp.h) comp.h = v.h;
    if (v.fps !== d.comp.fps) comp.fps = v.fps;
    const dur = Math.max(min, v.duration);
    if (Math.abs(dur - d.comp.duration) > 1e-6) comp.duration = dur;
    const settings: { media?: 'link' | 'copy'; exportFormat?: ProjectSetup['exportFormat'] } = {};
    if (v.media !== d.settings.media) settings.media = v.media;
    if (v.exportFormat !== d.settings.exportFormat) settings.exportFormat = v.exportFormat;
    const cmds = [
      ...(Object.keys(comp).length ? [{ type: 'set_comp' as const, ...comp }] : []),
      ...(Object.keys(settings).length ? [{ type: 'set_settings' as const, ...settings }] : []),
    ];
    if (!cmds.length || model.dispatch(cmds, 'настройки проекта')) onClose();
  };

  const num = (label: string, value: number, on: (v: number) => void, step = 1) => (
    <input type="number" aria-label={label} value={value} step={step} disabled={busy}
      onKeyDown={(e) => e.stopPropagation()} onChange={(e) => { const x = Number(e.target.value.replace(',', '.')); if (Number.isFinite(x)) on(x); }} />
  );

  return (
    <div className="palette-back" onMouseDown={() => !busy && onClose()}>
      <div className="palette export" role="dialog" aria-label={mode === 'new' ? 'Новый проект' : 'Настройки проекта'} onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <h3 style={{ margin: '0 0 12px' }}>{mode === 'new' ? 'Новый проект' : 'Настройки проекта'}</h3>
        <div className="kv">
          <span className="quiet">Кадр</span>
          <select aria-label="Формат кадра" value={preset} disabled={busy} onChange={(e) => {
            const p = FRAME_PRESETS.find((x) => x.id === e.target.value);
            if (p) { setCustom(false); set({ w: p.w, h: p.h }); } else setCustom(true);
          }}>
            {FRAME_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            <option value="custom">Свой размер…</option>
          </select>
          {preset === 'custom' && <><span className="quiet">Размер, px</span>
            <div className="vec two">{num('Ширина кадра', s.w, (w) => set({ w }))}{num('Высота кадра', s.h, (h) => set({ h }))}</div></>}
          <span className="quiet">Кадров в секунду</span>
          <div className="row" style={{ gap: 6 }}>
            <select aria-label="Частота кадров" value={fpsCustom ? 'custom' : String(s.fps)} disabled={busy} onChange={(e) => { if (e.target.value !== 'custom') set({ fps: Number(e.target.value) }); else set({ fps: 23.976 }); }}>
              {FPS_PRESETS.map((f) => <option key={f} value={f}>{f}</option>)}
              <option value="custom">своя…</option>
            </select>
            {fpsCustom && num('Своя частота кадров', s.fps, (fps) => set({ fps }), 0.001)}
          </div>
          <span className="quiet">Длина, с</span>
          {num('Длина проекта', s.duration, (duration) => set({ duration }), 0.1)}
          <span className="quiet">Экспорт по умолчанию</span>
          <select aria-label="Формат экспорта по умолчанию" value={s.exportFormat} disabled={busy} onChange={(e) => set({ exportFormat: e.target.value as ProjectSetup['exportFormat'] })}>
            {EXPORT_FORMATS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
          <span className="quiet">Файлы (звук, фото, видео)</span>
          <select aria-label="Как брать файлы" value={s.media} disabled={busy} onChange={(e) => set({ media: e.target.value as 'link' | 'copy' })}>
            <option value="link">Ссылкой — файл остаётся на месте</option>
            <option value="copy">Копировать в папку проекта</option>
          </select>
        </div>
        <p className="quiet small">
          {s.media === 'link'
            ? 'Проект ссылается на файлы там, где они лежат. Чтобы перенести проект на другой компьютер — «Собрать файлы» скопирует всё в папку проекта.'
            : 'Каждый добавленный файл копируется в media/ внутри проекта — проект переносится папкой целиком.'}
          {doc && s.duration < min ? ` Короче ${min.toFixed(2)} с нельзя — там шоты или звук.` : ''}
          {mode === 'new' ? ' Всё можно поменять потом: Файл → Настройки проекта.' : ''}
        </p>
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button className="ghost" disabled={busy} onClick={onClose}>Отмена</button>
          <button className="primary" disabled={busy} onClick={() => void apply()}>{mode === 'new' ? 'Создать…' : 'Применить'}</button>
        </div>
      </div>
    </div>
  );
}
