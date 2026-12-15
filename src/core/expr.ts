/**
 * Выражения на параметрах — маленький язык формул без eval и без доступа к чему-либо, кроме переданных чисел.
 *
 *   value + sin(t * 2) * 0.1          — покачивание вокруг текущего значения
 *   value * (1 + pulse(0.2) * 0.3)    — толчок на каждую долю
 *   [value[0], value[1] + kick(0.15), value[2]]
 *   lerp(0, 5, smoothstep(0, 2, local))
 *
 * Значения — числа и векторы (массивы чисел); арифметика над векторами поэлементная.
 * Переменные: value, t (= time), local, dur, progress, beat, bar, bpm, fps, seed.
 * Функции — в FUNCS ниже. Ошибка в выражении не роняет кадр: параметр берёт значение без выражения.
 */

export type ExprValue = number | number[];

export interface ExprScope {
  value: ExprValue;
  /** Время клипа, с (в замедленном шоте — время сцены). */
  t: number;
  /** Реальное время трека, с: по нему идут доли и удары, чтобы реакции на звук не уплывали в слоумо. По умолчанию = t. */
  real?: number;
  /** Время внутри шота и длина шота, с. */
  local: number;
  dur: number;
  bpm: number;
  downbeat: number;
  beatsPerBar: number;
  fps: number;
  seed: number;
  /** Моменты событий (доли с делением, удары, метки), отсортированы. */
  events(kind: 'beat' | 'kick' | 'snare' | 'hat' | 'bass', division: number): number[];
  /** Время метки по имени или id; NaN, если нет. */
  marker(name: string): number;
  noise(x: number, seed: number): number;
}

export class ExprError extends Error {
  constructor(message: string, readonly pos: number) {
    super(message);
    this.name = 'ExprError';
  }
}

/* ───────────── Лексер ───────────── */

type Tok = { k: 'num'; v: number; p: number } | { k: 'id'; v: string; p: number } | { k: 'str'; v: string; p: number } | { k: 'op'; v: string; p: number } | { k: 'end'; p: number };

const OPS = ['**', '<=', '>=', '==', '!=', '&&', '||', '+', '-', '*', '/', '%', '^', '<', '>', '!', '?', ':', '(', ')', '[', ']', ','];

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new ExprError(`непонятное число`, i);
      out.push({ k: 'num', v: Number(m[0]), p: i });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ k: 'id', v: m[0], p: i });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new ExprError('не закрыта кавычка', i);
      out.push({ k: 'str', v: src.slice(i + 1, end), p: i });
      i = end + 1;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`лишний символ «${c}»`, i);
    out.push({ k: 'op', v: op, p: i });
    i += op.length;
  }
  out.push({ k: 'end', p: src.length });
  return out;
}

/* ───────────── Разбор (Pratt) ───────────── */

type Node =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'var'; name: string; p: number }
  | { t: 'arr'; items: Node[] }
  | { t: 'un'; op: string; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'cond'; c: Node; a: Node; b: Node }
  | { t: 'idx'; a: Node; i: Node }
  | { t: 'call'; name: string; args: Node[]; p: number };

const BIN: Record<string, [number, 'l' | 'r']> = {
  '||': [1, 'l'], '&&': [2, 'l'],
  '==': [3, 'l'], '!=': [3, 'l'], '<': [4, 'l'], '>': [4, 'l'], '<=': [4, 'l'], '>=': [4, 'l'],
  '+': [5, 'l'], '-': [5, 'l'], '*': [6, 'l'], '/': [6, 'l'], '%': [6, 'l'], '^': [8, 'r'], '**': [8, 'r'],
};
const MAX_NODES = 800;

