import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PrefsStore } from '../src/node/prefs.js';
import {
  activeWorkspace, addWorkspace, AI_STEPS, checkName, DEFAULT_STEPS, defaultWorkspaces, freeId, kindOf, normalizeWorkspaces, PANELS, panelId, panelsIn,
  panelTitle, removeWorkspace, resetActive, withLayout, workspaceForMode,
} from '../src/app/renderer/panels.js';

describe('реестр панелей', () => {
  it('идентификаторы: первая панель — вид, остальные — вид:N; свободный id и название', () => {
    expect(panelId('inspector')).toBe('inspector');
    expect(panelId('inspector', 2)).toBe('inspector:2');
    expect(kindOf('inspector:3')).toBe('inspector');
    expect(kindOf('нет такой')).toBeNull();
    expect(freeId('inspector', ['inspector', 'viewport'])).toBe('inspector:2');
    expect(freeId('inspector', ['inspector', 'inspector:2'])).toBe('inspector:3');
    expect(freeId('inspector', ['inspector:2'])).toBe('inspector');
    expect(panelTitle('inspector:2')).toBe('Инспектор 2');
    expect(panelTitle('graph')).toBe('Graph editor');
  });
  it('стандартные раскладки: у каждой есть вьюпорт, шаги ссылаются на уже поставленное, виды известны', () => {
    for (const steps of [...Object.values(DEFAULT_STEPS), AI_STEPS]) {
      const seen = new Set<string>();
      for (const s of steps) {
        expect(kindOf(s.id), s.id).toBe(s.kind);
        if (s.ref) expect(seen.has(s.ref), `${s.id} → ${s.ref}`).toBe(true);
        seen.add(s.id);
      }
      expect(seen.has('viewport')).toBe(true);
    }
    // «Монтаж» и «Сцена» отличаются своими таймлайном и боковой панелью; Graph editor по умолчанию закрыт
    expect(DEFAULT_STEPS.montage.map((s) => s.kind)).toContain('timeline');
    expect(DEFAULT_STEPS.scene.map((s) => s.kind)).toContain('sceneTimeline');
    expect([...DEFAULT_STEPS.montage, ...DEFAULT_STEPS.scene].some((s) => s.kind === 'graph')).toBe(false);
    expect(new Set(PANELS.map((p) => p.kind)).size).toBe(PANELS.length);
  });
});

describe('рабочие пространства', () => {
  it('по умолчанию — «Монтаж» и «Сцена»; мусор из настроек не ломает, встроенные возвращаются', () => {
    expect(defaultWorkspaces().items.map((w) => w.name)).toEqual(['Монтаж', 'Сцена', 'AI Агент', 'Частицы']);
    expect(normalizeWorkspaces(null)).toEqual(defaultWorkspaces());
    const s = normalizeWorkspaces({ active: 'нет', items: [{ name: 'Свой', mode: 'scene', layout: { panels: {} } }, { name: 'Свой' }, 5, { name: '' }] });
    expect(s.items.map((w) => w.name)).toEqual(['Монтаж', 'Сцена', 'AI Агент', 'Частицы', 'Свой']);
    expect(s.active).toBe('Монтаж');
    expect(s.items[4]).toMatchObject({ mode: 'scene', builtin: false });
    // встроенное имя нельзя «переделать» в чужой режим
    expect(normalizeWorkspaces({ items: [{ name: 'Сцена', mode: 'montage' }] }).items.find((w) => w.name === 'Сцена')!.mode).toBe('scene');
  });
  it('раскладка запоминается в активном пространстве и сбрасывается к стандартной', () => {
    let s = defaultWorkspaces();
    s = withLayout(s, { panels: { graph: {} } });
    expect(panelsIn(activeWorkspace(s).layout)).toEqual(['graph']);
    expect(activeWorkspace(resetActive(s)).layout).toBeNull();
    expect(s.items[1]!.layout).toBeNull(); // соседнее не тронуто
  });
  it('своё пространство: имя проверяется, режим берётся у активного, удаление возвращает во встроенное', () => {
    let s = withLayout({ ...defaultWorkspaces(), active: 'Сцена' }, { panels: { a: 1 } });
    expect(checkName(s, '  ')).toMatchObject({ ok: false });
    expect(checkName(s, 'сцена')).toMatchObject({ ok: false, why: 'Такое имя уже есть' });
    expect(checkName(s, 'x'.repeat(41))).toMatchObject({ ok: false });
    const c = checkName(s, '  Мой   монитор ');
    expect(c).toEqual({ ok: true, name: 'Мой монитор' });
    s = addWorkspace(s, 'Мой монитор', { panels: { a: 1 } });
    expect(s.active).toBe('Мой монитор');
    expect(activeWorkspace(s).mode).toBe('scene');
    expect(workspaceForMode(s, 'scene')).toBe('Мой монитор'); // уже в этом режиме
    expect(workspaceForMode(s, 'montage')).toBe('Монтаж');
    expect(removeWorkspace(s, 'Сцена')).toBe(s); // встроенные не удаляются
    const r = removeWorkspace(s, 'Мой монитор');
    expect(r.active).toBe('Сцена');
    expect(r.items.map((w) => w.name)).toEqual(['Монтаж', 'Сцена', 'AI Агент', 'Частицы']);
  });
});

describe('настройки пользователя (файл)', () => {
  it('пишется атомарно и читается после перезапуска; битый файл — пустые настройки', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'il-prefs-'));
    const file = path.join(dir, 'sub', 'ui.json');
    const a = new PrefsStore(file);
    expect(a.all).toEqual({});
    await a.set('workspaces', { active: 'Сцена' });
    await a.set('x', 1);
    await a.set('x', undefined);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ workspaces: { active: 'Сцена' } });
    expect(new PrefsStore(file).all).toEqual({ workspaces: { active: 'Сцена' } });
    writeFileSync(file, '{не json');
    expect(new PrefsStore(file).all).toEqual({});
  });
});
