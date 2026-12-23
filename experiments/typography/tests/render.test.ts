/** Проверки в настоящем Chromium: тот же файл шрифта, тот же FrameRenderer. Без браузера — пропуск (виден в отчёте). */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectDoc } from '../../../src/core/schema.js';
import { goldenGeometry, goldenTimes } from '../src/demo/golden.js';
import { buildReel } from '../src/demo/reel.js';
import { BUNDLED, bundledBook, readFont } from '../src/node/bundled-fonts.js';
import { HERE } from '../src/node/bundle.js';
import { Studio, type StudioPage } from '../src/node/studio.js';
import { clusters } from '../src/text/layout.js';
import { Face } from '../src/text/font.js';
import { book, lay, project, run, T } from './kit.js';

const studio = await Studio.launch(), reel = buildReel();
let page: StudioPage;
beforeAll(async () => { if (studio) page = await studio.page(); });
afterAll(async () => { if (page) expect(page.errors).toEqual([]); await studio?.close(); });

/** Уменьшить картинку RGBA вдвое усреднением (альфа — весом). */
function half(b: Uint8Array, w: number, h: number): Uint8Array {
  const W = w / 2, H = h / 2, out = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, bl = 0, a = 0;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) { const i = ((y * 2 + dy) * w + x * 2 + dx) * 4, k = b[i + 3]!; r += b[i]! * k; g += b[i + 1]! * k; bl += b[i + 2]! * k; a += k; }
    const o = (y * W + x) * 4;
    if (a) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = bl / a; } out[o + 3] = a / 4;
  }
  return out;
}
/** PSNR поверх чёрного. */
function psnr(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length);
  let e = 0, n = 0;
  for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) { const d = (a[i + c]! * a[i + 3]! - b[i + c]! * b[i + 3]!) / 255; e += d * d; n++; }
  return e === 0 ? Infinity : 10 * Math.log10((255 * 255) / (e / n));
}
/** Рамка видимого: [x0, y0, x1, y1]. */
function inkBox(b: Uint8Array, w: number): number[] {
  const r = [1e9, 1e9, -1, -1];
  for (let i = 3, p = 0; i < b.length; i += 4, p++) if (b[i]! > 24) { const x = p % w, y = Math.floor(p / w); r[0] = Math.min(r[0]!, x); r[1] = Math.min(r[1]!, y); r[2] = Math.max(r[2]!, x + 1); r[3] = Math.max(r[3]!, y + 1); }
  return r;
}

describe('геометрия', () => {
  it('совпадает с эталоном (один файл на Windows, macOS и Linux)', async () => {
    const file = path.join(HERE, 'tests', 'golden', 'geometry.json');
    expect(goldenGeometry(reel, await bundledBook())).toEqual(JSON.parse(await fs.readFile(file, 'utf8')));
  });
  it.skipIf(!studio)('Node и Chromium считают одно и то же — все 12 пресетов', async () => {
    const node = goldenGeometry(reel, book);
    await page.open(reel.doc);
    for (const s of reel.shots) for (const [i, t] of goldenTimes(s).entries()) {
      const g = await page.geometry(t);
      expect(g.map((x) => x.hash).join('+'), `${s.preset} @ ${t}`).toBe(node[s.preset]![i]);
      expect(g.flatMap((x) => x.missing)).toEqual([]);
    }
  });
});

describe.skipIf(!studio)('шрифт: наш разбор против Chromium', () => {
  it.each(BUNDLED)('%s: контуры и ширины всех русских букв, шесть насыщенностей', async (name) => {
    const bytes = await readFont(name), face = new Face(bytes), text = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя0123456789!?«»—';
    for (const w of new Set([200, 300, 400, 550, 700, 900].map((x) => face.weightFor(x)))) await Promise.all([...text].map(async (ch) => {
      const s = face.shape(face.glyph(ch), w), m = await page.measure(bytes, w, face.info.italic, ch), b = [9, 9, -9, -9];
      let px = 0, py = 0;
      const see = (x: number, y: number) => { b[0] = Math.min(b[0]!, x); b[1] = Math.min(b[1]!, y); b[2] = Math.max(b[2]!, x); b[3] = Math.max(b[3]!, y); };
      for (const c of s.path) {
        if (c[0] === 'Z') continue;
        if (c[0] === 'Q') for (let k = 0; k <= 16; k++) { const t = k / 16, u = 1 - t; see(u * u * px + 2 * t * u * c[1] + t * t * c[3], u * u * py + 2 * t * u * c[2] + t * t * c[4]); } else see(c[1] as number, c[2] as number);
        [px, py] = c.slice(-2) as [number, number];
      }
      expect(Math.abs(s.advance - m.width), `${ch} ${w}: ширина`).toBeLessThan(0.0015);
      // Chromium округляет рамку наружу до 1/64 кегля
      for (const [i, v] of [m.left, m.bottom, m.right, m.top].entries()) expect(Math.abs(b[i]! - v), `${ch} ${w}: рамка`).toBeLessThan(0.018);
    }));
  });
  it('строка с кернингом', async () => {
    for (const [font, name] of [['Oswald', 'Oswald-wght.ttf'], ['Russo One', 'RussoOne-Regular.ttf']] as const) for (const text of ['ГАММА', 'Товарищ', 'РУДА', 'Успех']) {
      const L = lay({ text, font, weight: 400 }).lines[0]!, m = await page.measure(await readFont(name), 400, false, text);
      expect((L.x1 - L.x0) / 100, `${font} ${text}`).toBeCloseTo(m.width, 2);
      expect(clusters(text)[0]!.length).toBe([...text].length);
    }
  });
});

