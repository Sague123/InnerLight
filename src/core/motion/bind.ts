/**
 * Привязка импульсов к времени через ОБЩИЙ механизм анимации проекта — ключи параметра с `TimeRef` (`{s}` / `{beat}` / `{marker, offset}`),
 * а не через скрытые часы эффекта. Здесь — только генераторы ключей (чистые функции) и крошечный вычислитель линейных ключей для тестов;
 * в проекте ключи применяются командой `setKeys` (один Undo), значения считает `evaluateParam`.
 *
 * Модель «возраст удара»: параметр `time` эффекта (Shake impact, Zoom Punch) = секунды с последнего удара. Ключи строят «пилу»:
 * возраст растёт линейно со временем, в момент удара падает до 0. Ключи должны быть с ЛИНЕЙНОЙ интерполяцией между ними.
 * До первого удара возраст отрицателен (−lead) → эффект выключен; после последнего — держится на `tail` (удар давно затух).
 */
export type TimeRef = { s: number } | { beat: number } | { marker: string; offset: number };
export interface Key { time: TimeRef; v: number }

/** Якорь удара: метка проекта (время метки `at` нужно только для расчёта «пилы» — само время ключа остаётся ссылкой на метку) или секунды. */
export type Anchor = { marker: string; at: number } | { s: number };
const atOf = (a: Anchor): number => ('marker' in a ? a.at : a.s);
/** Ссылка на момент «якорь + offset с»: метка остаётся меткой (смена метки двигает все ключи), секунды — секундами. */
export const refAt = (a: Anchor, offset: number): TimeRef => ('marker' in a ? { marker: a.marker, offset } : { s: a.s + offset });

export interface AgeOpts {
  /** Сколько секунд до первого удара возраст остаётся отрицательным (по умолчанию 1). */
  lead?: number;
  /** Максимальный возраст после удара: дальше эффект уже затух (по умолчанию 4 с — хватает decay до ≈ 0.6 с). */
  tail?: number;
  /** Ширина «сброса» возраста в 0, с (по умолчанию 1 мс — меньше кадра на любом fps). */
  eps?: number;
}
/** Ключи параметра `time` (возраст) для набора ударов. Удары должны идти по возрастанию времени и отстоять друг от друга больше `eps`. */
export function ageKeys(hits: Anchor[], o: AgeOpts = {}): Key[] {
  const lead = o.lead ?? 1, tail = o.tail ?? 4, eps = o.eps ?? 0.001, keys: Key[] = [];
  hits.forEach((h, i) => {
    const next = hits[i + 1], gap = next ? atOf(next) - atOf(h) : Infinity;
    if (!(gap > 2 * eps)) throw new Error('удары ближе 2·eps друг к другу');
    if (i === 0) keys.push({ time: refAt(h, -lead), v: -lead });
    keys.push({ time: refAt(h, 0), v: 0 });
    const top = Math.min(tail, gap - eps);
    keys.push({ time: refAt(h, top), v: top });
    if (next && top < gap - eps) keys.push({ time: refAt(next, -eps), v: top });     // держим возраст до сброса
    else if (next) keys.push({ time: refAt(next, -eps), v: gap - eps });
  });
  return dedupe(keys);
}

/** «Колокол» одного параметра вокруг удара: 0 → peak за `attack` до удара/после, потом → 0 за `release` (сглаженный: 7 ключей по S-кривой). */
export function bellKeys(hit: Anchor, o: { peak: number; attack: number; release: number; lead?: number }): Key[] {
  const sm = (x: number) => x * x * (3 - 2 * x), keys: Key[] = [];
  for (let i = 0; i <= 3; i++) keys.push({ time: refAt(hit, -o.attack * (1 - i / 3)), v: o.peak * sm(i / 3) });
  for (let i = 1; i <= 3; i++) keys.push({ time: refAt(hit, o.release * (i / 3)), v: o.peak * (1 - sm(i / 3)) });
  return [{ time: refAt(hit, -o.attack - (o.lead ?? 0.5)), v: 0 }, ...keys].filter((k, i) => i === 0 || k.time !== keys[0]!.time);
}

/** Огибающая «пик в момент удара»: мгновенно до peak, спад за release (для параметров, которые должны бить в кадре события). */
export function hitKeys(hit: Anchor, o: { peak: number; release: number; steps?: number }): Key[] {
  const n = o.steps ?? 6, keys: Key[] = [{ time: refAt(hit, -0.001), v: 0 }, { time: refAt(hit, 0), v: o.peak }];
  for (let i = 1; i <= n; i++) { const u = i / n; keys.push({ time: refAt(hit, o.release * u), v: o.peak * Math.exp(-3 * u) * (1 - u) }); }
  return keys;
}

function dedupe(keys: Key[]): Key[] {
  const out: Key[] = [];
  for (const k of keys) { const p = out[out.length - 1]; if (p && JSON.stringify(p.time) === JSON.stringify(k.time) && p.v === k.v) continue; out.push(k); }
  return out;
}

/** Выражение возраста для ОДНОГО удара без ключей: `t − marker("имя")` (оно считается `evaluateParam`; до метки отрицательно). */
export const ageExpr = (markerName: string): string => `t - marker("${markerName.replace(/"/g, '')}")`;

/** Вычислитель линейных ключей для тестов: тот же результат, что у ключей с linear-интерполяцией проекта. `resolve` — TimeRef → секунды (`resolveTime`). */
export function evalKeys(keys: Key[], t: number, resolve: (r: TimeRef) => number): number {
  const ks = keys.map((k) => ({ s: resolve(k.time), v: k.v })).sort((a, b) => a.s - b.s);
  if (t <= ks[0]!.s) return ks[0]!.v;
  if (t >= ks[ks.length - 1]!.s) return ks[ks.length - 1]!.v;
  let i = 0; while (ks[i + 1]!.s <= t) i++;
  const a = ks[i]!, b = ks[i + 1]!;
  return b.s > a.s ? a.v + ((b.v - a.v) * (t - a.s)) / (b.s - a.s) : b.v;
}
