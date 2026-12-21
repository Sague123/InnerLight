/**
 * Рабочее пространство «Частицы» — чистое описание (без DOM и dockview): какие панели есть и как они стоят по умолчанию.
 * Общий реестр панелей (panels.ts) подключает это описание; сами панели — в particles/panels.tsx.
 *
 *   ┌──────────────┬──────────────────────────┬──────────────┐
 *   │ Эмиттеры и   │                          │ Параметры    │
 *   │ модули       │   Вьюпорт частиц (3D)    │ выбранного   │
 *   ├──────────────┴──────────────────────────┴──────────────┤
 *   │ Таймлайн эмиттеров                                     │
 *   └────────────────────────────────────────────────────────┘
 */
import type { PanelDef, PanelKind, Step } from '../panels.js';

/** Имя встроенного пространства. */
export const PARTICLES_WS = 'Частицы';

export const PARTICLE_PANEL_KINDS = ['particleTree', 'particleView', 'particleParams', 'particleTimeline'] as const;
export type ParticlePanelKind = (typeof PARTICLE_PANEL_KINDS)[number];

export const PARTICLE_PANELS: readonly (PanelDef & { kind: ParticlePanelKind })[] = [
  { kind: 'particleTree', title: 'Эмиттеры и модули', multi: false, hint: 'Частицы: система, эмиттеры, модули по стадиям' },
  { kind: 'particleView', title: 'Вьюпорт частиц', multi: false, hint: 'Частицы: изолированное 3D-превью системы' },
  { kind: 'particleParams', title: 'Параметры модуля', multi: false, hint: 'Частицы: параметры выбранного модуля, эмиттера или системы' },
  { kind: 'particleTimeline', title: 'Таймлайн эмиттеров', multi: false, hint: 'Частицы: окна эмиттеров, вспышки, отрезок и плейхед превью' },
];

/** Раскладка по умолчанию: дерево и модули слева, большой вьюпорт по центру, параметры справа, таймлайн снизу во всю ширину. */
export const PARTICLE_STEPS: Step[] = [
  { id: 'particleView', kind: 'particleView' },
  { id: 'particleTree', kind: 'particleTree', ref: 'particleView', dir: 'left', size: 300 },
  { id: 'particleParams', kind: 'particleParams', ref: 'particleView', dir: 'right', size: 320 },
  { id: 'particleTimeline', kind: 'particleTimeline', dir: 'below', size: 210 },
];

/** Куда ставить панель частиц, если её открыли в другом пространстве. */
export const PARTICLE_NEAR: Record<ParticlePanelKind, { near: PanelKind[]; edge: 'left' | 'right' | 'below' }> = {
  particleTree: { near: ['layers', 'library'], edge: 'left' },
  particleView: { near: ['viewport'], edge: 'right' },
  particleParams: { near: ['inspector'], edge: 'right' },
  particleTimeline: { near: ['sceneTimeline', 'timeline'], edge: 'below' },
};

export const isParticlePanel = (kind: string): kind is ParticlePanelKind => (PARTICLE_PANEL_KINDS as readonly string[]).includes(kind);
