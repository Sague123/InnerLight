/**
 * Предложение «подогнать интересные моменты под выбранные метки». Ничего не применяет и команд не выдаёт:
 * возвращает намерение (сдвиг шота, изменение скорости отрезков), а общие команды после подтверждения вызывает агент.
 *
 * Модель на один шот: самый ранний опорный момент достигается сдвигом всего шота, следующие — изменением скорости
 * отрезка между соседними опорами; после последней скорость прежняя. Всё в пределах ограничений, порядок сохраняется.
 */
import { resolveTime, timeContext } from '../../time.js';
import type { ProjectDoc, ShotT } from '../../schema.js';
import { round4, type AnalysisReport, type MappedCandidate, type Placement } from './types.js';

export const PROPOSAL_SCHEMA = 'innerlight.sync-proposal/1';

export interface ProposeOptions {
  /** Куда подгонять: метки проекта (по id) … */
  markerIds?: string[];
  /** … или музыкальные события отчёта (по id). Нужно что-то одно или оба. */
  musicIds?: string[];
  /** Какие кандидаты подгонять; без списка — все игровые (не музыка и не смены сцены) не ниже minConfidence. */
  candidateIds?: string[];
  /** Свой приоритет кандидата (больше — важнее). */
  priority?: Record<string, number>;
  minConfidence?: number;
  /** Наибольшее расстояние от момента до метки, с. */
  maxDistance?: number;
  /** Наибольший сдвиг шота, с. */
  maxShift?: number;
  minSpeed?: number;
  maxSpeed?: number;
}

export interface Match {
  candidateId: string;
  instance: string;
  shot: string;
  target: { type: 'marker' | 'music'; id: string };
  eventTime: number;
  targetTime: number;
  /** targetTime − eventTime, с. */
  delta: number;
  action: 'already' | 'shift' | 'retime';
  score: number;
  /** Вместо сдвига: разогнать или замедлить начало шота (только у самой ранней опоры шота). */
  alternative?: { action: 'retime'; from: number; to: number; speedFactor: number };
}

export interface ShotPlan {
  shot: string;
  /** Сдвинуть весь шот на столько секунд (move_shot). */
  shiftSec: number;
  /** Отрезки таймлайна ДО изменения: проиграть в speedFactor раз быстрее (< 1 — медленнее) поверх текущей скорости. */
  segments: { from: number; to: number; speedFactor: number }[];
  /** Насколько уедет конец шота. */
  endDeltaSec: number;
}

export interface SyncProposal {
  schema: typeof PROPOSAL_SCHEMA;
  status: 'ok' | 'refused';
  matches: Match[];
  shots: ShotPlan[];
  rejected: { candidateId: string; instance: string | null; reason: string }[];
  warnings: string[];
  readOnly: true;
}

const EPS = 1e-3;
const WEIGHT: Partial<Record<MappedCandidate['kind'], number>> = { 'metadata-event': 1, 'probable-game-accent': 1, 'fov-change': 0.7, 'camera-flick': 0.6, 'scene-change': 0.3 };

interface Anchor { e: number; m: number }

