import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AppModel } from '../model.js';
import { barBeatLabel, formatTime } from '../timeline-math.js';
import { Inspector } from './Inspector.js';
import { Layers } from './Layers.js';
import { Library } from './Library.js';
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
  }), [model]);
  useKeys(model);
  return (
    <>
      {model.project ? <Shell model={model} /> : <Welcome model={model} />}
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
  return (
    <div className="app">
      <Header model={model} />
      <div className="workspace">
        <aside className="panel left">{model.mode === 'montage' ? <Library model={model} /> : <Layers model={model} />}</aside>
        <Viewport model={model} />
        <aside className="panel right"><Inspector model={model} /></aside>
        <Timeline model={model} />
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
      <button className="primary" aria-label={model.playing ? 'Пауза' : 'Воспроизвести'} title="Пробел" onClick={() => model.toggle()} style={{ minWidth: 44 }}>{model.playing ? '❚❚' : '▶'}</button>
      <span className="timecode" ref={time}>{formatTime(model.time)}</span>
      <span className="quiet mono small" ref={bar}>{barBeatLabel(doc.grid, model.time)}</span>
      <span className="pill" title={doc.grid.source === 'manual' ? 'сетка задана вручную' : 'сетка из анализа'}>{doc.grid.bpm} BPM</span>
      <div className="grow" />
      <button className="ghost" onClick={() => void window.innerlight.reveal(model.project!.dir)}>Папка проекта</button>
    </header>
  );
}

function useKeys(model: AppModel) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, select, textarea') || !model.project) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return; // сочетания с Ctrl/Cmd обрабатывает меню
      const k = e.key;
      const handled = (() => {
        if (k === ' ') return model.toggle(), true;
        if (k === 'Tab') return model.setMode(model.mode === 'montage' ? 'scene' : 'montage'), true;
        if (k === 'ArrowRight') return e.shiftKey ? model.stepBeat(1) : model.step(1), true;
        if (k === 'ArrowLeft') return e.shiftKey ? model.stepBeat(-1) : model.step(-1), true;
        if (k === 'Home') return model.seek(0), true;
        if (k === 's' || k === 'ы') return model.splitShot(), true;
        if (k === 'm' || k === 'ь') return model.addMarker(), true;
        if (k === 't' || k === 'е') return model.tap(), true;
        if (k === 'Delete' || k === 'Backspace') return model.deleteSelection(), true;
        if (k === '=' || k === '+') return (model.zoom = Math.min(800, model.zoom * 1.25)), model.changed(), true;
        if (k === '-') return (model.zoom = Math.max(10, model.zoom / 1.25)), model.changed(), true;
        return false;
      })();
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [model]);
}