function parse(src: string): Node {
  const toks = lex(src);
  let i = 0, nodes = 0;
  const peek = () => toks[i]!;
  const next = () => toks[i++]!;
  const isOp = (v: string) => { const t = peek(); return t.k === 'op' && t.v === v; };
  const expect = (v: string) => { const t = next(); if (t.k !== 'op' || t.v !== v) throw new ExprError(`ожидалось «${v}»`, t.p); };
  const mk = <N extends Node>(n: N): N => { if (++nodes > MAX_NODES) throw new ExprError('слишком длинное выражение', 0); return n; };

  const primary = (): Node => {
    const tk = next();
    if (tk.k === 'num') return mk({ t: 'num', v: tk.v });
    if (tk.k === 'str') return mk({ t: 'str', v: tk.v });
    if (tk.k === 'id') {
      if (isOp('(')) {
        next();
        const args: Node[] = [];
        if (!isOp(')')) { do args.push(expr(0)); while (isOp(',') && next()); }
        expect(')');
        if (!(tk.v in FUNCS)) throw new ExprError(`нет функции ${tk.v}()`, tk.p);
        return mk({ t: 'call', name: tk.v, args, p: tk.p });
      }
      if (!VARS.has(tk.v)) throw new ExprError(`нет переменной ${tk.v}`, tk.p);
      return mk({ t: 'var', name: tk.v, p: tk.p });
    }
    if (tk.k === 'op' && tk.v === '(') { const e = expr(0); expect(')'); return e; }
    if (tk.k === 'op' && tk.v === '[') {
      const items: Node[] = [];
      if (!isOp(']')) { do items.push(expr(0)); while (isOp(',') && next()); }
      expect(']');
      return mk({ t: 'arr', items });
    }
    if (tk.k === 'op' && (tk.v === '-' || tk.v === '+' || tk.v === '!')) return mk({ t: 'un', op: tk.v, a: expr(7) });
    throw new ExprError(tk.k === 'end' ? 'выражение оборвалось' : 'неожиданный символ', tk.p);
  };

  const postfix = (): Node => {
    let n = primary();
    while (isOp('[')) { next(); const ix = expr(0); expect(']'); n = mk({ t: 'idx', a: n, i: ix }); }
    return n;
  };

  function expr(minPrec: number): Node {
    let left = postfix();
    for (;;) {
      const tk = peek();
      if (tk.k !== 'op') break;
      if (tk.v === '?' && minPrec === 0) {
        next();
        const a = expr(0); expect(':'); const b = expr(0);
        left = mk({ t: 'cond', c: left, a, b });
        continue;
      }
      const info = BIN[tk.v];
      if (!info || info[0] < minPrec) break;
      next();
      left = mk({ t: 'bin', op: tk.v, a: left, b: expr(info[1] === 'l' ? info[0] + 1 : info[0]) });
    }
    return left;
  }

  const root = expr(0);
  if (peek().k !== 'end') throw new ExprError('лишнее в конце', peek().p);
  return root;
}

/* ───────────── Вычисление ───────────── */

type V = ExprValue | string;
const num = (x: V, what: string): number => {
  if (typeof x === 'number') return x;
  if (Array.isArray(x)) return x[0] ?? 0;
  throw new Error(`${what}: ожидалось число`);
};
const zip = (a: ExprValue, b: ExprValue, f: (x: number, y: number) => number): ExprValue => {
  if (typeof a === 'number' && typeof b === 'number') return f(a, b);
  const n = Math.max(Array.isArray(a) ? a.length : 1, Array.isArray(b) ? b.length : 1);
  const at = (v: ExprValue, i: number) => (Array.isArray(v) ? v[i] ?? 0 : v);
  return Array.from({ length: n }, (_, i) => f(at(a, i), at(b, i)));
};
const map = (a: ExprValue, f: (x: number) => number): ExprValue => (Array.isArray(a) ? a.map(f) : f(a));
const vec = (x: V): ExprValue => { if (typeof x === 'string') throw new Error('строка вместо числа'); return x; };

const beatPos = (s: ExprScope, t: number) => (t - s.downbeat) / (60 / s.bpm);
/** Огибающая от последнего события: 1 в момент удара, затем спад exp(-dt/release). */
function envelope(times: number[], t: number, release: number): number {
  let lo = 0, hi = times.length - 1, last = -Infinity;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (times[m]! <= t) { last = times[m]!; lo = m + 1; } else hi = m - 1; }
  return Number.isFinite(last) ? Math.exp(-(t - last) / Math.max(1e-4, release)) : 0;
}

