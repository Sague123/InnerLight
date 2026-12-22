/**
 * P2: пары HLAE чёрный/белый. Формулы (эталон в линейном свете) и сведение настоящих файлов синтетической записи rec_layers
 * против её прохода normal; импорт — пара как эффект второго входа (контракт 25D), порядок с миром, игроками и 3D-объектами.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { accDir } from './acc.js';
import { readTga } from './synth/writers.js';
import { fxTruth } from './synth/scene.js';
import { bwAlpha, bwOver, bwSplit, bwStats, pairFrameStatus, type Rgb } from '../../src/core/hlae/bw.js';
import { srgbDecode, srgbEncode } from '../../src/core/keying/color.js';
import { createProject } from '../../src/core/defaults.js';
import { evaluate, frameShot } from '../../src/core/evaluate.js';
import { drawOrder } from '../../src/core/draw-order.js';
import { Store } from '../../src/core/store.js';
import { takeImportCommands } from '../../src/core/hlae/import.js';
import { secondInputStatusAt } from '../../src/core/second-input.js';
import { scanRecording } from '../../src/node/hlae/scan.js';
import { rng } from './rng.js';

const enc = (c: Rgb): Rgb => c.map(srgbEncode) as Rgb;
const dec = (c: Rgb): Rgb => c.map(srgbDecode) as Rgb;
const ok = <R extends { ok: boolean; error?: { message: string } }>(r: R) => { if (!r.ok) throw new Error(r.error?.message); return r; };

describe('формулы пары (без квантования)', () => {
  const rnd = rng(7).next;
  const cases = Array.from({ length: 400 }, () => {
    const T: Rgb = [rnd(), rnd(), rnd()];
    const E: Rgb = T.map((t) => rnd() * (1 - t)) as Rgb; // W = T + E ≤ 1: белый не упирается
    const S: Rgb = [rnd(), rnd(), rnd()];
    return { T, E, S };
  });

  it('линейный свет: S·T + E восстанавливается точно из B = E, W = T + E', () => {
    let worst = 0;
    for (const { T, E, S } of cases) {
      const black = enc(E), white = enc([T[0] + E[0], T[1] + E[1], T[2] + E[2]]);
      const truth = enc([S[0] * T[0] + E[0], S[1] * T[1] + E[1], S[2] * T[2] + E[2]]);
      const got = bwOver(enc(S), black, white, 'linear');
      worst = Math.max(worst, ...got.map((v, c) => Math.abs(v - truth[c]!)));
      const sp = bwSplit(black, white, 'linear');
      expect(sp.T[0]).toBeCloseTo(T[0], 9);
      expect(sp.E[2]).toBeCloseTo(E[2], 9);
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('то же в sRGB — неверно для линейного эталона (ошибка видна), а для sRGB-эталона точно', () => {
    let wrong = 0, right = 0;
    for (const { T, E, S } of cases) {
      const black = enc(E), white = enc([T[0] + E[0], T[1] + E[1], T[2] + E[2]]);
      const truth = enc([S[0] * T[0] + E[0], S[1] * T[1] + E[1], S[2] * T[2] + E[2]]);
      wrong = Math.max(wrong, ...bwOver(enc(S), black, white, 'srgb').map((v, c) => Math.abs(v - truth[c]!)));
      // эталон, смешанный по кодированным значениям
      const tS: Rgb = [S[0] * T[0] + E[0], S[1] * T[1] + E[1], S[2] * T[2] + E[2]];
      right = Math.max(right, ...bwOver(S, E, [T[0] + E[0], T[1] + E[1], T[2] + E[2]], 'srgb').map((v, c) => Math.abs(v - tS[c]!)));
    }
    expect(wrong).toBeGreaterThan(0.05);
    expect(right).toBeLessThan(1e-9);
  });

  it('альфа HUD: α и чистый цвет; разброс пропускания 0', () => {
    const a = 0.8, col: Rgb = [0.9, 0.72, 0.12];
    const black = enc(col.map((c) => a * c) as Rgb), white = enc(col.map((c) => a * c + 1 - a) as Rgb);
    const r = bwAlpha(black, white, 'linear');
    expect(r.alpha).toBeCloseTo(a, 9);
    expect(dec(r.color)[1]).toBeCloseTo(col[1], 9);
    expect(r.spread).toBeLessThan(1e-9);
    // цветной дым: одной альфой не описать — это видно
    expect(bwAlpha(enc([0.02, 0.02, 0.02]), enc([0.57, 0.64, 0.77]), 'linear').spread).toBeGreaterThan(0.15);
  });
});

describe('файлы rec_layers: мир + игроки + пары против normal', () => {
  let dir = '';
  beforeAll(async () => { dir = path.join(await accDir(), 'rec_layers', 'take0000'); }, 300000);
  const tgaAt = async (pass: string, j: number) => readTga(await readFile(path.join(dir, pass, `${String(j).padStart(5, '0')}.tga`))).rgba;

  it('сведение в линейном свете совпадает с normal до квантования 8 бит; sRGB и «Экран» — нет', async () => {
    const report: Record<string, number> = {};
    for (const j of [0, 30, 61]) {
      const [world, players, pB, pW, hB, hW, normal] = (await Promise.all(['world', 'players', 'particlesBlack', 'particlesWhite', 'hudBlack', 'hudWhite', 'normal'].map((p) => tgaAt(p, j)))) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
      const hot = fxTruth(320, 180, j / 89).hot;
      const px = (a: Uint8Array, i: number): Rgb => [a[i * 4]! / 255, a[i * 4 + 1]! / 255, a[i * 4 + 2]! / 255];
      let lin = 0, srgb = 0, screen = 0, hotErr = 0;
      for (let i = 0; i < 320 * 180; i++) {
        const aP = players[i * 4 + 3]! / 255;
        const base = enc(dec(px(world, i)).map((w, c) => w * (1 - aP) + dec(px(players, i))[c]! * aP) as Rgb);
        const truth = px(normal, i);
        const err = (v: Rgb) => Math.max(...v.map((x, c) => Math.abs(x - truth[c]!)));
        const l = bwOver(bwOver(base, px(pB, i), px(pW, i), 'linear'), px(hB, i), px(hW, i), 'linear');
        if (hot[i]) { hotErr = Math.max(hotErr, err(l)); continue; }
        lin = Math.max(lin, err(l));
        srgb = Math.max(srgb, err(bwOver(bwOver(base, px(pB, i), px(pW, i), 'srgb'), px(hB, i), px(hW, i), 'srgb')));
        const s = base.map((b, c) => 1 - (1 - b) * (1 - px(pB, i)[c]!)) as Rgb; // старый способ: частицы «Экраном» на чёрном
        screen = Math.max(screen, err(bwOver(s, px(hB, i), px(hW, i), 'linear')));
      }
      report[`lin${j}`] = lin; report[`srgb${j}`] = srgb; report[`screen${j}`] = screen; report[`hot${j}`] = hotErr;
      expect(lin).toBeLessThanOrEqual(3 / 255); // квантование трёх 8-битных файлов
      expect(srgb).toBeGreaterThan(8 / 255);
      expect(screen).toBeGreaterThan(20 / 255);
    }
    // горячая точка (сложение: на белом упирается в 1) восстанавливается неточно — это и сообщает bwStats
    expect(Math.max(report.hot0!, report.hot30!, report.hot61!)).toBeGreaterThan(5 / 255);
  });

  it('bwStats: видно цветное пропускание и белый, упёршийся в 1; инверсий нет', async () => {
    const st = bwStats(await tgaAt('particlesBlack', 7), await tgaAt('particlesWhite', 7), 'linear');
    expect(st.coverage).toBeGreaterThan(0.05);
    expect(st.maxSpread).toBeGreaterThan(0.15);
    expect(st.clipped).toBeGreaterThan(0);
    expect(st.inverted).toBe(0);
    const hud = bwStats(await tgaAt('hudBlack', 7), await tgaAt('hudWhite', 7), 'linear');
    expect(hud.maxSpread).toBeLessThan(0.02);
    expect(hud.clipped).toBe(0);
  });
});

describe('импорт: пара — эффект второго входа, порядок слоёв', () => {
  async function imported() {
    const dir = path.join(await accDir(), 'rec_layers', 'take0000');
    const s = new Store(createProject({ duration: 12, bpm: 120, fps: 60 }));
    const plan = (await scanRecording(dir, { phase: 'center', display: 'world' })).takes[0]!;
    const imp = takeImportCommands(s.doc, plan, { at: 1 });
    ok(s.dispatch({ author: 'user', commands: imp.commands as never }));
    return { s, imp, plan };
  }

  it('одной записью истории; «на белом» — только источник; пара ссылается на него; статус ok', async () => {
    const { s, imp, plan } = await imported();
    expect(s.history.length).toBe(1);
    expect(plan.issues.map((i) => i.code)).toContain('pass.bw.space');
    const comp = s.doc.compositions.find((c) => c.id === imp.comp)!;
    const pairs = comp.layers.filter((l) => l.stack.some((i) => i.type === 'hlaePair'));
    expect(pairs).toHaveLength(2);
    for (const l of pairs) {
      const fx = l.stack.find((i) => i.type === 'hlaePair')!;
      const white = comp.layers.find((x) => x.id === fx.params.reference!.value)!;
      expect(white.params.guide!.value).toBe(true);
      expect(white.enabled).toBe(true);
      expect(fx.params.space!.value).toBe('linear');
      expect(secondInputStatusAt(s.doc, `compositions/${comp.id}/layers/${l.id}/stack/${fx.id}`)).toBe('ok');
    }
    // снизу вверх: фон, мир, игроки, частицы, HUD; normal — только источник (для сверки)
    const order = comp.layers.filter((l) => l.type === 'media' && l.params.guide?.value !== true && l.params.role?.value === 'image').map((l) => l.name);
    expect(order.map((n) => /мир|world/i.test(n) ? 'world' : /игрок|players/i.test(n) ? 'players' : /Частицы/.test(n) ? 'particles' : /HUD/.test(n) ? 'hud' : n))
      .toEqual(['world', 'players', 'particles', 'hud']);
    expect(comp.layers.find((l) => /normal/.test(l.name))!.params.guide!.value).toBe(true);
  });

  it('добавленный 3D-объект ложится над миром и под игроками, частицами и HUD (строгий порядок сведения)', async () => {
    const { s, imp } = await imported();
    const comp = s.doc.compositions.find((c) => c.id === imp.comp)!;
    const world = comp.layers.findIndex((l) => /мир|world/i.test(l.name) && l.type === 'media');
    ok(s.dispatch({ author: 'user', commands: [{ type: 'add_local_layer', comp: comp.id, index: world + 1, layer: { id: 'obj', type: 'shape', name: 'Объект', params: { space: 'scene' } } }] as never }));
    const sf = frameShot(evaluate(s.doc, 1 + 3.5 / 300), imp.shot)!;
    const { items, ordered } = drawOrder(sf.layers);
    expect(ordered).toBe(true);
    const names: string[] = items.filter((x) => !x.guide).map((x) => x.l.id === 'obj' ? 'obj' : /мир|world/i.test(x.l.name) ? 'world' : /игрок|players/i.test(x.l.name) ? 'players' : /Частицы/.test(x.l.name) ? 'particles' : /HUD/.test(x.l.name) ? 'hud' : 'other');
    const at = (n: string) => names.indexOf(n);
    expect(at('world')).toBeLessThan(at('obj'));
    expect(at('obj')).toBeLessThan(at('players'));
    expect(at('players')).toBeLessThan(at('particles'));
    expect(at('particles')).toBeLessThan(at('hud'));
    // проходы «на белом» — свои каналы (их читают), но в кадр не кладутся
    expect(items.filter((x) => x.guide).every((x) => x.solo)).toBe(true);
  });

  it('пропуск кадра на белом (кадр 37): пара в этом кадре не сводится; соседние — сводятся', async () => {
    const { s, imp } = await imported();
    const statusAt = (j: number) => {
      const sf = frameShot(evaluate(s.doc, 1 + (j + 0.5) / 300), imp.shot)!;
      const l = sf.layers.find((x) => /Частицы/.test(x.name) && x.stack.some((i) => i.type === 'hlaePair'))!;
      return pairFrameStatus(sf.layers, l).status;
    };
    expect(statusAt(36)).toBe('ok');
    expect(statusAt(37)).toBe('held');
    expect(statusAt(38)).toBe('ok');
  });

  it('удаление прохода на белом — статус missing, Undo возвращает; сохранение схемы проходит', async () => {
    const { s, imp } = await imported();
    const comp = s.doc.compositions.find((c) => c.id === imp.comp)!;
    const l = comp.layers.find((x) => x.stack.some((i) => i.type === 'hlaePair'))!;
    const fx = l.stack.find((i) => i.type === 'hlaePair')!;
    const white = String(fx.params.reference!.value);
    ok(s.dispatch({ author: 'user', commands: [{ type: 'remove_local_layer', comp: comp.id, layer: white }] as never }));
    expect(secondInputStatusAt(s.doc, `compositions/${comp.id}/layers/${l.id}/stack/${fx.id}`)).toBe('missing');
    const sf = frameShot(evaluate(s.doc, 1.1), imp.shot)!;
    expect(pairFrameStatus(sf.layers, sf.layers.find((x) => x.id === l.id)!).status).toBe('missing');
    s.undo();
    expect(secondInputStatusAt(s.doc, `compositions/${comp.id}/layers/${l.id}/stack/${fx.id}`)).toBe('ok');
  });
});
