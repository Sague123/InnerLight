/** Действия и бинды, привязка времени при перетаскивании, диапазон graph editor. */
import { describe, expect, it } from 'vitest';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import binds from '../src/app/renderer/keybindings.json' with { type: 'json' };
import { retime, valueRange } from '../src/app/renderer/timeline-math.js';

describe('бинды', () => {
  it('у каждого сочетания одно действие, Mod+K — палитра, буквы — заглавные', () => {
    const seen = new Map<string, string>();
    for (const [id, keys] of Object.entries(binds)) {
      if (id.startsWith('$')) continue;
      for (const k of keys as string[]) {
        // одно сочетание на два действия — только когда они не бывают доступны одновременно (K: стоп / ключ пилота)
        const shared = k === 'K' && new Set([seen.get(k), id]).has('pilot.key');
        expect(seen.has(k) && !shared, `${k} занято ${seen.get(k)} и ${id}`).toBe(false);
        seen.set(k, id);
        expect(k).not.toMatch(/(^|\+)[a-z]$/);
      }
    }
    expect(seen.get('Mod+K')).toBe('palette.open');
    expect(seen.get('Space')).toBe('play.toggle');
  });
});

describe('retime: новое время в той же привязке', () => {
  const s = new Store(createProject({ bpm: 120 }));
  s.dispatch({ author: 'user', commands: [{ type: 'set_grid', downbeat: 0.25 }, { type: 'add_marker', marker: { id: 'm1', time: { s: 2 }, name: 'дроп' } }] });
  it('секунды, доли, метка', () => {
    expect(retime(s.doc, { s: 1 }, 1.5)).toEqual({ s: 1.5 });
    expect(retime(s.doc, { beat: 2 }, 1.75)).toEqual({ beat: 3 });
    expect(retime(s.doc, { marker: 'm1', offset: 0 }, 2.5)).toEqual({ marker: 'm1', offset: 0.5 });
    expect(retime(s.doc, { s: 1 }, -3)).toEqual({ s: 0 });
  });
  it('диапазон значений с полями; плоский — расширяется', () => {
    expect(valueRange([0, 10])).toEqual([-1.2, 11.2]);
    const [lo, hi] = valueRange([3, 3]);
    expect(lo).toBeLessThan(3); expect(hi).toBeGreaterThan(3);
  });
});

