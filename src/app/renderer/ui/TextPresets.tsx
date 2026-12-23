import { useEffect, useRef, useState } from 'react';
import type { LayerT } from '../../../core/schema.js';
import { fontList } from '../../../core/text/fonts.js';
import { presetOf, TEXT_PRESETS } from '../../../core/text/presets.js';
import type { AppModel } from '../model.js';
import { textFonts } from '../render/text-fonts.js';
import { drawPresetThumb, THUMB_SECONDS } from '../render/text-preset-thumb.js';
import { applyTextPreset, fontIssues, locateFont, presetStart, replaceFont, sceneMarkers, selectedText, type TextPresetOpts } from '../text-actions.js';
import { targetShot } from '../actions.js';
import { winOf } from '../host-windows.js';
import { FontSelect, FONT_STATE } from './FontPicker.js';

/** Плитка пресета: неподвижный кадр, а под курсором — само движение. */
export function PresetThumb({ id, bg }: { id: string; bg: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const win = winOf(c), t0 = win.performance.now();
    let h = 0, timer = 0;
    // момент покоя: слова уже встали, уход ещё не начался
    const still = () => { if (!drawPresetThumb(c, id, 1.95)) timer = win.setTimeout(still, 150); };
    const step = () => { drawPresetThumb(c, id, ((win.performance.now() - t0) / 1000) % THUMB_SECONDS); h = win.requestAnimationFrame(step); };
    if (live) step(); else still();
    return () => { win.cancelAnimationFrame(h); win.clearTimeout(timer); };
  }, [id, live]);
  return <span className="thumb preset" style={{ background: bg }} onMouseEnter={() => setLive(true)} onMouseLeave={() => setLive(false)}><canvas ref={ref} width={320} height={180} aria-hidden /></span>;
}

/** Как ляжет пресет: куда, откуда считать начало, нужен ли уход и вид. */
export function TextPresetOptions({ model, target }: { model: AppModel; target?: LayerT }) {
  const o = model.textPreset, had = target ? { layer: target } : selectedText(model), n = model.selectedMarkerIds.length;
  const all = sceneMarkers(model, model.compositionShot ?? (model.selection?.kind === 'layer' ? model.selection.shot : targetShot(model))).length;
  const set = (x: Partial<typeof o>) => { model.textPreset = { ...o, ...x }; model.changed(); };
  return (
    <div className="preset-opts" role="group" aria-label="Как применить пресет текста">
      <label className="row small"><span className="quiet">Начало</span>
        <select aria-label="Начало движения" value={presetStart(model)} onChange={(e) => set({ start: e.target.value as TextPresetOpts['start'] })}>
          <option value="scene">с начала, по долям</option>
          <option value="playhead">с плейхеда</option>
          <option value="markers">по выбранным меткам ({n})</option>
          <option value="all">по всем меткам клипа ({all})</option>
        </select></label>
      <label className="row small"><input type="checkbox" checked={o.exit} onChange={(e) => set({ exit: e.target.checked })} />Уход в конце</label>
      {had && <label className="row small" title="Шрифт, кегль, цвет, обводка и выравнивание — как в пресете. Без галочки вид текста не меняется."><input type="checkbox" checked={o.restyle} onChange={(e) => set({ restyle: e.target.checked })} />Взять и вид пресета</label>}
      <p className="quiet small">{had ? `Ляжет на «${had.layer.name}»: слова${o.restyle ? '' : ', вид'}, свои аниматоры, ключи и эффекты останутся.` : 'Появится новый слой текста. Чтобы оживить готовый — сначала выдели его.'}</p>
    </div>
  );
}

/** «Пресет» в инспекторе слоя: какой стоит, сменить или применить заново. */
export function TextPresetBlock({ model, shot, layer }: { model: AppModel; shot: string; layer: LayerT }) {
  const now = presetOf(layer), [open, setOpen] = useState(false);
  return (
    <div className="group text-preset">
      <div className="row">
        <select aria-label="Пресет текста" value={now ?? ''} onChange={(e) => { if (e.target.value) applyTextPreset(model, e.target.value, { shot, layer }); }}>
          <option value="">— пресет движения…</option>
          {TEXT_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        {now && <button className="ghost small" aria-label="Применить пресет заново" title="Вернуть значения пресета; свои аниматоры, ключи и эффекты останутся" onClick={() => applyTextPreset(model, now, { shot, layer })}>Заново</button>}
        <button className="ghost small" aria-label="Как применять пресет" aria-expanded={open} onClick={() => setOpen(!open)}>Как…</button>
      </div>
      {open && <TextPresetOptions model={model} target={layer} />}
    </div>
  );
}

/** Полоса «Шрифт не найден»: чем показан текст сейчас, замена, поиск файла. */
export function FontBanner({ model }: { model: AppModel }) {
  const list = fontIssues(model).filter((f) => !model.fontsHidden.has(f.id));
  const [to, setTo] = useState<Record<string, string>>({});
  if (!list.length) return null;
  const first = fontList(model.doc!)[0]!.id;
  return (
    <div className="missing-files missing-fonts" role="alert" aria-label="Проблемы со шрифтами">
      <strong>Шрифты ({list.length})</strong> — тексты видны, но не тем шрифтом, которым набраны.
      <ul>{list.map((f) => { const pick = to[f.id] ?? first; return (
        <li key={f.id} data-font={f.id}><span title={f.id}>«{f.family}»: {FONT_STATE[f.state]} · текстов: {f.uses}</span>
          <span className="row">
            <FontSelect model={model} except={f.id} label={`Замена для ${f.family}`} value={pick} onPick={(id) => setTo({ ...to, [f.id]: id })} />
            <button className="small" aria-label={`Заменить ${f.family}`} onClick={() => replaceFont(model, f.id, pick)}>Заменить</button>
            <button className="small" aria-label={`Найти файл ${f.family}`} onClick={() => void locateFont(model, f.id)}>Файл…</button>
          </span></li>); })}</ul>
      <button className="ghost small" onClick={() => { textFonts.retry(); void window.innerlight.systemFonts(true).then(() => { textFonts.retry(); model.renderNow(); model.changed(); }); }}>Проверить снова</button>
      <button className="ghost small" onClick={() => { model.fontsHidden = new Set([...model.fontsHidden, ...list.map((f) => f.id)]); model.changed(); }}>Скрыть</button>
    </div>
  );
}
