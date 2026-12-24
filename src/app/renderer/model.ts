import { fxPresetCommands, makeUserFxPreset, normalizeUserFxPresets } from '../../core/effect-presets.js';
import { isAutoMarker, nextMarkerName, removeMarkerCommands } from './marker-ops.js';
import { launchFxPreset, type LaunchOptions } from '../../core/fx-launch.js';
import { copyParameters, pasteParameters, pasteStack, type AnimationClipboard } from './animation-clipboard.js';
import { defaultParams } from '../../core/defaults.js';
import { tapTempo, type AnalyzeResult } from '../../core/analysis/analyze.js';
import type { Sensitivity } from '../../core/analysis/onsets.js';
import type { LayerT, LocalCompositionT, ProjectDoc } from '../../core/schema.js';
import { collectIds, Store, type JournalEntry } from '../../core/store.js';
import { isLinkedFile } from '../../core/media.js';
import type { InnerlightApi, OpenedProject } from '../preload/preload.js';
import { AudioEngine } from './audio.js';
import { evalContext, evaluateParam } from '../../core/evaluate.js';
import { resolveTime, timeContext } from '../../core/time.js';
import type { ValueT } from '../../core/schema.js';
import type { ClaudeSession } from './claude/session.js';
import { AgentBridge, type AgentProvider } from '../../core/agent/bridge.js';
import { AgentConnection } from './agent/connection.js';
import { AgentPreview } from './agent/preview.js';
import { compAsShot, paramRef, previewDoc } from './params.js';
import { newFolderName } from './browser.js';
import { fadeClip, freeAudioTrack, isAudioPath, mediaPlacement, minDuration, moveClip, newShotRange, rangeEdge, shotAt, shotSpans, snapTime, trackFree, trimClip, type ClipEdit } from './timeline-math.js';
import { clipSpan } from '../../core/audio.js';
import { loopTarget, playStart, rangeOf } from '../../core/range.js';
import { PreviewCache, type PreviewQuality } from './render/preview-cache.js';
import { decodeGif, loadImage, MediaTextures } from './render/media.js';
import { importFonts, localFonts, type TextPresetOpts } from './text-actions.js';
import { isFontPath } from './timeline-math.js';
import { textFonts } from './render/text-fonts.js';
import { Command, compile } from '../../core/commands.js';
import { takeImportCommands } from '../../core/hlae/import.js';
import { evaluate, frameShot } from '../../core/evaluate.js';
import { anchorCommands, cameraScenePosition, objectSize, pickByDepth, pickByViews, pickFrame, takeInComp, type AttachKind, type PickFrame } from '../../core/hlae/pick.js';
import type { AnchorNull } from '../../core/hlae/anchor.js';
import { OCCLUSION_STATUS_TEXT, occlusionFrameStatus } from '../../core/hlae/occlusion.js';
import { PAIR_STATUS_TEXT, pairFrameStatus } from '../../core/hlae/bw.js';
import { frameToTake, takePlacement } from '../../core/hlae/frame-rect.js';
import { sequenceFileName } from '../../core/take.js';
import type { ImportOptions, ImportPlan } from '../../core/hlae/types.js';
import { applyPatches } from '../../core/patch.js';
import * as sx from './selection.js';
import { DEFAULT_SNAP, snapTo, type SnapConfig, type SnapExclude, type SnapTarget } from './snap.js';
import type { MenuTarget } from './actions.js';
import type { ObjectRef, PickMode, Ref, SelectionSet } from './selection.js';
import { copyKeys, deleteKeysCommands, KEY_OPERATIONS, keyOperationCommands, type KeyOperation, moveKeysCommands, pasteCommands, shiftBy, type KeyClip, type KeyRef } from './keys-edit.js';
import { clipParams, layerParams } from './key-tree.js';
import { frameBase64 } from './claude/snapshot.js';
import { PARTICLES_WS } from './particles/workspace.js';
import { AI_WORKSPACE, activeWorkspace, addWorkspace, checkName, normalizeWorkspaces, removeWorkspace, resetActive, withLayout, workspaceForMode, type PanelKind, type WorkMode, type WorkspaceState } from './panels.js';

/** Настройки окна (не документ) — в localStorage; там, где его нет, просто по умолчанию. */
export type ViewKind = 'camera' | 'free' | 'top' | 'side' | 'front';
export interface Pane { view: ViewKind; quality: PreviewQuality }

