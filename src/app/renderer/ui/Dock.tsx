import 'dockview-react/dist/styles/dockview.css';
import { DockviewReact, themeDark, type DockviewApi, type DockviewReadyEvent, type IDockviewHeaderActionsProps, type IDockviewPanelProps } from 'dockview-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppModel, DockHandle } from '../model.js';
import { activeWorkspace, freeId, stepsFor, kindOf, panelDef, panelTitle, type PanelKind } from '../panels.js';
import { AgentPanel, AgentPreviewPanel } from './AgentPanel.js';
import { ScriptsPanel } from './ScriptsPanel.js';
import { EffectsPanel, Inspector } from './Inspector.js';
import { Layers } from './Layers.js';
import { Library } from './Library.js';
import { Browser } from './Browser.js';
import { GraphEditor } from './GraphEditor.js';
import { SceneTimeline } from './SceneTimeline.js';
import { Timeline } from './Timeline.js';
import { HeadSlot } from './TimelineHead.js';
import { Viewport } from './Viewport.js';
import { useModel } from './App.js';
import { ParticleGroupActions, ParticleParamsPanel, ParticleTimelinePanel, ParticleTreePanel, ParticleViewPanel } from '../particles/panels.js';
import { PARTICLE_NEAR } from '../particles/workspace.js';
import { PanelHost, PopoutButton, POPOUT_URL, popoutSupported } from './DockWindows.js';
import { detachWindow, popoutTitle, syncWindows } from '../host-windows.js';

/** Кнопки справа в шапке группы: открепить панель частиц внутри окна, вынести любую группу в окно ОС. */
function GroupActions(p: IDockviewHeaderActionsProps) {
  return <div className="dock-group-actions"><ParticleGroupActions {...p} /><PopoutButton {...p} /></div>;
}

/** Куда ставить новую панель: рядом с первой найденной из списка (в её группу), иначе к краю окна. */
const NEAR: Record<PanelKind, { near: PanelKind[]; edge: 'left' | 'right' | 'below' }> = {
  viewport: { near: [], edge: 'left' },
  projectMedia: { near: ['library', 'layers'], edge: 'left' },
  library: { near: ['layers', 'library', 'inspector'], edge: 'left' },
  layers: { near: ['library', 'layers', 'inspector'], edge: 'left' },
  inspector: { near: ['inspector', 'claude', 'library', 'layers'], edge: 'right' },
  effects: { near: ['inspector', 'claude'], edge: 'right' },
  claude: { near: ['inspector', 'claude'], edge: 'right' },
  agentPreview: { near: ['claude', 'inspector'], edge: 'right' },
  scripts: { near: ['claude', 'inspector'], edge: 'right' },
  timeline: { near: ['timeline', 'sceneTimeline'], edge: 'below' },
  sceneTimeline: { near: ['sceneTimeline', 'timeline'], edge: 'below' },
  graph: { near: ['sceneTimeline', 'timeline'], edge: 'below' },
  ...PARTICLE_NEAR,
};

/** Панели, чьё содержимое нельзя выкидывать из DOM, пока вкладка не видна (канвас, прокрутка). */
const KEEP: PanelKind[] = ['viewport', 'timeline', 'sceneTimeline', 'graph', 'scripts', 'particleView', 'particleTimeline'];

/** Тело панели: прокручиваемая область с отступом (для боковых панелей). */
function Body({ kind, children }: { kind: PanelKind; children: React.ReactNode }) {
  return <div className="panel-body" data-panel={kind}>{children}</div>;
}

function ClaudeTab({ model, api }: { model: AppModel; api: IDockviewPanelProps['api'] }) {
  useModel(model);
  const c = model.claude;
  const title = `AI Агент${c.pending.length ? ` · ${c.pending.length}` : c.running ? ' ●' : ''}`;
  useEffect(() => { api.setTitle(title); }, [api, title]);
  return <Body kind="claude"><AgentPanel model={model} /></Body>;
}

/**
 * Шапка таймлайна: слева вкладки «Главная» и прекомпов (при нехватке места прокручиваются), справа — слот для операций с ключами и масштаба.
 * scene — панель «Ключи сцены»: вкладки в ней появляются, пока открыта хоть одна композиция, иначе из неё не выйти.
 */
