/**
 * Разрывы и переходы. Наложение шотов на одной дорожке и аудиоклипов на одной дорожке запрещает сама схема, а
 * наложение разных дорожек — обычная композиция; поэтому здесь только чёрные дыры и переходы, которые не сработают.
 */
import { resolveTime, timeContext } from '../../time.js';
import type { LayerT, ProjectDoc, ShotT } from '../../schema.js';
import { round, status, type Run } from './context.js';
import type { Finding, Fix } from './types.js';

/** Зазор до стольких кадров похож на промах мышью, длиннее — может быть чёрной паузой. */
const SLIP_FRAMES = 3;

function gapsIn(spans: [number, number][], from: number, to: number, min: number): [number, number][] {
  const out: [number, number][] = [];
  let at = from;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (a - at > min && at < to) out.push([at, Math.min(a, to)]);
    at = Math.max(at, b);
  }
  if (to - at > min) out.push([at, to]);
  return out;
}

export function checkContinuity(run: Run) {
  const s = status(run, 'continuity');
  if (!run.scope.compId && !run.scope.shotId) timeline(run);
  else s.notes.push('дыры между шотами таймлайна проверяются только без выбора шота или композиции');
  if (!run.scope.compId) transitions(run);
  const seen = new Set<string>();
  for (const { scene } of run.scenes) {
    if (!scene.comp || seen.has(scene.comp.id)) continue;
    seen.add(scene.comp.id);
    compGaps(run, scene.comp.id);
    compTransitions(run, scene.comp.id);
  }
  // пустая композиция нигде не стоит на таймлайне — по прямому запросу всё равно проверяется
  if (run.scope.compId && !seen.size) {
    if (run.doc.compositions.some((c) => c.id === run.scope.compId)) { compGaps(run, run.scope.compId); compTransitions(run, run.scope.compId); }
    else { s.notes.push(`композиции «${run.scope.compId}» нет`); return; }
  }
  s.done++;
}

function measure(run: Run, seconds: number) { return { value: round(seconds * run.fps, 2), unit: 'frames' as const }; }

function timeline(run: Run) {
  const { doc } = run, tc = timeContext(doc);
  const hidden = new Set(doc.videoTracks.filter((t) => t.hidden).map((t) => t.id));
  const shots = doc.shots.filter((x) => !hidden.has(x.track)).map((x) => ({ x, a: resolveTime(tc, x.start), b: resolveTime(tc, x.end) }));
  if (!shots.length) { status(run, 'continuity').notes.push('на таймлайне нет видимых шотов'); return; }
  const last = Math.max(...shots.map((x) => x.b));
  for (const [a, b] of gapsIn(shots.map((x) => [x.a, x.b]), 0, doc.comp.duration, 0.5 / run.fps)) {
    const prev = shots.filter((x) => Math.abs(x.b - a) < 1e-6).sort((p, q) => p.x.id.localeCompare(q.x.id))[0];
    const next = shots.filter((x) => Math.abs(x.a - b) < 1e-6).sort((p, q) => p.x.id.localeCompare(q.x.id))[0];
    const tail = a >= last - 1e-6;
    const small = !tail && (b - a) * run.fps <= SLIP_FRAMES + 1e-6;
    const fixes: Fix[] = [];
    const locked = (x: ShotT) => !!doc.videoTracks.find((t) => t.id === x.track)?.locked;
    if (prev && next && !locked(prev.x) && 's' in prev.x.end) fixes.push({ summary: `Продлить «${prev.x.id}» до начала «${next.x.id}» (нужен запас исходника)`, commands: [{ type: 'set_shot', shot: prev.x.id, end: { s: round(b) } }] });
    fixes.push({ summary: tail ? 'Укоротить клип до конца последнего шота или оставить паузу' : 'Оставить как чёрную паузу или сдвинуть соседний шот вручную' });
    run.findings.push({
      findingId: `continuity.black-gap:${prev?.x.id ?? '^'}:${next?.x.id ?? '$'}`, check: 'continuity', code: 'black-gap', severity: small ? 'warning' : 'info',
      ref: { relatedIds: [prev?.x.id, next?.x.id].filter((x): x is string => !!x) }, sourceTime: null, parentTime: round(a), range: [round(a), round(b)],
      measure: measure(run, b - a),
      explanation: `Ни на одной видимой дорожке нет шота ${round((b - a) * 1000, 0)} мс${small ? ' — короткий зазор похож на случайный' : ' — возможно, это задуманная пауза'}.`,
      confidence: { level: 'measured', reason: 'по краям шотов всех видимых дорожек' }, fixes,
    });
  }
}

