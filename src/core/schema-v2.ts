import { z } from 'zod';
import { Analysis, Id } from './schema.js';
import type { ProjectV3Doc } from './schema-v3.js';

/**
 * Схема v2 (этапы 3–14) — только то, что меняет миграция v2 → v3: аудио.
 * В v2 «аудиодорожка» была одним файлом со сдвигом; в v3 это аудиоклип на дорожке A1, A2…
 * Остальные поля v2 и v3 совпадают и проверяются схемой v3 после миграции.
 */
export const AudioTrackV2 = z
  .object({
    id: Id,
    name: z.string().max(200),
    file: z.string().nullable(),
    role: z.enum(['music', 'sfx', 'voice']),
    offset: z.number(),
    gain: z.number().min(0).max(4),
    muted: z.boolean(),
    analysis: Analysis.nullable(),
  })
  .strict();

export const ProjectV2 = z.object({ version: z.literal(2), audio: z.array(AudioTrackV2) }).passthrough();

export type AudioTrackV2T = z.infer<typeof AudioTrackV2>;
/** Документ v2: как v3, но аудио — список файлов со сдвигом и без дорожек. */
export type ProjectV2Doc = Omit<ProjectV3Doc, 'version' | 'audio' | 'audioTracks'> & { version: 2; audio: AudioTrackV2T[] };
