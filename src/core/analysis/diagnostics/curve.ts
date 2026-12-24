/**
 * Ключи и скорость — только измеримое. Ступеньки на «стоп»-ключах, пресеты «замах» и «перелёт», резкие разгоны —
 * художественные решения и ошибками не считаются.
 */
import { onTrackClock, type SceneRef } from '../../evaluate.js';
import { segmentProgress } from '../../curves.js';
import { mediaOf } from '../../media.js';
import { resolveTime } from '../../time.js';
import type { LayerT, ParamT } from '../../schema.js';
import { mediaInstances } from '../material/timemap.js';
import { round, status, type Run } from './context.js';
import type { Finding, Fix } from './types.js';

interface Site {
  path: string; param: ParamT; shotId: string; compId?: string; layer?: LayerT;
  /** Сцена, по часам которой идут ключи; null — ключи уже в секундах таймлайна. */
  scene: SceneRef | null;
}

function sites(run: Run): Site[] {
  const out = new Map<string, Site>();
  const add = (s: Site) => { if ((s.param.keys.length > 1 || s.param.expr || s.param.behaviors.length) && !out.has(s.path)) out.set(s.path, s); };
  for (const { scene, shot } of run.scenes) {
    const compId = scene.comp?.id, common = { shotId: shot, ...(compId ? { compId } : {}) };
    if (scene.id === shot) {
      const s = run.doc.shots.find((x) => x.id === shot)!;
      for (const [n, p] of Object.entries(s.params)) add({ path: `shots/${shot}/params/${n}`, param: p, shotId: shot, scene: null });
    }
    for (const l of scene.layers) {
      if (!l.enabled) continue;
      const base = `${scene.base}/layers/${l.id}`;
      for (const [n, p] of Object.entries(l.params)) add({ ...common, path: `${base}/params/${n}`, param: p, layer: l, scene });
      for (const i of l.stack) for (const [n, p] of Object.entries(i.params)) add({ ...common, path: `${base}/stack/${i.id}/params/${n}`, param: p, layer: l, scene: onTrackClock(i) ? null : scene });
    }
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

export function checkCurves(run: Run) {
  const s = status(run, 'curve'), frame = 1 / run.fps;
  if (!run.scenes.length) { s.notes.push('в области нет сцен на таймлайне'); return; }
  const all = sites(run);
  if (!all.length) s.done++; // проверено: кривых нет
  for (const site of all) {
    const { param, path } = site;
    if (param.expr || param.behaviors.some((b) => b.enabled) || run.ev.macroDrives.has(path)) { s.notes.push(`${path}: значение считает выражение, поведение или макрос — по ключам не судим`); continue; }
    s.done++;
    const keys = param.keys.map((k) => ({ k, t: resolveTime(run.ev.time, k.time) })).sort((a, b) => a.t - b.t);
    if (keys.length < 2) continue;
    const parent = (t: number) => (site.scene ? run.toParent(site.scene, t) : t);
    const name = path.split('/').at(-1)!;

    const emit = (code: string, keyIds: string[], a: number, b: number, f: Pick<Finding, 'severity' | 'measure' | 'explanation' | 'fixes'>) => {
      const pa = parent(a), pb = parent(b);
      const media = site.layer && mediaOf(run.doc, site.layer);
      let sourceTime: number | null = null;
      if (media && pa !== null && site.scene) {
        const inst = mediaInstances(run.doc, media.id, run.ev).find((x) => x.id === `${site.scene!.id}/${site.layer!.id}`);
        const v = inst?.fileAt(pa);
        if (v !== undefined && Number.isFinite(v)) sourceTime = round(v);
      }
      run.findings.push({
        findingId: `curve.${code}:${path}:${keyIds.join('+')}`, check: 'curve', code,
        ref: { shotId: site.shotId, ...(site.compId ? { compId: site.compId } : {}), ...(site.layer ? { layerId: site.layer.id } : {}), param: path, keyIds },
        sourceTime, parentTime: pa, range: pa !== null && pb !== null ? [Math.min(pa, pb), Math.max(pa, pb)] : null,
        ...(site.scene && site.compId ? { localRange: [round(a), round(b)] as [number, number] } : {}),
        confidence: { level: 'measured', reason: pa === null ? 'посчитано по ключам; момент на таймлайне неоднозначен' : 'посчитано по ключам той же кривой, что и кадр' }, ...f,
      });
    };
    /** Длина отрезка так, как её видит зритель (замедление делает «подкадровое» видимым). */
    const shown = (a: number, b: number) => { const pa = parent(a), pb = parent(b); return pa !== null && pb !== null ? Math.abs(pb - pa) : b - a; };
    const drop = (id: string): Fix => ({ summary: 'Удалить этот ключ', commands: [{ type: 'delete_key', target: path, key: id }] });
    const keep: Fix = { summary: 'Оставить, если так задумано' };

    for (let i = 0; i + 1 < keys.length; i++) {
      const a = keys[i]!, b = keys[i + 1]!, c = keys[i + 2];
      if (b.t - a.t <= 0) continue;
      const short = shown(a.t, b.t) < frame - 1e-6 && differs(a.k.v, b.k.v);
      if (short && c && shown(b.t, c.t) < frame - 1e-6 && differs(b.k.v, c.k.v)) {
        emit('key-spike', [a.k.id, b.k.id, c.k.id], a.t, c.t, {
          severity: 'warning', measure: { value: round(shown(a.t, c.t) * run.fps, 2), unit: 'frames' },
          explanation: 'Средний ключ окружён соседними ближе кадра с обеих сторон: его значение почти или совсем не видно.', fixes: [drop(b.k.id), keep],
        });
      } else if (short && a.k.ease !== 'hold') {
        emit('sub-frame-keys', [a.k.id, b.k.id], a.t, b.t, {
          severity: 'info', measure: { value: round(shown(a.t, b.t) * run.fps, 2), unit: 'frames' },
          explanation: 'Два разных значения ближе одного кадра: на экране это скачок. Часто так делают намеренно.', fixes: [keep, drop(b.k.id)],
        });
      }
      if ((name !== 'speed' && name !== 'remap') || typeof a.k.v !== 'number' || typeof b.k.v !== 'number') continue;
      const timeMode = name === 'remap' ? 'remap' : 'speed';
      const owner = site.layer?.params ?? run.doc.shots.find((x) => x.id === site.shotId)!.params;
      if ((owner.timeMode?.value === 'remap' ? 'remap' : 'speed') !== timeMode) continue; // эта кривая сейчас не действует
      const va = a.k.v, vb = b.k.v;
      if (name === 'remap' && a.k.ease === 'hold' && Math.abs(vb - va) > frame) {
        emit('source-jump', [a.k.id, b.k.id], b.t, b.t, {
          severity: 'info', measure: { value: round(vb - va), unit: 's', frames: round((vb - va) * run.fps, 1) },
          explanation: `Исходник перескакивает на ${(vb - va).toFixed(3)} с (ключ «стоп»). Может быть задуманной склейкой внутри клипа.`, fixes: [keep],
        });
      }
      if (a.k.ease !== 'bezier') continue; // пресеты и прямые — выбор человека или без перехлёста
      const n = 200;
      let low = 0, back = 0, prev = va;
      for (let j = 1; j <= n; j++) {
        const v = va + (vb - va) * segmentProgress(a.k, b.k, j / n);
        low = Math.min(low, v);
        if (vb >= va && v < prev) back += prev - v;
        prev = v;
      }
      const linear: Fix = { summary: 'Сделать отрезок прямым', commands: [{ type: 'set_key', target: path, key: { id: a.k.id, time: a.k.time, v: va, ease: 'linear' } }] };
      if (name === 'speed' && va >= 0 && vb >= 0 && low < -0.5) {
        emit('speed-overshoot-reverse', [a.k.id, b.k.id], a.t, b.t, {
          severity: 'warning', measure: { value: round(low, 1), unit: '%' },
          explanation: `Оба ключа скорости не отрицательны, но ручки уводят кривую до ${low.toFixed(0)} % — картинка пойдёт назад.`, fixes: [linear, keep],
        });
      }
      if (name === 'remap' && vb >= va && back > frame) {
        emit('remap-overshoot-reverse', [a.k.id, b.k.id], a.t, b.t, {
          severity: 'warning', measure: { value: round(back), unit: 's', frames: round(back * run.fps, 1) },
          explanation: `Ключи ремапа идут вперёд, но кривая между ними откатывается на ${back.toFixed(3)} с исходника.`, fixes: [linear, keep],
        });
      }
    }
  }
}
