/**
 * Верхняя панель: что в меню и как оно ужимается на узком окне. Чистый TS без DOM — проверяется тестами.
 * Пункты вызывают те же действия, что клавиши и палитра (`allActions`), поэтому подсказки клавиш берутся из keybindings.json.
 */
import { prettyCombo, type Os } from './keys-label.js';

/** То, что меню знает об окне. Модель окна (`AppModel`) подходит сюда как есть; тесты подставляют свой объект. */
export interface MenuHost {
  previewQuality: 'auto' | 'full' | 'half' | 'quarter';
  snap: boolean;
  showGrid: boolean;
  safeZones: boolean;
  openProjectSettings(): void;
  revealProject(): void;
}
/** Действие окна (`allActions`): клавиши, доступно ли сейчас, запуск. */
export type ActionLookup = (id: string) => { keys: string[]; enabled: boolean; run: () => void };

export type MenuItem =
  | { kind: 'item'; label: string; hint?: string; disabled?: boolean; run: () => void }
  /** Переключатель: меню остаётся открытым, видно, что поменялось. */
  | { kind: 'check'; label: string; hint?: string; checked: boolean; disabled?: boolean; run: () => void }
  | { kind: 'radio'; label: string; checked: boolean; run: () => void }
  /** Готовое содержимое вместо пунктов (окно «Панели»): рисует панель, не меню. */
  | { kind: 'custom'; id: 'panels' }
  /** Раздел в «Ещё»: раскрывается на месте, меню остаётся открытым. */
  | { kind: 'group'; label: string; expanded: boolean; run: () => void }
  | { kind: 'sep' }
  /** Заголовок группы (`info` — обычная строка справки, без прописных): не выбираются. */
  | { kind: 'label'; label: string; info?: boolean };

export type MenuId = 'panels' | 'settings' | 'help';
/** `custom` — у меню своё содержимое (панели и рабочие пространства), а не список пунктов. */
export interface Menu { id: MenuId; label: string; items: MenuItem[]; custom?: 'panels' }

/** Ширины окна, при которых панель ужимается. Окно приложения не бывает уже 1024, поэтому «Ещё» виден уже на минимальном окне; всё, что ниже, — запас. */
export const TIER_WIDE = 1100;
export const TIER_TIGHT = 640;
/** wide — всё на виду; narrow — «Панели», «Настройки», «Справка» уходят в «Ещё»; tight — ещё и имя проекта. */
export type Tier = 'wide' | 'narrow' | 'tight';
export const tierFor = (width: number): Tier => (width >= TIER_WIDE ? 'wide' : width >= TIER_TIGHT ? 'narrow' : 'tight');

export function buildMenus(m: MenuHost, action: ActionLookup, os: Os): Menu[] {
  const hint = (id: string) => { const k = action(id).keys[0]; return k ? prettyCombo(k, os) : undefined; };
  const check = (id: string, label: string, checked: boolean): MenuItem => ({ kind: 'check', label, hint: hint(id), checked, disabled: !action(id).enabled, run: action(id).run });
  const quality = (q: MenuHost['previewQuality'], label: string, id: string): MenuItem => ({ kind: 'radio', label, checked: m.previewQuality === q, run: action(id).run });

  return [
    // содержимое «Панелей» — окно панелей и рабочих пространств (ui/PanelsMenu.tsx), его же показывает «Ещё»
    { id: 'panels', label: 'Панели', items: [{ kind: 'custom', id: 'panels' }], custom: 'panels' },
    { id: 'settings', label: 'Настройки', items: [
      { kind: 'item', label: 'Настройки проекта…', run: () => m.openProjectSettings() },
      { kind: 'sep' },
      { kind: 'label', label: 'Качество превью' },
      quality('auto', 'Авто', 'preview.auto'), quality('full', 'Полное', 'preview.full'), quality('half', '½ разрешения', 'preview.half'), quality('quarter', '¼ разрешения', 'preview.quarter'),
      { kind: 'sep' },
      check('snap.toggle', 'Снап к долям', m.snap),
      check('view.grid', 'Сетка во вьюпорте', m.showGrid),
      check('view.safe', 'Safe zones', m.safeZones),
      { kind: 'sep' },
      { kind: 'item', label: 'Показать папку проекта', run: () => m.revealProject() },
    ] },
    { id: 'help', label: 'Справка', items: [
      { kind: 'item', label: 'Управление мышью и трекпадом', hint: hint('help.open'), run: action('help.open').run },
      { kind: 'item', label: 'Горячие клавиши', hint: hint('hotkeys.open'), run: action('hotkeys.open').run },
      { kind: 'item', label: 'Поиск действий и параметров', hint: hint('palette.open'), run: action('palette.open').run },
    ] },
  ];
}

/**
 * «Ещё»: три коротких раздела — «Панели», «Настройки», «Справка»; раскрыт один (или ни одного), его пункты идут под заголовком.
 * Сверху — то, что на этой ширине не поместилось в строку (имя проекта).
 */
export function buildMoreMenu(menus: Menu[], info: string[], expanded: MenuId | null, toggle: (id: MenuId) => void): MenuItem[] {
  const out: MenuItem[] = info.map((label): MenuItem => ({ kind: 'label', label, info: true }));
  if (out.length) out.push({ kind: 'sep' });
  for (const mn of menus) {
    const open = mn.id === expanded;
    out.push({ kind: 'group', label: mn.label, expanded: open, run: () => toggle(mn.id) });
    if (open) out.push(...mn.items);
  }
  return out;
}

/** Индексы пунктов, которые можно выбрать (для стрелок). */
export const selectable = (items: MenuItem[]) => items.flatMap((it, i) => (it.kind === 'sep' || it.kind === 'label' || it.kind === 'custom' || ((it.kind === 'item' || it.kind === 'check') && it.disabled) ? [] : [i]));
