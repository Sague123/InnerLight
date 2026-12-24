/**
 * Частицы: детерминированная симуляция слоя «Частицы» с фиксированным шагом и кэшем снимков по шоту.
 *
 * Состояние в момент t зависит только от документа и t: симуляция всегда идёт от начала шота (минус прогрев)
 * шагами DT, а между шагами позиция досчитывается без изменения состояния. Поэтому скраб назад, вперёд
 * и проигрывание дают одинаковые кадры. Снимки каждые SNAP шагов делают скраб быстрым.
 *
 * Модули стека применяются в порядке стека (как в Niagara): спавн, форма и начальные параметры — при рождении,
 * силы — каждый шаг, «За время жизни» и «Отрисовка» — при выдаче кадра.
 *
 * Окно эмиттера (start / duration / loop, время сцены от начала шота): рождение идёт, пока возраст эмиттера
 * a = время сцены − (начало шота + start) лежит в [−prewarm, duration) (duration = 0 — без конца; loop — всегда),
 * вспышка «start» — в начале эмиттера и каждого цикла. При start > 0 до начала эмиттера частиц не видно
 * (прогрев идёт скрыто). Значения по умолчанию (0, 0, нет) дают прежнее поведение — старые проекты не меняются.
 * Эмиттер внутри выключенной системы частиц (родитель типа particleSystem) не даёт кадра.
 */
import { eventTimes, evalContext, evaluateParam, sceneRef, strHash, type EvalContext, type SceneRef } from './evaluate.js';
import { getSpec } from './registry.js';
import { SHAPE_PX_PER_M } from './shape.js';
import type { InstanceT, LayerT, ParamT, ProjectDoc, ValueT } from './schema.js';

export const DT = 1 / 60;
const SNAP = 15;
/** Поля частицы: x y z vx vy vz age life size r g b rnd */
const S = 13;
const MAX_SNAP_BYTES = 256 * 1024 * 1024;

export interface ParticleState { step: number; n: number; acc: number; rng: number; data: Float32Array }

export interface ParticleFrame {
  count: number;
  /** xyz на частицу */
  positions: Float32Array;
  /** xyz скорости на частицу (для растяжения) */
  velocities: Float32Array;
  /** rgba на частицу */
  colors: Float32Array;
  sizes: Float32Array;
  mode: 'sprite' | 'streak' | 'mesh';
  blend: 'add' | 'alpha';
  softness: number;
  stretch: number;
}

/** Точки формы «Текст» в координатах слоя-источника (x y z подряд). Даёт рендер — ядро не знает про шрифты. */
export type TextPoints = (layer: LayerT) => Float32Array | null;

/** Окно эмиттера во времени сцены: начало E, прогрев, длительность (0 — без конца), цикл. */
interface Window {
  E: number; pre: number; dur: number; loop: boolean;
  /** Композиция: сдвиг её времени до времени исходного клипа (фаза завихрений) и идёт ли она 1:1 (шаг — ровно DT, без ошибок округления). */
  phase: number; even: boolean;
}

interface Entry { sig: string; t0: number; snaps: ParticleState[]; work: ParticleState | null; out: ParticleFrame | null; bytes: number }

const num = (v: ValueT | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const vec = (v: ValueT | undefined, d: [number, number, number]): [number, number, number] => (Array.isArray(v) && v.length === 3 ? (v as [number, number, number]) : d);
const hex = (v: ValueT | undefined, d: string) => {
  const s = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : d;
  return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255) as [number, number, number];
};

/** mulberry32: следующее состояние и число 0…1. */
function rnd(st: ParticleState): number {
  let x = (st.rng = (st.rng + 0x6d2b79f5) | 0);
  x = Math.imul(x ^ (x >>> 15), x | 1);
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}

const clone = (s: ParticleState): ParticleState => ({ step: s.step, n: s.n, acc: s.acc, rng: s.rng, data: s.data.slice(0, Math.max(S, s.n * S)) });

