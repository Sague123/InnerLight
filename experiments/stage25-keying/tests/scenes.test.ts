import { describe, expect, it } from 'vitest';
import { makeScene, testBackgrounds, type Scene, type SceneKind } from '../src/scenes.js';
import { planKeyer, type PlanContext } from '../src/plan.js';
import { runPlanCpu } from '../src/cpu.js';
import { KEYING_PRESETS, type KeyerType, type ParamValues } from '../src/params.js';
import { edgeBand, elementStat, evaluateScene, SOLID_ELEMENTS, diffImages } from '../src/metrics.js';
import { overPremulLinear, solid, type Img } from '../src/image.js';
import { srgbDecode } from '../src/color.js';
import { truthOver } from '../src/scenes.js';

/**
 * Качество на СИНТЕТИЧЕСКИХ сценах с известной истиной (scenes.ts). Реального камерного футажа в репозитории нет —
 * это не замена проверке на съёмке. Сцена 320×180 = дизайн 640×360 при масштабе 0,5, поэтому и scale плана = 0,5
 * (пиксельные параметры «при высоте 1080» масштабируются так же, как содержимое сцены).
 * Пороги — измеренные значения с запасом (README, «Результаты проверок»); уровни — в 1/255 кодированного sRGB.
 */
const W = 320;
const CTX: PlanContext = { srcLinear: false, premulIn: false, premulOut: true, scale: W / 640 };
const L = 1 / 255;
const preset = (id: string) => KEYING_PRESETS.find((p) => p.id === id)!;
const key = (type: KeyerType, params: Partial<ParamValues>, src: Img, extra: Record<string, Img> = {}, ctx: PlanContext = CTX) => runPlanCpu(planKeyer(type, params, ctx), { src, ...extra });
const withKey = (id: string, sc: Scene) => ({ ...(preset(id).type === 'chromaKey' ? { keyColor: sc.screenHex } : {}), ...preset(id).params });
const run = (id: string, sc: Scene) => key(preset(id).type, withKey(id, sc), sc.plate);

const cache = new Map<string, Scene>();
const scene = (kind: SceneKind, seed = 1, opts: Record<string, number | boolean> = {}): Scene => {
  const k = `${kind}/${seed}/${JSON.stringify(opts)}`;
  if (!cache.has(k)) cache.set(k, makeScene(kind, { w: W, seed, ...opts }));
  return cache.get(k)!;
};

describe.each([['green', 'green-screen'], ['blue', 'blue-screen']] as const)('%s screen, пресет %s', (kind, id) => {
  const sc = scene(kind), bgs = testBackgrounds(sc.w, sc.h), out = run(id, sc), m = evaluateScene(sc, out, bgs);

  it('фон не просачивается, ядро объекта не теряется', () => {
    expect(m.bgLeak).toBeLessThan(0.001);
    expect(m.coreLoss).toBeLessThan(0.06);
    expect(m.alphaErr.bg).toBeLessThan(0.002);
  });
  it('цвет объекта в ядре верный (рефлекс снят): средняя ошибка < 5 уровней', () => {
    expect(m.coreColorMae).toBeLessThan(5 * L);
  });
  it('непрозрачные детали не пропадают: белый логотип, чёрная полоса, чёрные точки, тонкая линия', () => {
    for (const e of ['whiteLogo', 'blackBar', 'blackDot', 'thinLine']) {
      const s = elementStat(sc, out, e);
      expect(s.pixels, e).toBeGreaterThan(0);
      expect(s.recall, e).toBeGreaterThanOrEqual(0.99);
      expect(s.minAlpha, e).toBeGreaterThan(0.9);
      expect(s.colorMae, e).toBeLessThan(3 * L);
    }
  });
  it('цветной объект с оттенком, близким к фону (лайм / фиолетовый), остаётся', () => {
    const s = elementStat(sc, out, 'closeHueA');
    expect(s.recall).toBeGreaterThanOrEqual(0.99);
    expect(s.colorMae).toBeLessThan(4 * L);
  });
  it('нет грязных ореолов: край поверх тёмного, светлого, оранжевого и пурпурного фонов', () => {
    for (const [name, bg] of Object.entries(bgs)) {
      const b = edgeBand(sc, out, bg, SOLID_ELEMENTS);
      expect(b.pixels).toBeGreaterThan(300);
      expect(Math.abs(b.halo), `halo ${name}`).toBeLessThan(12 * L);
      expect(b.mae, `mae ${name}`).toBeLessThan(18 * L);
    }
    for (const c of Object.values(m.composite)) expect(c.allMae).toBeLessThan(3 * L);
  });
  it('мягкий край: ошибка α на полупрозрачных пикселях < 0,2', () => {
    expect(m.softAlphaErr).toBeLessThan(0.2);
  });
});