type Fn = (s: ExprScope, a: V[]) => V;
const m1 = (f: (x: number) => number): Fn => (_s, a) => map(vec(a[0] ?? 0), f);
const FUNCS: Record<string, Fn> = {
  sin: m1(Math.sin), cos: m1(Math.cos), tan: m1(Math.tan), asin: m1(Math.asin), acos: m1(Math.acos), atan: m1(Math.atan),
  abs: m1(Math.abs), sign: m1(Math.sign), floor: m1(Math.floor), ceil: m1(Math.ceil), round: m1(Math.round),
  fract: m1((x) => x - Math.floor(x)), sqrt: m1(Math.sqrt), exp: m1(Math.exp), log: m1(Math.log),
  rad: m1((x) => (x * Math.PI) / 180), deg: m1((x) => (x * 180) / Math.PI),
  atan2: (_s, a) => zip(vec(a[0] ?? 0), vec(a[1] ?? 0), Math.atan2),
  pow: (_s, a) => zip(vec(a[0] ?? 0), vec(a[1] ?? 0), Math.pow),
  mod: (_s, a) => zip(vec(a[0] ?? 0), vec(a[1] ?? 1), (x, y) => x - y * Math.floor(x / y)),
  min: (_s, a) => a.map(vec).reduce((x, y) => zip(x, y, Math.min)),
  max: (_s, a) => a.map(vec).reduce((x, y) => zip(x, y, Math.max)),
  clamp: (_s, a) => zip(zip(vec(a[0] ?? 0), vec(a[1] ?? 0), Math.max), vec(a[2] ?? 1), Math.min),
  lerp: (_s, a) => { const u = num(a[2] ?? 0, 'lerp'); return zip(vec(a[0] ?? 0), vec(a[1] ?? 0), (x, y) => x + (y - x) * u); },
  mix: (s, a) => FUNCS.lerp!(s, a),
  step: (_s, a) => zip(vec(a[0] ?? 0), vec(a[1] ?? 0), (e, x) => (x < e ? 0 : 1)),
  smoothstep: (_s, a) => {
    const e0 = num(a[0] ?? 0, 'smoothstep'), e1 = num(a[1] ?? 1, 'smoothstep');
    return map(vec(a[2] ?? 0), (x) => { const u = Math.min(1, Math.max(0, (x - e0) / (e1 - e0 || 1))); return u * u * (3 - 2 * u); });
  },
  /** linear(x, x0, x1, y0, y1) — как в After Effects: перевод диапазона с ограничением. */
  linear: (_s, a) => {
    const x = num(a[0] ?? 0, 'linear'), x0 = num(a[1] ?? 0, 'linear'), x1 = num(a[2] ?? 1, 'linear');
    const u = Math.min(1, Math.max(0, (x - x0) / (x1 - x0 || 1)));
    return zip(vec(a[3] ?? 0), vec(a[4] ?? 1), (y0, y1) => y0 + (y1 - y0) * u);
  },
  vec: (_s, a) => a.map((x) => num(x, 'vec')),
  len: (_s, a) => { const v = vec(a[0] ?? 0); return Array.isArray(v) ? Math.hypot(...v) : Math.abs(v); },
  /** noise(x[, salt]) — гладкий шум в [-1, 1], детерминирован от сида клипа. */
  noise: (s, a) => { const salt = num(a[1] ?? 0, 'noise'); return map(vec(a[0] ?? 0), (x) => s.noise(x, s.seed + salt * 101)); },
  /** wiggle(freq, amp) — value + шум по каждой оси. */
  wiggle: (s, a) => {
    const f = num(a[0] ?? 1, 'wiggle'), amp = num(a[1] ?? 0.1, 'wiggle');
    return Array.isArray(s.value) ? s.value.map((x, i) => x + s.noise(s.t * f, s.seed + 13 * (i + 1)) * amp) : s.value + s.noise(s.t * f, s.seed + 13) * amp;
  },
  /** random([salt]) — постоянное случайное число 0…1 для этого параметра. */
  random: (s, a) => { const x = Math.sin((s.seed + num(a[0] ?? 0, 'random') * 7.13) * 12.9898) * 43758.5453; return x - Math.floor(x); },
  /** pulse(release[, division]) — 1 на каждой доле и спад; division 0.5 — восьмые, 2 — через долю. */
  pulse: (s, a) => envelope(s.events('beat', num(a[1] ?? 1, 'pulse')), s.real ?? s.t, num(a[0] ?? 0.2, 'pulse')),
  kick: (s, a) => envelope(s.events('kick', 1), s.real ?? s.t, num(a[0] ?? 0.2, 'kick')),
  snare: (s, a) => envelope(s.events('snare', 1), s.real ?? s.t, num(a[0] ?? 0.2, 'snare')),
  hat: (s, a) => envelope(s.events('hat', 1), s.real ?? s.t, num(a[0] ?? 0.1, 'hat')),
  bass: (s, a) => envelope(s.events('bass', 1), s.real ?? s.t, num(a[0] ?? 0.25, 'bass')),
  /** marker("имя") — время метки, с. */
  marker: (s, a) => { const n = a[0]; if (typeof n !== 'string') throw new Error('marker("имя")'); return s.marker(n); },
};
const VARS = new Set(['value', 't', 'time', 'local', 'dur', 'progress', 'beat', 'bar', 'bpm', 'fps', 'seed', 'PI']);

