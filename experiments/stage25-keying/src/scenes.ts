/**
 * Синтетические тестовые сцены с ИЗВЕСТНОЙ истиной (α и чистый цвет объекта для каждого пикселя).
 *
 * Это не съёмка. Но модель физическая: наложение в ЛИНЕЙНОМ свете, экран с неравномерной засветкой,
 * зелёный/синий рефлекс на объекте (тем сильнее, чем больше вокруг экрана), шум сенсора, квантование в 8 бит.
 * Края — аналитические (знаковое расстояние + профиль), поэтому α известна точно, в том числе на мягких краях.
 * Реальный футаж этим не заменяется — см. README, «Что не проверено».
 */
import { decodeV, encodeV, hexToRgb, srgbDecode, srgbEncode, type Vec3 } from './color.js';
import { newImg, type Img } from './image.js';

export type SceneKind = 'green' | 'blue' | 'black' | 'white';
export interface Scene {
  kind: SceneKind;
  w: number;
  h: number;
  /** Кадр «как с камеры»: кодированный sRGB, straight, непрозрачный, 8 бит. */
  plate: Img;
  /** Истинная α объекта. */
  alpha: Float32Array;
  /** Чистый цвет объекта без рефлекса (кодированный, straight; α в канале A). */
  clean: Img;
  /** Номер элемента с наибольшим вкладом (0 — фон) и имена элементов. */
  ids: Uint8Array;
  names: string[];
  screenHex: string;
}

export interface SceneOptions { /** Без объекта: только экран (эталонный фон для Difference Matte; шум другой при другом seed). */ empty?: boolean; w?: number; noise?: number; spill?: number; seed?: number; shadingStrength?: number; quantize?: boolean }

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r: () => number): number => Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))) * Math.cos(2 * Math.PI * r());

interface Element {
  name: string;
  /** Знаковое расстояние до края, px (отрицательное внутри). */
  sdf: (x: number, y: number) => number;
  /** Ширина мягкого края, px. */
  edge: number;
  /** Цвет (линейный свет) в точке. */
  color: (x: number, y: number) => Vec3;
  /** Непрозрачность внутри (0…1), по умолчанию 1; может зависеть от координаты (рампа). */
  opacity?: (x: number, y: number) => number;
}

