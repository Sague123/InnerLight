/**
 * Время: скорость и ремап. Чистая математика без документа — её зовёт evaluate.
 *
 * Режим «Скорость»: время источника = интеграл скорости (в долях, 1 = 100 %) от начала владельца.
 * Режим «Ремап»: время источника — само значение кривой в момент.
 * Переключение режима пересчитывает кривую: прямые отрезки — точно, плавные — приближением.
 */

/** Шаг таблицы интеграла, с. Внутри шага — Симпсон; излом на ключе даёт ошибку ~1e-5 с. */
export const WARP_STEP = 1 / 120;

/** Симпсон по [a, b]; концы берутся чуть внутри — на ступеньке (ключ «стоп») значение со своей стороны. */
const simpson = (f: (x: number) => number, a: number, b: number) => {
  if (b <= a) return 0;
  const e = Math.min(1e-9, (b - a) / 4);
  return ((b - a) / 6) * (f(a + e) + 4 * f((a + b) / 2) + f(b - e));
};
/** Симпсон по [a, b] с разбивкой в точках `breaks` (моменты ключей: там кривая ломается или прыгает). */
function piece(f: (x: number) => number, a: number, b: number, breaks: readonly number[]): number {
  let sum = 0, x = a;
  for (const k of breaks) if (k > x && k < b) { sum += simpson(f, x, k); x = k; }
  return sum + simpson(f, x, b);
}

/** Накопленные таблицы по подписи кривой; самые старые выбрасываются. */
const tables = new Map<string, number[]>();
const MAX_TABLES = 256;

/**
 * ∫₀ᵘ f(x) dx. f — скорость в долях в момент x от начала владельца; breaks — моменты ключей (от начала, по возрастанию).
 * Для отрицательного u интеграл считается по той же кривой до начала. Таблица для u ≥ 0 растёт лениво.
 */
export function integrate(sig: string, f: (x: number) => number, u: number, breaks: readonly number[] = []): number {
  if (u < 0) {
    let sum = 0;
    for (let right = 0; right > u;) {
      const left = Math.max(u, right - WARP_STEP);
      sum += piece(f, left, right, breaks);
      right = left;
    }
    return -sum;
  }
  if (u === 0) return 0;
  let cum = tables.get(sig);
  if (cum) { tables.delete(sig); tables.set(sig, cum); }
  else {
    cum = [0];
    tables.set(sig, cum);
    while (tables.size > MAX_TABLES) tables.delete(tables.keys().next().value as string);
  }
  const i = Math.floor(u / WARP_STEP);
  while (cum.length <= i) {
    const k = cum.length - 1;
    cum.push(cum[k]! + piece(f, k * WARP_STEP, (k + 1) * WARP_STEP, breaks));
  }
  return cum[i]! + piece(f, i * WARP_STEP, u, breaks);
}

/** Сбросить кэш таблиц (тесты). */
export function clearWarpCache() { tables.clear(); }

/* ───────────── Пересчёт кривых при смене режима ───────────── */

export type Handle = [number, number];
/** Ключ в секундах (время владельца) — без id; id и TimeRef выдаёт команда. */
export interface PlainKey {
  s: number;
  v: number;
  ease: 'linear' | 'hold' | 'bezier';
  in?: Handle;
  out?: Handle;
}

const HMAX = 10;

/**
 * Скорость → ремап. speed(x) — доля (1 = 100 %), R(x) — её интеграл (время источника, уже со стартом).
 * Ключи ремапа ставятся в моменты `times` (ключи скорости и края); отрезок — кубический Безье по значениям
 * и наклонам на концах (Эрмит): для линейной скорости это точно (квадратичная парабола), для плавной — приближение,
 * которое дробится пополам, пока ошибка больше `tol`.
 */
