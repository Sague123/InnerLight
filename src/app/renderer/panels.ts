/**
 * Реестр панелей и рабочих пространств — чистая логика (без DOM и dockview), чтобы её проверять тестами.
 * Окно собирает из этого дерево dockview (ui/Dock.tsx); раскладка хранится в настройках пользователя, не в документе.
 */
import { PARTICLE_PANELS, PARTICLE_STEPS, PARTICLES_WS, type ParticlePanelKind } from './particles/workspace.js';

export type PanelKind = 'viewport' | 'projectMedia' | 'library' | 'layers' | 'inspector' | 'effects' | 'claude' | 'agentPreview' | 'scripts' | 'timeline' | 'sceneTimeline' | 'graph' | ParticlePanelKind;
export type WorkMode = 'montage' | 'scene';
/** Где пользователь работал последним — от этого зависят «выделить всё» и инверсия. */
export type PanelArea = 'layers' | 'clips' | 'keys' | 'viewport';

export interface PanelDef {
  kind: PanelKind;
  title: string;
  /** Можно открыть несколько одинаковых панелей (у каждой своё место, общее состояние проекта). */
  multi: boolean;
  /** Подсказка в меню «Панели». */
  hint: string;
  area?: PanelArea;
}

export const PANELS: readonly PanelDef[] = [
  { kind: 'viewport', title: 'Вьюпорт', multi: false, hint: 'Превью кадра и 3D-вид', area: 'viewport' },
  { kind: 'projectMedia', title: 'Браузер', multi: false, hint: 'Медиа и шоты проекта, папки, импорт' },
  { kind: 'library', title: 'Библиотека', multi: true, hint: 'Эффекты и пресеты для шота' },
  { kind: 'layers', title: 'Слои', multi: true, hint: 'Слои шота под плейхедом', area: 'layers' },
  { kind: 'inspector', title: 'Инспектор', multi: true, hint: 'Параметры выбранного объекта' },
  { kind: 'effects', title: 'Эффекты', multi: false, hint: 'Стек эффектов выбранного шота или слоя' },
  { kind: 'claude', title: 'AI Агент', multi: false, hint: 'Чат, инструменты и история агента' },
  { kind: 'agentPreview', title: 'Превью агента', multi: false, hint: 'Отдельный локальный предпросмотр работы агента' },
  { kind: 'scripts', title: 'Скрипты', multi: false, hint: 'Проверенные пакеты команд, состояние и локальная сессия' },
  { kind: 'timeline', title: 'Монтаж', multi: true, hint: 'Шоты, звук, дорожки, метки', area: 'clips' },
  { kind: 'sceneTimeline', title: 'Ключи сцены', multi: true, hint: 'Слои шота, ключи, поведения', area: 'keys' },
  { kind: 'graph', title: 'Graph editor', multi: false, hint: 'Кривая параметра: значения и ручки ключей', area: 'keys' },
  ...PARTICLE_PANELS,
];

export const panelDef = (kind: PanelKind): PanelDef => PANELS.find((p) => p.kind === kind)!;
export const isPanelKind = (s: string): s is PanelKind => PANELS.some((p) => p.kind === s);

/** Идентификатор панели: первая — просто вид, остальные — «вид:2», «вид:3»… */
export const panelId = (kind: PanelKind, n = 1) => (n <= 1 ? kind : `${kind}:${n}`);
export function kindOf(id: string): PanelKind | null {
  const k = id.split(':')[0]!;
  return isPanelKind(k) ? k : null;
}
/** Свободный идентификатор для новой панели вида kind среди уже открытых. */
export function freeId(kind: PanelKind, taken: readonly string[]): string {
  for (let n = 1; ; n++) if (!taken.includes(panelId(kind, n))) return panelId(kind, n);
}
/** Название вкладки: у вторых и следующих одинаковых панелей — с номером. */
export function panelTitle(id: string): string {
  const kind = kindOf(id);
  if (!kind) return id;
  const n = Number(id.split(':')[1] ?? 1);
  return n > 1 ? `${panelDef(kind).title} ${n}` : panelDef(kind).title;
}

