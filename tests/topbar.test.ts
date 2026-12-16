/**
 * Верхняя панель: ступени ширины, состав меню, подсказки клавиш и список в окне «Горячие клавиши».
 * Меню и список — чистый TS с подставным окном; с настоящим окном и действиями — tests/e2e/topbar.e2e.ts.
 */
import { describe, expect, it } from 'vitest';
import binds from '../src/app/renderer/keybindings.json' with { type: 'json' };
import { hotkeyGroups } from '../src/app/renderer/hotkeys.js';
import { prettyCombo } from '../src/app/renderer/keys-label.js';
import { buildMenus, buildMoreMenu, selectable, tierFor, TIER_TIGHT, TIER_WIDE, type ActionLookup, type MenuHost, type MenuItem } from '../src/app/renderer/menus.js';

type Check = Extract<MenuItem, { kind: 'check' }>;
type Radio = Extract<MenuItem, { kind: 'radio' }>;
type Plain = Extract<MenuItem, { kind: 'item' }>;

/** Подставное окно: то, что меню читает, и журнал вызванных действий. */
function fakeWindow() {
  const calls: string[] = [];
  const m: MenuHost = {
    previewQuality: 'auto', snap: true, showGrid: true, safeZones: false,
    openProjectSettings: () => { calls.push('project-settings'); },
    revealProject: () => { calls.push('reveal'); },
  };
  const keys = binds as unknown as Record<string, string[]>;
  const off = new Set<string>();
  const action: ActionLookup = (id) => ({ keys: keys[id] ?? (id === 'hotkeys.open' ? [] : []), enabled: !off.has(id), run: () => { calls.push(id); } });
  return { m, action, calls, off };
}
const menu = (w: ReturnType<typeof fakeWindow>, id: string, os: 'mac' | 'win' = 'win') => buildMenus(w.m, w.action, os).find((x) => x.id === id)!.items;
const labelOf = (i: MenuItem) => (i.kind === 'sep' || i.kind === 'custom' ? '' : i.label);
const labels = (items: MenuItem[]) => items.flatMap((i) => (i.kind === 'sep' || i.kind === 'custom' ? [] : [i.label]));
const find = <T extends MenuItem>(items: MenuItem[], label: string) => items.find((i) => labelOf(i) === label) as T;

describe('ступени ширины', () => {
  it('на границах: всё на виду → «Ещё» → проект и темп тоже в «Ещё»', () => {
    expect(tierFor(1440)).toBe('wide');
    expect(tierFor(TIER_WIDE)).toBe('wide');
    expect(tierFor(TIER_WIDE - 1)).toBe('narrow');
    expect(tierFor(1024)).toBe('narrow'); // минимальное окно приложения
    expect(tierFor(TIER_TIGHT)).toBe('narrow');
    expect(tierFor(TIER_TIGHT - 1)).toBe('tight');
  });
});