export function proposeSync(doc: ProjectDoc, report: AnalysisReport, o: ProposeOptions): SyncProposal {
  const maxDistance = o.maxDistance ?? 0.75, maxShift = o.maxShift ?? 0.5;
  const minSpeed = o.minSpeed ?? 0.8, maxSpeed = o.maxSpeed ?? 1.25, minConf = o.minConfidence ?? 0.3;
  const out: SyncProposal = { schema: PROPOSAL_SCHEMA, status: 'ok', matches: [], shots: [], rejected: [], warnings: [], readOnly: true };
  const tc = timeContext(doc);

  const targets: { type: 'marker' | 'music'; id: string; t: number }[] = [];
  for (const id of o.markerIds ?? []) {
    const m = doc.markers.find((x) => x.id === id);
    if (m) targets.push({ type: 'marker', id, t: resolveTime(tc, m.time) });
    else out.warnings.push(`метки «${id}» нет`);
  }
  for (const id of o.musicIds ?? []) {
    const c = report.candidates.find((x) => x.id === id && x.source === 'stored-music-analysis');
    if (c?.placements[0]) targets.push({ type: 'music', id, t: c.placements[0].parentTimelineTime });
    else out.warnings.push(`музыкального события «${id}» в отчёте нет`);
  }
  if (!targets.length) return { ...out, status: 'refused', warnings: [...out.warnings, 'не выбраны метки или музыкальные события'] };

  const items: { c: MappedCandidate; p: Placement; score: number }[] = [];
  for (const c of report.candidates) {
    if (c.source === 'stored-music-analysis') continue;
    if (o.candidateIds ? !o.candidateIds.includes(c.id) : c.kind === 'scene-change' || (c.confidence ?? 0) < minConf) continue;
    if (!c.placements.length) out.rejected.push({ candidateId: c.id, instance: null, reason: c.unmapped[0] ? `нет времени на таймлайне: ${c.unmapped[0].detail}` : 'исходник не стоит на таймлайне' });
    const score = o.priority?.[c.id] ?? round4((WEIGHT[c.kind] ?? 0.5) * (c.confidence ?? 0.5));
    for (const p of c.placements) items.push({ c, p, score });
  }
  items.sort((a, b) => b.score - a.score || a.p.parentTimelineTime - b.p.parentTimelineTime || a.c.id.localeCompare(b.c.id));

  const anchors = new Map<string, Anchor[]>();
  const taken = new Set<string>();

  /** Почему такой набор опор шота не годится (null — годится). */
  const problem = (shot: ShotT, list: Anchor[]): string | null => {
    const shift = list[0]!.m - list[0]!.e;
    if (Math.abs(shift) > maxShift + 1e-9) return `нужен сдвиг ${shift.toFixed(3)} с — больше предела ${maxShift} с`;
    for (let i = 1; i < list.length; i++) {
      const src = list[i]!.e - list[i - 1]!.e, dst = list[i]!.m - list[i - 1]!.m;
      if (src < EPS || dst < EPS) return 'нарушился бы порядок моментов';
      const f = src / dst;
      if (f < minSpeed - 1e-9 || f > maxSpeed + 1e-9) return `нужна скорость ×${f.toFixed(2)} — вне пределов ×${minSpeed}…×${maxSpeed}`;
    }
    const endDelta = list.at(-1)!.m - list.at(-1)!.e;
    if (Math.abs(shift) < EPS && Math.abs(endDelta) < EPS && list.every((a) => Math.abs(a.m - a.e) < EPS)) return null;
    if (doc.videoTracks.find((t) => t.id === shot.track)?.locked) return 'дорожка шота заблокирована';
    if ('marker' in shot.start || 'marker' in shot.end) return 'край шота привязан к метке — сдвиг разорвал бы привязку';
    const a = resolveTime(tc, shot.start) + shift, b = resolveTime(tc, shot.end) + endDelta;
    if (a < -EPS) return 'шот уехал бы раньше начала клипа';
    const hit = doc.shots.find((s) => s.id !== shot.id && s.track === shot.track && resolveTime(tc, s.start) < b - EPS && resolveTime(tc, s.end) > a + EPS);
    return hit ? `наехал бы на шот «${hit.id}» той же дорожки` : null;
  };

  for (const { c, p, score } of items) {
    const reject = (reason: string) => out.rejected.push({ candidateId: c.id, instance: p.instance, reason });
    const shot = doc.shots.find((s) => s.id === p.shot);
    if (!shot) { reject('не шот — двигать нечего'); continue; }
    const e = p.parentTimelineTime;
    const near = targets.filter((t) => !taken.has(`${t.type}:${t.id}`) && Math.abs(t.t - e) <= maxDistance).sort((a, b) => Math.abs(a.t - e) - Math.abs(b.t - e) || a.t - b.t);
    if (!near.length) { reject(`ближе ${maxDistance} с нет свободной метки`); continue; }
    let why = '';
    for (const t of near) {
      const list = [...(anchors.get(shot.id) ?? []), { e, m: t.t }].sort((a, b) => a.e - b.e);
      const bad = problem(shot, list);
      if (bad) { why ||= bad; continue; }
      anchors.set(shot.id, list);
      taken.add(`${t.type}:${t.id}`);
      out.matches.push({ candidateId: c.id, instance: p.instance, shot: shot.id, target: { type: t.type, id: t.id }, eventTime: e, targetTime: round4(t.t), delta: round4(t.t - e), action: 'already', score });
      why = '';
      break;
    }
    if (why) reject(why);
  }

  for (const [id, list] of [...anchors].sort((a, b) => a[0].localeCompare(b[0]))) {
    const shot = doc.shots.find((s) => s.id === id)!;
    const shift = list[0]!.m - list[0]!.e;
    const segments = list.slice(1).map((a, i) => ({ from: round4(list[i]!.e), to: round4(a.e), speedFactor: round4((a.e - list[i]!.e) / (a.m - list[i]!.m)) })).filter((s) => Math.abs(s.speedFactor - 1) > 1e-3);
    out.shots.push({ shot: id, shiftSec: round4(shift), segments, endDeltaSec: round4(list.at(-1)!.m - list.at(-1)!.e) });
    for (const m of out.matches.filter((x) => x.shot === id)) {
      const i = list.findIndex((a) => a.e === m.eventTime);
      if (i === 0) {
        m.action = Math.abs(shift) < EPS ? 'already' : 'shift';
        const start = resolveTime(tc, shot.start), f = (m.eventTime - start) / (m.targetTime - start);
        if (m.action === 'shift' && m.eventTime - start > 0.2 && m.targetTime > start && f >= minSpeed && f <= maxSpeed)
          m.alternative = { action: 'retime', from: round4(start), to: m.eventTime, speedFactor: round4(f) };
      } else m.action = segments.some((s) => s.to === m.eventTime) ? 'retime' : Math.abs(shift) < EPS ? 'already' : 'shift';
    }
    if (shot.params.timeMode?.value === 'remap' || shot.params.speed?.keys.length) out.warnings.push(`шот «${id}» уже с кривой времени — новую скорость надо наложить на неё, а не заменить`);
  }
  out.matches.sort((a, b) => a.eventTime - b.eventTime || a.candidateId.localeCompare(b.candidateId));
  return out;
}