/** Поворот вектора на углы в градусах (порядок YXZ, как у слоёв). */
function rotate(v: [number, number, number], r: [number, number, number]): [number, number, number] {
  if (!r[0] && !r[1] && !r[2]) return v;
  const [ax, ay, az] = r.map((x) => (x * Math.PI) / 180) as [number, number, number];
  let [x, y, z] = v;
  // Z
  let c = Math.cos(az), s = Math.sin(az);
  [x, y] = [x * c - y * s, x * s + y * c];
  // X
  c = Math.cos(ax); s = Math.sin(ax);
  [y, z] = [y * c - z * s, y * s + z * c];
  // Y
  c = Math.cos(ay); s = Math.sin(ay);
  [x, z] = [x * c + z * s, -x * s + z * c];
  return [x, y, z];
}

/** Параметры модуля (или слоя) в момент t: значения с ключами, поведениями и выражениями; по умолчанию — из реестра. */
function paramsAt(ctx: EvalContext, kind: 'layer' | 'module', type: string, params: Record<string, ParamT>, t: number, base: string, real = t): Record<string, ValueT> {
  const spec = getSpec(kind, type);
  const out: Record<string, ValueT> = {};
  for (const [k, ps] of Object.entries(spec?.params ?? {})) {
    const p = params[k];
    out[k] = p ? evaluateParam(ctx, p, t, `${base}/params/${k}`, real) : (ps.default as ValueT);
  }
  return out;
}

/**
 * Время сцены шота для частиц: в шоте — по его «Времени» (слоумо, стоп-кадр); до начала (разгон) — обычным ходом.
 * Симуляция идёт шагами реального времени, а шаг сцены = разница времени сцены (назад частицы не летят — стоят).
 */
function sceneClock(scene: SceneRef): (t: number) => number {
  const { start } = scene, s0 = scene.clock(start);
  return (t) => (t < start ? s0 + (t - start) : scene.clock(t));
}

/** Сколько начал эмиттера (или его циклов) попало в возраст [a, b): без цикла — только 0, с циклом — k · duration. */
export function cycleStarts(a: number, b: number, win: Pick<Window, 'dur' | 'loop'>): number {
  if (!(b > a)) return 0;
  if (!win.loop || win.dur <= 0) return a <= 0 && 0 < b ? 1 : 0;
  // целые k с a ≤ k·dur < b; малый допуск, чтобы граница шага не теряла и не дублировала цикл
  const eps = 1e-9;
  return Math.max(0, Math.ceil((b - eps) / win.dur) - Math.ceil((a - eps) / win.dur));
}

/** Всё, от чего зависит время сцены: шот и слои-композиции по пути экземпляров. */
function chainSig(doc: ProjectDoc, sceneId: string): unknown[] {
  const [shotId, ...path] = sceneId.split('/');
  const shot = doc.shots.find((s) => s.id === shotId);
  const out: unknown[] = [shot?.params, shot?.comp ?? 0];
  let layers = shot?.comp ? doc.compositions.find((c) => c.id === shot.comp)?.layers : shot?.layers;
  for (const id of path) {
    const l = layers?.find((x) => x.id === id), comp = doc.compositions.find((c) => `comp:${c.id}` === l?.source);
    out.push([l?.params, l?.localRange, l?.localOrigin, l?.source, comp?.duration, comp?.origin]);
    layers = comp?.layers;
  }
  return out;
}

/**
 * Слой-источник формы «Текст» по значению параметра source: id, иначе имя; пустое — первый текстовый слой сцены
 * (сначала 3D). Общий разбор для симуляции и инспектора.
 */
export function particleTextSource<L extends { id: string; name: string; type: string }>(layers: readonly L[], name: string): L | undefined {
  if (!name) return layers.find((l) => l.type === 'text3d') ?? layers.find((l) => l.type === 'text2d');
  return layers.find((l) => l.id === name) ?? layers.find((l) => l.name === name);
}

export class ParticleSim {
  #entries = new Map<string, Entry>();