describe('меню', () => {
  it('три меню в порядке из ТЗ; «Панели» — окно панелей и пространств, а не список пунктов', () => {
    const w = fakeWindow();
    const menus = buildMenus(w.m, w.action, 'win');
    expect(menus.map((m) => [m.id, m.label])).toEqual([['panels', 'Панели'], ['settings', 'Настройки'], ['help', 'Справка']]);
    expect(menus[0]!.custom).toBe('panels');
    expect(menus[0]!.items).toEqual([{ kind: 'custom', id: 'panels' }]);
  });

  it('«Справка» содержит «Горячие клавиши» и вызывает действие hotkeys.open', () => {
    const w = fakeWindow();
    expect(labels(menu(w, 'help'))).toEqual(['Управление мышью и трекпадом', 'Горячие клавиши', 'Поиск действий и параметров']);
    find<Plain>(menu(w, 'help'), 'Горячие клавиши').run();
    find<Plain>(menu(w, 'help'), 'Управление мышью и трекпадом').run();
    expect(w.calls).toEqual(['hotkeys.open', 'help.open']);
  });

  it('«Настройки»: настройки проекта, качество превью — один отмеченный, снап, сетка, safe zones, папка', () => {
    const w = fakeWindow();
    const radios = () => menu(w, 'settings').filter((i): i is Radio => i.kind === 'radio');
    expect(labels(menu(w, 'settings'))[0]).toBe('Настройки проекта…');
    find<Plain>(menu(w, 'settings'), 'Настройки проекта…').run();
    expect(w.calls).toEqual(['project-settings']);
    expect(radios().map((i) => i.label)).toEqual(['Авто', 'Полное', '½ разрешения', '¼ разрешения']);
    expect(radios().filter((i) => i.checked).map((i) => i.label)).toEqual(['Авто']);
    w.m.previewQuality = 'quarter';
    expect(radios().filter((i) => i.checked).map((i) => i.label)).toEqual(['¼ разрешения']);
    radios()[1]!.run();
    expect(w.calls.at(-1)).toBe('preview.full');
    expect(find<Check>(menu(w, 'settings'), 'Снап к долям').checked).toBe(true);
    expect(find<Check>(menu(w, 'settings'), 'Сетка во вьюпорте').checked).toBe(true);
    expect(find<Check>(menu(w, 'settings'), 'Safe zones').checked).toBe(false);
    find<Plain>(menu(w, 'settings'), 'Показать папку проекта').run();
    expect(w.calls.at(-1)).toBe('reveal');
  });

  it('BPM нет ни в одном меню: темп — в настройках сетки (инспектор проекта)', () => {
    const w = fakeWindow();
    const menus = buildMenus(w.m, w.action, 'win');
    const all = JSON.stringify([...menus, buildMoreMenu(menus, ['Проект · сохранено'], null, () => {})]);
    expect(all).not.toMatch(/BPM/i);
  });

  it('недоступное действие — недоступный пункт', () => {
    const w = fakeWindow();
    w.off.add('view.grid');
    expect(find<Check>(menu(w, 'settings'), 'Сетка во вьюпорте').disabled).toBe(true);
    expect(find<Check>(menu(w, 'settings'), 'Safe zones').disabled).toBe(false);
  });

  it('подсказки клавиш берутся из keybindings.json и пишутся под систему', () => {
    const w = fakeWindow();
    expect(binds['snap.toggle' as keyof typeof binds] ?? null).toBeNull(); // у снапа клавиши нет — подсказки нет
    expect(find<Check>(menu(w, 'settings'), 'Снап к долям').hint).toBeUndefined();
    expect(find<Plain>(menu(w, 'help'), 'Управление мышью и трекпадом').hint).toBe('F1');
    expect(find<Plain>(menu(w, 'help'), 'Поиск действий и параметров').hint).toBe('Ctrl+K');
    expect(find<Plain>(menu(w, 'help', 'mac'), 'Поиск действий и параметров').hint).toBe('⌘K');
    expect(find<Plain>(menu(w, 'help'), 'Горячие клавиши').hint).toBeUndefined(); // клавиши нет — подсказки нет
  });

  it('«Ещё» — три коротких раздела; раскрыт один, его пункты идут под заголовком', () => {
    const w = fakeWindow();
    const menus = buildMenus(w.m, w.action, 'win');
    const toggled: string[] = [];
    const more = (open: 'panels' | 'settings' | 'help' | null, info: string[] = []) => buildMoreMenu(menus, info, open, (id) => { toggled.push(id); });
    // свёрнуто: только три заголовка
    expect(more(null).map((i) => [i.kind, labelOf(i), (i as { expanded?: boolean }).expanded])).toEqual([
      ['group', 'Панели', false], ['group', 'Настройки', false], ['group', 'Справка', false]]);
    // раскрыт «Справка»: заголовки на месте, под своим — пункты раздела
    const help = more('help');
    expect(help.map(labelOf)).toEqual(['Панели', 'Настройки', 'Справка', ...labels(menus[2]!.items)]);
    expect(help.filter((i) => i.kind === 'group').map((i) => (i as { expanded: boolean }).expanded)).toEqual([false, false, true]);
    // раскрыт «Панели»: под заголовком — окно панелей
    expect(more('panels').map((i) => i.kind)).toEqual(['group', 'custom', 'group', 'group']);
    // раскрыт «Настройки»: пункты между заголовками «Настройки» и «Справка»
    const st = more('settings');
    expect(st.findIndex((i) => i.kind === 'group' && i.label === 'Справка')).toBe(2 + menus[1]!.items.length);
    // клик по заголовку сообщает, какой раздел переключить
    (more(null)[1] as { run: () => void }).run();
    expect(toggled).toEqual(['settings']);
    // на самом узком окне сверху имя проекта — темпа нет
    const tight = more(null, ['Проект · сохранено']);
    expect(tight.slice(0, 2)).toEqual([{ kind: 'label', label: 'Проект · сохранено', info: true }, { kind: 'sep' }]);
  });

  it('для стрелок выбираются заголовки и пункты: без подписей, разделителей, окна панелей и недоступных', () => {
    const w = fakeWindow();
    w.off.add('snap.toggle');
    const more = buildMoreMenu(buildMenus(w.m, w.action, 'win'), ['проект'], 'settings', () => {});
    const sel = selectable(more);
    expect(sel.map((i) => labelOf(more[i]!))).toEqual(['Панели', 'Настройки', 'Настройки проекта…', 'Авто', 'Полное', '½ разрешения', '¼ разрешения', 'Сетка во вьюпорте', 'Safe zones', 'Показать папку проекта', 'Справка']);
    const withPanels = buildMoreMenu(buildMenus(w.m, w.action, 'win'), [], 'panels', () => {});
    expect(selectable(withPanels).map((i) => labelOf(withPanels[i]!))).toEqual(['Панели', 'Настройки', 'Справка']); // окно панелей стрелками не обходится
  });
});