describe('Chroma Key: грязный экран (шум 0,015, затенение 0,55)', () => {
  it('утечка фона < 1 %, потеря ядра < 4 %', () => {
    const sc = scene('green', 5, { noise: 0.015, shadingStrength: 0.55 });
    const m = evaluateScene(sc, key('chromaKey', {}, sc.plate), testBackgrounds(sc.w, sc.h));
    expect(m.bgLeak).toBeLessThan(0.01);
    expect(m.coreLoss).toBeLessThan(0.04);
  });
});

describe('пресеты Hair Detail и Clean Edges', () => {
  const sc = scene('green'), bgs = testBackgrounds(sc.w, sc.h);
  it('Hair Detail: волосы ≥ как у Green Screen по ошибке α, детали целы', () => {
    const a = edgeBand(sc, run('green-screen', sc), bgs.dark!, ['hairMass', 'hairDark', 'hairBlond']);
    const b = edgeBand(sc, run('hair-detail', sc), bgs.dark!, ['hairMass', 'hairDark', 'hairBlond']);
    expect(b.alphaMae).toBeLessThanOrEqual(a.alphaMae + 1e-6);
    const o = run('hair-detail', sc);
    for (const e of ['whiteLogo', 'blackBar', 'thinLine']) expect(elementStat(sc, o, e).minAlpha, e).toBeGreaterThan(0.9);
  });
  it('Clean Edges: край сжат — это компромисс, а не точность (по истине хуже Green Screen), но фона нет', () => {
    const o = run('clean-edges', sc);
    const m = evaluateScene(sc, o, bgs);
    expect(m.bgLeak).toBeLessThan(0.001);
    expect(m.alphaErr.edge).toBeGreaterThan(evaluateScene(sc, run('green-screen', sc), bgs).alphaErr.edge);
    for (const e of ['whiteLogo', 'blackBar', 'blackDot', 'thinLine']) expect(elementStat(sc, o, e).recall, e).toBeGreaterThanOrEqual(0.99);
  });
});

