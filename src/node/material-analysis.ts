/**
 * Декодирование локального медиа проекта для анализа материала. Только читает файлы; сеть не используется.
 * Звук — readAudioFile, кадры — VideoFrameReader (та же нумерация кадров, что в экспорте), в маленьком размере.
 */
import { createMotionAnalyzer, type MotionResult } from '../core/analysis/material/motion.js';
import type { GameInput } from '../core/analysis/material/report.js';
import { parseCam, type CamFile } from '../core/hlae/cam.js';
import type { ProjectDoc } from '../core/schema.js';
import { frameCountOf } from '../core/media.js';
import { promises as fs } from 'node:fs';
import { readAudioFile } from './audio-file.js';
import { resolveFfmpeg } from './export.js';
import { VideoFrameReader } from './media.js';
import { resolveFile } from './paths.js';

const W = 64, H = 36, MAX_SECONDS = 1200;

export interface DecodeOptions { ffmpeg?: string; audio?: boolean; video?: boolean }

/** Звук и кадры видео из проекта → вход analyzeForEdit. Ошибки декодирования не бросаются: нет данных — нет входа. */
export async function decodeGameClip(doc: ProjectDoc, projectDir: string, mediaId: string, o: DecodeOptions = {}): Promise<GameInput & { errors: string[] }> {
  const errors: string[] = [];
  const out: GameInput & { errors: string[] } = { mediaId, errors };
  const m = doc.media.find((x) => x.id === mediaId);
  if (!m || m.kind !== 'video') { errors.push(`«${mediaId}» — не видео этого проекта`); return out; }
  if ((m.dur ?? 0) > MAX_SECONDS) { errors.push(`видео длиннее ${MAX_SECONDS} с — разбей на части`); return out; }
  const file = resolveFile(projectDir, m.file), ffmpeg = o.ffmpeg ?? resolveFfmpeg();

  if (o.audio !== false && m.audio) {
    try {
      const pcm = await readAudioFile(file, { ffmpeg });
      out.audio = { samples: pcm.samples, sampleRate: pcm.sampleRate };
    } catch (e) { errors.push(`звук: ${(e as Error).message}`); }
  }
  if (o.video !== false && m.fps && m.dur) {
    const reader = new VideoFrameReader(file, W, H, m.fps, ffmpeg);
    try {
      const an = createMotionAnalyzer(m.fps, W, H);
      const n = frameCountOf(m);
      for (let k = 0; k < n; k++) if (!an.push(await reader.frame(k))) break;
      out.video = an.finish() satisfies MotionResult;
    } catch (e) { errors.push(`кадры: ${(e as Error).message}`); }
    finally { reader.close(); }
  }
  return out;
}

/** Разобранный трек камеры HLAE из проекта. */
export async function readCamera(doc: ProjectDoc, projectDir: string, mediaId: string): Promise<CamFile | null> {
  const m = doc.media.find((x) => x.id === mediaId);
  if (!m || m.kind !== 'camtrack') return null;
  const text = await fs.readFile(resolveFile(projectDir, m.file), 'utf8');
  return parseCam(text, m.name, m.cam ? { fovMode: m.cam.fovMode } : {});
}
