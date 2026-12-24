/**
 * Подтверждённое событие против музыкальной метки. Подтверждение — метаданные или человек (confirmedIds); эвристики
 * сами по себе не судятся. Время события пересчитывается по нынешнему документу, а не берётся из отчёта.
 */
import { mediaOf } from '../../media.js';
import type { ProjectDoc } from '../../schema.js';
import { resolveTime, timeContext } from '../../time.js';
import { plainTime } from '../../evaluate.js';
import { inverter, mediaInstances, type Instance } from '../material/timemap.js';
import type { AnalysisReport, MappedCandidate } from '../material/types.js';
import { round, status, type Run } from './context.js';
import type { Finding, Fix } from './types.js';

export interface SyncRequest {
  /** Отчёт analyzeForEdit. */
  report: AnalysisReport;
  confirmedIds?: string[];
  markerIds?: string[];
  musicIds?: string[];
  /** Явные пары; остальные события — к ближайшей выбранной цели в окне. */
  pairs?: { candidateId: string; target: string }[];
  toleranceFrames?: number;
  windowSec?: number;
}

interface Target { type: 'marker' | 'music'; id: string; t: number }

export function checkSync(run: Run, req: SyncRequest | undefined) {
  const s = status(run, 'sync');
  if (!req) { s.notes.push('нет отчёта анализа: сверять события не с чем'); return; }
  const { doc } = run, tc = timeContext(doc);
  const tol = (req.toleranceFrames ?? 1) / run.fps, window = req.windowSec ?? 0.5;

  const targets: Target[] = [];
  for (const id of req.markerIds ?? []) {
    const m = doc.markers.find((x) => x.id === id);
    if (m) targets.push({ type: 'marker', id, t: resolveTime(tc, m.time) }); else s.notes.push(`метки «${id}» нет`);
  }
  for (const id of req.musicIds ?? []) {
    const c = req.report.candidates.find((x) => x.id === id && x.source === 'stored-music-analysis');
    const clip = c && doc.audio.find((a) => a.id === c.sourceMediaId);
    const t = c && clip ? c.sourceTime + clip.offset : NaN;
    if (c && clip && c.sourceTime >= clip.in - 1e-6 && (clip.dur === null || c.sourceTime < clip.in + clip.dur)) targets.push({ type: 'music', id, t });
    else s.notes.push(`музыкального события «${id}» нет в отчёте или в окне клипа`);
  }
  if (!targets.length) { s.notes.push('не выбраны метки или музыкальные события'); return; }

  const game = req.report.candidates.filter((c) => c.source !== 'stored-music-analysis');
  const confirmed = new Set(req.confirmedIds ?? []);
  const events = game.filter((c) => c.kind === 'metadata-event' || confirmed.has(c.id));
  const skipped = game.filter((c) => c.kind === 'probable-game-accent' && !confirmed.has(c.id));
  if (skipped.length) s.notes.push(`не проверялись неподтверждённые кандидаты: ${skipped.map((c) => c.id).join(', ')}`);
  if (!events.length) { s.notes.push('нет подтверждённых событий'); return; }

  const items: { c: MappedCandidate; inst: Instance; t: number }[] = [];
  const cache = new Map<string, { inst: Instance; inv: ReturnType<typeof inverter> }[]>();
  for (const c of events) {
    let list = cache.get(c.sourceMediaId);
    if (!list) cache.set(c.sourceMediaId, (list = mediaInstances(doc, c.sourceMediaId, run.ev).map((inst) => ({ inst, inv: inverter(inst, doc.media.find((m) => m.id === c.sourceMediaId)?.fps ?? 60) }))));
    const scoped = list.filter((x) => run.scenes.some((sc) => x.inst.id.slice(0, x.inst.id.lastIndexOf('/')) === sc.scene.id));
    if (!scoped.length) { s.notes.push(`${c.id}: исходника нет в выбранной области`); continue; }
    for (const { inst, inv } of scoped) {
      const r = inv.find(c.sourceTime);
      if ('placement' in r) items.push({ c, inst, t: r.placement.parentTimelineTime });
      else s.notes.push(`${c.id} (${inst.id}): ${r.detail}`);
    }
  }

  // пары: сначала явные, затем ближайшие — каждая цель один раз
  const paired: { i: (typeof items)[number]; target: Target; basis: 'explicit' | 'nearest' }[] = [];
  const usedT = new Set<Target>(), usedI = new Set<(typeof items)[number]>();
  for (const p of req.pairs ?? []) {
    const target = targets.find((t) => t.id === p.target);
    for (const i of items) if (i.c.id === p.candidateId && target) { paired.push({ i, target, basis: 'explicit' }); usedI.add(i); usedT.add(target); }
  }
  const near = items.flatMap((i) => targets.map((target) => ({ i, target, d: Math.abs(i.t - target.t) })))
    .filter((x) => x.d <= window).sort((a, b) => a.d - b.d || a.i.c.id.localeCompare(b.i.c.id) || a.target.id.localeCompare(b.target.id));
  for (const { i, target } of near) if (!usedI.has(i) && !usedT.has(target)) { paired.push({ i, target, basis: 'nearest' }); usedI.add(i); usedT.add(target); }
  for (const i of items) if (!usedI.has(i)) s.notes.push(`${i.c.id} (${i.inst.id}): в пределах ${window} с нет свободной метки — пару не угадываем`);

  for (const { i, target, basis } of paired) {
    s.done++;
    const offset = i.t - target.t;
    if (Math.abs(offset) <= tol + 1e-4) continue;
    const frames = round(offset * run.fps, 2);
    const layerId = i.inst.id.split('/').at(-1)!;
    const shot = doc.shots.find((x) => x.id === i.inst.shot)!;
    const compId = run.scenes.find((x) => i.inst.id === `${x.scene.id}/${layerId}`)?.scene.comp?.id;
    const f: Finding = {
      findingId: `sync.offbeat:${i.c.id}:${i.inst.id}:${target.id}`, check: 'sync', code: 'offbeat', severity: 'warning',
      ref: { shotId: shot.id, trackId: shot.track, layerId, candidateId: i.c.id, ...(target.type === 'marker' ? { markerId: target.id } : {}), ...(compId ? { compId } : {}) },
      sourceTime: i.c.sourceTime, parentTime: round(i.t), range: [round(Math.min(i.t, target.t)), round(Math.max(i.t, target.t))],
      measure: { value: round(offset * 1000, 1), unit: 'ms', frames },
      explanation: `Событие ${offset > 0 ? 'позже' : 'раньше'} цели «${target.id}» на ${Math.abs(offset * 1000).toFixed(0)} мс (${Math.abs(frames)} кадр.)${basis === 'nearest' ? '; пара выбрана по близости — проверьте, что это та метка' : ''}. Может быть задумано.`,
      confidence: basis === 'explicit'
        ? { level: 'reported', reason: 'пара задана явно; момент события — по метаданным или подтверждению' }
        : { level: 'reported', reason: 'расхождение посчитано точно, но пара «событие — метка» — догадка по близости' },
      detection: { source: i.c.source, confidence: i.c.confidence, confirmedBy: i.c.kind === 'metadata-event' ? 'metadata' : 'human' },
      pairing: { basis, target: { type: target.type, id: target.id } },
      fixes: syncFixes(doc, i.inst, i.c, i.t, target.t),
    };
    run.findings.push(f);
  }
}

