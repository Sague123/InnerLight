import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AppModel } from '../model.js';
import { barBeatLabel, formatTime } from '../timeline-math.js';
import { Inspector } from './Inspector.js';
import { LayoutButtons, layoutVars, Splitter } from './Layout.js';
import { Layers } from './Layers.js';
import { Library } from './Library.js';
import { actionForCombo, comboOf } from '../actions.js';
import { ClaudePanel } from './ClaudePanel.js';
import { ExportDialog } from './ExportDialog.js';
import { Palette } from './Palette.js';
import { ParticleEditor } from './ParticleEditor.js';
import { LyricsDialog } from './LyricsDialog.js';
import { SceneTimeline } from './SceneTimeline.js';
import { Timeline } from './Timeline.js';
import { Viewport } from './Viewport.js';

export const useModel = (m: AppModel) => useSyncExternalStore(m.subscribe, m.getVersion);

export function App({ model }: { model: AppModel }) {
  useModel(model);
  useEffect(() => window.innerlight.onMenu((cmd) => {
    if (cmd === 'new') void window.innerlight.newProject().then((p) => model.open(p)).catch((e) => model.toast(e.message, 'error'));
    if (cmd === 'open') void window.innerlight.openProject().then((p) => model.open(p)).catch((e) => model.toast(e.message, 'error'));
    if (cmd === 'import') void model.importAudio();
    // в поле ввода Ctrl/Cmd+Z отменяет набор текста, а не правку проекта
    const typing = !!(document.activeElement as HTMLElement | null)?.closest('input, textarea');
    if (cmd === 'undo') typing ? document.execCommand('undo') : model.undo();
    if (cmd === 'redo') typing ? document.execCommand('redo') : model.redo();
    if (cmd === 'cut' || cmd === 'copy' || cmd === 'paste' || cmd === 'selectAll') {
      const handled = !typing && model.mode === 'scene' && (cmd === 'copy' ? model.copyKeys() : cmd === 'paste' ? model.pasteKeys() : cmd === 'selectAll' ? model.selectAllKeys() : model.copyKeys() && (model.deleteSelected(), true));
      if (!handled) window.innerlight.editNative(cmd);
    }
  }), [model]);
  useKeys(model);
  return (
    <>
      {model.project ? <Shell model={model} /> : <Welcome model={model} />}
      {model.project && model.particles && <ParticleEditor model={model} />}
      {model.project && model.paletteOpen && <Palette model={model} />}
      {model.project && model.lyricsOpen && <LyricsDialog model={model} />}
      {model.project && model.exportOpen && <ExportDialog model={model} onClose={() => { model.exportOpen = false; model.changed(); }} />}
      <div className="toasts" role="status">{model.toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}</div>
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
          <button className="primary" onClick={() => run(window.innerlight.newProject())}>Новый проект</button>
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
  const l = model.layout;
  return (
    <div className="app">
      <Header model={model} />
      <div className={`workspace ${l.timelineFull ? 'tl-full' : 'tl-center'} ${l.timelineOpen ? '' : 'tl-collapsed'}`} style={layoutVars(l) as React.CSSProperties}>
        {l.leftOpen && <aside className="panel left" aria-label={model.mode === 'montage' ? 'Библиотека' : 'Слои'}>{model.mode === 'montage' ? <Library model={model} /> : <Layers model={model} />}</aside>}
        <Viewport model={model} />
        {l.rightOpen && <aside className="panel right">
          <div className="tabs small" role="tablist" aria-label="Правая панель" style={{ marginBottom: 10 }}>
            <button role="tab" aria-selected={model.rightTab === 'inspector'} className={model.rightTab === 'inspector' ? 'active' : ''} onClick={() => { model.rightTab = 'inspector'; model.changed(); }}>Инспектор</button>
            <button role="tab" aria-selected={model.rightTab === 'claude'} className={model.rightTab === 'claude' ? 'active' : ''} onClick={() => { model.rightTab = 'claude'; model.changed(); }}>
              Claude{model.claude.pending.length ? ` · ${model.claude.pending.length}` : model.claude.running ? ' ●' : ''}
            </button>
          </div>
          {model.rightTab === 'inspector' ? <Inspector model={model} /> : <ClaudePanel model={model} />}
        </aside>}
        {model.mode === 'montage' ? <Timeline model={model} /> : <SceneTimeline model={model} />}
        <Splitter model={model} edge="left" />
        <Splitter model={model} edge="right" />
        <Splitter model={model} edge="timeline" />
      </div>
    </div>
  );
}

function Header({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const time = useRef<HTMLSpanElement>(null), bar = useRef<HTMLSpanElement>(null);
  useEffect(() => model.onTick((t) => {
    if (time.current) time.current.textContent = formatTime(t);
    if (bar.current && model.doc) bar.current.textContent = barBeatLabel(model.doc.grid, t);
  }), [model]);
  return (
    <header className="top">
      <strong>InnerLight</strong>
      <div className="tabs" role="tablist" aria-label="Режим">
        <button role="tab" aria-selected={model.mode === 'montage'} className={model.mode === 'montage' ? 'active' : ''} onClick={() => model.setMode('montage')}>Монтаж</button>
        <button role="tab" aria-selected={model.mode === 'scene'} className={model.mode === 'scene' ? 'active' : ''} onClick={() => model.setMode('scene')}>Сцена</button>
      </div>
      <span className="quiet" title={model.project?.dir}>{model.project?.name} · {model.saveState === 'saved' ? 'сохранено' : model.saveState === 'saving' ? 'сохраняю…' : 'ошибка сохранения'}</span>
      <div className="grow" />
      <button aria-label="Отменить" title="Отменить (Ctrl/Cmd+Z)" disabled={!model.store?.canUndo} onClick={() => model.undo()}>↶</button>
      <button aria-label="Повторить" title="Повторить (Shift+Ctrl/Cmd+Z)" disabled={!model.store?.canRedo} onClick={() => model.redo()}>↷</button>
      <span className="transport">
        <button className="ghost" aria-label="Доля назад" title="Доля назад (Shift+←)" onClick={() => model.stepBeat(-1)}>«</button>
        <button className="ghost" aria-label="Кадр назад" title="Кадр назад (←)" onClick={() => model.step(-1)}>‹</button>
        <button className="primary" aria-label={model.playing ? 'Пауза' : 'Воспроизвести'} title="Пробел" onClick={() => model.toggle()} style={{ minWidth: 44 }}>{model.playing ? '❚❚' : '▶'}</button>
        <button className="ghost" aria-label="Кадр вперёд" title="Кадр вперёд (→)" onClick={() => model.step(1)}>›</button>
        <button className="ghost" aria-label="Доля вперёд" title="Доля вперёд (Shift+→)" onClick={() => model.stepBeat(1)}>»</button>
      </span>
      <span className="timecode" ref={time}>{formatTime(model.time)}</span>
      <span className="quiet mono small" ref={bar}>{barBeatLabel(doc.grid, model.time)}</span>
      <span className="pill" title={doc.grid.source === 'manual' ? 'сетка задана вручную' : 'сетка из анализа'}>{doc.grid.bpm} BPM</span>
      <div className="grow" />
      <LayoutButtons model={model} />
      <button className="ghost" onClick={() => void window.innerlight.reveal(model.project!.dir)} title="Открыть папку проекта">Папка</button>
      <button className="primary" title="Mod+E" onClick={() => { model.exportOpen = true; model.changed(); }}>Экспорт…</button>
    </header>
  );
}

function useKeys(model: AppModel) {
  useEffect(() => {
    const mac = window.innerlight.platform === 'darwin';
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (!model.project || model.paletteOpen || model.exportOpen || model.lyricsOpen) return;
      const combo = comboOf(e, mac);
      // в полях ввода работает только палитра
      if (el.closest('input, select, textarea') && combo !== 'Mod+K') return;
      const a = actionForCombo(combo, model);
      if (!a || (a.when && !a.when(model))) return;
      e.preventDefault();
      a.run(model);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [model]);
}