describe('Luma Key: Remove Black / Remove White (свет на чёрном, тёмное на белом)', () => {
  const homeOf = (sc: Scene) => solid(sc.w, sc.h, sc.kind === 'black' ? [0, 0, 0] : [1, 1, 1]);
  it('Remove Black: круговой тест над исходным чёрным без потерь (среднее < 0,5, максимум < 4 уровней)', () => {
    const sc = scene('black'), out = run('remove-black', sc);
    const d = diffImages(overPremulLinear(out, homeOf(sc), srgbDecode), sc.plate, [0, 1, 2]);
    expect(d.mean).toBeLessThan(0.5 * L);
    expect(d.max).toBeLessThan(4 * L);
  });
  it('Remove Black: над любым фоном совпадает с истиной (среднее < 1 уровня) — нет тёмной каймы', () => {
    const sc = scene('black'), out = run('remove-black', sc);
    for (const [n, bg] of Object.entries(testBackgrounds(sc.w, sc.h))) expect(diffImages(overPremulLinear(out, bg, srgbDecode), truthOver(sc, bg), [0, 1, 2]).mean, n).toBeLessThan(1 * L);
  });
  it('Remove Black: яркие объекты (ядро, красный диск) непрозрачны и верного цвета', () => {
    const sc = scene('black'), out = run('remove-black', sc);
    for (const e of ['coreBlob', 'redDisc']) { const s = elementStat(sc, out, e); expect(s.recall, e).toBeGreaterThanOrEqual(0.99); expect(s.colorMae, e).toBeLessThan(2 * L); }
  });
  it('Remove White: круговой тест над белым без потерь', () => {
    const sc = scene('white'), out = run('remove-white', sc);
    const d = diffImages(overPremulLinear(out, homeOf(sc), srgbDecode), sc.plate, [0, 1, 2]);
    expect(d.mean).toBeLessThan(0.5 * L);
    expect(d.max).toBeLessThan(4 * L);
  });
  it('Remove White — это «Unmult» от белого: средне-серый (#7A7A7A) становится полупрозрачным чёрным (α≈0,8), а не непрозрачным', () => {
    const sc = scene('white'), out = run('remove-white', sc);
    const s = elementStat(sc, out, 'greyDisc');
    expect(s.meanAlpha).toBeGreaterThan(0.75);
    expect(s.meanAlpha).toBeLessThan(0.85);
  });
  it('Remove White: диски остаются непрозрачными; над светлым фоном ошибка < 1,5 уровня', () => {
    const sc = scene('white'), out = run('remove-white', sc);
    for (const e of ['blackDisc', 'redDisc']) { const s = elementStat(sc, out, e); expect(s.recall, e).toBeGreaterThanOrEqual(0.99); }
    // Цвет НЕ проверяем: «Unmult» от белого обнуляет самый тёмный канал (красный #C02020 → G,B=0, ≈30 уровней в straight-цвете); над исходным белым это без потерь (круговой тест), над другими фонами насыщенные цвета смещаются — см. «ограничения»
    expect(diffImages(overPremulLinear(out, testBackgrounds(sc.w, sc.h).light!, srgbDecode), truthOver(sc, testBackgrounds(sc.w, sc.h).light!), [0, 1, 2]).mean).toBeLessThan(1.5 * L);
  });
});

describe('Difference Matte с эталонным фоном', () => {
  const sc = scene('green'), ref = scene('green', 99, { empty: true });
  const out = key('differenceMatte', {}, sc.plate, { ref: ref.plate });
  const m = evaluateScene(sc, out, testBackgrounds(sc.w, sc.h));
  it('эталон с другим шумом: фон не просачивается, ядро цело', () => {
    expect(m.bgLeak).toBeLessThan(0.002);
    expect(m.coreLoss).toBeLessThan(0.03);
  });
  it('детали и объекты любого оттенка, включая близкие к экрану, остаются', () => {
    for (const e of ['torso', 'head', 'whiteLogo', 'blackBar', 'blackDot', 'thinLine', 'closeHueA']) expect(elementStat(sc, out, e).recall, e).toBeGreaterThanOrEqual(0.99);
  });
});