function run(n: Node, s: ExprScope): V {
  switch (n.t) {
    case 'num': return n.v;
    case 'str': return n.v;
    case 'arr': return n.items.map((x) => num(run(x, s), 'элемент вектора'));
    case 'var':
      switch (n.name) {
        case 'value': return s.value;
        case 't': case 'time': return s.t;
        case 'local': return s.local;
        case 'dur': return s.dur;
        case 'progress': return s.dur > 0 ? s.local / s.dur : 0;
        case 'beat': return beatPos(s, s.real ?? s.t);
        case 'bar': return beatPos(s, s.real ?? s.t) / s.beatsPerBar;
        case 'bpm': return s.bpm;
        case 'fps': return s.fps;
        case 'seed': return s.seed;
        default: return Math.PI;
      }
    case 'idx': {
      const a = vec(run(n.a, s)), i = Math.floor(num(run(n.i, s), 'индекс'));
      return Array.isArray(a) ? a[i] ?? 0 : i === 0 ? a : 0;
    }
    case 'un': {
      const a = vec(run(n.a, s));
      return n.op === '-' ? map(a, (x) => -x) : n.op === '!' ? map(a, (x) => (x ? 0 : 1)) : a;
    }
    case 'cond': return num(run(n.c, s), 'условие') ? run(n.a, s) : run(n.b, s);
    case 'call': return FUNCS[n.name]!(s, n.args.map((x) => run(x, s)));
    case 'bin': {
      if (n.op === '&&') return num(run(n.a, s), '&&') ? (num(run(n.b, s), '&&') ? 1 : 0) : 0;
      if (n.op === '||') return num(run(n.a, s), '||') || num(run(n.b, s), '||') ? 1 : 0;
      const a = vec(run(n.a, s)), b = vec(run(n.b, s));
      switch (n.op) {
        case '+': return zip(a, b, (x, y) => x + y);
        case '-': return zip(a, b, (x, y) => x - y);
        case '*': return zip(a, b, (x, y) => x * y);
        case '/': return zip(a, b, (x, y) => x / y);
        case '%': return zip(a, b, (x, y) => x - y * Math.floor(x / y));
        case '^': case '**': return zip(a, b, Math.pow);
        case '<': return num(a, '<') < num(b, '<') ? 1 : 0;
        case '>': return num(a, '>') > num(b, '>') ? 1 : 0;
        case '<=': return num(a, '<=') <= num(b, '<=') ? 1 : 0;
        case '>=': return num(a, '>=') >= num(b, '>=') ? 1 : 0;
        case '==': return num(a, '==') === num(b, '==') ? 1 : 0;
        default: return num(a, '!=') !== num(b, '!=') ? 1 : 0;
      }
    }
  }
}

/* ───────────── API ───────────── */

const cache = new Map<string, Node | ExprError>();
function compiled(src: string): Node {
  let c = cache.get(src);
  if (!c) {
    try { c = parse(src); } catch (e) { c = e instanceof ExprError ? e : new ExprError(String(e), 0); }
    if (cache.size > 2000) cache.clear();
    cache.set(src, c);
  }
  if (c instanceof ExprError) throw c;
  return c;
}

/** Ошибка синтаксиса или null. */
export function checkExpr(src: string): string | null {
  try { compiled(src); return null; } catch (e) { return e instanceof ExprError ? `${e.message} (символ ${e.pos + 1})` : String(e); }
}

/**
 * Вычислить выражение. Результат приводится к форме value: число → число;
 * вектор длины n → вектор длины n (число размножается по осям).
 * Бросает ошибку, если выражение неверно или дало не число.
 */
export function evalExpr(src: string, scope: ExprScope): ExprValue {
  const r = run(compiled(src), scope);
  if (typeof r === 'string') throw new Error('выражение дало строку');
  const want = scope.value;
  const out: ExprValue = Array.isArray(want)
    ? (Array.isArray(r) ? want.map((_, i) => r[i] ?? 0) : want.map(() => r))
    : Array.isArray(r) ? r[0] ?? 0 : r;
  if (Array.isArray(out) ? !out.every(Number.isFinite) : !Number.isFinite(out)) throw new Error('выражение дало не число');
  return out;
}

/** Имена для подсказок в редакторе выражения. */
export const EXPR_NAMES = { vars: [...VARS], funcs: Object.keys(FUNCS) };