function transitions(run: Run) {
  const { doc } = run, tc = timeContext(doc);
  for (const track of doc.videoTracks) {
    if (track.hidden) continue;
    const list = doc.shots.filter((x) => x.track === track.id).map((x) => ({ x, a: resolveTime(tc, x.start), b: resolveTime(tc, x.end) })).sort((p, q) => p.a - q.a);
    // половины работающих переходов на входе и выходе каждого шота
    const inHalf = new Map<string, number>();
    list.forEach((cur, i) => {
      const tr = cur.x.transition, next = list[i + 1];
      const own = !run.scope.shotId || run.scope.shotId === cur.x.id;
      const half = inHalf.get(cur.x.id) ?? 0;
      if (!tr || tr.type === 'cut') return;
      const base = { check: 'continuity' as const, ref: { shotId: cur.x.id, trackId: track.id }, sourceTime: null, confidence: { level: 'measured' as const, reason: 'то же правило стыка, что в кадре (evaluate)' } };
      if (!next || Math.abs(next.a - cur.b) > 1e-6) {
        if (own) run.findings.push({
          ...base, findingId: `continuity.transition-inactive:${cur.x.id}`, code: 'transition-inactive', severity: 'warning', parentTime: round(cur.b), range: [round(cur.b), round(next ? next.a : cur.b)],
          measure: measure(run, next ? next.a - cur.b : 0),
          explanation: next ? `Переход «${tr.type}» не сработает: следующий шот начинается не впритык.` : `Переход «${tr.type}» не сработает: после шота на дорожке ничего нет.`,
          fixes: [
            ...(next && 's' in cur.x.end && !track.locked ? [{ summary: `Продлить шот до «${next.x.id}» (нужен запас исходника)`, commands: [{ type: 'set_shot', shot: cur.x.id, end: { s: round(next.a) } }] }] : []),
            { summary: 'Убрать неработающий переход', commands: [{ type: 'set_transition', shot: cur.x.id, transition: null }] },
          ],
        });
        return;
      }
      inHalf.set(next.x.id, tr.dur / 2);
      const room = Math.min(cur.b - cur.a - half, next.b - next.a);
      const over = tr.dur / 2 - room;
      if (over > 1e-6 && own) run.findings.push({
        ...base, findingId: `continuity.transition-too-long:${cur.x.id}`, code: 'transition-too-long', severity: 'warning', parentTime: round(cur.b),
        range: [round(cur.b - tr.dur / 2), round(cur.b + tr.dur / 2)], measure: measure(run, over),
        explanation: `Половина перехода (${(tr.dur / 2).toFixed(3)} с) длиннее свободной части шота: он залезет за край или на соседний переход.`,
        fixes: [
          ...(room > 0 && !track.locked ? [{ summary: `Укоротить переход до ${(2 * room).toFixed(3)} с`, commands: [{ type: 'set_transition', shot: cur.x.id, transition: { type: tr.type, dur: round(2 * room), params: tr.params } }] }] : []),
          { summary: 'Оставить, если так и задумано: проверьте стык глазами' },
        ],
      });
    });
  }
}

/** Слои, которые сами ничего не рисуют. */
const UNDRAWN = new Set(['camera', 'light', 'null']);