describe('исходный альфа-канал, premultiplied-вход и режимы вывода', () => {
  const sc = scene('green');
  const withAlpha = (a: (x: number, y: number) => number): Img => {
    const o = { w: sc.w, h: sc.h, data: new Float32Array(sc.plate.data) };
    for (let y = 0; y < sc.h; y++) for (let x = 0; x < sc.w; x++) o.data[(y * sc.w + x) * 4 + 3] = a(x, y);
    return o;
  };
  const hole = (x: number, y: number) => (x >= 150 && x < 170 && y >= 70 && y < 110);
  it('α источника умножается на матте: дыра (α=0) остаётся прозрачной, остальное — ×0,5', () => {
    const full = key('chromaKey', {}, sc.plate);
    const half = key('chromaKey', {}, withAlpha((x, y) => (hole(x, y) ? 0 : 0.5)));
    let maxErr = 0;
    for (let y = 0; y < sc.h; y++) for (let x = 0; x < sc.w; x++) {
      const i = (y * sc.w + x) * 4;
      const want = hole(x, y) ? 0 : full.data[i + 3]! * 0.5;
      maxErr = Math.max(maxErr, Math.abs(half.data[i + 3]! - want));
    }
    expect(maxErr).toBeLessThan(1e-6);
  });
  it('premultiplied-вход (premulIn) даёт тот же результат, что straight-вход', () => {
    const a = (x: number, y: number) => 0.35 + 0.6 * (x / sc.w);
    const straight = withAlpha(a);
    const pm = { w: sc.w, h: sc.h, data: new Float32Array(straight.data) };
    for (let i = 0; i < sc.w * sc.h; i++) for (let c = 0; c < 3; c++) pm.data[i * 4 + c] = straight.data[i * 4 + c]! * straight.data[i * 4 + 3]!;
    for (const [type, params] of [['chromaKey', {}], ['colorKey', { keyColor: '#00B140' }], ['lumaKey', { low: 0.2 }]] as const) {
      const s = key(type, params, straight);
      const p = key(type, params, pm, {}, { ...CTX, premulIn: true });
      expect(diffImages(s, p).max, type).toBeLessThan(1e-6);
    }
  });
  it('выход premultiplied и straight согласованы: premul = straight·α', () => {
    const pm = key('chromaKey', {}, sc.plate), st = key('chromaKey', {}, sc.plate, {}, { ...CTX, premulOut: false });
    let maxErr = 0;
    for (let i = 0; i < sc.w * sc.h; i++) for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(pm.data[i * 4 + c]! - st.data[i * 4 + c]! * st.data[i * 4 + 3]!));
    expect(maxErr).toBeLessThan(1e-6);
  });
  it('Output: Alpha Matte = серая карта той же α, Original = вход без изменений', () => {
    const comp = key('chromaKey', {}, sc.plate), mat = key('chromaKey', { output: 'alphaMatte' }, sc.plate), orig = key('chromaKey', { output: 'original' }, sc.plate);
    for (let i = 0; i < sc.w * sc.h; i++) {
      for (let c = 0; c < 3; c++) expect(Math.abs(mat.data[i * 4 + c]! - comp.data[i * 4 + 3]!)).toBeLessThan(1e-6);
      expect(mat.data[i * 4 + 3]).toBe(1);
    }
    expect(diffImages(orig, sc.plate).max).toBe(0);
  });
});

/**
 * ИЗВЕСТНЫЕ ОГРАНИЧЕНИЯ. Эти тесты фиксируют, что именно НЕ работает; если алгоритм улучшится и они «позеленеют»
 * наоборот — поправьте README. Это не «провалы, скрытые тестом», а явная запись измеренного.
 */
describe('известные ограничения (README, «Что не получилось»)', () => {
  const meanAlphaOver = (sc: Scene, out: Img, name: string) => {
    const id = sc.names.indexOf(name); let n = 0, sa = 0, st = 0;
    for (let i = 0; i < sc.w * sc.h; i++) if (sc.ids[i] === id && sc.alpha[i]! > 0.05) { n++; sa += out.data[i * 4 + 3]!; st += sc.alpha[i]!; }
    return { keyed: sa / n, truth: st / n, n };
  };
  it('большая равномерно полупрозрачная область (стекло α=0,4, широкая рампа) завышается: α почти 1', () => {
    const sc = scene('green'), out = key('chromaKey', {}, sc.plate);
    const g = meanAlphaOver(sc, out, 'glass');
    expect(g.truth).toBeLessThan(0.45);
    expect(g.keyed).toBeGreaterThan(0.8);
  });
  it('синий экран: голубой объект, перцептивно близкий к фону, ключуется частично (α < 0,8)', () => {
    const sc = scene('blue');
    expect(elementStat(sc, run('blue-screen', sc), 'closeHueB').meanAlpha).toBeLessThan(0.8);
  });
  it('тонкие тёмные волоски: α в среднем занижена или близка к истине, но не точна (смещение ≠ 0)', () => {
    const sc = scene('green'), b = edgeBand(sc, run('green-screen', sc), testBackgrounds(sc.w, sc.h).dark!, ['hairMass', 'hairDark', 'hairBlond']);
    expect(b.alphaMae).toBeGreaterThan(0.03);
  });
});
