/**
 * Музыкальные события — только из уже сохранённого в документе анализа аудиоклипа (set_analysis).
 * Ничего не считается заново и не синтезируется. Время на таймлайне — clipOnsets (сдвиг и окно клипа).
 */
import { clipOnsets, type Band } from '../../audio.js';
import { beatLength } from '../../time.js';
import type { AudioClipT, ProjectDoc } from '../../schema.js';
import { clipWarp } from '../../varispeed.js';
import { audioInstance } from './timemap.js';
import { round4, type CandidateKind, type MappedCandidate, type Refusal } from './types.js';

export interface MusicRequest {
  /** id аудиоклипа; без него берётся единственный клип с ролью music. */
  clipId?: string;
  /** Полосы (по умолчанию kick, snare, bass). */
  bands?: Band[];
}

export function musicCandidates(doc: ProjectDoc, req: MusicRequest = {}): { candidates: MappedCandidate[]; refusal: Refusal | null; warnings: string[] } {
  const no = (code: Refusal['code'], message: string) => ({ candidates: [], refusal: { code, input: 'music' as const, message }, warnings: [] });
  let clip: AudioClipT | undefined;
  if (req.clipId) clip = doc.audio.find((c) => c.id === req.clipId);
  else {
    const music = doc.audio.filter((c) => c.role === 'music' && c.file);
    if (music.length > 1) return no('ambiguous_music', `музыкальных клипов несколько (${music.map((c) => c.id).join(', ')}) — укажи clipId`);
    clip = music[0];
  }
  if (!clip) return no('no_media', 'в проекте нет такого музыкального клипа — сначала импортируй трек');
  if (!clip.analysis) return no('no_music_analysis', `клип «${clip.id}» не проанализирован — запусти обычный анализ аудио`);

  // связанный со скоростью или ремапом клип идёт по своей кривой — clipOnsets (сдвиг и окно) к нему не годится
  if (clipWarp(doc, clip)) return no('ambiguous_music', `клип «${clip.id}» связан с картинкой и идёт не 1:1 — отсоедини звук, чтобы взять ритм`);
  const inst = audioInstance(doc, clip);
  const warnings: string[] = [];
  if (clip.link) warnings.push(`музыка «${clip.id}» связана с картинкой — её время идёт за клипом`);
  if (clip.muted) warnings.push(`музыкальный клип «${clip.id}» заглушён`);
  if (clip.analysis.edited?.length) warnings.push(`удары поправлены человеком (${clip.analysis.edited.join(', ')}) — берём как есть`);

  const a = clip.analysis, bar = beatLength(a.bpm) * a.beatsPerBar;
  const downbeat = (s: number) => Math.abs(s - a.downbeat - Math.round((s - a.downbeat) / bar) * bar) < 0.04;
  const found: { kind: CandidateKind; source: number; parent: number; reasons: string[] }[] = [];
  for (const band of req.bands ?? ['kick', 'snare', 'bass']) {
    for (const parent of clipOnsets(clip, band)) {
      const source = parent - clip.offset;
      found.push({ kind: `music-${band}`, source, parent, reasons: [`сохранённый анализ: ${band}${downbeat(source) ? ', первая доля такта' : ''}`] });
    }
  }
  for (const sec of a.sections) found.push({ kind: 'music-section', source: sec.t, parent: sec.t + clip.offset, reasons: [`сохранённый анализ: начало секции «${sec.label}»`] });

  const candidates = found
    .filter((f) => f.parent >= inst.start - 1e-9 && f.parent < inst.end - 1e-9)
    .sort((x, y) => x.parent - y.parent || x.kind.localeCompare(y.kind))
    .map((f, i): MappedCandidate => ({
      id: `${clip.id}#${String(i + 1).padStart(4, '0')}`, kind: f.kind, source: 'stored-music-analysis', sourceMediaId: clip.id,
      sourceTime: round4(f.source), range: [round4(f.source), round4(f.source)], confidence: null, reasons: f.reasons,
      placements: [{ instance: clip.id, shot: null, parentTimelineTime: round4(f.parent), parentRange: [round4(f.parent), round4(f.parent)], direction: 'forward', rate: 1 }],
      unmapped: [],
    }));
  return { candidates, refusal: null, warnings };
}