export function speedToRemap(times: number[], R: (x: number) => number, speed: (x: number) => number, tol = 1e-4): PlainKey[] {
  const pts = [...new Set(times.map((x) => +x.toFixed(9)))].sort((a, b) => a - b);
  const segs: { a: number; b: number; ra: number; rb: number; h?: [number, number] }[] = [];
  const seg = (a: number, b: number, depth: number) => {
    const ra = R(a), rb = R(b), len = b - a, dv = rb - ra;
    // наклоны у самых концов отрезка (скорость может прыгать на ключе со ступенькой)
    const eps = Math.min(1e-9, len * 1e-3);
    const sa = speed(a + eps), sb = speed(b - eps);
    const flat = Math.abs(dv) <= 1e-12 && Math.abs(sa) < 1e-9 && Math.abs(sb) < 1e-9;
    if (flat) { segs.push({ a, b, ra, rb }); return; }
    // Эрмит в нормированных координатах: x-ручки на 1/3 и 2/3, тогда x(s) = s
    const y1 = Math.abs(dv) > 1e-12 ? (sa * len) / (3 * dv) : NaN;
    const y2 = Math.abs(dv) > 1e-12 ? 1 - (sb * len) / (3 * dv) : NaN;
    const ok = Number.isFinite(y1) && Number.isFinite(y2) && Math.abs(y1) <= HMAX && Math.abs(y2) <= HMAX;
    let err = 0;
    if (ok) {
      for (const q of [0.25, 0.5, 0.75]) {
        const m = 1 - q, y = 3 * m * m * q * y1 + 3 * m * q * q * y2 + q * q * q;
        err = Math.max(err, Math.abs(ra + dv * y - R(a + len * q)));
      }
    }
    if ((!ok || err > tol) && depth < 6 && len > 1e-3) {
      const mid = a + len / 2;
      seg(a, mid, depth + 1);
      seg(mid, b, depth + 1);
      return;
    }
    const linear = ok && Math.abs(y1 - 1 / 3) < 1e-9 && Math.abs(y2 - 2 / 3) < 1e-9;
    segs.push(ok && !linear ? { a, b, ra, rb, h: [y1, y2] } : { a, b, ra, rb });
  };
  for (let i = 0; i + 1 < pts.length; i++) seg(pts[i]!, pts[i + 1]!, 0);
  const keys: PlainKey[] = [];
  let prevIn: Handle | undefined;
  for (const g of segs) {
    const k: PlainKey = g.h ? { s: g.a, v: g.ra, ease: 'bezier', out: [1 / 3, g.h[0]] } : { s: g.a, v: g.ra, ease: 'linear' };
    if (prevIn) k.in = prevIn;
    keys.push(k);
    prevIn = g.h ? [2 / 3, g.h[1]] : undefined;
  }
  const last = segs[segs.length - 1];
  if (last) keys.push(prevIn ? { s: last.b, v: last.rb, ease: 'linear', in: prevIn } : { s: last.b, v: last.rb, ease: 'linear' });
  else if (pts.length) keys.push({ s: pts[0]!, v: R(pts[0]!), ease: 'linear' });
  return keys;
}

/**
 * Ремап → скорость. R(x) — время источника. Прямой отрезок ремапа — постоянная скорость (ключ «стоп»), точно;
 * плавный — несколько линейных ключей по производной (приближение).
 */
export function remapToSpeed(keys: { s: number; v: number; ease: string }[], R: (x: number) => number): PlainKey[] {
  const ks = [...keys].sort((a, b) => a.s - b.s);
  if (ks.length < 2) return [{ s: ks[0]?.s ?? 0, v: 0, ease: 'hold' }];
  const out: PlainKey[] = [];
  const d = (x: number, h: number) => (R(x + h) - R(x - h)) / (2 * h);
  for (let i = 0; i + 1 < ks.length; i++) {
    const a = ks[i]!, b = ks[i + 1]!, len = b.s - a.s;
    if (len <= 0) continue;
    if (a.ease === 'hold') { out.push({ s: a.s, v: 0, ease: 'hold' }); continue; }
    if (a.ease === 'linear') { out.push({ s: a.s, v: (b.v - a.v) / len, ease: 'hold' }); continue; }
    const n = 8, h = Math.min(1e-4, len / 1000);
    for (let j = 0; j < n; j++) {
      const x = a.s + (len * j) / n;
      out.push({ s: x, v: d(j === 0 ? x + 2 * h : x, h), ease: 'linear' });
    }
    // последний линейный отрезок дотягиваем до наклона у самого конца
    out.push({ s: b.s - len / 1000, v: d(b.s - 2 * h, h), ease: 'hold' });
  }
  // после последнего ключа ремап стоит — скорость 0
  out.push({ s: ks[ks.length - 1]!.s, v: 0, ease: 'hold' });
  return out;
}