describe('окно «Горячие клавиши»', () => {
  const actions = [
    { id: 'play.toggle', label: 'Воспроизвести / пауза', group: 'Плеер', keys: ['Space'] },
    { id: 'export.open', label: 'Экспорт видео…', group: 'Окно', keys: ['Mod+E'] },
    { id: 'palette.open', label: 'Поиск действий и параметров', group: 'Окно', keys: ['Mod+K'] },
    { id: 'edit.delete', label: 'Удалить выделенное', group: 'Правка', keys: ['Delete', 'Backspace'] },
    { id: 'hotkeys.open', label: 'Горячие клавиши', group: 'Общее', keys: [] },
  ];
  const ids = (os: 'mac' | 'win', q = '') => hotkeyGroups(actions, os, q).flatMap((g) => g.rows.map((r) => r.id));

  it('действия по группам, без тех, у кого нет клавиши; все клавиши действия сохранены', () => {
    expect(hotkeyGroups(actions, 'win').map((g) => g.group)).toEqual(['Плеер', 'Окно', 'Правка', 'Меню приложения']);
    expect(ids('win')).not.toContain('hotkeys.open');
    expect(hotkeyGroups(actions, 'win').flatMap((g) => g.rows).find((r) => r.id === 'edit.delete')?.keys).toEqual(['Delete', 'Backspace']);
  });

  it('поиск: по названию, группе и клавише на выбранной системе; регистр и «ё» не важны', () => {
    expect(ids('win', 'экспорт')).toEqual(['export.open']);
    expect(ids('win', 'ЭКСПОРТ')).toEqual(['export.open']);
    expect(ids('win', 'ctrl+e')).toEqual(['export.open']);
    expect(ids('mac', '⌘e')).toEqual(['export.open']);
    expect(ids('mac', 'ctrl+e')).toEqual([]); // на Mac Mod — это ⌘
    expect(ids('win', 'пробел')).toEqual(['play.toggle']);
    expect(ids('win', 'окно')).toEqual(['export.open', 'palette.open']);
    expect(ids('win', 'поиск действий')).toEqual(['palette.open']);
    expect(ids('win', 'ъъъ')).toEqual([]);
  });

  it('один список: сочетания меню приложения (Отменить, Новый проект…) в нём тоже есть, без повторов', () => {
    const all = hotkeyGroups(actions, 'win').flatMap((g) => g.rows);
    expect(all.find((r) => r.id === 'app.undo')?.keys).toEqual(['Mod+Z']);
    expect(all.find((r) => r.id === 'app.new')?.keys).toEqual(['Mod+N']);
    // у действия окна то же сочетание уже есть — системное не повторяется
    const dup = [...actions, { id: 'edit.copy', label: 'Копировать ключи', group: 'Сцена', keys: ['Mod+C'] }];
    const rows = hotkeyGroups(dup, 'win').flatMap((g) => g.rows);
    expect(rows.filter((r) => r.keys.includes('Mod+C')).map((r) => r.id)).toEqual(['edit.copy']);
    expect(ids('win', 'отменить')).toContain('app.undo');
    expect(ids('mac', '⇧⌘z')).toEqual(['app.redo']);
    const keysSeen = all.flatMap((r) => r.keys);
    expect(new Set(keysSeen).size).toBe(keysSeen.length);
  });

  it('все настоящие клавиши из keybindings.json имеют подпись на обеих системах', () => {
    for (const [id, ks] of Object.entries(binds)) {
      if (id.startsWith('$')) continue;
      for (const k of ks as string[]) { expect(prettyCombo(k, 'win')).not.toBe(''); expect(prettyCombo(k, 'mac')).not.toBe(''); }
    }
  });
});

describe('подписи клавиш', () => {
  it('Mac и Windows', () => {
    expect(prettyCombo('Mod+E', 'win')).toBe('Ctrl+E');
    expect(prettyCombo('Mod+E', 'mac')).toBe('⌘E');
    expect(prettyCombo('Shift+Mod+Z', 'mac')).toBe('⇧⌘Z');
    expect(prettyCombo('Space', 'win')).toBe('Пробел');
    // клавиша «+» (масштаб) не пропадает
    expect(prettyCombo('+', 'win')).toBe('+');
    expect(prettyCombo('+', 'mac')).toBe('+');
    expect(prettyCombo('Mod++', 'win')).toBe('Ctrl++');
  });
});