const lin = (hex: string): Vec3 => decodeV(hexToRgb(hex));
const ssf = (t: number): number => { const c = Math.min(Math.max(t, 0), 1); return c * c * (3 - 2 * c); };
const discSdf = (cx: number, cy: number, r: number) => (x: number, y: number) => Math.hypot(x - cx, y - cy) - r;
const ellipseSdf = (cx: number, cy: number, rx: number, ry: number) => (x: number, y: number) => (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * Math.min(rx, ry);
const rrectSdf = (cx: number, cy: number, hw: number, hh: number, rad: number) => (x: number, y: number) => {
  const qx = Math.abs(x - cx) - hw + rad, qy = Math.abs(y - cy) - hh + rad;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
};
const capsuleSdf = (ax: number, ay: number, bx: number, by: number, r: number) => (x: number, y: number) => {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = Math.min(Math.max((pax * bax + pay * bay) / (bax * bax + bay * bay + 1e-9), 0), 1);
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
};
const coverage = (d: number, edge: number): number => ssf(0.5 - d / Math.max(edge, 0.5));

function buildElements(kind: SceneKind, s: number, rand: () => number): Element[] {
  const E: Element[] = [];
  const mul = (c: Vec3, k: number): Vec3 => [c[0] * k, c[1] * k, c[2] * k];
  if (kind === 'green' || kind === 'blue') {
    const skin = lin('#D9A184');
    E.push({ name: 'torso', sdf: rrectSdf(320 * s, 360 * s, 150 * s, 120 * s, 40 * s), edge: 1.4, color: (x, y) => mul(lin('#7C2B30'), 0.75 + 0.5 * (x / (640 * s))) });
    E.push({ name: 'neck', sdf: rrectSdf(320 * s, 235 * s, 28 * s, 40 * s, 12 * s), edge: 1.4, color: () => mul(skin, 0.8) });
    E.push({ name: 'head', sdf: ellipseSdf(320 * s, 160 * s, 62 * s, 78 * s), edge: 1.6, color: (x, y) => mul(skin, 0.85 + 0.25 * (1 - (y - 80 * s) / (160 * s))) });
    E.push({ name: 'hairMass', sdf: ellipseSdf(320 * s, 108 * s, 66 * s, 42 * s), edge: 3.5, color: () => lin('#2B1A12') });
    // тонкие пряди: тёмные и светлые, от макушки наружу
    for (let i = 0; i < 70; i++) {
      const a0 = Math.PI * (1.05 + 0.9 * rand());
      const r0 = 58 * s, len = (14 + 26 * rand()) * s;
      const ax = 320 * s + Math.cos(a0) * r0 * 1.05, ay = 118 * s + Math.sin(a0) * r0 * 0.95;
      const bend = (rand() - 0.5) * 0.9;
      const bx = ax + Math.cos(a0 + bend) * len, by = ay + Math.sin(a0 + bend) * len;
      const blond = rand() < 0.35;
      E.push({ name: blond ? 'hairBlond' : 'hairDark', sdf: capsuleSdf(ax, ay, bx, by, (0.45 + 0.35 * rand()) * s), edge: 1, color: () => (blond ? lin('#C9A262') : lin('#33211A')) });
    }
    // мелкие непрозрачные детали: белая полоса, чёрные точки, тонкая светлая линия
    E.push({ name: 'whiteLogo', sdf: rrectSdf(250 * s, 335 * s, 22 * s, 12 * s, 3 * s), edge: 1, color: () => lin('#F2F2F2') });
    E.push({ name: 'blackBar', sdf: rrectSdf(390 * s, 335 * s, 24 * s, 2.2 * s, 1 * s), edge: 1, color: () => lin('#050505') });
    for (let i = 0; i < 4; i++) E.push({ name: 'blackDot', sdf: discSdf((372 + i * 12) * s, 305 * s, 2.2 * s), edge: 1, color: () => lin('#0A0A0A') });
    E.push({ name: 'thinLine', sdf: capsuleSdf(205 * s, 280 * s, 255 * s, 305 * s, 0.9 * s), edge: 1, color: () => lin('#F5E9D0') });
    // близкие по оттенку к фону объекты
    // A — оттенок в ~75° (зелёный: лайм) / ~45° (синий: фиолетовый) от фона; B — ближний сосед (зелёный: бирюза, ~30°; синий: циан, ~23°)
    E.push({ name: 'closeHueA', sdf: discSdf(96 * s, 90 * s, 34 * s), edge: 1.4, color: (x, y) => mul(lin(kind === 'green' ? '#B7D332' : '#6A3FC8'), 0.8 + 0.3 * (1 - (y - 56 * s) / (68 * s))) });
    E.push({ name: 'closeHueB', sdf: discSdf(96 * s, 190 * s, 30 * s), edge: 1.4, color: (x, y) => mul(lin(kind === 'green' ? '#1FB5A0' : '#2FB7E6'), 0.8 + 0.3 * (1 - (y - 160 * s) / (60 * s))) });
    // реально полупрозрачное стекло
    E.push({ name: 'glass', sdf: discSdf(548 * s, 120 * s, 44 * s), edge: 2, color: () => lin('#A8C4F0'), opacity: () => 0.4 });
    // рампа α: 0 → 1 слева направо
    E.push({ name: 'alphaRamp', sdf: rrectSdf(470 * s, 300 * s, 100 * s, 14 * s, 2 * s), edge: 1, color: () => lin('#E07522'), opacity: (x) => Math.min(Math.max((x - 370 * s) / (200 * s), 0), 1) });
  } else if (kind === 'black') {
    // свечение и частицы на чёрном: яркие мягкие пятна, тонкие лучи, искры
    E.push({ name: 'glowBlob', sdf: ellipseSdf(200 * s, 180 * s, 90 * s, 60 * s), edge: 60 * s, color: () => lin('#FFB060'), opacity: () => 0.9 });
    E.push({ name: 'coreBlob', sdf: discSdf(200 * s, 180 * s, 20 * s), edge: 6, color: () => lin('#FFF4D8') });
    E.push({ name: 'blueFog', sdf: ellipseSdf(450 * s, 190 * s, 110 * s, 50 * s), edge: 80 * s, color: () => lin('#4A7CFF'), opacity: () => 0.75 });
    for (let i = 0; i < 40; i++) E.push({ name: 'spark', sdf: capsuleSdf(rand() * 600 * s + 20, rand() * 320 * s + 20, rand() * 600 * s + 20, rand() * 320 * s + 20, 0), edge: 1, color: () => lin('#FFFFFF') });
    E.push({ name: 'thinRay', sdf: capsuleSdf(60 * s, 60 * s, 580 * s, 300 * s, 0.6 * s), edge: 1, color: () => lin('#C8E0FF') });
    E.push({ name: 'redDisc', sdf: discSdf(330 * s, 90 * s, 26 * s), edge: 3, color: () => lin('#FF3A2A') });
  } else {
    // тёмные объекты на белом: тушь, дым, тонкие штрихи
    E.push({ name: 'inkBlob', sdf: ellipseSdf(200 * s, 180 * s, 90 * s, 60 * s), edge: 40 * s, color: () => lin('#101018'), opacity: () => 0.9 });
    E.push({ name: 'smoke', sdf: ellipseSdf(450 * s, 190 * s, 110 * s, 50 * s), edge: 80 * s, color: () => lin('#303040'), opacity: () => 0.6 });
    E.push({ name: 'blackDisc', sdf: discSdf(330 * s, 90 * s, 26 * s), edge: 1.4, color: () => lin('#050505') });
    E.push({ name: 'greyDisc', sdf: discSdf(80 * s, 80 * s, 26 * s), edge: 1.4, color: () => lin('#7A7A7A') });
    E.push({ name: 'redDisc', sdf: discSdf(540 * s, 90 * s, 22 * s), edge: 1.4, color: () => lin('#C02020') });
    for (let i = 0; i < 24; i++) E.push({ name: 'stroke', sdf: capsuleSdf(rand() * 600 * s + 20, rand() * 320 * s + 20, rand() * 600 * s + 20, rand() * 320 * s + 20, 0.6 * s), edge: 1, color: () => lin('#101010') });
  }
  return E;
}

/** Освещённость экрана: «горячее пятно» по центру + градиент к краям, 0,7…1,05. */
export const screenShade = (x: number, y: number, w: number, h: number, strength: number): number => {
  const dx = (x - 0.52 * w) / (0.55 * w), dy = (y - 0.42 * h) / (0.6 * h);
  return 1 - strength + strength * 1.1 * Math.exp(-(dx * dx + dy * dy) * 0.9);
};

/** Размытие канала Gauss σ (разделимое, зажим к краю) — для карты близости к экрану. */
function blurChannel(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const R = Math.ceil(3 * sigma);
  const k = new Float32Array(2 * R + 1);
  let s = 0;
  for (let i = -R; i <= R; i++) { k[i + R] = Math.exp((-i * i) / (2 * sigma * sigma)); s += k[i + R]!; }
  for (let i = 0; i < k.length; i++) k[i] = k[i]! / s;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let i = -R; i <= R; i++) a += k[i + R]! * src[y * w + Math.min(Math.max(x + i, 0), w - 1)]!; tmp[y * w + x] = a; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let i = -R; i <= R; i++) a += k[i + R]! * tmp[Math.min(Math.max(y + i, 0), h - 1) * w + x]!; out[y * w + x] = a; }
  return out;
}