/** Шаг сборки раскладки: куда поставить панель. Без ref — к краю всего окна. */
export interface Step { id: string; kind: PanelKind; ref?: string; dir?: 'left' | 'right' | 'above' | 'below' | 'within'; size?: number; /** Показать эту вкладку, когда в группе их несколько. */ active?: boolean }

/** Две стандартные раскладки: бывшие режимы «Монтаж» и «Сцена». */
export const DEFAULT_STEPS: Record<WorkMode, Step[]> = {
  montage: [
    { id: 'viewport', kind: 'viewport' },
    { id: 'projectMedia', kind: 'projectMedia', ref: 'viewport', dir: 'left', size: 250, active: true },
    { id: 'library', kind: 'library', ref: 'projectMedia', dir: 'within' },
    { id: 'layers', kind: 'layers', ref: 'library', dir: 'within' },
    { id: 'inspector', kind: 'inspector', ref: 'viewport', dir: 'right', size: 320, active: true },
    { id: 'effects', kind: 'effects', ref: 'inspector', dir: 'within' },
    { id: 'claude', kind: 'claude', ref: 'inspector', dir: 'within' },
    { id: 'timeline', kind: 'timeline', dir: 'below', size: 440 },
  ],
  scene: [
    { id: 'viewport', kind: 'viewport' },
    { id: 'layers', kind: 'layers', ref: 'viewport', dir: 'left', size: 250 },
    { id: 'inspector', kind: 'inspector', ref: 'viewport', dir: 'right', size: 320, active: true },
    { id: 'effects', kind: 'effects', ref: 'inspector', dir: 'within' },
    { id: 'claude', kind: 'claude', ref: 'inspector', dir: 'within' },
    { id: 'sceneTimeline', kind: 'sceneTimeline', dir: 'below', size: 300 },
  ],
};

/** Рабочее пространство: имя, к какому режиму относится (от него зависят горячие клавиши) и сохранённая раскладка. */
export interface Workspace {
  name: string;
  mode: WorkMode;
  builtin: boolean;
  /** Дерево dockview (toJSON); null — стандартная раскладка режима. */
  layout: unknown | null;
}
export interface WorkspaceState { active: string; items: Workspace[] }

/** «Частицы» — редактор систем частиц (particles/workspace.ts); по горячим клавишам это «Сцена». */
export const AI_WORKSPACE = 'AI Агент';
export const BUILTIN: { name: string; mode: WorkMode }[] = [{ name: 'Монтаж', mode: 'montage' }, { name: 'Сцена', mode: 'scene' }, { name: AI_WORKSPACE, mode: 'montage' }, { name: PARTICLES_WS, mode: 'scene' }];

/** Стандартная раскладка пространства: своя у «Частиц», у остальных — по режиму. */
export const AI_STEPS: Step[] = [
  { id: 'viewport', kind: 'viewport' },
  { id: 'projectMedia', kind: 'projectMedia', ref: 'viewport', dir: 'left', size: 220, active: true },
  { id: 'library', kind: 'library', ref: 'projectMedia', dir: 'within' },
  { id: 'layers', kind: 'layers', ref: 'projectMedia', dir: 'within' },
  { id: 'inspector', kind: 'inspector', ref: 'projectMedia', dir: 'within' },
  { id: 'effects', kind: 'effects', ref: 'projectMedia', dir: 'within' },
  { id: 'timeline', kind: 'timeline', dir: 'below', size: 340 },
  { id: 'claude', kind: 'claude', dir: 'right', size: 330, active: true },
  { id: 'scripts', kind: 'scripts', ref: 'claude', dir: 'within' },
];
export const stepsFor = (w: Pick<Workspace, 'name' | 'mode'>): Step[] => (w.name === PARTICLES_WS ? PARTICLE_STEPS : w.name === AI_WORKSPACE ? AI_STEPS : DEFAULT_STEPS[w.mode]);

export function defaultWorkspaces(): WorkspaceState {
  return { active: 'Монтаж', items: BUILTIN.map((b) => ({ ...b, builtin: true, layout: null })) };
}