/** Прокрутить исходник внутри шота (края не двигаются) или сдвинуть шот — только то, что заведомо ничего не сломает. */
function syncFixes(doc: ProjectDoc, inst: Instance, c: MappedCandidate, t: number, target: number): Fix[] {
  const tc = timeContext(doc), fixes: Fix[] = [];
  const shot = doc.shots.find((x) => x.id === inst.shot)!;
  if (doc.videoTracks.find((v) => v.id === shot.track)?.locked) return [{ summary: 'Дорожка заблокирована: разблокируйте или оставьте как есть' }];
  const start = resolveTime(tc, shot.start), end = resolveTime(tc, shot.end), delta = target - t;

  const layer = shot.layers.find((l) => `${shot.id}/${l.id}` === inst.id);
  const media = layer && mediaOf(doc, layer);
  if (layer && media?.dur && !shot.comp && plainTime(layer.params) && plainTime(shot.params) && !layer.params.start?.keys.length) {
    const cur = Number(layer.params.start?.value ?? 0);
    const slip = c.sourceTime - inst.fileAt(target);
    const first = inst.fileAt(start) + slip, last = inst.fileAt(end - 1e-4) + slip;
    const linked = doc.audio.filter((a) => a.link === shot.id && a.file === media.file);
    if (Number.isFinite(slip) && first >= -1e-6 && last <= media.dur && linked.every((a) => a.in + slip >= -1e-6)) {
      fixes.push({
        summary: `Прокрутить исходник в шоте на ${slip.toFixed(3)} с (края шота на месте${linked.length ? ', звук клипа — вместе с картинкой' : ''}; сдвинутся все моменты этого слоя)`,
        commands: [
          { type: 'set_param', target: `shots/${shot.id}/layers/${layer.id}/params/start`, value: round(cur + slip) },
          ...linked.map((a) => ({ type: 'set_audio', clip: a.id, offset: round(a.offset - slip), in: round(Math.max(0, a.in + slip)) })),
        ],
      });
    }
  }
  const a = start + delta, b = end + delta;
  const free = !doc.shots.some((o) => o.id !== shot.id && o.track === shot.track && resolveTime(tc, o.start) < b - 1e-6 && resolveTime(tc, o.end) > a + 1e-6);
  if (free && a >= 0 && b <= doc.comp.duration && 's' in shot.start && 's' in shot.end) {
    fixes.push({ summary: `Сдвинуть шот на ${delta.toFixed(3)} с (появится зазор или изменится стык — перепроверьте)`, commands: [{ type: 'move_shot', shot: shot.id, start: { s: round(a) }, end: { s: round(b) } }] });
  }
  if (!fixes.length) fixes.push({ summary: 'Безопасной автоматической правки нет: подрежьте вручную или оставьте как есть' });
  return fixes;
}
