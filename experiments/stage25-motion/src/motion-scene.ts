/**
 * Аналитические сцены с движением для проверки Motion Blur: кадр — функция времени `frame(τ)`, где τ — момент СОДЕРЖИМОГО
 * (время источника). Выход рендерера для момента t сцены — frame(timeMap(t)): так моделируются ускорение (speed ramp), замедление и реверс —
 * ровно так, как их даёт `evaluate(doc, t)` проекта. Формы рисуются с аналитическим покрытием (1 px сглаживания), поэтому кадры
 * в дробных позициях гладкие, а эталон (много подкадров) честный. Premultiplied, линейный HDR, прозрачный фон.
 */
import { newImg, type Img } from './image.js';

export type TimeMap = (t: number) => number;
export const timeMaps = {
  identity: ((t) => t) as TimeMap,
  reverse: (T: number): TimeMap => (t) => T - t,
  /** Скорость 1× до t0, плавно (S-образно) до k× за `len`, дальше k×. Содержимое τ = ∫ скорости. */
  ramp: (t0: number, len: number, k: number): TimeMap => (t) => {
    if (t <= t0) return t;
    const u = Math.min((t - t0) / len, 1);
    // скорость v(u) = 1 + (k − 1)·smooth(u); интеграл от 0 до u: u + (k − 1)(u³ − u⁴/2)·len …: считаем численно-точной формулой
    const I = (x: number) => x * x * x - (x * x * x * x) / 2;             // ∫(3x² − 2x³) dx
    const inside = u + (k - 1) * I(u) * 1;                                 // в единицах len
    const after = t > t0 + len ? (t - t0 - len) * k : 0;
    return t0 + inside * len + after;
  },
  /** Постоянная скорость (0.25 — слоу-мо, 2 — быстрее). */
  speed: (k: number): TimeMap => (t) => t * k,
};

const cov = (sd: number): number => Math.min(Math.max(0.5 - sd, 0), 1);

export interface MotionWorld {
  /** Содержимое в момент τ → premultiplied RGBA W×H (размеры в px@1080 масштабируются H/1080). */
  frame(tau: number, W: number, H: number): Img;
  /** Скорость диска в px@1080/с при τ (для векторного приближения и проверок). */
  discVelocity(tau: number): [number, number];
}

/**
 * Мир: яркий диск (HDR 12, цвет тёплый) движется по прямой с ускорением (a), вращающийся стержень с яркой головкой (HDR 20)
 * и неподвижная тонкая сетка линий (деталь, которая не должна размываться временным блюром).
 */
export function motionWorld(opts: { x0?: number; vx?: number; ax?: number; omega?: number; grid?: boolean; disc?: boolean; bar?: boolean } = {}): MotionWorld {
  const { x0 = -420, vx = 900, ax = 0, omega = 180, grid = true, disc = true, bar = true } = opts;
  const posX = (tau: number) => x0 + vx * tau + 0.5 * ax * tau * tau;
  return {
    discVelocity: (tau) => [vx + ax * tau, 0],
    frame(tau, W, H) {
      const sc = H / 1080, img = newImg(W, H, [0, 0, 0, 0]);
      const cx = W / 2, cy = H / 2;
      const px = posX(tau) * sc, th = (omega * tau * Math.PI) / 180, bx = 260 * sc, hbar = 14 * sc, lbar = 190 * sc;
      const gp = 90 * sc;                                                  // шаг сетки
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const X = x + 0.5 - cx, Y = cy - (y + 0.5);                        // от центра, y вверх
        let R = 0, G = 0, B = 0, A = 0;
        /** over в premultiplied: цвет col — straight, c — покрытие. */
        const put = (c: number, col: readonly [number, number, number]) => { if (c <= 0) return; R = R * (1 - c) + col[0] * c; G = G * (1 - c) + col[1] * c; B = B * (1 - c) + col[2] * c; A = A * (1 - c) + c; };
        if (grid) {
          const gx = ((X % gp) + gp) % gp, gy = ((Y % gp) + gp) % gp;
          put(Math.min(1, cov(Math.min(gx, gp - gx) - 0.7) + cov(Math.min(gy, gp - gy) - 0.7)) * 0.45, [0.35, 0.4, 0.5]);
        }
        if (disc) put(cov(Math.hypot(X - px, Y - 150 * sc) - 70 * sc), [12, 7, 2.5]);
        if (bar) {
          const dx = X - bx, dy = Y + 220 * sc, c = Math.cos(th), s = Math.sin(th);
          const u = c * dx + s * dy, v = -s * dx + c * dy;                  // вдоль и поперёк стержня
          const qx = Math.abs(u - lbar / 2) - lbar / 2, qy = Math.abs(v) - hbar;
          put(cov(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0)), [0.4, 1.6, 4]);
          put(cov(Math.hypot(u - lbar, v) - 22 * sc), [20, 20, 22]);
        }
        img.data.set([R, G, B, A], (y * W + x) * 4);
      }
      return img;
    },
  };
}