export function makeScene(kind: SceneKind, opts: SceneOptions = {}): Scene {
  const w = opts.w ?? 640;
  const s = w / 640;
  const h = Math.round(360 * s);
  const noise = opts.noise ?? 0.004;
  const spill = opts.spill ?? (kind === 'green' || kind === 'blue' ? 0.22 : 0);
  const shadingStrength = opts.shadingStrength ?? (kind === 'green' || kind === 'blue' ? 0.3 : 0);
  const quantize = opts.quantize ?? true;
  const rand = rng(opts.seed ?? 1);
  const els = opts.empty ? [] : buildElements(kind, s, rand);

  const screenHex = { green: '#00B140', blue: '#0047BB', black: '#000000', white: '#FFFFFF' }[kind];
  const S = decodeV(hexToRgb(screenHex));

  // 1) α и premultiplied-цвет (чистый, линейный) объекта — painter's algorithm
  const A = new Float32Array(w * h);
  const PR = new Float32Array(w * h), PG = new Float32Array(w * h), PB = new Float32Array(w * h);
  const ids = new Uint8Array(w * h);
  const best = new Float32Array(w * h);
  els.forEach((el, idx) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const d = el.sdf(x + 0.5, y + 0.5);
      if (d > el.edge) continue;
      const ea = coverage(d, el.edge) * (el.opacity ? el.opacity(x + 0.5, y + 0.5) : 1);
      if (ea <= 0) continue;
      const c = el.color(x + 0.5, y + 0.5);
      const i = y * w + x;
      PR[i] = c[0] * ea + PR[i]! * (1 - ea); PG[i] = c[1] * ea + PG[i]! * (1 - ea); PB[i] = c[2] * ea + PB[i]! * (1 - ea);
      A[i] = ea + A[i]! * (1 - ea);
      if (ea >= best[i]! * 0.999 || ea > 0.5) { best[i] = ea; ids[i] = idx + 1; }
    }
  });

  // 2) рефлекс экрана: добавка света пропорциональна доле экрана «вокруг» (1 − размытая α)
  const nearA = blurChannel(A, w, h, 10 * s);
  const rnd = rng((opts.seed ?? 1) + 77);
  const plate = newImg(w, h, [0, 0, 0, 1]);
  const clean = newImg(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const a = A[i]!;
    const shade = screenShade(x + 0.5, y + 0.5, w, h, shadingStrength);
    const sp = spill * (1 - nearA[i]!) * a;
    const pl: Vec3 = [PR[i]! + sp * S[0], PG[i]! + sp * S[1], PB[i]! + sp * S[2]];
    const lin3: Vec3 = [pl[0] + (1 - a) * S[0] * shade, pl[1] + (1 - a) * S[1] * shade, pl[2] + (1 - a) * S[2] * shade];
    for (let c = 0; c < 3; c++) {
      let v = srgbEncode(lin3[c]!) + noise * gauss(rnd);
      if (quantize) v = Math.round(Math.min(Math.max(v, 0), 1) * 255) / 255;
      plate.data[i * 4 + c] = v;
    }
    const cl = a > 1e-6 ? encodeV([PR[i]! / a, PG[i]! / a, PB[i]! / a]) : ([0, 0, 0] as Vec3);
    clean.data.set([cl[0], cl[1], cl[2], a], i * 4);
  }
  const names = ['', ...els.map((e) => e.name)];
  return { kind, w, h, plate, alpha: A, clean, ids, names, screenHex };
}

