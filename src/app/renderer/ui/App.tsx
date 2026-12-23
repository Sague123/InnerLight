import { FontBanner } from './TextPresets.js';
import { Icon } from './Icons.js';
import { KeyOperationDialog } from './KeyOperations.js';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AppModel } from '../model.js';
import { barBeatLabel, formatTime } from '../timeline-math.js';
import { actionForCombo, comboOf } from '../actions.js';
import { ExportDialog } from './ExportDialog.js';
import { HlaeImportDialog } from './HlaeImportDialog.js';
import { HlaePickPanel } from './HlaePickPanel.js';
import { ContextMenu } from './ContextMenu.js';
import { Dock } from './Dock.js';
import { Palette } from './Palette.js';
import { TopBar } from './TopBar.js';
import { LyricsDialog } from './LyricsDialog.js';
import { HelpDialog } from './HelpDialog.js';
import { HotkeysDialog } from './HotkeysDialog.js';
import { ProjectSettings } from './ProjectSettings.js';
import { EffectBrowser } from './EffectBrowser.js';
import { allWindows, focusedDocument } from '../host-windows.js';
import { createPortal } from 'react-dom';

export const useModel = (m: AppModel) => useSyncExternalStore(m.subscribe, m.getVersion);

export function App({ model }: { model: AppModel }) {
  useModel(model);
  useEffect(() => window.innerlight.onMenu((cmd) => {
    if (cmd === 'new') { model.projectSetup = 'new'; model.changed(); }
    if (cmd === 'settings' && model.project) { model.projectSetup = 'edit'; model.changed(); }
    if (cmd === 'open') void window.innerlight.openProject().then((p) => model.open(p)).catch((e) => model.toast(e.message, 'error'));
    if (cmd === 'import') void model.importAudio();
    if (cmd === 'importMedia') void model.importMedia();
    if (cmd === 'collect') void model.collectFiles();
    // в поле ввода Ctrl/Cmd+Z отменяет набор текста, а не правку проекта; поле может быть и в окне панели
    const doc = focusedDocument();
    const typing = !!(doc.activeElement as HTMLElement | null)?.closest('input, textarea');
    if (cmd === 'undo') typing ? doc.execCommand('undo') : model.undo();
    if (cmd === 'redo') typing ? doc.execCommand('redo') : model.redo();
    if (cmd === 'cut' || cmd === 'copy' || cmd === 'paste' || cmd === 'selectAll') {
      const handled = !typing && (cmd === 'selectAll' ? model.selectAll() : (model.mode === 'scene' || model.focusArea === 'keys') && (cmd === 'copy' ? model.copyKeys() : cmd === 'paste' ? model.pasteKeys() : model.copyKeys() && (model.deleteSelected(), true)));
      if (!handled) window.innerlight.editNative(cmd);
    }
  }), [model]);
  useKeys(model);
  // диалоги (палитра, экспорт, эффекты, справка…) живут в главном окне: вызвали из окна панели — поднять главное,
  // иначе диалог откроется за окном панели, а клавиши так и останутся в нём
  const modal = !!model.projectSetup || !!(model.project && (model.paletteOpen || model.exportOpen || model.lyricsOpen || model.helpOpen || model.hotkeysOpen || model.fxBrowser || model.keyOperation || model.hlae));
  useEffect(() => { if (modal && focusedDocument() !== document) window.innerlight.focusMain?.(); }, [modal]);
  return (
    <>
      {model.project ? <Shell model={model} /> : <Welcome model={model} />}
      {model.project && model.paletteOpen && <Palette model={model} />}
      {model.keyOperation && <KeyOperationDialog model={model} operation={model.keyOperation} />}
      {model.project && model.menu && (model.menu.win && model.menu.win !== window
        // щёлкнули в окне вынесенной панели — меню там же, а не в главном окне
        ? createPortal(<ContextMenu model={model} {...model.menu} />, model.menu.win.document.body)
        : <ContextMenu model={model} {...model.menu} />)}
      {model.project && model.lyricsOpen && <LyricsDialog model={model} />}
      {model.project && model.helpOpen && <HelpDialog model={model} />}
      {model.project && model.hotkeysOpen && <HotkeysDialog model={model} />}
      {model.project && model.fxBrowser && <EffectBrowser model={model} />}
      {model.projectSetup && (model.projectSetup === 'new' || model.project) && <ProjectSettings model={model} mode={model.projectSetup} onClose={() => { model.projectSetup = null; model.changed(); }} />}
      {model.project && model.hlae && <HlaeImportDialog model={model} />}
      {model.project && model.hlaePick && <HlaePickPanel model={model} />}
      {model.project && model.exportOpen && <ExportDialog model={model} onClose={() => { model.exportOpen = false; model.changed(); }} />}
      {model.project && model.missing.length > 0 && !model.missingHidden && (
        <div className="missing-files" role="alert" aria-label="Не найдены файлы">
          <strong>Не найдены файлы ({model.missing.length})</strong> — их слои и звук пропущены, пока файл не найден.
          <ul>{model.missing.map((f) => <li key={f}><span title={f}>{f.split(/[\\/]/).pop()}</span>
            <button className="small" onClick={() => void model.locateFile(f)}>Найти файл…</button></li>)}</ul>
          <button className="ghost small" onClick={() => { model.missingHidden = true; model.changed(); }}>Скрыть</button>
        </div>
      )}
      {model.project && <FontBanner model={model} />}
      <div className="toasts" role="status">{model.toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}
        {t.action && <button className="small" style={{ marginLeft: 10 }} onClick={() => { t.action!.run(); model.dismissToast(t.id); }}>{t.action.label}</button>}</div>)}</div>
    </>
  );
}