/** Проверка того, что прочитано из настроек: лишнее отбрасывается, встроенные пространства возвращаются на место. */
export function normalizeWorkspaces(raw: unknown): WorkspaceState {
  const base = defaultWorkspaces();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as { active?: unknown; items?: unknown };
  const items: Workspace[] = [];
  if (Array.isArray(r.items)) {
    for (const it of r.items) {
      if (!it || typeof it !== 'object') continue;
      const w = it as Partial<Workspace>;
      if (typeof w.name !== 'string' || !w.name.trim() || items.some((x) => x.name === w.name)) continue;
      const builtin = BUILTIN.find((b) => b.name === w.name);
      const mode: WorkMode = builtin ? builtin.mode : w.mode === 'scene' ? 'scene' : 'montage';
      items.push({ name: w.name, mode, builtin: !!builtin, layout: w.layout && typeof w.layout === 'object' ? w.layout : null });
    }
  }
  for (const b of base.items) if (!items.some((x) => x.name === b.name)) items.push(b);
  // встроенные — первыми, в одном порядке
  items.sort((a, b) => Number(b.builtin) - Number(a.builtin) || BUILTIN.findIndex((x) => x.name === a.name) - BUILTIN.findIndex((x) => x.name === b.name));
  const active = typeof r.active === 'string' && items.some((x) => x.name === r.active) ? r.active : 'Монтаж';
  return { active, items };
}

export const activeWorkspace = (s: WorkspaceState): Workspace => s.items.find((w) => w.name === s.active)!;

/** Вкладки пространств в шапке: «Частицы» — только пока система частиц открыта (или пространство активно). */
export const visibleWorkspaces = (s: WorkspaceState, particlesOpen: boolean): Workspace[] => s.items.filter((w) => w.name !== PARTICLES_WS || particlesOpen || s.active === PARTICLES_WS);
/** Панели в меню «Панели»: панели частиц — только в пространстве «Частицы». */
export const menuPanels = (s: WorkspaceState): readonly PanelDef[] => (s.active === PARTICLES_WS ? PANELS : PANELS.filter((p) => !PARTICLE_PANELS.some((x) => x.kind === p.kind)));

/** Запомнить раскладку активного пространства. */
export const withLayout = (s: WorkspaceState, layout: unknown): WorkspaceState => ({ ...s, items: s.items.map((w) => (w.name === s.active ? { ...w, layout } : w)) });
/** Вернуть активному пространству стандартную раскладку его режима. */
export const resetActive = (s: WorkspaceState): WorkspaceState => withLayout(s, null);

export type NameCheck = { ok: true; name: string } | { ok: false; why: string };
export function checkName(s: WorkspaceState, raw: string): NameCheck {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, why: 'Нужно имя' };
  if (name.length > 40) return { ok: false, why: 'Не длиннее 40 знаков' };
  if (s.items.some((w) => w.name.toLowerCase() === name.toLowerCase())) return { ok: false, why: 'Такое имя уже есть' };
  return { ok: true, name };
}
/** Новое пространство из текущей раскладки (режим — как у активного); становится активным. */
export function addWorkspace(s: WorkspaceState, name: string, layout: unknown): WorkspaceState {
  const mode = activeWorkspace(s).mode;
  return { active: name, items: [...s.items, { name, mode, builtin: false, layout }] };
}
/** Удалить своё пространство (встроенные не удаляются). Активное — переходит на встроенное того же режима. */
export function removeWorkspace(s: WorkspaceState, name: string): WorkspaceState {
  const w = s.items.find((x) => x.name === name);
  if (!w || w.builtin) return s;
  const items = s.items.filter((x) => x.name !== name);
  return { active: s.active === name ? BUILTIN.find((b) => b.mode === w.mode)!.name : s.active, items };
}
/** Какое пространство включить, когда просят режим: активное, если оно уже этого режима; иначе встроенное. */
export function workspaceForMode(s: WorkspaceState, mode: WorkMode): string {
  return activeWorkspace(s).mode === mode && s.active !== PARTICLES_WS ? s.active : BUILTIN.find((b) => b.mode === mode)!.name;
}

/** Какие панели из раскладки dockview (toJSON) открыты — по их идентификаторам. */
export function panelsIn(layout: unknown): string[] {
  const p = (layout as { panels?: Record<string, unknown> } | null)?.panels;
  return p && typeof p === 'object' ? Object.keys(p) : [];
}