function CompositionTimeline({ model, scene = false }: { model: AppModel; scene?: boolean }) {
  const doc = model.doc!;
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  // выбранная вкладка не должна оставаться за краем прокрутки
  useEffect(() => { tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [model.activeComposition, model.openCompositions.length]);
  if (scene && !model.openCompositions.length) return <SceneTimeline model={model} />;
  return <div className="composition-timeline">
    <div className="timeline-head">
      <div className="composition-tabs" role="tablist" aria-label="Композиции" ref={tabs}
        onWheel={(e) => { const el = e.currentTarget; if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY; }}>
        <button role="tab" aria-selected={!model.activeComposition} onClick={() => model.switchComposition(null)}>Главная</button>
        {model.openCompositions.map((id) => {
          const comp = doc.compositions.find((c) => c.id === id);
          return comp && <button key={id} role="tab" title={comp.name} aria-selected={model.activeComposition === id} onClick={() => model.switchComposition(id)}>{comp.name}</button>;
        })}
      </div>
      <div className="timeline-head-tools" ref={setSlot} />
    </div>
    <HeadSlot.Provider value={slot}>
      {model.activeComposition || scene ? <SceneTimeline key={model.activeComposition ?? 'main'} model={model} /> : <Timeline key="main" model={model} />}
    </HeadSlot.Provider>
  </div>;
}

/** Рядом с вкладкой «Вьюпорт»: fps превью и компактный масштаб кадра (процент, «100%», «Вписать») — без отдельного ряда. */
function ViewportHeader({ model }: { model: AppModel }) {
  useModel(model);
  const [fps, setFps] = useState(model.viewportFps);
  useEffect(() => model.onFps(setFps), [model]);
  const [, bump] = useState(0);
  useEffect(() => model.onFrameView(() => bump((n) => n + 1)), [model]);
  const api = model.paneApi.get(model.activePane);
  const percent = api?.frame.percent() ?? null;
  const auto = model.previewQuality === 'auto' && model.previewScale < 1 ? ` · ${model.previewScale === 0.5 ? '½' : '¼'}` : '';
  return <div className="vp-head">
    <span className="mono" title="Кадров в секунду в превью">{fps} fps{auto}</span>
    {percent !== null && <>
      <span className="vp-zoom mono" title="Масштаб кадра в превью. Колесо — масштаб у курсора, средняя кнопка мыши — двигать; на трекпаде щипок — масштаб, два пальца — сдвиг">{percent}%</span>
      <button title="100%: один пиксель кадра на один пиксель экрана" onClick={() => api?.frame.actual()}>100%</button>
      <button title="Вписать: весь кадр по центру, по размеру панели" onClick={() => api?.frame.fit()}>Вписать</button>
    </>}
  </div>;
}

/** Окно рабочей области: панели dockview. Раскладка живёт в настройках пользователя, не в документе. */
export function Dock({ model }: { model: AppModel }) {
  const apiRef = useRef<DockviewApi | null>(null);
  const loading = useRef(false);
  const neighbors = useRef(new Map<string, string[]>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unload = useRef<(() => void) | null>(null);

  // панели рисуются порталами dockview, а не детьми App: каждая подписывается на модель сама
  const components = useMemo<Record<string, React.FunctionComponent<IDockviewPanelProps>>>(() => {
    const live = (render: (p: IDockviewPanelProps) => React.ReactNode): React.FunctionComponent<IDockviewPanelProps> => function Panel(p) { useModel(model); return <PanelHost api={p.api}>{render(p)}</PanelHost>; };
    return {
      viewport: live(() => <Viewport model={model} />),
      projectMedia: live(() => <Body kind="projectMedia"><Browser model={model} /></Body>),
      library: live(() => <Body kind="library"><Library model={model} /></Body>),
      layers: live(() => <Body kind="layers"><Layers model={model} /></Body>),
      inspector: live(() => <Body kind="inspector"><Inspector model={model} /></Body>),
      effects: live(() => <Body kind="effects"><EffectsPanel model={model} /></Body>),
      claude: (p) => <PanelHost api={p.api}><ClaudeTab model={model} api={p.api} /></PanelHost>,
      agentPreview: live(() => <Body kind="agentPreview"><AgentPreviewPanel model={model} /></Body>),
      scripts: live(() => <Body kind="scripts"><ScriptsPanel model={model} /></Body>),
      timeline: live(() => <CompositionTimeline model={model} />),
      sceneTimeline: live(() => <CompositionTimeline model={model} scene />),
      graph: live(() => <GraphEditor model={model} />),
      particleTree: live((p) => <ParticleTreePanel model={model} dock={p.api} />),
      particleView: live(() => <ParticleViewPanel model={model} />),
      particleParams: live((p) => <ParticleParamsPanel model={model} dock={p.api} />),
      particleTimeline: live(() => <ParticleTimelinePanel model={model} />),
    };
  }, [model]);

  const headerActions = useMemo(() => function Actions(p: IDockviewHeaderActionsProps) { return p.activePanel && kindOf(p.activePanel.id) === 'viewport' ? <ViewportHeader model={model} /> : null; }, [model]);

  const handle = useMemo<DockHandle>(() => {
    const api = () => apiRef.current!;
    const ids = () => api().panels.map((p) => p.id);
    const add = (kind: PanelKind, id: string, position?: Parameters<DockviewApi['addPanel']>[0]['position'], size?: number) => api().addPanel({
      id, component: kind, title: panelTitle(id), ...(KEEP.includes(kind) ? { renderer: 'always' as const } : {}),
      ...(position ? { position } : {}),
      ...(size ? (position && 'direction' in position && (position.direction === 'below' || position.direction === 'above') ? { initialHeight: size } : { initialWidth: size }) : {}),
    });
    const buildDefault = () => {
      const a = api();
      a.clear();
      const steps = stepsFor(activeWorkspace(model.workspaces));
      for (const s of steps) {
        const position = s.ref ? { referencePanel: s.ref, direction: s.dir ?? 'within' } as const : s.dir ? { direction: s.dir } as const : undefined;
        add(s.kind, s.id, position as never, s.size);
      }
      for (const s of steps) if (s.active) a.getPanel(s.id)?.api.setActive();
    };
    const h: DockHandle = {
      load() {
        loading.current = true;
        try {
          const ws = activeWorkspace(model.workspaces);
          let ok = false;
          if (ws.layout) { try { api().fromJSON(ws.layout as never); ok = api().panels.length > 0; } catch { ok = false; } }
          if (!ok) buildDefault();
        } finally {
          // dockview присылает событие раскладки чуть позже — не принимать его за правку пользователя
          setTimeout(() => { loading.current = false; model.changed(); }, 50);
        }
      },
      open(kind, another = false) {
        const taken = ids();
        const mine = taken.filter((id) => kindOf(id) === kind);
        if (mine.length && !(another && panelDef(kind).multi)) { api().getPanel(mine[0]!)?.api.setActive(); return mine[0]!; }
        const id = freeId(kind, taken);
        const { near, edge } = NEAR[kind];
        const previous = neighbors.current.get(id)?.find((peer) => taken.includes(peer));
        const ref = previous ?? near.map((k) => taken.find((t) => kindOf(t) === k)).find(Boolean);
        add(kind, id, ref ? { referencePanel: ref, direction: 'within' } : { direction: edge }, ref ? undefined : kind === 'timeline' || kind === 'sceneTimeline' || kind === 'graph' ? 260 : 300);
        return id;
      },
      openApart(kind) {
        const taken = ids(), mine = taken.find((id) => kindOf(id) === kind);
        if (mine) { api().getPanel(mine)?.api.setActive(); return mine; }
        const id = freeId(kind, taken), ref = NEAR[kind].near.map((k) => taken.find((t) => kindOf(t) === k)).find(Boolean);
        add(kind, id, ref ? { referencePanel: ref, direction: 'right' } : { direction: NEAR[kind].edge });
        return id;
      },
      grow(node, by) {
        // содержимое панели лежит слоем поверх группы, а не внутри неё, поэтому группу ищем по месту
        const r = node.getBoundingClientRect(), y = (r.top + r.bottom) / 2, x = (r.left + r.right) / 2;
        const g = api().groups.find((v) => { const b = v.element.getBoundingClientRect(); return v.element.ownerDocument === node.ownerDocument && x > b.left && x < b.right && y > b.top && y < b.bottom; });
        if (!g || g.api.location.type !== 'grid') return () => {};
        const from = g.api.height, to = Math.round(Math.min(from + by, api().height * 0.6));
        if (to <= from) return () => {};
        g.api.setSize({ height: to });
        const got = g.api.height;
        return () => { if (apiRef.current?.groups.includes(g) && g.api.location.type === 'grid' && Math.abs(g.api.height - got) < 2) g.api.setSize({ height: from }); };
      },
      close(id) { api().getPanel(id)?.api.close(); },
      toggle(kind) {
        const mine = ids().filter((id) => kindOf(id) === kind);
        if (mine.length) mine.forEach((id) => h.close(id)); else h.open(kind);
      },
      has: (kind) => !!apiRef.current && ids().some((id) => kindOf(id) === kind),
      ids: () => (apiRef.current ? ids() : []),
      snapshot: () => api().toJSON(),
      async popout(id, url = POPOUT_URL) {
        const panel = api().getPanel(id);
        if (!panel || !popoutSupported()) return false;
        if (panel.group.api.location.type === 'popout') return true;
        return api().addPopoutGroup(panel.group, { popoutUrl: url });
      },
      dockBack(id) {
        const g = api().getPanel(id)?.group;
        if (g?.api.location.type === 'popout') g.api.getWindow().close();
      },
      poppedOut: () => (apiRef.current ? api().panels.filter((p) => p.group.api.location.type === 'popout').map((p) => p.id) : []),
      restore(layout) { loading.current = true; try { api().fromJSON(layout as never); } catch { buildDefault(); } finally { setTimeout(() => { loading.current = false; model.rememberLayout(api().toJSON()); }, 50); } },
    };
    return h;
  }, [model]);

  useEffect(() => () => { model.dock = null; if (timer.current) clearTimeout(timer.current); unload.current?.(); }, [model]);

  const onReady = (e: DockviewReadyEvent) => {
    apiRef.current = e.api;
    model.dock = handle;
    // окна панелей: общие слушатели мыши и клавиатуры — и в них; закрылось окно — снять.
    // Подписка — до загрузки раскладки: окна из сохранённой раскладки открываются при загрузке.
    const popouts = () => e.api.getPopouts().map((p) => p.window).filter((w): w is Window => !!w);
    // заголовок окна панели в ОС — по активным вкладкам групп в этом окне
    const titlePopouts = () => {
      for (const w of popouts()) {
        const t = popoutTitle(e.api.groups.filter((g) => g.api.location.type === 'popout' && g.api.getWindow() === w).map((g) => g.activePanel?.title));
        if (w.document.title !== t) w.document.title = t;
      }
    };
    const syncPopouts = () => { if (syncWindows(popouts())) model.changed(); titlePopouts(); };
    e.api.onDidActivePanelChange(titlePopouts);
    e.api.onDidAddPanel((p) => p.api.onDidTitleChange(titlePopouts)); // «Claude · 2» и т. п.
    e.api.onDidAddPopoutGroup(syncPopouts);
    e.api.onDidRemovePopoutGroup(syncPopouts);
    e.api.onWillClosePopoutWindow((ev) => { if (ev.window) detachWindow(ev.window); });
    e.api.onDidOpenPopoutWindowFail(() => model.toast('Не получилось открыть отдельное окно — панель осталась на месте', 'error'));
    handle.load();
    // раскладку запоминаем, когда пользователь закончил её менять (тянуть границу — десятки событий)
    const rememberNeighbors = () => {
      for (const panel of e.api.panels) {
        const peers = panel.group.panels.filter((peer) => peer.id !== panel.id).map((peer) => peer.id);
        neighbors.current.set(panel.id, peers);
      }
    };
    // главное окно закрывается: dockview вернёт группы из окон панелей в док — это не правка раскладки.
    // Запоминаем раскладку как есть (с окнами панелей, их мониторами и размерами), чтобы при запуске они открылись снова.
    let closing = false;
    const onUnload = () => {
      if (timer.current) clearTimeout(timer.current);
      if (!loading.current) model.rememberLayout(e.api.toJSON());
      closing = true;
    };
    window.addEventListener('beforeunload', onUnload);
    unload.current = () => window.removeEventListener('beforeunload', onUnload);
    e.api.onDidLayoutChange(() => {
      syncPopouts(); // страховка: набор окон панелей мог измениться без отдельного события (восстановление раскладки)
      if (loading.current || closing) return;
      rememberNeighbors();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => model.rememberLayout(e.api.toJSON()), 150);
    });
    e.api.onDidAddPanel(() => { rememberNeighbors(); model.changed(); });
    e.api.onDidRemovePanel(() => model.changed());
  };

  return (
    <div className="dock" data-testid="dock">
      <DockviewReact components={components} onReady={onReady} theme={themeDark} leftHeaderActionsComponent={headerActions} rightHeaderActionsComponent={GroupActions} popoutUrl={POPOUT_URL} watermarkComponent={() => <div className="dock-empty">Все панели закрыты — открой нужные в меню «Панели» в шапке.</div>} />
    </div>
  );
}