function compGaps(run: Run, compId: string) {
  const comp = run.doc.compositions.find((c) => c.id === compId)!;
  const on = comp.layers.filter((l) => l.enabled && !UNDRAWN.has(l.type));
  if (!on.some((l) => (l.type === 'media' || l.type === 'comp') && l.localRange)) return; // нет монтажа по клипам — дырам неоткуда взяться
  const spans = on.map((l): [number, number] => [l.localRange?.start ?? 0, l.localRange?.end ?? comp.duration]);
  const clips = on.filter((l) => l.localRange);
  for (const [a, b] of gapsIn(spans, 0, comp.duration, 0.5 / run.fps)) {
    const prev = clips.find((l) => Math.abs(l.localRange!.end - a) < 1e-6), next = clips.find((l) => Math.abs(l.localRange!.start - b) < 1e-6);
    const small = !!prev && !!next && (b - a) * run.fps <= SLIP_FRAMES + 1e-6;
    pushComp(run, comp.id, [a, b], {
      findingId: `continuity.comp-gap:${comp.id}:${prev?.id ?? '^'}:${next?.id ?? '$'}`, check: 'continuity', code: 'comp-gap', severity: small ? 'warning' : 'info',
      ref: { compId: comp.id, relatedIds: [prev?.id, next?.id].filter((x): x is string => !!x) }, sourceTime: null, measure: measure(run, b - a),
      explanation: `В композиции ${round((b - a) * 1000, 0)} мс нет ни одного видимого слоя (фон и нижние сцены не учитываются)${small ? ' — похоже на случайный зазор' : ''}.`,
      confidence: { level: 'measured', reason: 'по интервалам включённых слоёв' },
      fixes: [
        ...(prev && next ? [{ summary: `Продлить «${prev.id}» до «${next.id}»`, commands: [{ type: 'set_local_layer_range', comp: comp.id, layer: prev.id, start: prev.localRange!.start, end: round(b) }] }] : []),
        { summary: 'Оставить паузу, если задумана' },
      ],
    });
  }
}

function compTransitions(run: Run, compId: string) {
  const comp = run.doc.compositions.find((c) => c.id === compId)!;
  for (const l of comp.layers) {
    const tr = l.transition;
    if (!tr || !l.enabled || tr.type === 'cut') continue;
    const to: LayerT | undefined = comp.layers.find((x) => x.id === tr.to && x.enabled);
    const cut = l.localRange?.end, begin = to?.localRange?.start;
    if (cut !== undefined && begin !== undefined && Math.abs(cut - begin) <= 1e-6) continue;
    const gap = cut !== undefined && begin !== undefined ? begin - cut : 0;
    pushComp(run, comp.id, [cut ?? 0, begin ?? cut ?? 0], {
      findingId: `continuity.transition-inactive:${comp.id}:${l.id}`, check: 'continuity', code: 'transition-inactive', severity: 'warning',
      ref: { compId: comp.id, layerId: l.id, relatedIds: [tr.to] }, sourceTime: null, measure: measure(run, gap),
      explanation: `Переход «${tr.type}» между слоями не сработает: ${to ? 'клипы не стыкуются впритык' : 'клипа-получателя нет или он выключен'}.`,
      confidence: { level: 'measured', reason: 'то же правило стыка, что в кадре (evaluate)' },
      fixes: [
        ...(cut !== undefined && to?.localRange && cut < to.localRange.end ? [{ summary: `Начать «${to.id}» ровно на склейке`, commands: [{ type: 'set_local_layer_range', comp: comp.id, layer: to.id, start: round(cut), end: to.localRange.end }] }] : []),
        { summary: 'Убрать переход вручную, если нужна прямая склейка или пауза' },
      ],
    });
  }
}

/** Находка внутри композиции: отрезок в её времени и все места, где он виден на таймлайне. */
export function pushComp(run: Run, compId: string, local: [number, number], f: Omit<Finding, 'parentTime' | 'range' | 'localRange' | 'instances'>) {
  const instances: { instance: string; parentTime: number }[] = [];
  let range: [number, number] | null = null;
  for (const { scene } of run.scenes) {
    if (scene.comp?.id !== compId) continue;
    const a = run.toParent(scene, local[0]);
    if (a === null) continue;
    instances.push({ instance: scene.id, parentTime: a });
    const b = run.toParent(scene, local[1]);
    range ??= [Math.min(a, b ?? a), Math.max(a, b ?? a)];
  }
  run.findings.push({ ...f, parentTime: instances[0]?.parentTime ?? null, range, localRange: [round(local[0]), round(local[1])], ...(instances.length ? { instances } : {}) });
}
