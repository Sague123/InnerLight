import { describe, expect, it } from 'vitest';
import { hexToRgb, keyerToScreen, rgbToHex, screenToKeyer, decodeV, encodeV } from '../src/core/keying/color.js';
import { chromaGeometry, planKeyer } from '../src/core/keying/plan.js';
import { acesForward, acesInverse } from '../src/core/aces.js';
import { migrate, migrateWithReport } from '../src/core/migrate.js';
import { createProject } from '../src/core/defaults.js';
import { Store } from '../src/core/store.js';
import { SCHEMA_VERSION } from '../src/core/schema.js';

describe('цвет ключа «как на экране»', () => {
  it('screenToKeyer и keyerToScreen взаимно обратны (в пределах диапазона)', () => {
    for (const hex of ['#00B140', '#0047BB', '#808080', '#336699', '#FF8800', '#101010']) {
      const back = rgbToHex(keyerToScreen(screenToKeyer(hex)));
      const a = hexToRgb(hex), b = hexToRgb(back);
      for (let i = 0; i < 3; i++) expect(Math.abs(a[i]! - b[i]!)).toBeLessThanOrEqual(1 / 255 + 1e-9);
    }
  });
  it('файл #00B140 в цепочке — acesInverse(свет файла); screenToKeyer даёт ровно его (расстояние до пикселя 0)', () => {
    const chainPixel = encodeV(acesInverse(decodeV(hexToRgb('#00B140'))));
    const key = screenToKeyer('#00B140');
    for (let i = 0; i < 3; i++) expect(key[i]).toBeCloseTo(chainPixel[i]!, 9);
    // и на экране этот пиксель выходит цветом файла
    const shown = encodeV(acesForward(decodeV(chainPixel)));
    expect(rgbToHex(shown)).toBe('#00B140');
  });
  it('планировщик: keyOnScreen меняет геометрию ключа, без него значения прежние (цепочка)', () => {
    const a = chromaGeometry('#00B140', 'srgb'), b = chromaGeometry('#00B140', 'srgb', true);
    expect(a.key).toEqual(hexToRgb('#00B140'));
    expect(b.key).toEqual(screenToKeyer('#00B140'));
    expect(b.key).not.toEqual(a.key);
    const p1 = JSON.stringify(planKeyer('chromaKey', { keyColor: '#00B140' }));
    const p2 = JSON.stringify(planKeyer('chromaKey', { keyColor: '#00B140' }, { srcLinear: false, premulIn: false, premulOut: false, scale: 1, keyOnScreen: true }));
    expect(p1).not.toBe(p2);
    for (const t of ['colorKey', 'despill'] as const) {
      expect(JSON.stringify(planKeyer(t, { keyColor: '#00B140' }))).not.toBe(JSON.stringify(planKeyer(t, { keyColor: '#00B140' }, { srcLinear: false, premulIn: false, premulOut: false, scale: 1, keyOnScreen: true })));
    }
  });
});

describe('миграция v4 → v5: keyColor пересчитывается в «как на экране»', () => {
  const withKeys = () => {
    const st = new Store(createProject({ duration: 2 }));
    expect(st.dispatch({ author: 'user', commands: [
      { type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: 2 }, camera: false },
      { type: 'add_layer', shot: 's', layer: { id: 'a', name: 'a', type: 'text3d' } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'ck', type: 'chromaKey', params: { keyColor: '#00A33C' } } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'ok', type: 'colorKey', params: { keyColor: '#808080' } } },
      { type: 'add_stack', target: 'shots/s/layers/a', item: { id: 'g', type: 'glow', params: {} } },
    ] as never }).ok).toBe(true);
    return structuredClone(st.doc) as unknown as Record<string, unknown>;
  };
  const keyOf = (doc: unknown, id: string) => {
    const find = (x: unknown): string | null => {
      if (Array.isArray(x)) { for (const e of x) { const r = find(e); if (r) return r; } return null; }
      if (x && typeof x === 'object') {
        const o = x as { id?: string; params?: Record<string, { value: unknown }> };
        if (o.id === id && o.params?.keyColor) return o.params.keyColor.value as string;
        for (const v of Object.values(o)) { const r = find(v); if (r) return r; }
      }
      return null;
    };
    return find(doc);
  };
  it('v4-проект открывается как v5; цвет ключа «как раньше выглядело», остальные эффекты не тронуты', () => {
    const v4 = withKeys(); v4.version = 4;
    const r = migrateWithReport(v4);
    expect(r.doc.version).toBe(SCHEMA_VERSION);
    expect(keyOf(r.doc, 'ck')).toBe(rgbToHex(keyerToScreen(hexToRgb('#00A33C'))));
    // ключ, снятый прежней пипеткой с файла #00B140 (#00A33C), возвращается к цвету файла с точностью до чёрной точки ACES (красный 0 → 7)
    const back = hexToRgb(keyOf(r.doc, 'ck')!), file = hexToRgb('#00B140');
    for (let i = 0; i < 3; i++) expect(Math.abs(back[i]! - file[i]!)).toBeLessThanOrEqual(8 / 255);
    expect(keyOf(r.doc, 'ok')).toBe(rgbToHex(keyerToScreen(hexToRgb('#808080'))));
    expect(r.warnings.join(' ')).toMatch(/цвет ключа \(2\)/);
    expect(JSON.stringify(r.doc).includes('"glow"')).toBe(true);
  });
  it('документ текущей версии не пересчитывается повторно', () => {
    const v5 = withKeys();
    const r = migrateWithReport(v5);
    expect(keyOf(r.doc, 'ck')).toBe('#00A33C');
    expect(r.warnings).toEqual([]);
    expect(migrate(v5).version).toBe(SCHEMA_VERSION);
  });
});
