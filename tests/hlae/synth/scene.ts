/**
 * Синтетическая «карта» в координатах Source для проверок: пол z = 0, стена x = 1200, колонна, движущийся «игрок».
 * Кадры считаются лучами из той же камеры, что пишется в .cam, — поэтому проекция и глубина известны точно.
 */
import { pixelRaySource, projectSource, type SourceCamera } from '../../../src/core/hlae/coords.js';
import { len, type Vec3 } from '../../../src/core/hlae/math.js';

export const WALL_X = 1200;
export const PILLAR = { min: [600, -60, 0] as Vec3, max: [700, 60, 300] as Vec3 };
/** Статичные точки для проекции и привязки: на стене (видна весь проезд), на верхнем углу колонны (бывает закрыта), на полу. */
export const MARKERS: Vec3[] = [[WALL_X, 320, 200], [600, -60, 300], [900, -260, 0]];
export const WALL_TOP = 400;
/** Неподвижная по Z «игрок»-коробка, едет по Y. */
export const player = (t: number) => ({ min: [420, -300 + 900 * t, 0] as Vec3, max: [460, -260 + 900 * t, 72] as Vec3 });
export const SKY_DEPTH = 8192;

/** Камера на моменте u ∈ [0, 1]: боковой проезд с поворотом, наклоном, креном и наездом FOV. */
export function cameraAt(u: number): SourceCamera {
  return {
    position: [-100 + 120 * u, -150 + 300 * u, 160 + 20 * Math.sin(2 * Math.PI * u)],
    pitch: 8 + 4 * u,
    yaw: -6 + 14 * u,
    roll: 3 * Math.sin(2 * Math.PI * u),
    hfov: 100 - 20 * u,
  };
}

function slab(o: Vec3, d: Vec3, mn: Vec3, mx: Vec3): number {
  let t0 = -Infinity, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]!) < 1e-12) { if (o[i]! < mn[i]! || o[i]! > mx[i]!) return Infinity; continue; }
    let a = (mn[i]! - o[i]!) / d[i]!, b = (mx[i]! - o[i]!) / d[i]!;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
  }
  return t0 <= t1 && t0 > 0 ? t0 : Infinity;
}

export type Surface = 'sky' | 'floor' | 'wall' | 'pillar' | 'player';
/** Луч с dot(dir, forward) = 1: параметр t — плоская глубина, t·|dir| — по лучу. */
export function trace(o: Vec3, d: Vec3, time: number, withPlayer = true): { t: number; what: Surface } {
  let best = Infinity, what: Surface = 'sky';
  if (d[2] < 0) { const t = -o[2] / d[2]; if (t > 0) { best = t; what = 'floor'; } }
  if (d[0] > 0) { const t = (WALL_X - o[0]) / d[0]; const z = o[2] + t * d[2]; if (t > 0 && t < best && z >= 0 && z <= WALL_TOP) { best = t; what = 'wall'; } }
  const tp = slab(o, d, PILLAR.min, PILLAR.max); if (tp < best) { best = tp; what = 'pillar'; }
  if (withPlayer) { const p = player(time); const tq = slab(o, d, p.min, p.max); if (tq < best) { best = tq; what = 'player'; } }
  return { t: best, what };
}

const COLORS: Record<Surface, [number, number, number]> = { sky: [24, 26, 34], floor: [96, 96, 92], wall: [70, 96, 140], pillar: [150, 66, 54], player: [214, 176, 48] };

export interface RenderOut {
  /** RGBA мира и игрока. */
  beauty: Uint8Array;
  /** RGBA без игрока (мир) и только игрок с альфой. */
  world: Uint8Array;
  players: Uint8Array;
  /** Глубина: по лучу и по оси взгляда, юниты; небо — SKY_DEPTH. */
  radial: Float32Array;
  planar: Float32Array;
  /** Метки: канал R/G/B = покрытие метки 0/1/2 (сглажено 4×4), для поиска центра. */
  markers: Uint8Array;
}

export function render(cam: SourceCamera, w: number, h: number, time: number): RenderOut {
  const vp = { w, h };
  const n = w * h;
  const beauty = new Uint8Array(n * 4), world = new Uint8Array(n * 4), players = new Uint8Array(n * 4), markers = new Uint8Array(n * 4);
  const radial = new Float32Array(n), planar = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const d = pixelRaySource(cam, x + 0.5, y + 0.5, vp);
    const hit = trace(cam.position, d, time);
    const hw = trace(cam.position, d, time, false);
    const shade = (s: Surface, t: number) => {
      const c = COLORS[s];
      if (s === 'floor') { const p = [cam.position[0] + t * d[0], cam.position[1] + t * d[1]]; const chk = (Math.floor(p[0]! / 64) + Math.floor(p[1]! / 64)) & 1; return c.map((v) => v + (chk ? 18 : 0)); }
      return c;
    };
    const cb = shade(hit.what, hit.t), cw = shade(hw.what, hw.t);
    beauty.set([...cb, 255], i * 4);
    world.set([...cw, 255], i * 4);
    if (hit.what === 'player') players.set([...COLORS.player, 255], i * 4);
    const t = hit.t === Infinity ? Infinity : hit.t;
    planar[i] = t === Infinity ? SKY_DEPTH : Math.min(SKY_DEPTH, t);
    radial[i] = t === Infinity ? SKY_DEPTH : Math.min(SKY_DEPTH, t * len(d));
  }
  // метки: диск радиуса 2.5 px вокруг точной проекции, 4×4 подвыборки
  MARKERS.forEach((m, ch) => {
    const p = projectSource(cam, m, vp);
    if (!p) return;
    const R = 2.5;
    for (let y = Math.floor(p.y - R - 1); y <= Math.ceil(p.y + R + 1); y++) for (let x = Math.floor(p.x - R - 1); x <= Math.ceil(p.x + R + 1); x++) {
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      let c = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (Math.hypot(x + (sx + 0.5) / 4 - p.x, y + (sy + 0.5) / 4 - p.y) <= R) c++;
      const i = (y * w + x) * 4 + ch;
      markers[i] = Math.max(markers[i]!, Math.round((c / 16) * 255));
    }
  });
  for (let i = 0; i < n; i++) markers[i * 4 + 3] = 255;
  return { beauty, world, players, radial, planar, markers };
}

/** Центр метки ch (0, 1, 2) по кадру меток: среднее по покрытию. null — метки нет в кадре. */
export function markerCentroid(rgba: Uint8Array, w: number, h: number, ch: number): { x: number; y: number } | null {
  let sx = 0, sy = 0, s = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = rgba[(y * w + x) * 4 + ch]!;
    if (v) { sx += (x + 0.5) * v; sy += (y + 0.5) * v; s += v; }
  }
  return s ? { x: sx / s, y: sy / s } : null;
}