/** Эталонный кадр: объект сцены (чистый цвет, истинная α) поверх фона bg (кодированный, непрозрачный), смешение в линейном свете. */
export function truthOver(scene: Scene, bg: Img): Img {
  const o = newImg(scene.w, scene.h, [0, 0, 0, 1]);
  for (let i = 0; i < scene.w * scene.h; i++) {
    const a = scene.alpha[i]!;
    for (let c = 0; c < 3; c++) o.data[i * 4 + c] = srgbEncode(srgbDecode(scene.clean.data[i * 4 + c]!) * a + srgbDecode(bg.data[i * 4 + c]!) * (1 - a));
  }
  return o;
}

/** Набор фонов для проверки ореолов: тёмный, светлый, насыщенный оранжевый, насыщенный пурпурный. */
export function testBackgrounds(w: number, h: number): Record<string, Img> {
  const mk = (f: (x: number, y: number) => Vec3): Img => { const o = newImg(w, h, [0, 0, 0, 1]); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o.data.set(f(x, y), (y * w + x) * 4); return o; };
  const solidc = (hex: string) => { const c = hexToRgb(hex); return mk(() => c); };
  return {
    dark: solidc('#0C0C12'),
    light: solidc('#F0F0EA'),
    orange: solidc('#E0772B'),
    magenta: mk((x, y) => { const t = x / w; return [0.55 + 0.3 * t, 0.1 + 0.1 * (y / h), 0.5 - 0.2 * t]; }),
  };
}