describe.skipIf(!studio)('превью и экспорт', () => {
  const pick = [0, 1, 4, 7, 10].map((i) => reel.shots[i]!);
  it.each(pick.map((s) => [s.preset, s] as const))('%s: превью 50 % — тот же кадр, что экспорт, только меньше', async (_, s) => {
    await page.open(reel.doc);
    const t = goldenTimes(s)[3]!, big = await page.raster(t, 1), small = await page.raster(t, 0.5), a = inkBox(big, 1920), b = inkBox(small, 960);
    a.forEach((v, i) => expect(Math.abs(v / 2 - b[i]!)).toBeLessThanOrEqual(1));
    expect(psnr(half(big, 1920, 1080), small)).toBeGreaterThan(33);
  });
  it('через FrameRenderer: 50 % и 100 % — одна картинка; кадр не зависит от перемотки', async () => {
    const s = reel.shots[1]!, t = s.start + 1.3;
    await page.open(reel.doc);
    const a = await page.frame(t, 0.5), big = await page.frame(t, 1);
    await page.frame(reel.shots[5]!.start + 1, 0.5);
    expect(psnr(half(big, 1920, 1080), a)).toBeGreaterThan(33);
    expect(Buffer.from(await page.frame(t, 0.5)).equals(a)).toBe(true);
    const fresh = await studio!.page();
    await fresh.open(reel.doc);
    expect(Buffer.from(await fresh.frame(t, 0.5)).equals(a)).toBe(true);
    expect(fresh.errors).toEqual([]);
    await fresh.close();
  });
  const over = async (doc: ProjectDoc, t: number) => {
    await page.open(doc);
    const w = 960, h = 540, own = await page.raster(t, 0.5), out = await page.frame(t, 0.5);
    let worst = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, k = ((h - 1 - y) * w + x) * 4; worst = Math.max(worst, Math.abs((own[i]! * own[i + 3]!) / 255 - out[k]!)); }
    return worst;
  };
  it('белый размытый полупрозрачный текст над чёрным: движок показывает ровно то, что на холсте (без каймы ACES)', async () => {
    const s = project({ size: 260, fillColor: '#FFFFFF', opacity: 0.7 }, { type: 'textRange', params: { opacity: 1, blur: 0.06 } });
    run(s, [{ type: 'add_layer', shot: 's1', index: 0, layer: { id: 'bg', type: 'solid', name: 'Фон', params: { color: '#000000' } } }]);
    expect(await over(s.doc, 3)).toBeLessThanOrEqual(6);
  });
  it('эффект слоя из стека движка действует на текст', async () => {
    const s = project({ size: 260 });
    const a = await (async () => { await page.open(s.doc); return page.frame(3, 0.25); })();
    run(s, [{ type: 'add_stack', target: T, item: { type: 'deepGlow', params: { intensity: 1 } } }]);
    await page.open(s.doc);
    expect(psnr(await page.frame(3, 0.25), a)).toBeLessThan(45);
  });
});

describe.skipIf(!studio)('обводка', () => {
  const area = async (params: object) => { const s = project({ size: 300, stroke: true, strokeWidth: 20, ...params } as never); await page.open(s.doc); const b = await page.raster(3, 0.5); return { box: inkBox(b, 960), mid: b }; };
  it('внутрь не выходит за контур, наружу — выходит на толщину, по контуру — на половину', async () => {
    const plain = (await area({ stroke: false })).box, [inside, center, outside] = [await area({ strokeAlign: 'inside' }), await area({ strokeAlign: 'center' }), await area({ strokeAlign: 'outside' })].map((x) => x.box);
    expect(Math.abs(inside![0]! - plain[0]!)).toBeLessThanOrEqual(1);
    expect(plain[0]! - center![0]!).toBeGreaterThanOrEqual(4); expect(plain[0]! - center![0]!).toBeLessThanOrEqual(6);
    expect(plain[0]! - outside![0]!).toBeGreaterThanOrEqual(9); expect(plain[0]! - outside![0]!).toBeLessThanOrEqual(11);
  });
});