/** Настройки пользователя: файл в папке данных приложения (через preload); без него — localStorage окна. */
const prefCache: Record<string, unknown> = {};
export function loadPref<T>(key: string, fallback: T): T {
  try {
    const stored = key in prefCache ? prefCache[key] : window.innerlight?.prefs?.[key];
    if (stored !== undefined) return stored as T;
    const v = localStorage.getItem(`innerlight.${key}`);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch { return fallback; }
}
export function savePref(key: string, v: unknown) {
  try {
    if (window.innerlight?.setPref) { prefCache[key] = v; void window.innerlight.setPref(key, v); }
    else localStorage.setItem(`innerlight.${key}`, JSON.stringify(v));
  } catch { /* нет хранилища — не страшно */ }
}

/** Что окно умеет делать с панелями (реализует ui/Dock.tsx поверх dockview). */
export interface DockHandle {
  /** Собрать раскладку активного пространства заново (сохранённую или стандартную). */
  load(): void;
  /** another — открыть ещё одну такую же (если вид это допускает), а не показать уже открытую. */
  open(kind: PanelKind, another?: boolean): string;
  /** Открыть вид отдельной группой (не вкладкой к соседям); уже открыт — показать. */
  openApart(kind: PanelKind): string;
  /** Добавить высоты панели, в которой лежит node (не больше 60 % окна). Возвращает «вернуть как было»: сработает, только если человек сам её с тех пор не менял. */
  grow(node: HTMLElement, by: number): () => void;
  close(id: string): void;
  /** Закрыть, если открыта хоть одна панель вида kind; иначе открыть. */
  toggle(kind: PanelKind): void;
  has(kind: PanelKind): boolean;
  ids(): string[];
  /** Текущая раскладка (для сохранения как нового пространства). */
  snapshot(): unknown;
  /** Вернуть раскладку, снятую snapshot (не меняя сохранённую в пространстве). */
  restore(layout: unknown): void;
  /** Вынести группу с панелью в отдельное окно ОС; false — окно не открылось (панель осталась в доке). url — только для тестов проверки адреса. */
  popout(id: string, url?: string): Promise<boolean>;
  /** Вернуть панель из отдельного окна в док (закрыть её окно). */
  dockBack(id: string): void;
  /** Панели, которые сейчас в отдельных окнах ОС. */
  poppedOut(): string[];
}
declare global { interface Window { innerlight: InnerlightApi } }

const r4 = (x: number) => Math.round(x * 10000) / 10000;

/** Основной выделенный объект (или ничего). Всё множество выделения — `AppModel.sel`. */
export type Selection = ObjectRef | null;

export interface AnalysisState { status: 'running' | 'done' | 'error'; result?: AnalyzeResult; error?: string }
export interface Toast { id: number; text: string; kind: 'info' | 'error'; action?: { label: string; run: () => void } }

/**
 * Состояние окна. Документ — в Store (единственный источник правды), здесь — то, что вокруг:
 * папка проекта, выделение, плеер, режим, анализ, сохранение. React подписывается на version.
 */
export class AppModel {
  store: Store | null = null;
  project: Omit<OpenedProject, 'doc' | 'seq'> | null = null;
  /** Режим (Монтаж/Сцена) — свойство активного рабочего пространства; от него зависят горячие клавиши. */
  get mode(): WorkMode { return this.activeComposition ? (this.doc?.compositions.find((c) => c.id === this.activeComposition)?.kind === '3d' ? 'scene' : 'montage') : activeWorkspace(this.workspaces).mode; }
  activeComposition: string | null = null;
  openCompositions: string[] = [];
  private compositionViews = new Map<string, { time: number; zoom: number; graph: { path: string | null; paths: string[]; pinned: string[] } }>();
  private compositionSolo = new Map<string, Set<string>>();
  timelineScroll = new Map<string, { left: number; top: number }>();
  /** Открытая композиция (вкладка) или null — главная. */
  get composition() { return this.doc?.compositions.find((c) => c.id === this.activeComposition) ?? null; }
  /** Шот, от имени которого выделяются слои открытой композиции. */
  get compositionShot() { return this.doc?.shots.find((s) => s.comp === this.activeComposition)?.id ?? this.composition?.id ?? null; }
  /** Путь слоя для команд: в открытой композиции — внутри неё, иначе — в шоте. */
  layerPath(shot: string, id: string) { return this.activeComposition ? `compositions/${this.activeComposition}/layers/${id}` : `shots/${shot}/layers/${id}`; }
  /** Слои сцены, где идёт работа: открытой композиции или шота. */
  sceneLayers(shot?: string): LayerT[] { return (this.composition ?? this.doc?.shots.find((x) => x.id === shot))?.layers ?? []; }
  layerOf(r: { shot: string; id: string }): LayerT | undefined { return this.sceneLayers(r.shot).find((l) => l.id === r.id); }
  /** Команда над слоем — своя у шота и у композиции. */
  layerCommand(shot: string, layer: string, change: Record<string, unknown>): Record<string, unknown> {
    return this.activeComposition ? { type: 'set_local_layer', comp: this.activeComposition, layer, ...change } : { type: 'set_layer', shot, layer, ...change };
  }
  /** Композиция, которую показывает слой (слой «Композиция»), или null. */
  nestedOf(l: { type: string; source: string | null } | undefined): string | null {
    const id = l?.type === 'comp' && l.source?.startsWith('comp:') ? l.source.slice(5) : null;
    return id && this.doc?.compositions.some((c) => c.id === id) ? id : null;
  }
  get compositionViewKey() { return this.activeComposition ?? 'main'; }
  switchComposition(id: string | null) {
    const doc = this.doc;
    if (!doc || id === this.activeComposition || (id && !doc.compositions.some((c) => c.id === id))) return;
    this.pause();
    this.compositionViews.set(this.compositionViewKey, { time: this.#time, zoom: this.zoom, graph: { path: this.graphPath, paths: [...this.graphPaths], pinned: [...this.graphPinned] } });
    this.compositionSolo.set(this.compositionViewKey, new Set(this.solo));
    this.activeComposition = id;
    if (id && !this.openCompositions.includes(id)) this.openCompositions = [...this.openCompositions, id];
    const saved = this.compositionViews.get(this.compositionViewKey);
    this.#time = saved?.time ?? 0; this.zoom = saved?.zoom ?? 90;
    this.solo = new Set(this.compositionSolo.get(this.compositionViewKey) ?? []);
    const instance = id ? doc.shots.find((s) => s.comp === id) : undefined;
    this.sel = sx.selectOne(sx.EMPTY, instance ? { kind: 'shot', id: instance.id } : null);
    this.selectedKeys = [];
    // у каждой вкладки свои кривые: вернулся — график тот же
    this.#setCurves(saved?.graph);
    this.tick(this.#time); this.changed(); this.renderNow();
  }
  /** Выделение: множество (слои, клипы, метки, дорожки, ключи вместе) с активным объектом. */
  sel: SelectionSet = sx.EMPTY;
  /** Активный объект — тот, что показывает инспектор. Остальные выделенные — в `sel.items`. */
  get selection(): Selection { return this.sel.active; }
  set selection(s: Selection) { this.#setSel(sx.selectOne(this.sel, s)); }
  /** Область, где человек работал последним: от неё зависят «выделить всё» и инверсия. */
  focusArea: 'layers' | 'clips' | 'keys' | 'viewport' | null = null;
  timelineTool: 'select' | 'blade' | 'marker' = 'select';
  /** «Сцена»: линейка показывает время проекта, а не время от начала шота. Настройка вида. */
  sceneTimecode = loadPref<boolean>('sceneTimecode', false);
  setSceneTimecode(on: boolean) { this.sceneTimecode = on; savePref('sceneTimecode', on); this.changed(); }
  zoom = 90; // px на секунду
  snap = true;
  /** Настройки магнита (ПКМ по кнопке); «только края клипов» не стирает остальные — они возвращаются при снятии. */
  snapCfg: SnapConfig = (() => { try { return { ...DEFAULT_SNAP, ...JSON.parse(localStorage.getItem('innerlight.snap') ?? '{}') } as SnapConfig; } catch { return { ...DEFAULT_SNAP }; } })();
  snapMenu: { x: number; y: number } | null = null;
  setSnapCfg(patch: Partial<SnapConfig>) {
    this.snapCfg = { ...this.snapCfg, ...patch };
    try { localStorage.setItem('innerlight.snap', JSON.stringify(this.snapCfg)); } catch { /* без хранилища — на сессию */ }
    this.changed();
  }
  /** Видимая область таймлайна: активный таймлайн регистрирует чтение и установку; шапка только показывает и просит. */
  views: Partial<Record<'montage' | 'scene', { get: () => [number, number]; set: (a: number, b: number) => void; fitClip?: () => void; fitAll?: () => void; canFitClip?: () => boolean }>> = {};
  #viewListeners = new Set<() => void>();
  onView(fn: () => void) { this.#viewListeners.add(fn); return () => { this.#viewListeners.delete(fn); }; }
  emitView() { for (const fn of this.#viewListeners) fn(); }
  get activeView() { return this.views[this.mode === 'scene' ? 'scene' : 'montage']; }
  /**
   * Границы плейхеда в «Сцене»: открытый шот — от его первого до последнего кадра. В «Монтаже» и в локальных композициях — без этого
   * ограничения. Вход и выход пререндера плейхед не ограничивают.
   */
  sceneLimit(from = this.#time): { a: number; b: number } | null {
    const doc = this.doc;
    if (!doc || this.activeComposition || this.mode !== 'scene') return null;
    const focus = this.focusShotId;
    const span = this.shotHere(from) ?? (focus ? shotSpans(doc).find((x) => x.shot.id === focus) : undefined);
    if (!span) return null;
    return { a: span.start, b: Math.max(span.start, span.end - 1 / doc.comp.fps) };
  }
  saveState: 'saved' | 'saving' | 'error' = 'saved';
  analysis: Record<string, AnalysisState> = {};
  toasts: Toast[] = [];
  version = 0;
  readonly audio = new AudioEngine();

  /* вид — не документ: не сохраняется и не попадает в историю */
  /** Вьюпорты «Сцены»: раскладка 1 / 2 / 4, вид и качество у каждого; активный — тот, где работали последним. */
  panes: Pane[] = loadPref<Pane[]>('panes', [{ view: 'camera', quality: 'auto' }]);
  activePane = 0;
  /** Пилот камеры: в каком вьюпорте свободная камера ведёт камеру шота. */
  pilotPane: number | null = null;
  get paneLayout(): 1 | 2 | 4 { return this.panes.length as 1 | 2 | 4; }
  /** Вид активного вьюпорта (клавиши 1–5 и кнопки вида меняют его). */
  get view(): ViewKind { return this.panes[this.activePane]?.view ?? 'camera'; }
  set view(v: ViewKind) { const p = this.panes[this.activePane]; if (p) p.view = v; }
  setPaneLayout(n: 1 | 2 | 4) {
    const cur = this.view;
    const keepQ = (i: number) => this.panes[i]?.quality ?? (i === 0 ? 'auto' : 'half');
    // 2 — правка слева, камера шота справа (как будет в экспорте); 4 — перспектива, сверху, спереди, камера
    const views: ViewKind[] = n === 1 ? [cur] : n === 2 ? [cur === 'camera' ? 'free' : cur, 'camera'] : ['free', 'top', 'front', 'camera'];
    this.panes = views.map((view, i) => ({ view, quality: keepQ(i) }));
    this.activePane = 0;
    if (this.pilotPane !== null && this.pilotPane >= n) this.pilotPane = null;
    savePref('panes', this.panes);
    this.changed();
  }
  /** Сетка координат в свободных видах. */
  showGrid = loadPref<boolean>('showGrid', true);
  toggleGrid() { this.showGrid = !this.showGrid; savePref('showGrid', this.showGrid); this.changed(); }
  /** Что умеет каждый вьюпорт (ставит сам вьюпорт): подлететь, показать всё, ключ пилота. */
  readonly paneApi = new Map<number, import('./ui/Viewport.js').PaneApi>();
  /** Масштаб и сдвиг показа 2D-вида каждого вьюпорта — состояние окна, не документа. */
  readonly frameViews = new Map<number, import('./frame-nav.js').FrameView>();
  /** Частота кадров превью главного вьюпорта (её показывает шапка панели «Вьюпорт»). */
  viewportFps = 0;
  readonly #fpsListeners = new Set<(fps: number) => void>();
  setViewportFps(fps: number) { this.viewportFps = fps; for (const fn of this.#fpsListeners) fn(fps); }
  readonly #frameListeners = new Set<() => void>();
  /** Масштаб или размер кадра во вьюпорте изменился — обновить шапку панели (без перерисовки всего окна). */
  notifyFrameView() { for (const fn of this.#frameListeners) fn(); }
  onFrameView(fn: () => void) { this.#frameListeners.add(fn); return () => { this.#frameListeners.delete(fn); }; }
  onFps(fn: (fps: number) => void) { this.#fpsListeners.add(fn); return () => { this.#fpsListeners.delete(fn); }; }
  setPaneQuality(i: number, q: PreviewQuality) { const p = this.panes[i]; if (p) { p.quality = q; savePref('panes', this.panes); this.changed(); } }
  gizmo: 'translate' | 'rotate' = 'translate';
  solo = new Set<string>();
  safeZones = false;
  /** Выделенный ключ (путь параметра + id) — для таймлайна слоёв и graph editor. */
  /** Выделенные ключи (в «Сцене»). Последний — основной: его кривая в списке, к нему «К ключу». */
  get selectedKeys(): KeyRef[] { return sx.keysOf(this.sel); }
  set selectedKeys(keys: KeyRef[]) { this.#followKeys(keys); this.#setSel(sx.setKeys(this.sel, keys)); }
  get selectedKey(): KeyRef | null { return this.selectedKeys.at(-1) ?? null; }
  set selectedKey(k: KeyRef | null) { this.selectedKeys = k ? [k] : []; }
  /** Скопированные ключи (Mod+C) — живут, пока открыто окно. */
  keyClip: KeyClip | null = null;
  animationClip: AnimationClipboard | null = null;
  /** Параметр, открытый в graph editor. */
  graphPath: string | null = null;
  graphPaths = new Set<string>();
  /** Кривые, добавленные руками («Добавить кривую», Ctrl/Shift+клик по строке): остаются на графике при смене выделения. */
  readonly graphPinned = new Set<string>();
  /** Масштаб значений графика для набора кривых (нет записи — автомасштаб). Живёт, пока открыт проект: график свернули и открыли — вид тот же. */
  readonly graphFit = new Map<string, [number, number]>();
  /** График раскрыт внутри нижней панели (под строками ключей). Отдельная панель — своя: `dock.has('graph')`. */
  graphDock = loadPref<boolean>('graphDock', false);
  graphDockH = loadPref<number>('graphDockH', 190);
  setGraphDock(on: boolean) { if (this.graphDock !== on) { this.graphDock = on; savePref('graphDock', on); } this.changed(); }
  setGraphDockH(h: number, save = true) { this.graphDockH = Math.round(Math.min(900, Math.max(120, h))); if (save) savePref('graphDockH', this.graphDockH); this.changed(); }
  /** «Фокус Velocity»: график занимает почти всю панель и показывает время выбранного клипа; был ли он открыт до этого. */
  velocityFocus: { wasOpen: boolean; path: string | null; paths: string[]; pinned: string[] } | null = null;
  setVelocityFocus(on: boolean) {
    const was = this.velocityFocus;
    if (on === !!was) return;
    if (on) { this.velocityFocus = { wasOpen: this.graphDock, path: this.graphPath, paths: [...this.graphPaths], pinned: [...this.graphPinned] }; this.graphPinned.clear(); this.graphDock = true; }
    else { this.graphDock = was!.wasOpen; this.velocityFocus = null; this.#setCurves(was!); }
    this.changed();
  }
  closeGraphDock() { if (this.velocityFocus) this.setVelocityFocus(false); this.setGraphDock(false); }
  #setCurves(g: { path: string | null; paths: string[]; pinned: string[] } | undefined) {
    this.graphPath = g?.path ?? null; this.graphPaths.clear(); this.graphPinned.clear();
    for (const p of g?.paths ?? []) this.graphPaths.add(p);
    for (const p of g?.pinned ?? []) this.graphPinned.add(p);
  }
  /** График показывает path; закреплённые руками кривые остаются рядом. */
  showCurve(path: string) {
    this.graphPaths.clear();
    for (const p of this.graphPinned) this.graphPaths.add(p);
    this.graphPaths.add(path);
    this.graphPath = path;
  }
  /** Кривая from сменилась на to (переключили «Скорость» ↔ Time Remap): график показывает новую на том же месте. */
  swapCurve(from: string, to: string) {
    for (const set of [this.graphPaths, this.graphPinned]) if (set.delete(from)) set.add(to);
    if (this.graphPath === from) this.graphPath = to;
    this.changed();
  }
  /** Кривые идут за выделенными ключами: их параметры видны на графике. Уже показанные кривые не трогаются. */
  #followKeys(keys: KeyRef[]) {
    if (!keys.length) return;
    const paths = [...new Set(keys.map((k) => k.path))], last = paths.at(-1)!;
    if (paths.some((p) => !this.graphPaths.has(p))) {
      this.graphPaths.clear();
      for (const p of [...this.graphPinned, ...paths]) this.graphPaths.add(p);
    }
    if (!paths.includes(this.graphPath ?? '')) this.graphPath = last;
  }
  keyOperation: KeyOperation | null = null;

  toggleGraphPath(path: string) {
    if (this.graphPaths.has(path)) {
      this.graphPaths.delete(path);
      this.graphPinned.delete(path);
      if (this.graphPath === path) this.graphPath = [...this.graphPaths].at(-1) ?? null;
      if (this.graphPaths.size < 2) this.graphPinned.clear(); // осталась одна кривая — дальше график снова идёт за выбранной строкой
    } else {
      if (this.graphPath) this.graphPinned.add(this.graphPath);
      this.graphPinned.add(path);
      this.graphPaths.add(path);
      this.graphPath = path;
    }
    this.changed();
  }
  /** Развёрнутые слои на таймлайне сцены. */
  expanded = new Set<string>();
  /** Развёрнутые клипы «Монтажа». Меняет только человек стрелкой: смена выделения раскрытие не трогает. */
  readonly openClips = new Set<string>();
  /** Свёрнутые группы, эффекты и слои в строках ключей (id строки из key-tree); остальное раскрыто. */
  readonly treeClosed = new Set<string>();
  toggleRow(set: 'expanded' | 'openClips' | 'treeClosed', id: string) { const s = this[set]; if (s.has(id)) s.delete(id); else s.add(id); this.changed(); }
  /** Строки параметров: только анимированные («Ключи») или все. */
  treeAll = loadPref<boolean>('treeAll', false);
  setTreeAll(all: boolean) { this.treeAll = all; savePref('treeAll', all); this.changed(); }
  /** Эффект, выбранный на таймлайне (путь элемента стека). */
  pickedFx: string | null = null;
  /** Выбрать эффект: его карточка в инспекторе раскрыта и отмечена. */
  pickFx(path: string) {
    this.pickedFx = path;
    const m = /^(.*)\/(?:stack|post)\/([^/]+)$/.exec(path);
    if (m) this.fxOpen.set(`${m[1]}/${m[2]}`, true);
    this.changed();
  }
  /** Ширина колонки имён таймлайна; null — по ширине окна. */
  namesW = loadPref<number | null>('namesW', null);
  setNamesW(w: number, save = true) { this.namesW = w; if (save) savePref('namesW', w); this.changed(); }
  /** Палитра Mod+K. */
  paletteOpen = false;
  /** Окно экспорта. */
  exportOpen = false;
  /** Как применять пресеты текста из библиотеки (вид, не документ). */
  textPreset: TextPresetOpts = { start: null, exit: false, restyle: false };
  /** Шрифты, предупреждение о которых человек скрыл. */
  fontsHidden = new Set<string>();
  /** Окно настроек проекта: перед созданием нового или у открытого. */
  projectSetup: 'new' | 'edit' | null = null;
  /** Окно выбора эффекта: куда кладём (стек слоя или пост шота). */
  fxBrowser: { target: string; title: string } | null = null;
  /** Пресеты эффектов пользователя (общие для всех проектов). */
  /** Из настроек: пресеты прежних версий переводятся в текущую кодировку цвета ключа один раз и сразу пересохраняются. */
  fxPresets: import('../../core/effect-presets.js').FxPreset[] = (() => {
    const { presets, changed } = normalizeUserFxPresets(loadPref<unknown>('fxPresets', []));
    if (changed) savePref('fxPresets', presets);
    return presets;
  })();
  saveFxPreset(name: string, items: import('../../core/effect-presets.js').FxPresetItem[]) {
    const id = `my-${Date.now().toString(36)}`;
    this.fxPresets = [...this.fxPresets, makeUserFxPreset(id, name.trim() || 'Мой пресет', items)];
    savePref('fxPresets', this.fxPresets);
    this.toast(`Пресет «${name.trim() || 'Мой пресет'}» сохранён — он в «Мои»`);
    this.changed();
  }
  deleteFxPreset(id: string) { this.fxPresets = this.fxPresets.filter((p) => p.id !== id); savePref('fxPresets', this.fxPresets); this.changed(); }
  /** Встроенный пресет имеет общий ID и одинаковый набор команд для человека и агента. */
  addBuiltInFxPreset(target: string, id: string, reason = 'пресет эффекта') {
    const commands = fxPresetCommands(id, target);
    if (!commands) { this.toast('Пресет не найден', 'error'); return false; }
    const before = new Set(this.stackOf(target).map((i) => i.id));
    const ok = this.dispatch(commands, reason);
    if (ok) for (const i of this.stackOf(target)) if (!before.has(i.id)) this.fxOpen.set(`${target}/${i.id}`, true);
    return ok;
  }
  /** Выбранные метки (для запуска пресетов движения): id по порядку выделения. */
  get selectedMarkerIds(): string[] { return this.selectedObjects.filter((r): r is Extract<ObjectRef, { kind: 'marker' }> => r.kind === 'marker').map((r) => r.id); }
  /**
   * Запуск ударного пресета (Motion FX или Distortion FX: Shockwave, Beat Distortion) на плейхеде (`playhead`) или на выбранных метках (`markers`): эффекты и ключи одной командой,
   * одна запись Undo. Ключи ссылаются на метки — сдвиг метки двигает удар. Возвращает false и показывает причину, если запуск невозможен.
   */
  launchMotionFx(target: string, id: string, mode: 'playhead' | 'markers', opts: LaunchOptions = {}, reason = 'пресет движения'): boolean {
    const doc = this.doc;
    if (!doc) return false;
    const hits = mode === 'playhead' ? [{ s: Math.max(0, Math.round(this.time * 10000) / 10000) }] : this.selectedMarkerIds.map((marker) => ({ marker }));
    if (!hits.length) { this.toast('Выберите метки на таймлайне или поставьте плейхед', 'error'); return false; }
    const r = launchFxPreset(doc, id, target, hits, opts);
    if (!r.ok) { this.toast(r.error, 'error'); return false; }
    const ok = this.dispatch(r.commands, reason);
    if (ok) for (const fx of r.ids) this.fxOpen.set(`${target}/${fx}`, true);
    return ok;
  }
  /** Положить эффекты (один или набор из пресета) в стек одной записью истории. */
  addEffects(target: string, items: { type: string; params?: Record<string, unknown> }[], reason = 'эффект') {
    const before = new Set(this.stackOf(target).map((i) => i.id));
    const ok = this.dispatch(items.map((it) => ({ type: 'add_stack', target, item: { type: it.type, ...(it.params && Object.keys(it.params).length ? { params: it.params } : {}) } })), reason);
    // свежедобавленный эффект сразу раскрыт, чтобы его параметры были перед глазами
    if (ok) for (const i of this.stackOf(target)) if (!before.has(i.id)) this.fxOpen.set(`${target}/${i.id}`, true);
    return ok;
  }
  /** Стек слоя (`shots/s/layers/l`) или пост шота (`shots/s`); у композиции — то же от `compositions/<id>`. */
  stackOf(target: string): { id: string }[] {
    const s = target.split('/'), shot = (s[0] === 'compositions' ? this.doc?.compositions : this.doc?.shots)?.find((x) => x.id === s[1]);
    if (!shot) return [];
    return s[2] === 'layers' ? shot.layers.find((l) => l.id === s[3])?.stack ?? [] : shot.post;
  }
  /** Раскрытые карточки эффектов (ключ — путь + id). Вид, не документ: сворачивание эффект не выключает. */
  fxOpen = new Map<string, boolean>();
  /** Параметры с раскрытой кривой под строкой. */
  curveOpen = new Set<string>();
  toggleCurve(path: string, on?: boolean) {
    const open = on ?? !this.curveOpen.has(path);
    open ? this.curveOpen.add(path) : this.curveOpen.delete(path);
    this.changed();
  }
  /** Связаны ли оси вектора в поле (вид; по умолчанию — если равны). */
  linkedAxes = new Map<string, boolean>();
  /** Окно справки. */
  helpOpen = false;
  hotkeysOpen = false;
  /** Окно текста песни. */
  lyricsOpen = false;
  /** Claude в приложении (ставится в main.tsx). */
  claude!: ClaudeSession;
  /** Параметр, к которому перейти в инспекторе (из палитры). */
  focusPath: string | null = null;
  /** Документ предпросмотра во время перетаскивания (гизмо, ключи) — до отпускания мыши. */
  dragDoc: ProjectDoc | null = null;
  /** Перерисовать превью сейчас (каждый вьюпорт ставит свой). */
  readonly renderHooks = new Set<() => void>();
  /** Качество превью: полное, ½, ¼ разрешения или авто (снижает, когда не успевает играть). */
  previewQuality: PreviewQuality = loadPref<PreviewQuality>('previewQuality', 'auto');
  /** Фактический масштаб превью сейчас (для «авто» меняется на ходу). */
  previewScale = 1;
  /** Пререндер: готовые кадры в памяти. */
  readonly cache = new PreviewCache<ImageBitmap>();
  #media: MediaTextures | null = null;
  /** Текстуры фото, GIF и видео превью — общие для всех панелей; новые на каждый открытый проект. */
  get media(): MediaTextures | null {
    const dir = this.project?.dir;
    if (!dir) return null;
    if (this.#media?.dir !== dir) {
      this.#media?.dispose();
      this.#media = new MediaTextures(this.api, dir);
      this.#media.onReady = () => { this.cache.clear(); this.renderNow(); this.changed(); };
      this.#media.onFrame = () => { if (!this.prerender) this.renderNow(); };
    }
    return this.#media;
  }
  /**
   * Временной Motion Blur в показанном кадре превью (null — его нет). Живое превью и пререндер приблизительны: часть выборок, видео — один кадр.
   * Точный кадр (`renderExact`) строится как в экспорте и показывается поверх, пока не сменились время и документ.
   */
  /** Бюджет Distortion FX основного вьюпорта в последнем кадре (preview — живой просмотр; диагностика и тесты). */
  fxQuality: 'draft' | 'preview' | 'final' = 'preview';
  temporalInfo: { layers: number; used: number; full: number; exact: boolean; cached?: boolean } | null = null;
  #tiKey = '';
  setTemporalInfo(i: AppModel['temporalInfo']) {
    const k = JSON.stringify(i);
    if (k === this.#tiKey) return;
    this.#tiKey = k; this.temporalInfo = i; this.changed();
  }
  exactFrame: { t: number; seq: number; bmp: ImageBitmap; ms: number } | null = null;
  exactBusy = false;
  /** Версия открытого проекта: результаты асинхронного рендера чужого проекта больше не актуальны. */
  #exactProjectEpoch = 0;
  #clearExactFrame() {
    this.#exactProjectEpoch++;
    this.exactFrame?.bmp.close();
    this.exactFrame = null;
    this.setTemporalInfo(null);
  }
  /** Точный кадр на момент t, если он ещё актуален (время и версия документа те же). */
  exactFor(t: number): ImageBitmap | undefined {
    const e = this.exactFrame;
    return e && Math.abs(e.t - t) < 1e-9 && e.seq === (this.store?.seq ?? 0) ? e.bmp : undefined;
  }
  /** Построить кадр как в экспорте (все выборки Motion Blur, точные кадры видео) и показать его во вьюпорте. */
  async renderExact() {
    const doc = this.renderDoc;
    if (!doc || this.exactBusy) return;
    if (this.playing) this.pause();
    const t = this.time, store = this.store, seq = store?.seq ?? 0, epoch = this.#exactProjectEpoch, t0 = performance.now();
    this.exactBusy = true; this.changed();
    try {
      const b64 = await frameBase64(doc, this.project?.dir ?? null, t, doc.comp.w, doc.comp.w);
      // без fetch(data:…): CSP окна не разрешает connect к data-URL
      const bin = atob(b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      if (this.#exactProjectEpoch === epoch && this.store === store && this.time === t && (this.store?.seq ?? 0) === seq) { this.exactFrame?.bmp.close(); this.exactFrame = { t, seq, bmp, ms: Math.round(performance.now() - t0) }; } else bmp.close();
    } catch (e) { if (this.#exactProjectEpoch === epoch) this.toast(`Точный кадр не получился: ${(e as Error).message}`, 'error'); }
    finally { this.exactBusy = false; this.changed(); this.renderNow(); }
  }
  /** Идёт пререндер: кадры [from, to] и следующий. */
  prerender: { from: number; to: number; next: number } | null = null;

  /** Растёт с каждой потерей WebGL-контекста: кадры, заказанные до неё, в кеш не идут. */
  gpuEpoch = 0;
  #gpuDown = false;
  /**
   * Видеокарта сбросилась: всё, что снято с неё, могло испортиться — готовые кадры пререндера и точный кадр выбрасываются,
   * пререндер останавливается. Зовут все вьюпорты (и проверки кадра раньше события) — сообщение одно.
   */
  gpuLost() {
    this.gpuEpoch++;
    this.cache.clear();
    this.#clearExactFrame();
    const pr = this.prerender;
    this.prerender = null;
    if (!this.#gpuDown) {
      this.#gpuDown = true;
      const fps = this.doc?.comp.fps ?? 60;
      this.toast(pr
        ? `Пререндер остановлен на кадре ${pr.next - pr.from + 1} из ${pr.to - pr.from + 1} (${(pr.next / fps).toFixed(3)} с): потерян WebGL-контекст. Готовые кадры сброшены — запустите пререндер ещё раз.`
        : 'Видеокарта сбросилась (потерян WebGL-контекст): готовые кадры превью сброшены, восстанавливаю.', 'error');
    }
    this.changed();
  }
  /** Контекст вернулся: кадры и текстуры медиа заводятся заново (снимки видео и картинки GPU после сброса могли пропасть). */
  gpuRestored() {
    if (this.#gpuDown) {
      this.#gpuDown = false;
      this.#media?.dispose();
      this.#media = null;
      this.cache.clear();
    }
    this.renderNow();
    this.changed();
  }

  /** Какая система частиц открыта в пространстве «Частицы» (src/app/renderer/particles): слой системы или эмиттера; comp — композиция, где он лежит. */
  particles: { shot: string; layer: string; comp: string | null } | null = null;
  /** Откуда пришли в «Частицы» — туда же вернёт закрытие редактора. */
  particleReturn: string | null = null;
  /** Открыть систему частиц: выделить её и перейти в пространство «Частицы» (раскладка «Монтажа» и «Сцены» не трогается). */
  openParticles(shot: string, layer: string) {
    this.particles = { shot, layer, comp: this.activeComposition };
    this.select({ kind: 'layer', shot, id: layer });
    this.setWorkspace(PARTICLES_WS);
    this.changed();
  }
  /** Закрыть систему и вернуться туда, откуда открыли (по умолчанию — в «Сцену»); система композиции — обратно в её вкладку. */
  closeParticles() {
    const comp = this.activeComposition;
    this.particles = null;
    if (this.workspaces.active === PARTICLES_WS) this.setWorkspace(this.particleReturn ?? 'Сцена', comp);
    this.changed();
  }
  /** Где лежит то, что открыто: место для команд частиц. */
  place(shot: string): { shot: string } | { comp: string } { return this.activeComposition ? { comp: this.activeComposition } : { shot }; }

  /** Раскладка окна: размеры и видимость панелей. */
  /** Рабочие пространства и раскладка панелей — настройки пользователя, не документ. */
  workspaces: WorkspaceState = normalizeWorkspaces(loadPref<unknown>('workspaces', null));
  /** Управление панелями окна; ставит ui/Dock.tsx, пока он на экране. */
  dock: DockHandle | null = null;
  #saveWorkspaces() { savePref('workspaces', this.workspaces); this.changed(); }
  /** Раскладка изменилась (перетащили, закрыли, открыли панель) — запомнить в активном пространстве. */
  rememberLayout(layout: unknown) { this.workspaces = withLayout(this.workspaces, layout); this.#saveWorkspaces(); }
  /** comp — композиция, вкладка которой остаётся открытой: система частиц редактируется в своей композиции, а не в главной. */
  setWorkspace(name: string, comp: string | null = name === PARTICLES_WS ? this.particles?.comp ?? null : name === AI_WORKSPACE || this.workspaces.active === AI_WORKSPACE ? this.activeComposition : null) {
    if (this.activeComposition !== comp) {
      this.switchComposition(comp);
      if (name === PARTICLES_WS && this.particles?.comp && this.activeComposition === comp) this.select({ kind: 'layer', shot: this.particles.shot, id: this.particles.layer });
    }
    if (name === this.workspaces.active || !this.workspaces.items.some((w) => w.name === name)) return;
    if (name === PARTICLES_WS) this.particleReturn = this.workspaces.active;
    // раскладку уходящего пространства — записать сейчас: отложенная запись докинга иначе достанется новому
    if (this.dock?.ids().length) this.workspaces = withLayout(this.workspaces, this.dock.snapshot());
    this.workspaces = { ...this.workspaces, active: name };
    this.#saveWorkspaces();
    this.dock?.load();
    if (this.mode === 'scene') this.seek(this.#time); // плейхед сразу внутрь открытого шота
  }
  /** Стандартная раскладка активного пространства. */
  resetLayout() { this.workspaces = resetActive(this.workspaces); this.#saveWorkspaces(); this.dock?.load(); }
  /** Сохранить текущую раскладку как новое пространство и перейти в него. */
  saveWorkspaceAs(raw: string): string | null {
    const c = checkName(this.workspaces, raw);
    if (!c.ok) return c.why;
    this.workspaces = addWorkspace(this.workspaces, c.name, this.dock?.snapshot() ?? activeWorkspace(this.workspaces).layout);
    this.#saveWorkspaces();
    return null;
  }
  deleteWorkspace(name: string) {
    const was = this.workspaces.active;
    this.workspaces = removeWorkspace(this.workspaces, name);
    this.#saveWorkspaces();
    if (was !== this.workspaces.active) this.dock?.load();
  }
  /** Открыть панель (или показать, если уже открыта); новую — рядом с подходящей. */
  openPanel(kind: PanelKind, another = false) { this.dock?.open(kind, another); }
  /**
   * Открыть график для параметра (если дан): в отдельной панели, если она уже есть, иначе — внутри нижней панели таймлайна.
   * Таймлайна в этом пространстве нет — остаётся отдельная панель.
   */
  openGraph(path?: string) {
    if (path) this.showCurve(path);
    const host = (activeWorkspace(this.workspaces).mode === 'scene' ? ['sceneTimeline', 'timeline'] as const : ['timeline', 'sceneTimeline'] as const).find((k) => this.dock?.has(k));
    if (this.dock?.has('graph') || !host) { this.dock?.open('graph'); this.changed(); return; }
    this.dock?.open(host); // вкладка таймлайна могла быть не на виду
    this.setGraphDock(true);
  }
  /** G и кнопка: раскрыть или свернуть график. Открыта отдельная панель — закрыть её. Кривая, масштаб и выделение остаются. */
  toggleGraph() {
    if (this.dock?.has('graph')) { this.dock.toggle('graph'); return; }
    if (this.velocityFocus) return this.setVelocityFocus(false);
    if (this.graphDock) return this.setGraphDock(false);
    this.openGraph(this.graphPath ?? this.selectedKey?.path ?? this.#firstCurve() ?? undefined);
  }
  /** Вынести график из таймлайна: своей панелью, а если окна панелей доступны — сразу отдельным окном (на другой монитор). */
  async detachGraph() {
    if (!this.dock) return;
    this.closeGraphDock();
    const id = this.dock.openApart('graph');
    this.changed();
    await this.dock.popout(id);
  }
  /** Что показать, если кривую ещё не выбирали: первый анимированный параметр выделенного слоя или клипа. */
  #firstCurve(): string | null {
    const s = this.selection, doc = this.doc;
    if (!doc) return null;
    const layer = s?.kind === 'layer' ? this.layerOf(s) : undefined;
    if (layer && s?.kind === 'layer') return layerParams(this.layerPath(s.shot, s.id), layer).find((p) => p.keyed)?.path ?? null;
    if (this.activeComposition) return this.composition?.layers.flatMap((l) => layerParams(this.layerPath('', l.id), l)).find((p) => p.keyed)?.path ?? null;
    const shot = (s?.kind === 'shot' ? doc.shots.find((x) => x.id === s.id) : undefined) ?? this.shotHere()?.shot;
    return shot ? clipParams(shot).find((p) => p.keyed)?.path ?? null : null;
  }
  #focusSaved: unknown | null = null;
  /** «Только вьюпорт»: спрятать все остальные панели; ещё раз — вернуть как было. */
  toggleFocusLayout() {
    const d = this.dock;
    if (!d) return;
    if (this.#focusSaved) { const l = this.#focusSaved; this.#focusSaved = null; d.restore(l); return; }
    this.#focusSaved = d.snapshot();
    for (const id of d.ids()) if (!id.startsWith('viewport')) d.close(id);
  }
  get graphOpen() { return this.graphDock || !!this.dock?.has('graph'); }

  setPreviewQuality(q: PreviewQuality) { this.previewQuality = q; savePref('previewQuality', q); this.changed(); }
  /** Пререндер выделенного шота (или всего клипа) в память — потом играет без рывков. */
  startPrerender() {
    const doc = this.doc;
    if (!doc) return;
    // без контекста пререндер тут же остановился бы, и молча: сообщение о потере уже было
    if (this.#gpuDown) { this.toast('Видеокарта ещё восстанавливается — запустите пререндер через несколько секунд.', 'error'); return; }
    if (this.playing) this.pause();
    const sel = this.selection;
    const span = sel?.kind === 'shot' ? shotSpans(doc).find((s) => s.shot.id === sel.id) : sel?.kind === 'layer' ? shotSpans(doc).find((s) => s.shot.id === sel.shot) : undefined;
    // In/Out пререндера (жёлтые ручки), если заданы; иначе выделенный шот, иначе весь клип
    const r = rangeOf(doc);
    const a = r ? r.a : span ? span.start : 0, b = r ? r.b : span ? span.end : doc.comp.duration;
    const from = Math.floor(a * doc.comp.fps + 1e-6), to = Math.max(from, Math.ceil(b * doc.comp.fps - 1e-6) - 1);
    this.prerender = { from, to, next: from };
    this.changed();
  }
  stopPrerender() { if (this.prerender) { this.prerender = null; this.changed(); } }

  #listeners = new Set<() => void>();
  #tick = new Set<(t: number) => void>();
  #time = 0;
  #pending: JournalEntry[] = [];
  #flushTimer: ReturnType<typeof setTimeout> | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  #unsub: (() => void) | null = null;
  #taps: number[] = [];
  #worker: Worker | null = null;
  #jobs = new Map<number, (r: { ok: boolean; result?: AnalyzeResult; error?: string }) => void>();
  #jobId = 0;
  #toastId = 0;

  constructor(private api: InnerlightApi) {}

  #agentConnection: AgentConnection | null = null;
  #agentPreview: AgentPreview | null = null;
  agentProposalFrame: { frame: string; label: string } | null = null;
  agentPreview() { return this.#agentPreview ??= new AgentPreview(this); }
  /** Явное действие доверенной панели; не запускает модель. */
  async openAgentConnection(bridge: AgentBridge) {
    if (this.#agentConnection) throw new Error('Сессия уже открыта');
    const connection = new AgentConnection(bridge, this.api, (time, width) => this.agentPreview().request(time, width), () => this.#agentPreview?.cancel()); this.#agentConnection = connection;
    try { return await connection.start(); } catch (error) { if (this.#agentConnection === connection) this.#agentConnection = null; throw error; }
  }
  async stopAgentConnection() { const connection = this.#agentConnection; this.#agentConnection = null; await connection?.stop(); }

  /** Доверенный контроллер панели создаёт сессию только для открытого проекта. */
  createAgentBridge(provider: AgentProvider): AgentBridge { return new AgentBridge(provider, () => this.store, () => ({ time: this.time, composition: this.activeComposition, selection: this.selection })); }

  /* ─── подписки ─── */
  subscribe = (fn: () => void) => { this.#listeners.add(fn); return () => { this.#listeners.delete(fn); }; };
  getVersion = () => this.version;
  onTick(fn: (t: number) => void) { this.#tick.add(fn); return () => { this.#tick.delete(fn); }; }
  changed() { this.version++; for (const fn of this.#listeners) fn(); }
  tick(t: number) { for (const fn of this.#tick) fn(t); }

  get doc(): ProjectDoc | null { return this.store?.doc ?? null; }
  /** Что рисовать: предпросмотр перетаскивания или документ. */
  get renderDoc(): ProjectDoc | null {
    const doc = this.dragDoc ?? this.doc;
    const comp = doc?.compositions.find((c) => c.id === this.activeComposition);
    if (!doc || !comp) return doc;
    const { range: _range, ...baseComp } = doc.comp;
    return { ...doc, comp: { ...baseComp, w: comp.w, h: comp.h, fps: comp.fps, duration: comp.duration },
      shots: [{ ...compAsShot(doc, comp), params: defaultParams('shot', 'shot'), transition: null }],
      // вкладка показывает композицию, даже если её дорожка на монтаже скрыта
      videoTracks: doc.videoTracks.map((t) => ({ ...t, hidden: false })), audio: [], audioTracks: [] };
  }
  renderNow() { for (const h of this.renderHooks) h(); }
  get playing() { return this.audio.playing; }
  get time() { return this.audio.playing ? this.audio.time() : this.#time; }

  /** Всплывашка; action — кнопка в ней (например, «Оставить как было»). */
  toast(text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) {
    const id = ++this.#toastId;
    this.toasts = [...this.toasts, { id, text, kind, ...(action ? { action } : {}) }];
    this.changed();
    setTimeout(() => this.dismissToast(id), action ? 8000 : kind === 'error' ? 7000 : 3500);
  }
  dismissToast(id: number) { if (this.toasts.some((t) => t.id === id)) { this.toasts = this.toasts.filter((t) => t.id !== id); this.changed(); } }

  /* ─── проект ─── */
  async open(p: OpenedProject | null) {
    if (!p) return;
    await this.close();
    this.store = new Store(p.doc, { seq: p.seq });
    this.project = { dir: p.dir, name: p.name, warnings: p.warnings };
    textFonts.open((family, file) => this.api.readFont(p.dir, family, file));
    textFonts.onReady = () => { this.cache.clear(); this.renderNow(); this.changed(); };
    this.sel = sx.EMPTY;
    this.graphPath = null;
    this.graphPaths.clear(); this.graphPinned.clear(); this.graphFit.clear();
    this.expanded.clear(); this.openClips.clear(); this.treeClosed.clear(); this.pickedFx = null; this.velocityFocus = null;
    this.keyOperation = null;
    this.analysis = {};
    this.#time = 0;
    this.activeComposition = null; this.openCompositions = []; this.compositionViews.clear(); this.compositionSolo.clear(); this.timelineScroll.clear(); this.#selections.clear();
    this.#unsub = this.store.subscribe((e) => {
      if (e.type === 'journal') { this.#pending.push(e.entry); this.#scheduleSave(); }
      if (e.type === 'change' && this.activeComposition && !e.doc.compositions.some((c) => c.id === this.activeComposition)) {
        this.activeComposition = null;
        this.openCompositions = this.openCompositions.filter((id) => e.doc.compositions.some((c) => c.id === id));
        const main = this.compositionViews.get('main');
        if (main) { this.#time = main.time; this.zoom = main.zoom; }
        this.solo = new Set(this.compositionSolo.get('main') ?? []);
      }
      if (e.type === 'change' && this.activeComposition) {
        const duration = e.doc.compositions.find((c) => c.id === this.activeComposition)?.duration;
        if (duration !== undefined && this.time > duration) { this.pause(); this.#time = duration; this.tick(duration); }
      }
      if (e.type === 'change') this.#pruneSelection();
      if (e.type === 'change' || e.type === 'task' || e.type === 'request' || e.type === 'suggestions') this.changed();
    });
    this.changed();
    for (const w of p.warnings) this.toast(`Проект обновлён до новой версии: ${w}`);
    await this.checkMissing();
    await this.loadAudio();
  }

  /** Файлы проекта (медиа и звук), которых нет на диске: показываются полосой «Не найдены файлы». */
  missing: string[] = [];
  missingHidden = false;
  /** Все файлы документа (медиа и звук) без повторов. */
  #files(doc: ProjectDoc) { return [...new Set([...doc.media.map((m) => m.file), ...[...doc.audio, ...doc.compositions.flatMap((c) => c.audio ?? [])].flatMap((a) => (a.file ? [a.file] : []))])]; }
  async checkMissing() {
    const doc = this.doc, dir = this.project?.dir;
    if (!doc || !dir) return;
    try { this.missing = await this.api.mediaMissing(dir, this.#files(doc)); } catch { this.missing = []; }
    this.changed();
  }
  /** Команды: везде, где стоит путь from, — путь to (медиа и аудиоклипы). */
  #repath(doc: ProjectDoc, map: Record<string, string>): unknown[] {
    const cmds: unknown[] = [];
    for (const m of doc.media) if (map[m.file] && map[m.file] !== m.file) cmds.push({ type: 'set_media', media: m.id, file: map[m.file] });
    for (const a of doc.audio) if (a.file && map[a.file] && map[a.file] !== a.file) cmds.push({ type: 'set_audio', clip: a.id, file: map[a.file] });
    for (const c of doc.compositions) for (const a of c.audio ?? []) if (a.file && map[a.file] && map[a.file] !== a.file) cmds.push({ type: 'set_local_audio', comp: c.id, clip: a.id, file: map[a.file] });
    return cmds;
  }
  /** «Найти файл…»: человек показывает, где теперь файл; путь меняется во всех местах, где он стоит. */
  async locateFile(file: string) {
    const doc = this.doc, dir = this.project?.dir;
    if (!doc || !dir) return;
    // последовательность кадров записи — папка
    const folder = doc.media.some((m) => m.file === file && m.kind === 'sequence');
    const to = await this.api.mediaLocate(dir, file, doc.settings.media, folder);
    if (!to) return;
    const cmds = this.#repath(doc, { [file]: to });
    if (cmds.length && this.dispatch(cmds, 'найти файл')) {
      this.media?.load(this.doc!);
      await this.checkMissing();
      await this.loadAudio();
    }
  }
  /** «Собрать файлы» (как в After Effects): копии всех внешних файлов — в media/ проекта, пути в документе — на копии. */
  async collectFiles() {
    const doc = this.doc, dir = this.project?.dir;
    if (!doc || !dir) return;
    const here = localFonts(this);
    if (here.length) this.toast(`Нельзя скопировать шрифты: ${here.join(', ')} — они работают только на этом компьютере. Перед переносом замените их в списке шрифтов.`, 'error');
    const external = this.#files(doc).filter((f) => isLinkedFile(f) && !this.missing.includes(f));
    if (!external.length) return this.toast(this.missing.length ? 'Внешних файлов нет; не найденные файлы сначала найди' : 'Все файлы уже в папке проекта');
    let map: Record<string, string>;
    try { map = await this.api.mediaCollect(dir, external); }
    catch (e) { return this.toast(`Не удалось собрать файлы: ${(e as Error).message}`, 'error'); }
    const cmds = this.#repath(this.doc!, map);
    if (cmds.length && this.dispatch(cmds, 'собрать файлы')) {
      this.media?.load(this.doc!);
      await this.loadAudio();
      this.toast(`Собрано в media/: ${Object.keys(map).length} ${Object.keys(map).length === 1 ? 'файл' : 'файлов'}. Проект можно переносить целиком.`);
    }
    await this.checkMissing();
  }

  /* ───────────── Импорт → HLAE Take ───────────── */

  /** Открытый отчёт импорта: что найдено в папке записи и с какими настройками. null — окно закрыто. */
  hlae: { plan: ImportPlan; take: number; opts: ImportOptions; busy: boolean; error: string | null } | null = null;
  /** Выбрать папку записи (root — перетащенная папка или автотест) и показать отчёт. Исходники только читаются. */
  async openHlaeImport(root?: string) {
    const doc = this.doc;
    if (!doc || !this.project) return;
    const opts: ImportOptions = { projectFps: doc.comp.fps };
    let plan: ImportPlan | null;
    try { plan = await this.api.hlaeScan(opts, root); }
    catch (e) { return this.toast(`Запись не прочиталась: ${(e as Error).message}`, 'error'); }
    if (!plan) return;
    this.hlae = { plan, take: 0, opts, busy: false, error: null };
    this.changed();
  }
  /** Пересобрать отчёт с новыми настройками (ведущий проход, фаза, FPS и сдвиги потоков, роли). */
  async rescanHlae(patch: Partial<ImportOptions>) {
    const h = this.hlae;
    if (!h) return;
    const opts = { ...h.opts, ...patch };
    this.hlae = { ...h, opts, busy: true };
    this.changed();
    try {
      const plan = await this.api.hlaeScan(opts, h.plan.root);
      if (this.hlae) this.hlae = { ...this.hlae, plan: plan ?? h.plan, busy: false, error: null };
    } catch (e) {
      if (this.hlae) this.hlae = { ...this.hlae, busy: false, error: (e as Error).message };
    }
    this.changed();
  }
  closeHlae() { this.hlae = null; this.changed(); }

  /* ───────────── Точки привязки записи (P1) ───────────── */

  /**
   * Режим точки: depth — щелчок по кадру → Depth Pick; tri — та же неподвижная точка на 2+ кадрах → триангуляция.
   * Щелчок — по виду из камеры; кадр — показанный кадр экземпляра записи на плейхеде.
   */
  hlaePick: {
    mode: 'depth' | 'tri'; shot: string; comp: string;
    views: { f: PickFrame; px: number; py: number; t: number }[];
    /** Кадр последней отметки (камера — для разворота привязанного объекта). */
    frame: PickFrame | null;
    result: AnchorNull | null; busy: boolean; message: string | null;
    /** Привязанный объект прячется за поверхностями записи (окклюзия по глубине); есть только при проходе глубины. */
    occlude?: boolean;
  } | null = null;

  /** Экземпляр записи (композиция с треком камеры): выделенный или под плейхедом. */
  #takeShot(): { shot: string; comp: string } | string {
    const doc = this.doc;
    if (!doc) return 'Нет проекта';
    const isTake = (comp?: string) => !!comp && typeof takeInComp(doc, comp) !== 'string';
    const sel = this.selection;
    if (sel?.kind === 'shot') { const s = doc.shots.find((x) => x.id === sel.id); if (s?.comp && isTake(s.comp)) return { shot: s.id, comp: s.comp }; }
    const here = doc.shots.filter((s) => s.comp && isTake(s.comp)).find((s) => !!frameShot(evaluate(doc, this.time), s.id));
    return here ? { shot: here.id, comp: here.comp! } : 'Под плейхедом нет записи HLAE с треком камеры';
  }
  startHlaePick(mode: 'depth' | 'tri') {
    const doc = this.doc;
    if (!doc) return;
    const at = this.#takeShot();
    if (typeof at === 'string') return this.toast(at, 'error');
    if (mode === 'depth') { const t = takeInComp(doc, at.comp); if (typeof t !== 'string' && !t.depth) return this.toast('В записи нет прохода глубины — поставьте точку триангуляцией', 'error'); }
    this.pause();
    this.hlaePick = { mode, ...at, views: [], frame: null, result: null, busy: false, message: null };
    this.changed();
  }
  cancelHlaePick() { this.hlaePick = null; this.changed(); }
  /** В записи точки есть проход глубины (для окклюзии привязанного объекта). */
  hlaeHasDepth(): boolean { const p = this.hlaePick, doc = this.doc; if (!p || !doc) return false; const t = takeInComp(doc, p.comp); return typeof t !== 'string' && !!t.depth; }
  /**
   * Что эффект записи HLAE (пара чёрный/белый, окклюзия по глубине) делает в кадре под плейхедом: текст причины, если
   * он сейчас не работает (пропуск кадра, кодировка глубины не подтверждена…), иначе null. path — путь элемента стека.
   */
  hlaeFxNote(path: string): string | null {
    const doc = this.doc, m = /^compositions\/([^/]+)\/layers\/([^/]+)\/stack\/([^/]+)$/.exec(path);
    if (!doc || !m) return null;
    const [, comp, layer, item] = m;
    const frame = evaluate(doc, this.time);
    const shot = doc.shots.find((s) => s.comp === comp && frameShot(frame, s.id));
    if (!shot) return 'Экземпляр композиции не на плейхеде — состояние не видно.';
    const sf = frameShot(frame, shot.id)!, l = sf.layers.find((x) => x.id === layer);
    if (!l) return null;
    const it = l.stack.find((x) => x.id === item);
    if (it?.type === 'hlaePair') { const st = pairFrameStatus(sf.layers, l).status; return st === 'ok' ? null : PAIR_STATUS_TEXT[st]; }
    if (it?.type === 'hlaeOcclusion') {
      const pl = takePlacement(doc, sf);
      if (!pl) return OCCLUSION_STATUS_TEXT['no-camera'];
      if (typeof pl === 'string') return pl;
      const st = occlusionFrameStatus(doc, sf.layers, l, pl.take).status;
      return st === 'ok' ? null : OCCLUSION_STATUS_TEXT[st];
    }
    return null;
  }
  /**
   * Щелчок по кадру: доли кадра проекта (0…1 от левого верхнего угла, по настоящему прямоугольнику кадра на экране —
   * с зумом и панорамой вьюпорта). Пиксель записи — через прямоугольник её картинки в кадре (вписывание, обрезка, сдвиг).
   */
  async hlaeClick(nx: number, ny: number) {
    const p = this.hlaePick, doc = this.doc, dir = this.project?.dir;
    if (!p || !doc || !dir || p.busy) return;
    const t = takeInComp(doc, p.comp);
    if (typeof t === 'string') { this.hlaePick = { ...p, message: t }; return this.changed(); }
    const sf = frameShot(evaluate(doc, this.time), p.shot);
    if (!sf) { this.hlaePick = { ...p, message: 'Экземпляр записи не на плейхеде' }; return this.changed(); }
    const f = pickFrame(t, sf.layers);
    if (typeof f === 'string') { this.hlaePick = { ...p, message: f }; return this.changed(); }
    const pl = takePlacement(doc, sf);
    if (!pl || typeof pl === 'string') { this.hlaePick = { ...p, message: pl ?? 'Запись не в кадре' }; return this.changed(); }
    const at = frameToTake(pl, nx, ny);
    if (typeof at === 'string') { this.hlaePick = { ...p, message: at }; return this.changed(); }
    const { px, py } = at;
    if (p.mode === 'tri') {
      const views = [...p.views.filter((v) => v.f.display !== f.display || v.f.camera.index !== f.camera.index), { f, px, py, t: this.time }];
      const result = views.length >= 2 ? pickByViews(t, views.map(({ f, px, py }) => ({ f, px, py }))) : null;
      this.hlaePick = { ...p, views, frame: f, result, message: views.length < 2 ? 'Отмечено на 1 кадре — отметьте ту же точку на другом кадре (камера должна сдвинуться)' : null };
      return this.changed();
    }
    this.hlaePick = { ...p, busy: true, message: null };
    this.changed();
    let result: AnchorNull;
    try {
      const m = t.depth!.media;
      // кадра глубины нет (пропуск) — отказ без чтения соседнего
      const depth = f.depth && f.depth.heldFrom === null ? await this.api.hlaeDepthFrame(dir, m.file, sequenceFileName(m.seq!.pattern, m.seq!.first + f.depth.index), m.depth!.channel) : null;
      result = pickByDepth(t, f, depth, px, py);
    } catch (e) {
      this.hlaePick = { ...p, busy: false, message: `Глубина не прочиталась: ${(e as Error).message}` };
      return this.changed();
    }
    if (this.hlaePick) this.hlaePick = { ...p, views: [{ f, px, py, t: this.time }], frame: f, result, busy: false };
    this.changed();
  }
  /** Создать опору (и привязанный к ней объект) — одна запись истории. */
  createHlaeNull(attach?: AttachKind): boolean {
    const p = this.hlaePick, doc = this.doc;
    if (!p?.result || !p.frame || !doc) return false;
    const t = takeInComp(doc, p.comp);
    if (typeof t === 'string') return false;
    const taken = collectIds(doc);
    const fresh = (pre: string) => { let n = 1; while (taken.has(`${pre}${n}`)) n++; taken.add(`${pre}${n}`); return `${pre}${n}`; };
    const id = fresh('pt');
    const cmds = anchorCommands(doc, t, p.result, {
      id, ...(attach ? { attach: { kind: attach, id: fresh(attach === 'text3d' ? 'txt' : attach === 'shape' ? 'shp' : 'em') } } : {}),
      cameraAt: cameraScenePosition(t, p.frame), size: objectSize(t, p.frame, p.result.position), occlude: p.occlude === true,
    });
    if (!cmds.length) { this.toast('Точка отклонена — опора не создана', 'error'); return false; }
    if (!this.dispatch(cmds, `HLAE: опора «${p.result.name}»`)) return false;
    this.hlaePick = null;
    this.toast(`Опора «${p.result.name}» — в композиции «${t.comp.name}»${attach ? ', объект привязан к ней' : ''}`);
    this.changed();
    return true;
  }
  /** Человек подтверждает режим и масштаб глубины как есть (в файлах их нет). */
  confirmHlaeDepth() {
    const p = this.hlaePick, doc = this.doc;
    if (!p || !doc) return;
    const t = takeInComp(doc, p.comp);
    if (typeof t === 'string' || !t.depth?.media.depth) return;
    const d = t.depth.media.depth;
    if (this.dispatch([{ type: 'set_media_source', media: t.depth.media.id, depthMode: d.mode, depthScale: d.scale }], 'HLAE: кодировка глубины подтверждена')) {
      this.hlaePick = { ...p, result: null, views: [], message: 'Кодировка подтверждена — щёлкните по точке ещё раз' };
      this.changed();
    }
  }
  /**
   * Импортировать выбранный take: 3D-композиция, файлы записи, трек камеры и экземпляр на плейхеде — одной записью истории.
   * false — не получилось (причина — в отчёте).
   */
  importHlaeTake(): boolean {
    const h = this.hlae, doc = this.doc;
    const take = h?.plan.takes[h.take];
    if (!h || !doc || !take) return false;
    let imp;
    try { imp = takeImportCommands(doc, take, { at: r4(this.time), ...(this.activeVideoTrack ? { track: this.activeVideoTrack } : {}) }); }
    catch (e) { this.hlae = { ...h, error: (e as Error).message }; this.changed(); return false; }
    if (!this.dispatch(imp.commands, `импорт HLAE ${take.name}`)) return false;
    this.hlae = null;
    this.media?.load(this.doc!);
    void this.loadAudio();
    void this.checkMissing();
    this.select({ kind: 'shot', id: imp.shot });
    this.toast(`Запись «${take.name}» импортирована: 3D-композиция «${take.precomp.name}»${imp.notes.length ? `. ${imp.notes.join('. ')}` : ''}`);
    this.changed();
    return true;
  }

  async close() {
    this.#agentPreview?.dispose(); this.#agentPreview = null; this.agentProposalFrame = null;
    await this.stopAgentConnection();
    this.#clearExactFrame();
    this.pause();
    await this.flush();
    // Во время ожидания flush старый viewport ещё может запросить новый кадр.
    this.#clearExactFrame();
    this.#unsub?.();
    this.store = null;
    this.project = null;
    this.changed();
  }

  async loadAudio() {
    const doc = this.doc, dir = this.project?.dir;
    if (!doc || !dir) return;
    for (const tr of [...doc.audio, ...doc.compositions.flatMap((c) => c.audio ?? [])]) {
      if (!tr.file || this.audio.has(tr.file)) continue;
      try { await this.audio.load(tr.file, () => this.#readAudio(dir, tr.file!)); }
      catch (e) { this.toast(`Не удалось прочитать «${tr.name}»: ${(e as Error).message}`, 'error'); }
    }
    this.changed();
  }

  #scheduleSave() {
    this.saveState = 'saving';
    if (!this.#flushTimer) this.#flushTimer = setTimeout(() => { this.#flushTimer = null; void this.#flushJournal(); }, 250);
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => { this.#saveTimer = null; void this.#saveSnapshot(); }, 1500);
  }

  async #flushJournal() {
    const dir = this.project?.dir;
    if (!dir || !this.#pending.length) return;
    const batch = this.#pending.splice(0);
    try { await this.api.appendJournal(dir, batch); }
    catch (e) { this.saveState = 'error'; this.toast(`Не удалось записать изменения: ${(e as Error).message}`, 'error'); }
  }

  async #saveSnapshot() {
    const dir = this.project?.dir, store = this.store;
    if (!dir || !store) return;
    try { await this.#flushJournal(); await this.api.saveProject(dir, store.doc, store.seq); this.saveState = 'saved'; }
    catch (e) { this.saveState = 'error'; this.toast(`Не удалось сохранить проект: ${(e as Error).message}`, 'error'); }
    this.changed();
  }

  async flush() {
    if (this.#flushTimer) { clearTimeout(this.#flushTimer); this.#flushTimer = null; }
    if (this.#saveTimer) { clearTimeout(this.#saveTimer); this.#saveTimer = null; }
    if (this.store && this.project) await this.#saveSnapshot();
  }

  /* ─── правки ─── */
  dispatch(commands: unknown[], reason?: string): boolean {
    if (!this.store) return false;
    const r = this.store.dispatch({ author: 'user', ...(reason ? { reason } : {}), commands });
    if (!r.ok) { this.toast(r.error.message, 'error'); return false; }
    return true;
  }
  undo() { if (this.store?.canUndo) { const r = this.store.undo(); if (r.ok) this.#reselect(r.txId, 'before'); } }
  redo() { if (this.store?.canRedo) { const r = this.store.redo(); if (r.ok) this.#reselect(r.txId, 'after'); } }
  /** Что было выделено до и после «Создать прекомпозицию»: Undo возвращает и сами объекты, и выделение. */
  #selections = new Map<string, { tab: string | null; before: ObjectRef[]; after: ObjectRef[] }>();
  #reselect(tx: string, side: 'before' | 'after') {
    const s = this.#selections.get(tx);
    if (s && s.tab === this.activeComposition) this.#pickAll(s[side]);
  }
  #pickAll(refs: ObjectRef[]) { this.#setSel(refs.slice(1).reduce((a, r) => sx.pick(a, r, 'toggle', []), sx.selectOne(this.sel, refs[0] ?? null))); }

  /** Что соберёт «Создать прекомпозицию»: выделенные слои одной сцены или клипы монтажа (звук — вместе с клипами). */
  precomposeTarget(): Record<string, unknown> | null {
    const objs = this.selectedObjects, layers = this.selectedLayers;
    if (this.activeComposition) return layers.length ? { comp: this.activeComposition, layers: layers.map((l) => l.id) } : null;
    const shots = objs.flatMap((r) => (r.kind === 'shot' ? [r.id] : [])), audio = objs.flatMap((r) => (r.kind === 'audio' ? [r.id] : []));
    if (shots.length) return { shots, ...(audio.length ? { audio } : {}) };
    return layers.length ? { shot: layers[0]!.shot, layers: layers.map((l) => l.id) } : null;
  }
  /** «Создать прекомпозицию»: одна запись истории; если картинка или звук изменились бы — отказ с причинами, документ не тронут. */
  precompose(): boolean {
    const doc = this.doc, target = this.precomposeTarget(), before = this.selectedObjects;
    if (!doc || !target) { this.toast('Выдели слои сцены или клипы на таймлайне', 'error'); return false; }
    if (before.some((r) => r.kind === 'layer' && target.shot && r.shot !== target.shot) || (target.shots && before.some((r) => r.kind === 'layer'))) {
      this.toast('В одну композицию собираются слои одной сцены или клипы монтажа — не то и другое сразу', 'error'); return false;
    }
    // длина звука «до конца файла» известна только после декодирования — ядру её сообщает окно
    const audioDur = Object.fromEntries(doc.audio.flatMap((c) => { const d = this.fileDur(c.file); return d ? [[c.id, d]] : []; }));
    if (!this.dispatch([{ type: 'precompose', ...target, ...(target.shots ? { audioDur } : {}) }], 'создать прекомпозицию')) return false;
    const comp = this.doc!.compositions.at(-1)!, source = `comp:${comp.id}`;
    const host = this.compositionShot ?? (target.shot as string | undefined);
    const shot = this.doc!.shots.find((s) => s.comp === comp.id);
    const layer = host ? this.sceneLayers(host).find((l) => l.source === source) : undefined;
    const after: ObjectRef[] = layer ? [{ kind: 'layer', shot: host!, id: layer.id }] : shot ? [{ kind: 'shot', id: shot.id }] : [];
    this.#pickAll(after);
    const tx = this.store!.history.at(-1)?.id;
    if (tx) this.#selections.set(tx, { tab: this.activeComposition, before, after });
    this.toast(`Создана «${comp.name}» — двойной клик откроет её`, 'info', { label: 'Открыть', run: () => this.switchComposition(comp.id) });
    return true;
  }

  /** Шот под плейхедом для правки: выделенный (или шот выделенного слоя), если он стоит на этом моменте, иначе — верхний видимый. */
  shotHere(t = this.time) {
    const doc = this.doc;
    if (!doc) return undefined;
    const sel = this.focusShotId;
    if (sel) { const mine = shotSpans(doc).find((x) => x.shot.id === sel); if (mine && t >= mine.start && t < mine.end) return mine; }
    return shotAt(doc, t);
  }
  /** Видеодорожка, куда идут новые шоты: выделенная дорожка, дорожка выделенного шота или V1. */
  get activeVideoTrack(): string | undefined {
    const doc = this.doc, s = this.selection;
    if (!doc) return undefined;
    if (s?.kind === 'videoTrack') return s.id;
    const sid = this.focusShotId;
    return (sid ? doc.shots.find((x) => x.id === sid)?.track : undefined) ?? doc.videoTracks[0]?.id;
  }
  /** Шот, который правят: выделенный шот или шот выделенного слоя (в кадре виден он, если стоит на этом моменте). */
  get focusShotId(): string | null {
    const s = this.selection;
    return s?.kind === 'shot' ? s.id : s?.kind === 'layer' ? s.shot : null;
  }

  /** Выделить один объект (или снять выделение объектов). */
  select(s: Selection) { this.#setSel(sx.selectOne(this.sel, s)); }
  /** Клик по объекту с модификаторами: Ctrl/Cmd — добавить или убрать, Shift — диапазон по порядку order. */
  pick(r: ObjectRef, mode: PickMode, order: readonly ObjectRef[] = []) { this.#setSel(sx.pick(this.sel, r, mode, order)); }
  /** Режим клика по событию мыши: Ctrl (Cmd на macOS) — добавить, Shift — диапазон. */
  pickMode(e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): PickMode {
    return e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'range' : 'replace';
  }
  isSelected(r: Ref): boolean { return sx.has(this.sel, r); }
  get selectedObjects(): ObjectRef[] { return sx.objectsOf(this.sel); }
  /** Выделенные слои. */
  get selectedLayers(): Extract<ObjectRef, { kind: 'layer' }>[] { return this.selectedObjects.filter((r): r is Extract<ObjectRef, { kind: 'layer' }> => r.kind === 'layer'); }
  /** Слои, которых коснётся действие над слоем l: все выделенные, если l среди них, иначе только он. */
  layerTargets(shot: string, id: string): Extract<ObjectRef, { kind: 'layer' }>[] {
    const me = { kind: 'layer' as const, shot, id };
    return this.isSelected(me) ? this.selectedLayers : [me];
  }
  /** Все объекты области в порядке показа: слои шота, клипы монтажа. */
  areaObjects(area: 'layers' | 'clips', shot?: string): ObjectRef[] {
    const doc = this.doc;
    if (!doc) return [];
    if (area === 'layers') { const host = this.compositionShot ?? shot; return host ? this.sceneLayers(host).map((l) => ({ kind: 'layer' as const, shot: host, id: l.id })) : []; }
    return this.clipOrder();
  }
  /** К чему прилипло перетаскиваемое сейчас (для подсказки на таймлайне); null — ни к чему. */
  snapHit: SnapTarget | null = null;
  /**
   * Куда прилипнет время t при перетаскивании: метки, края клипов, ключи, плейхед, отрезок, начало и конец — в радиусе 8 px,
   * иначе сетка долей (division: 1 доли, 2 восьмые, 4 шестнадцатые). Привязка выключена (кнопка «Снап») или free (Shift) — свободно.
   * offsets — другие края тянутого объекта (конец клипа, схваченного за начало).
   */
  snapAt(t: number, o: { free?: boolean; division?: number; offsets?: number[]; exclude?: SnapExclude; keys?: string | null } = {}): number {
    const doc = this.doc;
    if (!doc || !this.snap || o.free) { this.#setSnapHit(null); return Math.round(t * 1000) / 1000; }
    const r = snapTo({ doc, playhead: this.time, fileDur: (f) => this.fileDur(f) }, { t, zoom: this.zoom, division: o.division ?? 2, config: this.snapCfg, ...(o.offsets ? { offsets: o.offsets } : {}), ...(o.exclude ? { exclude: o.exclude } : {}), keysOfShot: o.keys ?? null });
    this.#setSnapHit(r.hit);
    return r.t;
  }
  /** Жест закончился — убрать подсказку привязки. */
  endSnap() { this.#setSnapHit(null); }
  #setSnapHit(h: SnapTarget | null) {
    if (h?.t === this.snapHit?.t && h?.label === this.snapHit?.label) return;
    this.snapHit = h;
    this.changed();
  }
  /** Дубль слоёв шота со всей анимацией — одной записью истории; копия встаёт над исходным слоем и выделяется. */
  duplicateLayers(shotId: string, ids: string[]): boolean {
    const doc = this.doc;
    if (this.composition) {
      const comp = this.composition, before = new Set(comp.layers.map((l) => l.id));
      if (!this.dispatch(ids.map((layer) => ({ type: 'duplicate_local_layer', comp: comp.id, layer })), ids.length > 1 ? `дубль слоёв (${ids.length})` : 'дубль слоя')) return false;
      this.#pickAll(this.composition.layers.filter((l) => !before.has(l.id)).map((l) => ({ kind: 'layer', shot: shotId, id: l.id })));
      return true;
    }
    const shot = doc?.shots.find((x) => x.id === shotId);
    if (!doc || !shot) return false;
    const ls = shot.layers.filter((l) => ids.includes(l.id));
    if (!ls.length) return false;
    const taken = new Set(doc.shots.flatMap((x) => x.layers.map((y) => y.id)));
    const cmds: unknown[] = [], made: string[] = [];
    // с конца, чтобы индексы вставки не съезжали
    for (const l of [...ls].sort((a, b) => shot.layers.indexOf(b) - shot.layers.indexOf(a))) {
      let id = `${l.id}c`, n = 2;
      while (taken.has(id)) id = `${l.id}c${n++}`;
      taken.add(id); made.push(id);
      const base = `shots/${shot.id}/layers/${id}`;
      cmds.push({ type: 'add_layer', shot: shot.id, index: shot.layers.indexOf(l) + 1, layer: { id, type: l.type, name: `${l.name} копия`, parent: l.parent, source: l.source, params: Object.fromEntries(Object.entries(l.params).map(([k, p]) => [k, p.value])) } });
      for (const [k, p] of Object.entries(l.params)) {
        if (p.keys.length) cmds.push({ type: 'set_keys', target: `${base}/params/${k}`, keys: p.keys.map((x) => ({ time: x.time, v: x.v, ease: x.ease })) });
        for (const b of p.behaviors) cmds.push({ type: 'add_behavior', target: `${base}/params/${k}`, behavior: { type: b.type, params: b.params } });
        if (p.expr) cmds.push({ type: 'set_expr', target: `${base}/params/${k}`, expr: p.expr });
      }
      for (const it of l.stack) cmds.push({ type: 'add_stack', target: base, item: { type: it.type, params: Object.fromEntries(Object.entries(it.params).map(([k, p]) => [k, p.value])) } });
    }
    if (!this.dispatch(cmds, ls.length > 1 ? `дубль слоёв (${ls.length})` : 'дубль слоя')) return false;
    this.select({ kind: 'layer', shot: shot.id, id: made[0]! });
    made.slice(1).forEach((id) => this.pick({ kind: 'layer', shot: shot.id, id }, 'toggle'));
    return true;
  }

  /** Открытое контекстное меню: где и для чего; win — окно, где щёлкнули (главное или окно вынесенной панели). */
  menu: { x: number; y: number; target: MenuTarget; win?: Window } | null = null;
  /** Время события, открывшего меню: «contextmenu» того же отпускания кнопки (Windows) не должно сразу закрыть меню. */
  menuStamp = 0;
  /**
   * Правый клик: если объект не выделен — выделить его (выделенное множество сохраняется, если клик по его части),
   * потом показать меню места. Действия меню работают с выделением.
   */
  openMenu(e: { clientX: number; clientY: number; timeStamp?: number; view?: unknown; preventDefault(): void; stopPropagation(): void }, target: MenuTarget, ref?: ObjectRef) {
    e.preventDefault(); e.stopPropagation();
    if (ref && !this.isSelected(ref)) this.select(ref);
    this.menu = { x: e.clientX, y: e.clientY, target, ...(e.view ? { win: e.view as Window } : {}) };
    this.menuStamp = e.timeStamp ?? 0;
    this.changed();
  }
  closeMenu() { if (this.menu) { this.menu = null; this.changed(); } }

  /** Клипы монтажа (шоты и аудио) по времени начала — порядок для Shift-диапазона на таймлайне. */
  clipOrder(): ObjectRef[] {
    const doc = this.doc;
    if (!doc) return [];
    const items: { r: ObjectRef; t: number }[] = [
      ...shotSpans(doc).map((x) => ({ r: { kind: 'shot' as const, id: x.shot.id }, t: x.start })),
      ...doc.audio.map((c) => ({ r: { kind: 'audio' as const, id: c.id }, t: clipSpan(c, this.fileDur(c.file)).a })),
    ];
    return items.sort((a, b) => a.t - b.t).map((x) => x.r);
  }
  /** Mod+A: выделить всё там, где человек работал; в «Сцене» без выбора области — все слои шота. */
  selectAll(): boolean {
    const doc = this.doc;
    if (!doc) return false;
    if (this.focusArea === 'keys' || (!this.focusArea && this.mode === 'scene' && this.selection?.kind === 'layer' && this.selectedKeys.length)) return this.selectAllKeys();
    const area = !this.activeComposition && (this.focusArea === 'clips' || (this.mode === 'montage' && this.focusArea !== 'layers')) ? 'clips' : 'layers';
    const shot = this.focusShotId ?? this.shotHere()?.shot.id;
    const order = this.areaObjects(area, shot ?? undefined);
    if (!order.length) return false;
    this.#setSel(sx.selectAll(this.sel, order));
    return true;
  }
  /** Инвертировать выделение в области (Mod+Shift+I). */
  invertSelection(): boolean {
    const doc = this.doc;
    if (!doc) return false;
    const area = !this.activeComposition && (this.focusArea === 'clips' || (this.mode === 'montage' && this.focusArea !== 'layers')) ? 'clips' : 'layers';
    const shot = this.focusShotId ?? this.shotHere()?.shot.id;
    const order = this.areaObjects(area, shot ?? undefined);
    if (!order.length) return false;
    this.#setSel(sx.invert(this.sel, order));
    return true;
  }
  clearSelection() { this.#setSel(sx.clear()); }
  /** Удалили, отменили или откатили — выделение не должно ссылаться на то, чего нет. */
  #pruneSelection() {
    const doc = this.doc;
    if (!doc || !this.sel.items.length) return;
    const next = sx.prune(this.sel, (r) => {
      switch (r.kind) {
        case 'shot': return doc.shots.some((x) => x.id === r.id);
        case 'layer': return !!this.layerOf(r);
        case 'audio': return doc.audio.some((x) => x.id === r.id);
        case 'audioTrack': return doc.audioTracks.some((x) => x.id === r.id);
        case 'videoTrack': return doc.videoTracks.some((x) => x.id === r.id);
        case 'marker': return doc.markers.some((x) => x.id === r.id);
        case 'key': return !!paramRef(doc, r.path)?.param?.keys.some((k) => k.id === r.id);
      }
    });
    if (next !== this.sel) { this.sel = next; this.store?.setEditing(this.selectedLayers.map((l) => l.id)); }
  }
  #setSel(next: SelectionSet) {
    if (next === this.sel) return;
    this.sel = next;
    // выбранный эффект остаётся выбранным, пока выделен его слой или клип
    const fx = this.pickedFx;
    if (fx && !this.selectedObjects.some((o) => (o.kind === 'shot' ? fx.startsWith(`shots/${o.id}/`) : o.kind === 'layer' && fx.includes(`/layers/${o.id}/`)))) this.pickedFx = null;
    // пока человек держит слои выделенными, Claude их не трогает; выделенный шот (например, чтобы пометить) не блокируется
    this.store?.setEditing(this.selectedLayers.map((l) => l.id));
    this.changed();
  }

  /* ─── параметры ─── */
  /** Значение параметра в момент t (с ключами, поведениями и выражением). */
  paramValue(path: string, t = this.time): ValueT | undefined {
    const doc = this.doc;
    if (!doc) return undefined;
    const r = paramRef(doc, path);
    if (!r) return undefined;
    return r.param ? evaluateParam(evalContext(doc), r.param, t, path) : (r.spec?.default as ValueT | undefined);
  }
  /** Ключ параметра в текущем кадре (± полкадра). */
  keyHere(path: string, t = this.time) {
    const doc = this.doc;
    const r = doc && paramRef(doc, path);
    if (!doc || !r?.param) return undefined;
    const tc = timeContext(doc);
    return r.param.keys.find((k) => Math.abs(resolveTime(tc, k.time) - t) < 0.5 / doc.comp.fps);
  }
  /** Правка значения как в After Effects: есть ключи — ключ в текущем кадре, нет — само значение. */
  commitParam(path: string, value: ValueT, reason?: string): boolean {
    return this.commitParams([{ path, value }], reason);
  }
  /**
   * Записать значения одной записью истории: у анимированного параметра — ключ в этом кадре (или правка ключа под плейхедом),
   * у неанимированного — значение. key: true — ставить ключ всегда (K в пилоте камеры).
   */
  commitParams(entries: { path: string; value: ValueT }[], reason?: string, key = false): boolean {
    const doc = this.doc;
    if (!doc) return false;
    this.dragDoc = null;
    const t = Math.round(this.time * 10000) / 10000;
    const cmds = entries.flatMap(({ path, value }): Record<string, unknown>[] => {
      const r = paramRef(doc, path);
      if (!r) return [];
      if (key || r.param?.keys.length) {
        const here = this.keyHere(path);
        return [{ type: 'set_key', target: path, key: { ...(here ? { id: here.id, time: here.time } : { time: { s: t } }), v: value } }];
      }
      return [{ type: 'set_param', target: path, value }];
    });
    return cmds.length > 0 && this.dispatch(cmds, reason);
  }
  /**
   * Предпросмотр команд без записи в историю (правка пути во вьюпорте): копия документа, к ней те же патчи, что дала бы команда.
   * Неприменимая команда просто не показывается.
   */
  previewCommands(cmds: unknown[]) {
    const doc = this.doc;
    if (!doc) return;
    const copy = structuredClone(doc);
    let n = 0;
    try {
      for (const c of cmds) applyPatches(copy, compile(copy, Command.parse(c), { author: 'user', newId: (p) => `${p}_pv${++n}` }).patches);
    } catch { return; }
    this.dragDoc = copy;
    this.renderNow();
  }
  /**
   * Пипетка цвета (Chroma / Color Key / Despill): путь параметра цвета, пока она включена. Клик по кадру во вьюпорте записывает цвет слоя
   * ДО этого эффекта одной записью истории (Undo возвращает прежний цвет); Esc или повторное нажатие кнопки выключают.
   */
  eyedropper: { path: string; label: string } | null = null;
  toggleEyedropper(path: string, label: string) {
    this.eyedropper = this.eyedropper?.path === path ? null : { path, label };
    this.changed();
  }
  /** Клик пипетки по кадру: цвет приходит от вьюпорта (sRGB, 0…255) — пишем #RRGGBB одной командой. */
  finishEyedropper(rgba: [number, number, number, number] | null): boolean {
    const e = this.eyedropper;
    if (!e) return false;
    if (!rgba || rgba[3] < 8) { this.toast('Здесь у слоя прозрачно — выберите точку на его картинке', 'error'); return false; }
    this.eyedropper = null;
    const hex = `#${rgba.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
    const ok = this.commitParam(e.path, hex, `пипетка: ${e.label}`);
    this.changed();
    return ok;
  }
  /** Правка пути во вьюпорте: ключи позиции и их пространственные ручки тянутся гизмо. */
  pathEdit = false;
  /** Что тянем в правке пути: ключ или его ручка (in — к предыдущему ключу, out — к следующему). */
  pathPick: { path: string; keyId: string; side?: 'in' | 'out' } | null = null;
  /** Предпросмотр нескольких значений сразу (пилот камеры двигает позицию и цель). */
  previewParams(entries: { path: string; value: ValueT }[]) {
    let d = this.doc;
    if (!d) return;
    for (const { path, value } of entries) d = previewDoc(d, path, value);
    this.dragDoc = d;
    this.renderNow();
  }
  /** Предпросмотр значения без записи в историю (во время перетаскивания). */
  previewParam(path: string, value: ValueT) {
    const doc = this.doc;
    if (!doc) return;
    this.dragDoc = previewDoc(doc, path, value);
    this.renderNow();
  }
  /** Команды перетаскивания ключей или ручек, ещё не отправленные: строки таймлайна, график и линия дорожки рисуют их одинаково на ходу. */
  keyPending: Record<string, unknown>[] | null = null;
  readonly #keyPendingFns = new Set<() => void>();
  readonly onKeyPending = (fn: () => void) => { this.#keyPendingFns.add(fn); return () => { this.#keyPendingFns.delete(fn); }; };
  setKeyPending(cmds: Record<string, unknown>[] | null) { this.keyPending = cmds; for (const fn of this.#keyPendingFns) fn(); }
  endPreview() { if (this.dragDoc) { this.dragDoc = null; this.renderNow(); } }

  setView(v: ViewKind) { this.view = v; savePref('panes', this.panes); this.changed(); }
  /** Скрытые во вьюпорте слои (только вид: в кадр и экспорт попадают). */
  hiddenLayers = new Set<string>();
  /** Скрыть слой во вьюпорте (вид, не документ). on — задать явно (для действий над несколькими слоями), иначе переключить. */
  toggleHidden(id: string, on?: boolean) { const s = new Set(this.hiddenLayers); (on ?? !s.has(id)) ? s.add(id) : s.delete(id); this.hiddenLayers = s; this.changed(); }
  toggleSolo(id: string, on?: boolean) { (on ?? !this.solo.has(id)) ? this.solo.add(id) : this.solo.delete(id); this.solo = new Set(this.solo); this.changed(); }
  setMode(m: WorkMode) { this.setWorkspace(workspaceForMode(this.workspaces, m)); }

  /* ─── плеер ─── */
  play() {
    const doc = this.doc;
    if (!doc || this.audio.playing) return;
    const playback = this.activeComposition ? this.renderDoc! : doc;
    const lim = this.sceneLimit();
    if (lim) this.#time = this.#time >= lim.b - 1e-6 || this.#time < lim.a ? lim.a : this.#time; // «Сцена»: играем внутри шота, отрезок не при чём
    else this.#time = playStart(playback, this.#time);
    if (!lim && this.#time >= playback.comp.duration) this.#time = 0;
    this.audio.play(playback, this.#time, this.activeComposition ? new Set() : this.audioSolo);
    this.changed();
  }
  pause() { if (this.audio.playing) { const t = this.audio.stop(); this.#time = Math.min(t, this.renderDoc?.comp.duration ?? t); this.tick(this.#time); this.changed(); } }
  toggle() { this.playing ? this.pause() : this.play(); }
  /** free — без границ открытого шота (служебные перемещения: остановка у последнего кадра). */
  seek(t: number, o: { free?: boolean } = {}) {
    const doc = this.doc;
    const lim = o.free ? null : this.sceneLimit(this.time);
    const clamped = Math.max(lim?.a ?? 0, Math.min(lim?.b ?? doc?.compositions.find((c) => c.id === this.activeComposition)?.duration ?? doc?.comp.duration ?? 0, t));
    const was = this.audio.playing;
    if (was) this.audio.stop();
    this.#time = clamped;
    if (was && doc) this.audio.play(this.activeComposition ? this.renderDoc! : doc, clamped, this.activeComposition ? new Set() : this.audioSolo);
    this.tick(clamped);
    this.changed();
  }
  /** На кадр вперёд/назад — точно по сетке кадров (как будет в экспорте), с остановкой. */
  step(frames: number) {
    const doc = this.doc;
    if (!doc) return;
    if (this.playing) this.toggle();
    const comp = this.activeComposition ? doc.compositions.find((c) => c.id === this.activeComposition) ?? doc.comp : doc.comp;
    const f = Math.round(this.time * comp.fps + 1e-6);
    this.seek(Math.max(0, Math.min(comp.duration, (f + frames) / comp.fps)));
  }
  stepBeat(n: number) { const doc = this.doc; if (doc) this.seek(snapTime(doc.grid, this.time + (n * 60) / doc.grid.bpm)); }

  /* ─── монтаж ─── */
  /** at — с какого момента искать место (по умолчанию плейхед). */
  addShot(bars = 1, at?: number, folder: string | null = null) {
    const doc = this.doc;
    if (!doc) return;
    const track = this.activeVideoTrack;
    const t0 = at ?? this.time;
    let r = newShotRange(doc, t0, bars, this.snap, track);
    const cmds: unknown[] = [];
    if (!r || r.end - r.start < bars * doc.grid.beatsPerBar * (60 / doc.grid.bpm) - 1e-3) {
      // упёрлись в конец клипа — клип удлиняется под шот (той же записью истории)
      const room = { ...doc, comp: { ...doc.comp, duration: doc.comp.duration + bars * doc.grid.beatsPerBar * (60 / doc.grid.bpm) + 1 } };
      const r2 = newShotRange(room, t0, bars, this.snap, track);
      if (r2 && r2.end > doc.comp.duration + 1e-6) { r = r2; cmds.push({ type: 'set_comp', duration: Math.ceil(r2.end * 100) / 100 }); }
    }
    if (!r) return this.toast('Здесь на этой дорожке уже есть шот — выбери другую дорожку или место', 'error');
    const n = doc.shots.length + 1;
    // в папку — той же записью истории, что и сам шот (один Undo убирает и то и другое)
    const taken = collectIds(doc);
    let k = 1;
    while (taken.has(`s${k}`)) k++;
    const id = `s${k}`;
    const into = folder ? [{ type: 'move_to_folder', items: [`shot:${id}`], folder }] : [];
    if (this.dispatch([...cmds, { type: 'add_shot', id, name: `Шот ${n}`, start: { s: r.start }, end: { s: r.end }, ...(track ? { track } : {}) }, ...into], 'новый шот')) {
      if (cmds.length) this.toast(`Клип удлинён до ${this.doc!.comp.duration.toFixed(2)} с под шот`);
      const created = this.doc!.shots.find((s) => s.name === `Шот ${n}`);
      if (created) this.select({ kind: 'shot', id: created.id });
    }
  }
  /**
   * Открыть шот из браузера (двойной щелчок): так же, как двойной щелчок по клипу на таймлайне.
   * Из вкладки композиции — сначала назад на главную; плейхед встаёт на начало шота, шот выделяется;
   * шот-экземпляр композиции открывает её вкладку, обычный — режим «Сцена».
   */
  openShot(id: string): boolean {
    const doc = this.doc, shot = doc?.shots.find((s) => s.id === id);
    if (!doc || !shot) return false;
    if (this.activeComposition) this.switchComposition(null);
    this.seek(resolveTime(timeContext(doc), shot.start));
    this.select({ kind: 'shot', id });
    if (shot.comp && doc.compositions.some((c) => c.id === shot.comp)) this.switchComposition(shot.comp);
    else this.setMode('scene');
    return true;
  }
  /** Новый шот из браузера: на плейхеде, а если там занято — сразу после последнего шота активной дорожки (кнопку можно нажимать подряд). */
  addShotFromBrowser(folder: string | null = null) {
    const doc = this.doc;
    if (!doc) return;
    const track = this.activeVideoTrack;
    const busy = !newShotRange(doc, this.time, 1, this.snap, track);
    const last = shotSpans(doc, track).at(-1);
    this.addShot(1, busy && last ? last.end : undefined, folder);
  }
  /** Выделить шот и поставить плейхед на его начало, не меняя режим (одиночный щелчок в браузере). */
  focusShot(id: string) {
    const doc = this.doc, shot = doc?.shots.find((s) => s.id === id);
    if (!doc || !shot) return;
    if (this.activeComposition) this.switchComposition(null);
    this.seek(resolveTime(timeContext(doc), shot.start));
    this.select({ kind: 'shot', id });
  }

  /* ─── браузер проекта: папки и вложение (только ссылки, исходные файлы не трогаются) ─── */
  /** Новая папка на вкладке; возвращает её id. */
  addFolder(tab: 'media' | 'shots' | 'all' = 'all', parent: string | null = null, name?: string): string | null {
    const doc = this.doc;
    if (!doc) return null;
    // id выдаёт Store (счётчик), новая папка — последняя в списке
    if (!this.dispatch([{ type: 'add_folder', name: name ?? newFolderName(doc), tab, parent }], 'новая папка')) return null;
    return this.doc!.browser.folders.at(-1)!.id;
  }
  renameFolder(folder: string, name: string) {
    const old = this.doc?.browser.folders.find((f) => f.id === folder);
    const next = name.trim();
    if (old && next && next !== old.name) this.dispatch([{ type: 'rename_folder', folder, name: next }], 'имя папки');
  }
  setFolderColor(folder: string, color: string | null) { return this.dispatch([{ type: 'set_folder_color', folder, color }], 'цвет папки'); }
  removeFolder(folder: string) { this.dispatch([{ type: 'remove_folder', folder }], 'убрать папку'); }
  moveFolder(folder: string, parent: string | null) { return this.dispatch([{ type: 'move_folder', folder, parent }], 'переложить папку'); }
  moveToFolder(items: string[], folder: string | null) { return this.dispatch([{ type: 'move_to_folder', items, folder }], 'переложить в папку'); }
  nestShot(parent: string, child: string) { return this.dispatch([{ type: 'nest_shot', parent, child }], 'вложить шот'); }
  unnestShot(parent: string, child: string) { return this.dispatch([{ type: 'unnest_shot', parent, child }], 'убрать вложение'); }
  splitShot() {
    const doc = this.doc;
    if (!doc) return;
    if (this.splitAudio()) return; // выделен аудиоклип — режется он
    const t = this.snap ? snapTime(doc.grid, this.time) : this.time;
    const span = this.shotHere(t);
    if (!span || t - span.start < 0.05 || span.end - t < 0.05) return this.toast('Поставь плейхед внутрь шота, чтобы разрезать', 'error');
    this.dispatch([{ type: 'split_shot', shot: span.shot.id, at: Math.round(t * 10000) / 10000 }], 'разрез шота');
  }
  /**
   * Метка в плейхеде. Стоя на месте — ровно там, где плейхед; на ходу (отбивать ритм) и щелчком инструмента — по восьмым, если магнит включён.
   */
  addMarker(o: { snap?: boolean } = {}) {
    const doc = this.doc;
    if (!doc) return;
    const t = this.snap && (o.snap ?? this.playing) ? snapTime(doc.grid, this.time, 2) : this.time;
    this.dispatch([{ type: 'add_marker', marker: { time: { s: Math.round(t * 10000) / 10000 }, name: nextMarkerName(doc), color: '#FF9F43' } }], 'метка');
  }
  /** Выделить метки (add — к уже выбранным меткам). Клипы и ключи из выделения уходят: Delete после этого трогает только метки. */
  selectMarkers(ids: readonly string[], add = false) {
    const keep = add ? this.selectedMarkerIds : [];
    const refs = [...new Set([...keep, ...ids])].map((id) => ({ kind: 'marker' as const, id }));
    this.#setSel({ items: refs, active: refs.at(-1) ?? null, anchor: refs[0] ?? null });
  }
  /** Убрать авто-метки: все или только из выделенных. Ручные не трогаются; одна запись Undo. */
  removeAutoMarkers(onlySelected = false) {
    const doc = this.doc;
    if (!doc) return false;
    const picked = new Set(this.selectedMarkerIds);
    const ids = doc.markers.filter((m) => isAutoMarker(m) && (!onlySelected || picked.has(m.id))).map((m) => m.id);
    return ids.length > 0 && this.dispatch(removeMarkerCommands(ids), onlySelected ? `авто-метки из выбранных убраны (${ids.length})` : 'авто-метки убраны');
  }
  /* ─── отрезок вход/выход ─── */
  /** I / O: вход или выход отрезка в плейхед. */
  setRangeEdge(edge: 'in' | 'out') {
    const doc = this.doc;
    if (!doc) return;
    const r = rangeEdge(doc, edge, this.time, this.snap);
    if ('error' in r) return this.toast(r.error, 'error');
    this.dispatch([{ type: 'set_range', range: r }], edge === 'in' ? 'вход отрезка' : 'выход отрезка');
  }
  /** Отрезок = шот (выделенный или под плейхедом): границы привязаны к шоту так же, как он сам. */
  rangeFromShot(id: string) {
    const shot = this.doc?.shots.find((s) => s.id === id);
    if (shot) this.dispatch([{ type: 'set_range', range: { in: shot.start, out: shot.end } }], `отрезок = ${shot.name}`);
  }
  clearRange() { if (this.doc?.comp.range) this.dispatch([{ type: 'set_range', range: null }], 'убрать отрезок'); }
  /** Плеер дошёл до выхода отрезка — назад на вход (зовёт цикл кадра). */
  loopPlayback(t: number): boolean {
    if (this.activeComposition || this.mode === 'scene') return false; // в «Сцене» границы — открытый шот, а не отрезок
    const doc = this.doc;
    if (!doc || !this.audio.playing) return false;
    const to = loopTarget(doc, t);
    if (to === null) return false;
    this.seek(to);
    return true;
  }

  /** Delete: сначала выделенный ключ, потом выделенный объект. */
  deleteSelected() {
    if ((this.focusArea === 'keys' || this.mode === 'scene') && this.selectedKeys.length) {
      const cmds = deleteKeysCommands(this.doc!, this.selectedKeys);
      this.selectedKeys = [];
      if (cmds.length) { this.dispatch(cmds, cmds.length > 1 ? `удалить ключи (${cmds.length})` : 'удалить ключ'); return; }
    }
    this.deleteSelection();
  }
  /* ─── ключи: группа ─── */
  /** Все ключи выделенного слоя (Mod+A в «Сцене»). */
  selectAllKeys() {
    const doc = this.doc, s = this.selection;
    if (!doc || s?.kind !== 'layer') return false;
    const layer = this.layerOf(s);
    if (!layer) return false;
    const base = this.layerPath(s.shot, layer.id);
    this.selectedKeys = [
      ...Object.entries(layer.params).flatMap(([n, p]) => p.keys.map((k) => ({ path: `${base}/params/${n}`, id: k.id }))),
      ...layer.stack.flatMap((it) => Object.entries(it.params).flatMap(([n, p]) => p.keys.map((k) => ({ path: `${base}/stack/${it.id}/params/${n}`, id: k.id })))),
    ];
    this.changed();
    return true;
  }
  copyKeys() {
    const clip = this.doc && this.selectedKeys.length ? copyKeys(this.doc, this.selectedKeys) : null;
    if (!clip) return false;
    this.keyClip = clip;
    this.toast(`Скопировано ключей: ${clip.items.length}`);
    return true;
  }
  animationTargets() {
    const layers = this.selectedLayers.map((l) => this.layerPath(l.shot, l.id));
    const shots = this.selectedObjects.flatMap((s) => s.kind === 'shot' ? [`shots/${s.id}`] : []);
    return [...layers, ...shots];
  }
  copyAnimation(paths: string[], includeValue = false) {
    const clip = this.doc && copyParameters(this.doc, paths, includeValue);
    if (!clip) return false;
    this.animationClip = clip;
    this.toast(includeValue ? 'Настройки скопированы' : 'Анимация скопирована');
    return true;
  }
  pasteAnimation(path?: string) {
    if (!this.doc || !this.animationClip) return false;
    const cmds = pasteParameters(this.doc, this.animationClip, path ? [''] : this.animationTargets(), path);
    if (!cmds.length) { this.toast('Нет совместимых параметров для вставки', 'error'); return false; }
    return this.dispatch(cmds, 'вставка анимации');
  }
  copyStack(target: string, items: import('../../core/schema.js').InstanceT[]) {
    const [root, id] = target.split('/'), doc = this.doc, shot = doc?.shots.find((s) => s.id === id);
    if (!doc || !(root === 'compositions' ? doc.compositions.some((c) => c.id === id) : shot) || !items.length) return;
    this.animationClip = { kind: 'stack', items: structuredClone(items), start: shot && root !== 'compositions' ? resolveTime(timeContext(doc), shot.start) : 0 };
    this.toast('Стек скопирован');
  }
  pasteStack(target: string) {
    if (!this.doc || !this.animationClip) return;
    const cmds = pasteStack(this.doc, this.animationClip, target);
    if (!cmds.length) { this.toast('Нет совместимых элементов стека', 'error'); return; }
    this.dispatch(cmds, 'вставка стека');
  }
  pasteKeys(path?: string) {
    const doc = this.doc, clip = this.keyClip;
    if (!doc || !clip) return false;
    const cmds = pasteCommands(doc, clip, this.time, this.animationTargets(), path);
    if (!cmds.length) { this.toast('Некуда вставить ключи: у выделенного слоя нет таких параметров', 'error'); return true; }
    this.dispatch(cmds, `вставка ключей (${cmds.length})`);
    return true;
  }
  runKeyOperation(operation: KeyOperation | 'copy' | 'paste', amount?: number) {
    if (operation === 'copy') return this.copyKeys();
    if (operation === 'paste') return this.pasteKeys();
    const op = KEY_OPERATIONS.find((item) => item.id === operation);
    if (!op || !this.doc || !this.selectedKeys.length) return false;
    if ('initial' in op && amount === undefined) {
      this.keyOperation = operation;
      this.changed();
      return true;
    }
    return this.dispatch(keyOperationCommands(this.doc, this.selectedKeys, operation, amount ?? 0), op.label);
  }
  /** Сдвиг выделенных ключей на n кадров. */
  nudgeKeys(frames: number) {
    const doc = this.doc;
    if (!doc || !this.selectedKeys.length) return false;
    this.dispatch(moveKeysCommands(doc, this.selectedKeys, shiftBy(frames / doc.comp.fps)), 'сдвиг ключей');
    return true;
  }

  /** Ключ в текущем кадре с текущим значением. */
  addKeyHere(path: string) {
    const v = this.paramValue(path);
    if (v === undefined) return;
    this.dispatch([{ type: 'set_key', target: path, key: { time: { s: Math.round(this.time * 10000) / 10000 }, v } }], 'ключ');
  }
  /** Удалить всё выделенное объектами одной записью истории (шот уносит свои слои). */
  deleteSelection() {
    const doc = this.doc;
    const objs = this.selectedObjects;
    if (!objs.length || !doc) return;
    const affected = objs.filter((r) => r.kind === 'videoTrack' && doc.shots.some((s) => s.track === r.id) || r.kind === 'audioTrack' && doc.audio.some((c) => c.track === r.id));
    if (affected.length && !window.confirm('Удалить непустую дорожку вместе с её содержимым? Это действие можно отменить.')) return;
    const shots = new Set(this.activeComposition ? [] : objs.filter((r) => r.kind === 'shot').map((r) => r.id));
    const cmds: Record<string, unknown>[] = [];
    for (const r of objs) {
      // во вкладке композиции «шот» — это сама открытая композиция: её клип оттуда не удаляют
      if (r.kind === 'shot') { if (!this.activeComposition) cmds.push({ type: 'remove_shot', shot: r.id }); }
      else if (r.kind === 'layer' && this.activeComposition) cmds.push({ type: 'remove_local_layer', comp: this.activeComposition, layer: r.id });
      else if (r.kind === 'layer') { if (!shots.has(r.shot)) cmds.push({ type: 'remove_layer', shot: r.shot, layer: r.id }); }
      else if (r.kind === 'audio') cmds.push({ type: 'remove_audio', clip: r.id });
      else if (r.kind === 'audioTrack') cmds.push({ type: 'remove_audio_track', track: r.id, withClips: true });
      else if (r.kind === 'videoTrack') { if (doc.videoTracks.length > 1) cmds.push({ type: 'remove_video_track', track: r.id, withShots: true }); }
      else if (r.kind === 'marker') cmds.push({ type: 'remove_marker', marker: r.id, detach: true });
    }
    if (!cmds.length) return;
    // клип, чья дорожка тоже удаляется, уйдёт вместе с ней
    const tracks = new Set(objs.filter((r) => r.kind === 'audioTrack').map((r) => r.id));
    const clean = cmds.filter((c) => !(c.type === 'remove_audio' && tracks.has(doc.audio.find((a) => a.id === c.clip)?.track ?? '')));
    const one = objs.length === 1;
    const label = !one ? (objs.every((r) => r.kind === 'marker') ? `удалить метки (${objs.length})` : `удалить выделенное (${objs.length})`) : objs[0]!.kind === 'audio' ? 'удалить аудиоклип' : objs[0]!.kind === 'audioTrack' ? 'удалить аудиодорожку' : objs[0]!.kind === 'videoTrack' ? 'удалить видеодорожку' : undefined;
    if (this.dispatch(clean, label)) this.clearSelection();
  }

  /**
   * Добавить аудио. at — куда бросили файл: момент и дорожка (если на ней свободно). Без at: первая музыка — с нуля,
   * остальное — в плейхед; дорожка — новая. Файлы сначала загружаются, чтобы у клипа сразу была длина.
   */
  /** Байты звука для плеера: у видео — звуковая дорожка, извлечённая в cache/. */
  async #readAudio(dir: string, file: string): Promise<Uint8Array> {
    const video = this.doc?.media.some((m) => m.file === file && m.kind === 'video');
    return this.api.readMedia(dir, video ? await this.api.mediaAudio(dir, file) : file);
  }

  /**
   * Импорт фото, GIF и видео (ссылкой или копией — по настройке проекта). Каждый файл — свой шот с одним слоем «Медиа»
   * в исходном размере: фото — 1 с, GIF и видео — на свою длину; у видео со звуком — связанный аудиоклип.
   * at — момент и дорожка (перетаскивание на таймлайн); без него — плейхед и активная дорожка.
   * into — слоем в шот под плейхедом (если он есть): 'scene' — плоскостью в 3D (перетаскивание во вьюпорт), 'frame' — на весь кадр («+ Слой»).
   */
  async importMedia(paths?: string[], at?: { t: number; track?: string }, into: 'scene' | 'frame' | null = null, libraryOnly = false) {
    const dir = this.project?.dir, doc0 = this.doc;
    if (!dir || !doc0) return;
    // перетащили файл шрифта — он уходит в шрифты проекта
    if (paths?.some(isFontPath)) { await importFonts(this, paths.filter(isFontPath)); paths = paths.filter((p) => !isFontPath(p)); if (!paths.length) return; }
    const got = await this.api.importMedia(dir, doc0.settings.media, paths);
    for (const g of got) if ('error' in g) this.toast(`«${g.name}»: ${g.error}`, 'error');
    const files = got.filter((g): g is Extract<typeof g, { info: unknown }> => 'info' in g);
    if (paths?.length && !got.length) this.toast('Это не фото и не видео: подходят PNG, JPG, WEBP, HEIC, AVIF, GIF, MP4, MOV, WEBM, MKV', 'error');
    if (!files.length) return;
    const before = doc0.comp.duration, comp = libraryOnly ? null : this.composition, inComp: unknown[] = [];
    let t = r4(Math.max(0, at?.t ?? this.time));
    let selected: { kind: 'layer'; shot: string; id: string } | null = null;
    const mediaIds: string[] = [];
    for (const f of files) {
      const info = { ...f.info };
      // фото: размер после поворота по EXIF (как его покажет браузер); GIF: длина по кадрам декодера
      try {
        if (info.kind === 'image' && !/\.(heic|heif)$/i.test(f.file)) { const img = await loadImage(await this.api.readMedia(dir, f.file), f.file); info.w = img.naturalWidth; info.h = img.naturalHeight; }
        if (info.kind === 'gif') { const g = await decodeGif(await this.api.readMedia(dir, f.file)); info.dur = g.ends[g.ends.length - 1]! || info.dur; for (const b of g.frames) b.close(); }
      } catch { /* остаётся то, что сказал FFmpeg */ }
      const doc = this.doc!;
      const taken = new Set([...collectIds(doc), ...mediaIds]);
      const fresh = (p: string) => { let n = 1; while (taken.has(`${p}${n}`)) n++; taken.add(`${p}${n}`); return `${p}${n}`; };
      const mediaId = fresh('m'), layerId = fresh('l');
      const len = info.kind === 'image' ? 1 : Math.max(1 / doc.comp.fps, r4(info.dur ?? 1));
      const cmds: unknown[] = [{ type: 'add_media', media: { id: mediaId, name: f.name, file: f.file, kind: info.kind, w: info.w, h: info.h, dur: info.dur, fps: info.fps, alpha: info.alpha, audio: info.audio } }];
      if (libraryOnly) {
        if (!doc.media.some((item) => item.file === f.file)) this.dispatch(cmds, `импорт ${f.name}`);
        continue;
      }
      // открыта композиция — файлы становятся её слоями, все одной записью истории
      if (comp) { mediaIds.push(mediaId); inComp.push(...cmds, this.#compMedia(comp, mediaId, t)); continue; }
      const layer = { id: layerId, type: 'media', name: f.name, source: `media:${mediaId}`, params: { ...(info.kind === 'gif' ? { end: 'loop' } : {}), ...(into === 'scene' ? { space: 'scene' } : {}) } };
      const here = into ? this.shotHere(t) : undefined;
      if (here) {
        cmds.push({ type: 'add_layer', shot: here.shot.id, layer });
        this.dispatch(cmds, `медиа ${f.name}`);
        selected = { kind: 'layer', shot: here.shot.id, id: layerId };
        continue;
      }
      const shotId = fresh('s');
      const place = mediaPlacement(doc, t, len, at?.track ?? this.activeVideoTrack);
      let track = place.track;
      if (!track) { track = fresh('vt'); cmds.push({ type: 'add_video_track', track: { id: track } }); }
      if (place.end > doc.comp.duration + 1e-6) cmds.push({ type: 'set_comp', duration: Math.ceil(place.end * 100) / 100 });
      cmds.push({ type: 'add_shot', id: shotId, name: f.name, start: { s: r4(place.start) }, end: { s: r4(place.end) }, track, camera: false });
      cmds.push({ type: 'add_layer', shot: shotId, layer });
      if (info.kind === 'video' && info.audio) {
        const at2 = freeAudioTrack(doc, place.start, place.end, (x) => (x ? this.audio.duration(x) || undefined : undefined));
        cmds.push({ type: 'add_audio', clip: { name: f.name, file: f.file, role: 'sfx', offset: r4(place.start), dur: r4(len), link: shotId, ...(at2 ? { track: at2 } : {}) } });
      }
      if (!this.dispatch(cmds, `медиа ${f.name}`)) return;
      selected = { kind: 'layer', shot: shotId, id: layerId };
      t = r4(place.end); // несколько файлов — друг за другом
    }
    if (inComp.length) return this.#intoComp(comp!, inComp, files.length === 1 ? `медиа ${files[0]!.name}` : `медиа (${files.length})`);
    void this.loadAudio();
    this.media?.load(this.doc!);
    if (selected) this.select(selected);
    const after = this.doc!.comp.duration;
    if (after > before + 1e-6) this.toast(`Клип удлинён до ${after.toFixed(2)} с под медиа`, 'info');
    this.changed();
  }

  /** Команда «файл библиотеки — слоем в композицию»: в 3D — плоскостью в сцене, как при броске во вьюпорт шота; звук видео — вместе с ним. */
  #compMedia(comp: LocalCompositionT, media: string, start: number) {
    return { type: 'add_local_media', comp: comp.id, media, start: Math.max(0, start), sound: true, ...(comp.kind === '3d' ? { space: 'scene' } : {}) };
  }
  /** Одна запись истории с новыми слоями или звуком композиции; последний новый слой выделяется. */
  #intoComp(comp: LocalCompositionT, cmds: unknown[], label: string) {
    const had = new Set(comp.layers.map((l) => l.id));
    if (!this.dispatch(cmds, label)) return;
    void this.loadAudio();
    this.media?.load(this.doc!);
    const added = this.doc!.compositions.find((c) => c.id === comp.id)?.layers.filter((l) => !had.has(l.id)).at(-1), shot = this.compositionShot;
    if (added && shot && this.activeComposition === comp.id) this.select({ kind: 'layer', shot, id: added.id });
    this.changed();
  }
  /** Звук — в открытую композицию: с момента start её времени. Композиция не удлиняется: от её длины зависят все экземпляры. */
  #compAudio(comp: LocalCompositionT, files: { name: string; file: string }[], start: number) {
    const doc = this.doc!, t = r4(Math.max(0, start));
    let cut = false;
    const cmds = files.flatMap((f) => {
      const len = this.audio.duration(f.file) || undefined;
      if (len && t + len > comp.duration + 1e-3) cut = true;
      return [
        ...(doc.audioAssets.some((a) => a.file === f.file) ? [] : [{ type: 'add_audio_asset', asset: { name: f.name, file: f.file } }]),
        { type: 'add_local_audio', comp: comp.id, clip: { name: f.name, file: f.file, offset: t, ...(len ? { dur: r4(len) } : {}) } },
      ];
    });
    this.#intoComp(comp, cmds, files.length === 1 ? `аудио ${files[0]!.name}` : `аудио (${files.length})`);
    if (cut) this.toast(`Звук длиннее композиции «${comp.name}»: после её конца он не слышен`, 'info');
  }

  async importAudio(paths?: string[], at?: { t: number; track?: string }, libraryOnly = false) {
    const dir = this.project?.dir;
    if (!dir) return;
    const comp = this.composition;
    const files = await this.api.importAudio(dir, paths, this.doc?.settings.media ?? 'link');
    if (paths?.length && !files.length) this.toast('Это не аудио: подходят WAV, MP3, M4A, AAC, FLAC, OGG, OPUS, AIFF', 'error');
    if (!files.length) return;
    if (libraryOnly) {
      for (const f of files) if (!this.doc!.audioAssets.some((a) => a.file === f.file)) this.dispatch([{ type: 'add_audio_asset', asset: { name: f.name, file: f.file } }], `импорт ${f.name}`);
      return;
    }
    for (const f of files) {
      try { await this.audio.load(f.file, () => this.api.readMedia(dir, f.file)); }
      catch (e) { this.toast(`Не удалось прочитать «${f.name}»: ${(e as Error).message}`, 'error'); }
    }
    if (comp) return this.#compAudio(comp, files, at?.t ?? this.time);
    const before = this.doc!.comp.duration;
    let t = at ? Math.max(0, at.t) : null;
    for (const f of files) {
      const doc = this.doc!;
      const len = this.audio.duration(f.file) || undefined;
      const role = doc.audio.some((a) => a.role === 'music') ? 'sfx' : 'music';
      const start = r4(t ?? (role === 'music' ? 0 : this.time));
      const track = at?.track && len !== undefined && trackFree(doc, at.track, start, start + len, null, (x) => (x ? this.audio.duration(x) || undefined : undefined)) ? at.track : undefined;
      const cmds: unknown[] = [];
      if (!doc.audioAssets.some((asset) => asset.file === f.file)) cmds.push({ type: 'add_audio_asset', asset: { name: f.name, file: f.file } });
      // звук длиннее клипа — клип удлиняется (короче не делается никогда)
      if (len !== undefined && start + len > doc.comp.duration + 1e-6) cmds.push({ type: 'set_comp', duration: Math.ceil((start + len) * 100) / 100 });
      cmds.push({ type: 'add_audio', clip: { name: f.name, file: f.file, role, offset: start, ...(track ? { track } : {}), ...(len !== undefined ? { dur: r4(len) } : {}) } });
      this.dispatch(cmds, `аудио ${f.name}`);
      if (t !== null && len !== undefined) t += len; // несколько файлов — друг за другом
    }
    const after = this.doc!.comp.duration;
    if (after > before + 1e-6) {
      this.toast(`Клип удлинён до ${after.toFixed(2)} с под звук`, 'info', {
        label: 'Оставить как было', run: () => { if (!this.dispatch([{ type: 'set_comp', duration: Math.max(before, minDuration(this.doc!)) }], 'длина клипа')) return; },
      });
    }
    this.changed();
  }

  async placeLibraryAudio(asset: { file: string; name: string }, at?: { t: number; track: string }) {
    const doc = this.doc, dir = this.project?.dir, comp = this.composition;
    if (!doc || !dir) return;
    try { await this.audio.load(asset.file, () => this.api.readMedia(dir, asset.file)); }
    catch (e) { this.toast(`Не удалось прочитать «${asset.name}»: ${(e as Error).message}`, 'error'); return; }
    if (comp) return this.#compAudio(comp, [asset], at?.t ?? this.time);
    const len = this.audio.duration(asset.file) || undefined;
    const start = Math.max(0, at?.t ?? this.time);
    if (at && len && !trackFree(doc, at.track, start, start + len, null, (x) => (x ? this.audio.duration(x) || undefined : undefined))) { this.toast('На аудиодорожке занято', 'error'); return; }
    const cmds: unknown[] = [];
    if (len && start + len > doc.comp.duration) cmds.push({ type: 'set_comp', duration: Math.ceil((start + len) * 100) / 100 });
    cmds.push({ type: 'add_audio', clip: { name: asset.name, file: asset.file, role: 'sfx', offset: start, ...(at ? { track: at.track } : {}), ...(len ? { dur: r4(len) } : {}) } });
    this.dispatch(cmds, `аудио ${asset.name}`);
  }

  placeLibraryMedia(id: string, at?: { t: number; track: string }) {
    const doc = this.doc, media = doc?.media.find((m) => m.id === id);
    if (!doc || !media) return;
    const comp = this.composition;
    if (comp) return this.#intoComp(comp, [this.#compMedia(comp, id, at?.t ?? this.time)], `медиа ${media.name}`);
    const len = media.kind === 'image' ? 1 : Math.max(1 / doc.comp.fps, media.dur ?? 1);
    const place = mediaPlacement(doc, at?.t ?? this.time, len, at?.track ?? this.activeVideoTrack);
    if (at && (place.track !== at.track || Math.abs(place.start - at.t) > 0.0001)) { this.toast('На видеодорожке занято', 'error'); return; }
    const taken = collectIds(doc);
    const fresh = (p: string) => { let n = 1; while (taken.has(`${p}${n}`)) n++; taken.add(`${p}${n}`); return `${p}${n}`; };
    let track = place.track;
    const cmds: unknown[] = [];
    if (!track) { track = fresh('vt'); cmds.push({ type: 'add_video_track', track: { id: track } }); }
    if (place.end > doc.comp.duration) cmds.push({ type: 'set_comp', duration: Math.ceil(place.end * 100) / 100 });
    const shot = fresh('s');
    cmds.push({ type: 'add_shot', id: shot, name: media.name, start: { s: r4(place.start) }, end: { s: r4(place.end) }, track, camera: false });
    cmds.push({ type: 'add_layer', shot, layer: { type: 'media', name: media.name, source: `media:${media.id}`, params: media.kind === 'gif' ? { end: 'loop' } : {} } });
    if (media.kind === 'video' && media.audio) cmds.push({ type: 'add_audio', clip: { name: media.name, file: media.file, role: 'sfx', offset: r4(place.start), dur: r4(len), link: shot } });
    if (this.dispatch(cmds, `медиа ${media.name}`)) { void this.loadAudio(); this.media?.load(this.doc!); }
  }

  /** Бросили файлы или строку браузера в открытую композицию. t — момент её времени (без него — плейхед). */
  async dropIntoComposition(data: DataTransfer, t?: number) {
    const at = t === undefined ? undefined : { t: Math.max(0, t), track: '' };
    const media = data.getData('application/x-innerlight-media'), sound = data.getData('application/x-innerlight-audio');
    const files = [...data.files].map((f) => window.innerlight.pathForFile(f)).filter(Boolean);
    if (media) return this.placeLibraryMedia(media, at);
    if (sound) { const a = [...this.doc!.audioAssets, ...this.doc!.audio].find((x) => x.file === sound); return this.placeLibraryAudio({ file: sound, name: a?.name ?? sound }, at); }
    const audio = files.filter(isAudioPath), rest = files.filter((f) => !isAudioPath(f));
    if (audio.length) await this.importAudio(audio, at);
    if (rest.length) await this.importMedia(rest, at, 'scene');
  }

  /* ─── файл клипа ─── */
  /** Показать файл клипа в Finder / проводнике. */
  showClipFile(file: string | null) { const dir = this.project?.dir; if (dir && file) void this.api.showMedia(dir, file); }
  /** Подменить файл аудиоклипа другим (копия в проект); окно клипа сжимается под короткий файл, анализ старого файла сбрасывается. Одна запись истории. */
  async replaceAudioFile(id: string, paths?: string[]) {
    const dir = this.project?.dir;
    if (!dir) return;
    const [f] = await this.api.importAudio(dir, paths);
    if (!f) return;
    try { await this.audio.load(f.file, () => this.api.readMedia(dir, f.file)); }
    catch (e) { return this.toast(`Не удалось прочитать «${f.name}»: ${(e as Error).message}`, 'error'); }
    const c = this.doc?.audio.find((x) => x.id === id);
    if (!c) return;
    const len = this.audio.duration(f.file);
    const cmds: unknown[] = [{ type: 'set_audio', clip: id, file: f.file, name: f.name, ...(c.dur !== null && len > 0 && c.in + c.dur > len ? { dur: r4(Math.max(0.05, len - c.in)) } : {}) }];
    if (c.analysis) cmds.push({ type: 'set_analysis', clip: id, analysis: null });
    if (this.dispatch(cmds, `заменить файл: ${f.name}`)) this.toast(`Файл клипа заменён на «${f.name}»`, 'info', { label: 'Отменить', run: () => this.undo() });
  }

  /* ─── длина клипа и аудиоклипы ─── */
  /** Длина файла клипа, если файл загружен. */
  fileDur(file: string | null): number | undefined { return file && this.audio.has(file) ? this.audio.duration(file) : undefined; }
  /** Длина клипа-композиции; короче последнего шота нельзя. */
  setDuration(d: number) {
    const doc = this.doc;
    if (!doc) return;
    const v = Math.round(Math.max(minDuration(doc), d) * 100) / 100;
    if (Math.abs(v - doc.comp.duration) > 1e-6) this.dispatch([{ type: 'set_comp', duration: v }], 'длина клипа');
  }
  #clipEdit(r: ClipEdit, reason: string): boolean {
    if ('error' in r) { this.toast(r.error, 'error'); return false; }
    const before = this.doc!.comp.duration;
    if (!this.dispatch(r.commands, reason)) return false;
    if (r.extended) this.toast(`Клип удлинён до ${this.doc!.comp.duration.toFixed(2)} с — звук зашёл за конец`, 'info', { label: 'Отменить', run: () => { if (this.doc && this.doc.comp.duration > before) this.undo(); } });
    return true;
  }
  moveAudioClip(id: string, a: number, track: string) {
    const c = this.doc?.audio.find((x) => x.id === id);
    if (c) this.#clipEdit(moveClip(this.doc!, id, Math.max(-3600, a), track, this.fileDur(c.file)), 'сдвиг аудиоклипа');
  }
  trimAudioClip(id: string, edge: 'in' | 'out', t: number) {
    const c = this.doc?.audio.find((x) => x.id === id);
    if (c) this.#clipEdit(trimClip(this.doc!, id, edge, t, this.fileDur(c.file)), edge === 'in' ? 'начало аудиоклипа' : 'конец аудиоклипа');
  }
  fadeAudioClip(id: string, edge: 'in' | 'out', d: number) {
    const c = this.doc?.audio.find((x) => x.id === id);
    if (c) this.#clipEdit(fadeClip(this.doc!, id, edge, d, this.fileDur(c.file)), edge === 'in' ? 'появление звука' : 'затухание звука');
  }
  /** Разрезать выделенный аудиоклип в плейхеде. */
  splitAudio(): boolean {
    const s = this.selection, doc = this.doc;
    if (s?.kind !== 'audio' || !doc) return false;
    const c = doc.audio.find((x) => x.id === s.id);
    if (!c) return false;
    const t = this.snap ? snapTime(doc.grid, this.time, 2) : this.time;
    const span = clipSpan(c, this.fileDur(c.file));
    if (!(t > span.a + 0.01 && t < span.b - 0.01)) { this.toast('Поставь плейхед внутрь выделенного клипа, чтобы разрезать', 'error'); return true; }
    const cmds: unknown[] = [];
    if (c.dur === null && Number.isFinite(span.b)) cmds.push({ type: 'set_audio', clip: c.id, dur: r4(span.b - span.a) });
    cmds.push({ type: 'split_audio', clip: c.id, at: r4(t) });
    this.dispatch(cmds, 'разрез аудиоклипа');
    return true;
  }
  addAudioTrack() {
    if (this.dispatch([{ type: 'add_audio_track' }], 'аудиодорожка')) {
      const t = this.doc!.audioTracks[this.doc!.audioTracks.length - 1];
      if (t) this.select({ kind: 'audioTrack', id: t.id });
    }
  }
  /** Solo — только для прослушивания: в документ и экспорт не идёт. */
  audioSolo = new Set<string>();
  toggleAudioSolo(id: string) {
    const s = new Set(this.audioSolo);
    s.has(id) ? s.delete(id) : s.add(id);
    this.audioSolo = s;
    if (this.playing) this.seek(this.time); // перезапуск звука с новым solo
    this.changed();
  }

  /** Solo и свёрнутость видеодорожек — только вид: в документ и экспорт не идут. */
  videoSolo = new Set<string>();
  videoCollapsed = new Set<string>();
  toggleVideoSolo(id: string) {
    const s = new Set(this.videoSolo);
    s.has(id) ? s.delete(id) : s.add(id);
    this.videoSolo = s;
    this.changed();
  }
  toggleVideoCollapsed(id: string) {
    const s = new Set(this.videoCollapsed);
    s.has(id) ? s.delete(id) : s.add(id);
    this.videoCollapsed = s;
    this.changed();
  }
  addVideoTrack() {
    if (this.dispatch([{ type: 'add_video_track' }], 'видеодорожка')) {
      const t = this.doc!.videoTracks[this.doc!.videoTracks.length - 1];
      if (t) this.select({ kind: 'videoTrack', id: t.id });
    }
  }

  /* ─── анализ (только по кнопке) ─── */
  /** sensitivity — по полосам 0..1; без него берётся та, с которой анализировали в прошлый раз. */
  async analyze(trackId: string, sensitivity?: Sensitivity) {
    const tr = this.doc?.audio.find((a) => a.id === trackId);
    if (!tr?.file) return;
    const pcm = this.audio.mono(tr.file);
    if (!pcm) return this.toast('Клип ещё не загружен', 'error');
    const sens = { ...tr.analysis?.sensitivity, ...sensitivity };
    const hadEdits = !!tr.analysis?.edited?.length;
    this.analysis = { ...this.analysis, [trackId]: { status: 'running' } };
    this.changed();
    this.#worker ??= this.#makeWorker();
    const id = ++this.#jobId;
    const res = await new Promise<{ ok: boolean; result?: AnalyzeResult; error?: string }>((resolve) => {
      this.#jobs.set(id, resolve);
      this.#worker!.postMessage({ id, samples: pcm.samples, sampleRate: pcm.sampleRate, sensitivity: sens }, [pcm.samples.buffer]);
    });
    if (!res.ok || !res.result) {
      this.analysis = { ...this.analysis, [trackId]: { status: 'error', error: res.error ?? 'неизвестная ошибка' } };
      this.toast(`Анализ не удался: ${res.error}`, 'error');
    } else {
      this.analysis = { ...this.analysis, [trackId]: { status: 'done', result: res.result } };
      const analysis = Object.keys(sens).length ? { ...res.result.analysis, sensitivity: sens } : res.result.analysis;
      this.dispatch([{ type: 'set_analysis', clip: trackId, analysis }], `анализ ${tr.name}`);
      if (hadEdits) this.toast('Ручные правки ударов заменены новым анализом — вернуть: Ctrl/Cmd+Z');
      for (const w of res.result.warnings) this.toast(w);
    }
    this.changed();
  }

  #makeWorker() {
    const w = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: AnalyzeResult; error?: string }>) => {
      const job = this.#jobs.get(e.data.id);
      this.#jobs.delete(e.data.id);
      job?.(e.data);
    };
    return w;
  }

  /** Tap tempo: нажатия в пределах 2 с друг от друга копятся; от 4 нажатий сетка обновляется. */
  tap() {
    const now = performance.now() / 1000;
    if (this.#taps.length && now - this.#taps[this.#taps.length - 1]! > 2) this.#taps = [];
    this.#taps.push(now);
    const r = tapTempo(this.#taps);
    if (r) { this.dispatch([{ type: 'set_grid', bpm: Math.min(400, Math.max(20, r.bpm)), manual: true }], 'tap tempo'); this.toast(`Tap tempo: ${r.bpm} BPM`); }
    else this.toast(`Tap tempo: ещё ${4 - this.#taps.length}…`);
  }
}