  /** Сбросить кэш (например, при закрытии проекта). */
  clear() { this.#entries.clear(); }

  /** Кадр частиц слоя в момент t или null, если слоя нет или t раньше старта. sceneId — шот или путь экземпляров 'шот/слой/…'. */
  frame(doc: ProjectDoc, sceneId: string, layerId: string, t: number, textPoints?: TextPoints): ParticleFrame | null {
    const ctx = evalContext(doc);
    const scene = sceneRef(ctx, sceneId);
    const layer = scene?.layers.find((l) => l.id === layerId);
    if (!scene || !layer || layer.type !== 'emitter') return null;
    const system = layer.parent ? scene.layers.find((l) => l.id === layer.parent) : undefined;
    if (system?.type === 'particleSystem' && !system.enabled) return null;
    const { start, end } = scene;
    const prewarm = num(layer.params.prewarm?.value, 0);
    const emStart = Math.max(0, num(layer.params.start?.value, 0));
    const t0 = start - prewarm;
    const src = this.#source(scene.layers, layer);
    const key = `${sceneId}/${layerId}`;
    const sig = JSON.stringify([layer, src, start, end, chainSig(doc, sceneId), doc.grid, doc.comp.seed, doc.markers, doc.audio.map((a) => [a.id, a.offset, a.in, a.dur, a.analysis?.onsets.kick.length, a.analysis?.onsets.snare.length, a.analysis?.onsets.hat.length, a.analysis?.onsets.bass?.length])]);
    let e = this.#entries.get(key);
    if (!e || e.sig !== sig) {
      e = { sig, t0, snaps: [], work: null, out: null, bytes: 0 };
      this.#entries.set(key, e);
      this.#trim();
    }
    if (t < t0) return null;
    const k = Math.floor((t - t0) / DT + 1e-7);
    const clock = sceneClock(scene);
    const win: Window = { E: clock(start) + emStart, pre: prewarm, dur: Math.max(0, num(layer.params.duration?.value, 0)), loop: layer.params.loop?.value === true, phase: scene.comp?.origin?.time ?? 0, even: scene.comp !== null && scene.shift !== null };
    // эмиттер с отложенным началом не виден до своего начала (а прогрев идёт скрыто)
    if (emStart > 0 && clock(t) < win.E) return null;
    const base = `${scene.base}/layers/${layerId}`;
    const maxN = Math.max(1, Math.min(500000, Math.floor(num(layer.params.maxParticles?.value, 20000))));
    // откуда продолжать: рабочее состояние (проигрывание) или ближайший снимок не позже k (скраб)
    let st = e.work && e.work.step <= k ? e.work : null;
    const snap = [...e.snaps].reverse().find((s) => s.step <= k);
    if (!st || (snap && snap.step > st.step)) st = snap ? clone(snap) : this.#initial(doc, layer, maxN);
    if (st.data.length < maxN * S) { const d = new Float32Array(maxN * S); d.set(st.data.subarray(0, st.n * S)); st.data = d; }
    while (st.step < k) {
      this.#step(ctx, doc, scene.layers, layer, base, st, t0, maxN, textPoints, src, clock, win);
      if (st.step % SNAP === 0 && !e.snaps.some((s) => s.step === st!.step)) {
        const c = clone(st);
        e.snaps.push(c);
        e.snaps.sort((a, b) => a.step - b.step);
        e.bytes += c.data.byteLength;
        this.#trim();
      }
    }
    e.work = st;
    return this.#output(ctx, layer, base, st, t, t0, e, clock);
  }

  /** Слой-источник формы «Текст» (по id или имени). */
  #source(layers: LayerT[], layer: LayerT): LayerT | undefined {
    const shape = layer.stack.find((i) => i.enabled && i.type === 'shape');
    const name = shape?.params.source?.value;
    if (shape?.params.kind?.value !== 'text' || typeof name !== 'string') return undefined;
    return particleTextSource(layers, name);
  }

