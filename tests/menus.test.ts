import { describe, expect, it } from 'vitest';
import { allActions, MENUS } from '../src/app/renderer/actions.js';

describe('контекстные меню: пункты — те же действия, что в палитре и на клавишах', () => {
  const ids = new Set(allActions().map((a) => a.id));
  it('каждый пункт меню — существующее действие, без повторов внутри меню', () => {
    for (const [target, list] of Object.entries(MENUS)) {
      const real = list.filter((x) => x !== '-');
      expect(real.filter((id) => !ids.has(id)), `меню «${target}»`).toEqual([]);
      expect(new Set(real).size, `повторы в меню «${target}»`).toBe(real.length);
      expect(list[0], `меню «${target}» не начинается с разделителя`).not.toBe('-');
      expect(list.at(-1), `меню «${target}» не кончается разделителем`).not.toBe('-');
    }
  });
  it('у каждого действия меню есть название — оно же показывается в палитре', () => {
    for (const a of allActions()) expect(a.label.length, a.id).toBeGreaterThan(2);
  });
});
