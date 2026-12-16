/** Список горячих клавиш для окна «Горячие клавиши» и тестов: чистый TS. */
import { prettyCombo, type Os } from './keys-label.js';

export interface HotkeyGroup { group: string; rows: { id: string; label: string; keys: string[] }[] }

/** Сочетания меню приложения (Файл, Правка в src/app/main/main.ts): действий окна за ними нет, но в списке они нужны. */
export const SYSTEM_KEYS: { id: string; label: string; keys: string[] }[] = [
  { id: 'app.new', label: 'Новый проект…', keys: ['Mod+N'] },
  { id: 'app.open', label: 'Открыть проект…', keys: ['Mod+O'] },
  { id: 'app.audio', label: 'Добавить аудио…', keys: ['Mod+I'] },
  { id: 'app.media', label: 'Добавить медиа…', keys: ['Mod+Shift+M'] },
  { id: 'app.undo', label: 'Отменить', keys: ['Mod+Z'] },
  { id: 'app.redo', label: 'Повторить', keys: ['Shift+Mod+Z'] },
  { id: 'app.cut', label: 'Вырезать', keys: ['Mod+X'] },
  { id: 'app.copy', label: 'Копировать', keys: ['Mod+C'] },
  { id: 'app.paste', label: 'Вставить', keys: ['Mod+V'] },
  { id: 'app.selectAll', label: 'Выделить всё', keys: ['Mod+A'] },
];

/** Поиск по тексту: все слова запроса есть в тексте; «ё» = «е», регистр не важен. */
export function matchesQuery(text: string, q: string): boolean {
  const hay = text.toLowerCase().replace(/ё/g, 'е');
  return q.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** Все действия с клавишами, по группам; q — поиск по названию, группе и самим клавишам (на выбранной системе). */
export function hotkeyGroups(actions: { id: string; label: string; group: string; keys: string[] }[], os: Os, q = ''): HotkeyGroup[] {
  const groups = new Map<string, HotkeyGroup['rows']>();
  // одно сочетание — одна строка: что уже есть у действий окна, из системных не повторяется
  const taken = new Set(actions.flatMap((a) => a.keys));
  const system = SYSTEM_KEYS.filter((k) => !k.keys.some((c) => taken.has(c))).map((k) => ({ ...k, group: 'Меню приложения' }));
  for (const a of [...actions, ...system]) {
    if (!a.keys.length) continue;
    if (q && !matchesQuery(`${a.label} ${a.group} ${a.keys.join(' ')} ${a.keys.map((k) => prettyCombo(k, os)).join(' ')}`, q)) continue;
    const rows = groups.get(a.group) ?? [];
    rows.push({ id: a.id, label: a.label, keys: a.keys });
    groups.set(a.group, rows);
  }
  return [...groups].map(([group, rows]) => ({ group, rows }));
}