  #initial(doc: ProjectDoc, layer: LayerT, maxN: number): ParticleState {
    const seed = (doc.comp.seed * 7919 + num(layer.params.seed?.value, 1) * 104729 + strHash(layer.id)) | 0;
    return { step: 0, n: 0, acc: 0, rng: seed, data: new Float32Array(maxN * S) };
  }

  #trim() {
    let total = 0;
    for (const e of this.#entries.values()) total += e.bytes;
    // старые снимки самых больших записей — первыми
    for (const e of [...this.#entries.values()].sort((a, b) => b.bytes - a.bytes)) {
      while (total > MAX_SNAP_BYTES && e.snaps.length > 1) {
        const s = e.snaps.splice(Math.floor(e.snaps.length / 2), 1)[0]!;
        e.bytes -= s.data.byteLength; total -= s.data.byteLength;
      }
    }
  }

  /** Один шаг: рождение новых частиц на отрезке (t, t + DT], силы, движение, смерть. */
  #step(ctx: EvalContext, doc: ProjectDoc, layers: LayerT[], layer: LayerT, base: string, st: ParticleState, t0: number, maxN: number, textPoints: TextPoints | undefined, src: LayerT | undefined, clock: (t: number) => number, win: Window) {
    // ta, tb — реальное время трека (залпы на удары); za — время сцены, dt — шаг сцены (0 в стоп-кадре)
    const ta = t0 + st.step * DT, tb = ta + DT;
    const za = clock(ta), dt = win.even ? tb - ta : Math.max(0, clock(tb) - za);
    // возраст эмиттера: рождение только в его окне
    const age = za - win.E;
    const active = age >= -win.pre - 1e-9 && (win.loop || win.dur <= 0 || age < win.dur);
    const mods = layer.stack.filter((i) => i.enabled && getSpec('module', i.type));
    const P = (i: InstanceT) => paramsAt(ctx, 'module', i.type, i.params, za, `${base}/stack/${i.id}`, ta);
    const L = paramsAt(ctx, 'layer', 'emitter', layer.params, za, base, ta);
    const d = st.data;

    // сколько родится
    let born = 0;
    for (const m of active ? mods : []) {
      if (m.type === 'spawnRate') {
        st.acc += Math.max(0, num(P(m).rate, 0)) * dt;
        const whole = Math.floor(st.acc);
        born += whole; st.acc -= whole;
      } else if (m.type === 'spawnBurst') {
        const p = P(m);
        const on = String(p.on ?? 'kick');
        let hits = 0;
        if (on === 'start') hits = cycleStarts(age, age + dt, win);
        else for (const x of eventTimes(ctx, on === 'times' ? { source: 'times', times: p.times } : { source: on })) if (x >= ta && x < tb) hits++;
        born += hits * Math.max(0, Math.floor(num(p.count, 0)));
      }
    }
    if (born > 0) {
      const shape = mods.find((m) => m.type === 'shape');
      const sp = shape ? P(shape) : { kind: 'point', size: [1, 1, 1] };
      const init = mods.find((m) => m.type === 'init');
      const ip = init ? P(init) : (paramsAt(ctx, 'module', 'init', {}, za, '', ta) as Record<string, ValueT>);
      const life = num(ip.life, 1.5), lifeVar = num(ip.lifeVar, 0.3), size = num(ip.size, 0.03), sizeVar = num(ip.sizeVar, 0.5);
      const speed = num(ip.speed, 1), speedVar = num(ip.speedVar, 0.5), spread = (num(ip.spread, 30) * Math.PI) / 180;
      const dir0 = vec(ip.direction, [0, 1, 0]);
      const color = hex(ip.color, '#FF9F43');
      const tangent = num(ip.tangent, 0);
      const epos = vec(L.position, [0, 0, 0]), erot = vec(L.rotation, [0, 0, 0]);
      const kind = String(sp.kind ?? 'point'), ssize = vec(sp.size, [1, 1, 1]);
      // форма «Текст»: точки слоя-источника в его позиции/повороте/масштабе на этот момент
      let pts: Float32Array | null = null, srcPos: [number, number, number] = [0, 0, 0], srcRot: [number, number, number] = [0, 0, 0], srcScale = 1;
      if (kind === 'text' && src && textPoints) {
        pts = textPoints(src);
        const sb = `${base.split('/layers/')[0]}/layers/${src.id}`;
        const q = paramsAt(ctx, 'layer', src.type, src.params, za, sb, ta);
        srcPos = vec(q.position, [0, 0, 0]); srcRot = vec(q.rotation, [0, 0, 0]); srcScale = num(q.scale, 1);
        // 2D-текст «в кадре» стоит в пикселях композиции: частицы — в метрах той же меркой, что у слоя «в 3D-сцене»
        if (src.type === 'text2d' && q.space !== 'scene') { srcPos = [srcPos[0] / SHAPE_PX_PER_M, srcPos[1] / SHAPE_PX_PER_M, 0]; srcRot = [0, 0, srcRot[2]]; }
      }
      // направление: базис вокруг dir для конуса
      const dl = Math.hypot(...dir0);
      const dir = dl > 1e-6 ? (dir0.map((x) => x / dl) as [number, number, number]) : null;
      for (let b = 0; b < born && st.n < maxN; b++) {
        const o = st.n * S;
        let p: [number, number, number];
        // место относительно центра формы до поворота — от него считается касательная скорость
        let local: [number, number, number] = [0, 0, 0];
        if (pts && pts.length >= 3) {
          const j = Math.floor(rnd(st) * (pts.length / 3)) * 3;
          local = [pts[j]! * srcScale, pts[j + 1]! * srcScale, pts[j + 2]! * srcScale];
          p = rotate(local, srcRot);
          p = [p[0] + srcPos[0], p[1] + srcPos[1], p[2] + srcPos[2]];
        } else {
          if (kind === 'box') p = [(rnd(st) - 0.5) * ssize[0], (rnd(st) - 0.5) * ssize[1], (rnd(st) - 0.5) * ssize[2]];
          else if (kind === 'sphere') {
            const u = rnd(st) * 2 - 1, a = rnd(st) * Math.PI * 2, r = Math.cbrt(rnd(st)) * 0.5, q = Math.sqrt(1 - u * u);
            p = [q * Math.cos(a) * r * ssize[0], u * r * ssize[1], q * Math.sin(a) * r * ssize[2]];
          } else if (kind === 'ring') {
            // кольцо (эллипс по X и Y размера) в плоскости XY эмиттера
            const a = rnd(st) * Math.PI * 2;
            p = [Math.cos(a) * 0.5 * ssize[0], Math.sin(a) * 0.5 * ssize[1], 0];
          } else p = [0, 0, 0];
          local = p;
          p = rotate(p, erot);
          p = [p[0] + epos[0], p[1] + epos[1], p[2] + epos[2]];
        }
        // скорость в конусе вокруг направления
        let v: [number, number, number];
        const sp2 = speed * (1 + (rnd(st) * 2 - 1) * speedVar);
        if (dir) {
          const cosT = 1 - rnd(st) * (1 - Math.cos(spread)), sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT)), ph = rnd(st) * Math.PI * 2;
          const helper: [number, number, number] = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
          const ux = [dir[1] * helper[2] - dir[2] * helper[1], dir[2] * helper[0] - dir[0] * helper[2], dir[0] * helper[1] - dir[1] * helper[0]];
          const ul = Math.hypot(ux[0]!, ux[1]!, ux[2]!);
          const u = ux.map((x) => x / ul), w = [dir[1] * u[2]! - dir[2] * u[1]!, dir[2] * u[0]! - dir[0] * u[2]!, dir[0] * u[1]! - dir[1] * u[0]!];
          const loc = [0, 1, 2].map((i) => dir[i]! * cosT + (u[i]! * Math.cos(ph) + w[i]! * Math.sin(ph)) * sinT);
          v = rotate(loc as [number, number, number], kind === 'text' ? [0, 0, 0] : erot).map((x) => x * sp2) as [number, number, number];
        } else {
          const z = rnd(st) * 2 - 1, a = rnd(st) * Math.PI * 2, q = Math.sqrt(1 - z * z);
          v = [q * Math.cos(a) * sp2, z * sp2, q * Math.sin(a) * sp2];
        }
        // вихрь: добавка по касательной вокруг оси Z формы (плюс — против часовой стрелки, если смотреть из +Z)
        const radius = tangent ? Math.hypot(local[0], local[1]) : 0;
        if (radius > 1e-6) {
          const tv = rotate([(-local[1] / radius) * tangent, (local[0] / radius) * tangent, 0], pts ? srcRot : erot);
          v = [v[0] + tv[0], v[1] + tv[1], v[2] + tv[2]];
        }
        d[o] = p[0]; d[o + 1] = p[1]; d[o + 2] = p[2];
        d[o + 3] = v[0]; d[o + 4] = v[1]; d[o + 5] = v[2];
        d[o + 6] = 0;
        d[o + 7] = Math.max(0.01, life * (1 - rnd(st) * lifeVar));
        d[o + 8] = Math.max(0, size * (1 + (rnd(st) * 2 - 1) * sizeVar));
        d[o + 9] = color[0]; d[o + 10] = color[1]; d[o + 11] = color[2];
        d[o + 12] = rnd(st);
        st.n++;
      }
    }

    // силы в порядке стека
    for (const m of mods) {
      const p = m.type === 'gravity' || m.type === 'curl' || m.type === 'attract' || m.type === 'drag' ? P(m) : null;
      if (!p) continue;
      const n = st.n;
      if (m.type === 'gravity') {
        const g = num(p.strength, -1) * dt;
        for (let i = 0; i < n; i++) d[i * S + 4]! += g;
      } else if (m.type === 'drag') {
        const f = Math.max(0, 1 - num(p.amount, 0.5) * dt);
        for (let i = 0; i < n; i++) { const o = i * S; d[o + 3]! *= f; d[o + 4]! *= f; d[o + 5]! *= f; }
      } else if (m.type === 'attract') {
        const [tx, ty, tz] = vec(p.target, [0, 0, 0]), f = num(p.strength, 1) * dt;
        for (let i = 0; i < n; i++) {
          const o = i * S, dx = tx - d[o]!, dy = ty - d[o + 1]!, dz = tz - d[o + 2]!;
          const l = Math.hypot(dx, dy, dz) + 1e-4;
          d[o + 3]! += (dx / l) * f; d[o + 4]! += (dy / l) * f; d[o + 5]! += (dz / l) * f;
        }
      } else {
        // curl синусного векторного потенциала: поле без дивергенции, дёшево для 50 000 частиц
        const s = num(p.scale, 1), f = num(p.strength, 0.5) * dt, ph = (za + win.phase) * num(p.speed, 0.5);
        const p1 = ph + 1.3, q1 = ph * 0.7 + 4.1, p2 = ph * 1.1 + 2.7, q2 = ph * 0.9 + 0.4, p3 = ph * 0.8 + 5.2, q3 = ph * 1.2 + 3.3;
        for (let i = 0; i < n; i++) {
          const o = i * S, x = d[o]! * s, y = d[o + 1]! * s, z = d[o + 2]! * s;
          const sx3 = Math.sin(x + p3), cx3 = Math.cos(x + p3), sy3 = Math.sin(y + q3), cy3 = Math.cos(y + q3);
          const sz2 = Math.sin(z + p2), cz2 = Math.cos(z + p2), sx2 = Math.sin(x + q2), cx2 = Math.cos(x + q2);
          const sy1 = Math.sin(y + p1), cy1 = Math.cos(y + p1), sz1 = Math.sin(z + q1), cz1 = Math.cos(z + q1);
          d[o + 3]! += (sx3 * cy3 - cz2 * sx2) * f;
          d[o + 4]! += (sy1 * cz1 - cx3 * sy3) * f;
          d[o + 5]! += (sz2 * cx2 - cy1 * sz1) * f;
        }
      }
    }

    // движение и смерть (умершая заменяется последней — порядок детерминирован)
    let i = 0;
    while (i < st.n) {
      const o = i * S;
      d[o]! += d[o + 3]! * dt; d[o + 1]! += d[o + 4]! * dt; d[o + 2]! += d[o + 5]! * dt;
      d[o + 6]! += dt;
      if (d[o + 6]! >= d[o + 7]!) {
        st.n--;
        if (i !== st.n) d.copyWithin(o, st.n * S, st.n * S + S);
      } else i++;
    }
    st.step++;
    void doc; void layers;
  }

  /** Кадр из состояния: досчёт до t без изменения состояния, «За время жизни», параметры отрисовки. */
  #output(ctx: EvalContext, layer: LayerT, base: string, st: ParticleState, t: number, t0: number, e: Entry, clock: (t: number) => number): ParticleFrame {
    const real = t;
    t = clock(real);
    const rem = Math.max(0, t - clock(t0 + st.step * DT));
    const mods = layer.stack.filter((i) => i.enabled && getSpec('module', i.type));
    const ol = mods.find((m) => m.type === 'overLife');
    const op = ol ? paramsAt(ctx, 'module', 'overLife', ol.params, t, `${base}/stack/${ol.id}`, real) : null;
    const rm = mods.find((m) => m.type === 'render');
    const rp = paramsAt(ctx, 'module', 'render', rm?.params ?? {}, t, rm ? `${base}/stack/${rm.id}` : '', real);
    const opacity = Math.max(0, Math.min(1, num(paramsAt(ctx, 'layer', 'emitter', layer.params, t, base, real).opacity, 1)));
    const n = st.n;
    let out = e.out;
    if (!out || out.sizes.length < n) {
      const cap = Math.max(n, 1024);
      out = { count: 0, positions: new Float32Array(cap * 3), velocities: new Float32Array(cap * 3), colors: new Float32Array(cap * 4), sizes: new Float32Array(cap), mode: 'sprite', blend: 'add', softness: 0.5, stretch: 0 };
      e.out = out;
    }
    const d = st.data;
    const sizeEnd = op ? num(op.sizeEnd, 0) : 1, fadeIn = op ? num(op.fadeIn, 0.1) : 0, fadeOut = op ? num(op.fadeOut, 0.4) : 0;
    const shift = op ? num(op.colorShift, 0) : 0, cEnd = op ? hex(op.colorEnd, '#FFFFFF') : [1, 1, 1];
    for (let i = 0; i < n; i++) {
      const o = i * S;
      const u = Math.min(1, (d[o + 6]! + rem) / d[o + 7]!);
      out.positions[i * 3] = d[o]! + d[o + 3]! * rem;
      out.positions[i * 3 + 1] = d[o + 1]! + d[o + 4]! * rem;
      out.positions[i * 3 + 2] = d[o + 2]! + d[o + 5]! * rem;
      out.velocities[i * 3] = d[o + 3]!; out.velocities[i * 3 + 1] = d[o + 4]!; out.velocities[i * 3 + 2] = d[o + 5]!;
      let a = 1;
      if (fadeIn > 0 && u < fadeIn) a = u / fadeIn;
      if (fadeOut > 0 && u > 1 - fadeOut) a = Math.min(a, (1 - u) / fadeOut);
      const k = shift * u;
      out.colors[i * 4] = d[o + 9]! + (cEnd[0]! - d[o + 9]!) * k;
      out.colors[i * 4 + 1] = d[o + 10]! + (cEnd[1]! - d[o + 10]!) * k;
      out.colors[i * 4 + 2] = d[o + 11]! + (cEnd[2]! - d[o + 11]!) * k;
      out.colors[i * 4 + 3] = a * opacity;
      out.sizes[i] = d[o + 8]! * (1 + (sizeEnd - 1) * u);
    }
    out.count = n;
    out.mode = String(rp.mode ?? 'sprite') as ParticleFrame['mode'];
    out.blend = String(rp.blend ?? 'add') as ParticleFrame['blend'];
    out.softness = num(rp.softness, 0.5);
    out.stretch = num(rp.stretch, 0);
    return out;
  }
}