function Welcome({ model }: { model: AppModel }) {
  const [recent, setRecent] = useState<{ dir: string; name: string }[]>([]);
  useEffect(() => {
    void window.innerlight.recent().then(setRecent);
    void window.innerlight.autoOpen().then(async (dir) => { if (dir) await model.open(await window.innerlight.openProject(dir)); }).catch((e: Error) => model.toast(e.message, 'error'));
  }, [model]);
  const run = (p: Promise<Parameters<AppModel['open']>[0]>) => p.then((x) => model.open(x)).catch((e: Error) => model.toast(e.message, 'error'));
  return (
    <div className="welcome">
      <div className="card">
        <h1>InnerLight</h1>
        <p className="quiet">Моушн под музыку: ты на таймлайне, Claude — в помеченных слоях.</p>
        <div className="row" style={{ marginTop: 18 }}>
          <button className="primary" onClick={() => { model.projectSetup = 'new'; model.changed(); }}>Новый проект</button>
          <button onClick={() => run(window.innerlight.openProject())}>Открыть…</button>
        </div>
        {recent.length > 0 && (
          <div className="recent section">
            <div className="label">Недавние</div>
            {recent.map((r) => <button key={r.dir} className="ghost" title={r.dir} onClick={() => run(window.innerlight.openProject(r.dir))}>{r.name} <span className="quiet small">{r.dir}</span></button>)}
          </div>
        )}
      </div>
    </div>
  );
}

function Shell({ model }: { model: AppModel }) {
  return (
    <div className="app" onMouseDownCapture={(e) => {
      // где работал последним — от этого зависят «выделить всё» и инверсия
      const area = (e.target as HTMLElement).closest('[data-area]')?.getAttribute('data-area');
      if (area) model.focusArea = area as typeof model.focusArea;
    }}>
      <TopBar model={model} />
      <Dock model={model} />
    </div>
  );
}

function useKeys(model: AppModel) {
  useEffect(() => {
    const mac = window.innerlight.platform === 'darwin';
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (!model.project || model.menu || model.paletteOpen || model.exportOpen || model.hlae || model.lyricsOpen || model.helpOpen || model.hotkeysOpen || model.fxBrowser) return;
      const combo = comboOf(e, mac);
      // в полях ввода работает только палитра
      if (el.closest('input, select, textarea') && combo !== 'Mod+K') return;
      const a = actionForCombo(combo, model);
      if (!a || (a.when && !a.when(model))) return;
      e.preventDefault();
      a.run(model);
    };
    allWindows.addEventListener('keydown', onKey);
    return () => allWindows.removeEventListener('keydown', onKey);
  }, [model]);
}
