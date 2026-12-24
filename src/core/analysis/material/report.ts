/**
 * Точка входа для Agent Bridge: analyzeForEdit(doc, request) → отчёт. Только читает; документ не меняется.
 * Декодирование файлов — снаружи (src/node/material-analysis.ts): сюда приходят уже сэмплы, итоги анализа кадров и текст.
 */
import { evalContext } from '../../evaluate.js';
import type { ProjectDoc } from '../../schema.js';
import type { CamFile } from '../../hlae/cam.js';
import { detectTransients, type TransientOptions } from './audio-transients.js';
import { cameraCandidates, fuseCandidates, metadataCandidates } from './events.js';
import type { MotionResult } from './motion.js';
import { musicCandidates, type MusicRequest } from './music.js';
import { inverter, mediaInstances, type Inverter } from './timemap.js';
import { REPORT_SCHEMA, type AnalysisReport, type Candidate, type MappedCandidate, type Refusal } from './types.js';

export interface GameInput {
  /** id видео (или другого медиа) в doc.media. */
  mediaId: string;
  audio?: { samples: Float32Array; sampleRate: number };
  video?: MotionResult;
  /** Объект innerlight.game-events/1 — проверяется здесь. */
  metadata?: unknown;
}
export interface CameraInput { mediaId: string; cam: CamFile }

export interface AnalyzeRequest {
  game?: GameInput[];
  cameras?: CameraInput[];
  music?: MusicRequest;
  transient?: TransientOptions;
}

const MAX_PER_MEDIA = 500;

export function analyzeForEdit(doc: ProjectDoc, req: AnalyzeRequest): AnalysisReport {
  const ctx = evalContext(doc);
  const candidates: MappedCandidate[] = [], refusals: Refusal[] = [], warnings: string[] = [];

  const place = (mediaId: string, drafts: Omit<Candidate, 'id'>[]) => {
    const media = doc.media.find((m) => m.id === mediaId)!;
    let list = drafts;
    if (list.length > MAX_PER_MEDIA) {
      warnings.push(`«${mediaId}»: кандидатов ${list.length}, оставлены ${MAX_PER_MEDIA} самых уверенных`);
      list = [...list].sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) || a.sourceTime - b.sourceTime).slice(0, MAX_PER_MEDIA).sort((a, b) => a.sourceTime - b.sourceTime);
    }
    const inverters: { id: string; inv: Inverter }[] = mediaInstances(doc, mediaId, ctx).map((i) => ({ id: i.id, inv: inverter(i, media.fps ?? 60) }));
    if (!inverters.length && list.length) warnings.push(`«${mediaId}» не стоит на таймлайне — только времена исходника`);
    list.forEach((d, i) => {
      const c: MappedCandidate = { id: `${mediaId}#${String(i + 1).padStart(4, '0')}`, ...d, placements: [], unmapped: [] };
      for (const { id, inv } of inverters) {
        const r = inv.find(c.sourceTime, c.range[1] - c.range[0]);
        if ('placement' in r) c.placements.push(r.placement);
        else c.unmapped.push({ instance: id, ...r });
      }
      candidates.push(c);
    });
  };

  for (const g of req.game ?? []) {
    const media = doc.media.find((m) => m.id === g.mediaId);
    if (!media) { refusals.push({ code: 'no_media', input: 'video', message: `медиа «${g.mediaId}» нет в проекте` }); continue; }
    let transients: ReturnType<typeof detectTransients>['transients'] = [];
    if (g.audio) {
      const r = detectTransients(g.audio.samples, g.audio.sampleRate, req.transient);
      transients = r.transients;
      if (r.refusal) refusals.push(r.refusal);
    }
    if (g.video?.refusal) refusals.push(g.video.refusal);
    let meta: Omit<Candidate, 'id'>[] = [];
    if (g.metadata !== undefined) {
      const r = metadataCandidates(g.metadata, g.mediaId, media.dur);
      meta = r.candidates;
      warnings.push(...r.warnings);
      if (r.refusal) refusals.push(r.refusal);
    }
    if (!g.audio && !g.video && g.metadata === undefined) refusals.push({ code: 'no_media', input: 'video', message: `для «${g.mediaId}» не передано ни звука, ни кадров, ни метаданных` });
    place(g.mediaId, fuseCandidates(g.mediaId, transients, g.video?.events ?? [], meta));
  }

  for (const c of req.cameras ?? []) {
    if (!doc.media.some((m) => m.id === c.mediaId && m.kind === 'camtrack')) { refusals.push({ code: 'no_media', input: 'camera', message: `трека камеры «${c.mediaId}» нет в проекте` }); continue; }
    const r = cameraCandidates(c.cam, c.mediaId);
    if (r.refusal) refusals.push(r.refusal);
    place(c.mediaId, r.candidates);
  }

  if (req.music) {
    const r = musicCandidates(doc, req.music);
    candidates.push(...r.candidates);
    warnings.push(...r.warnings);
    if (r.refusal) refusals.push(r.refusal);
  }

  if (candidates.some((c) => c.kind === 'probable-game-accent')) warnings.push('«вероятный игровой акцент» — эвристика: это не гарантия выстрела или фрага, проверь глазами');
  const status = !refusals.length ? 'ok' : candidates.length ? 'partial' : 'refused';
  return { schema: REPORT_SCHEMA, status, candidates, refusals, warnings, readOnly: true };
}
