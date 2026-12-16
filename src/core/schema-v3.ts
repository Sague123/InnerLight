import { z } from 'zod';
import type { AudioClipT, ProjectDoc, ShotT } from './schema.js';

/**
 * Схема v3 (этап 15) — только то, что меняет миграция v3 → v4: шоты без видеодорожки и своих параметров,
 * у проекта нет видеодорожек и настроек. Остальные поля v3 и v4 совпадают и проверяются схемой v4 после миграции.
 */
export const ShotV3 = z.object({ id: z.string() }).passthrough().refine((s) => !('track' in s) && !('params' in s), 'в v3 у шота нет track и params');

export const ProjectV3 = z
  .object({ version: z.literal(3), shots: z.array(ShotV3) })
  .passthrough()
  .refine((d) => !('videoTracks' in d) && !('settings' in d) && !('media' in d), 'в v3 нет videoTracks, media и settings');

export type ShotV3T = Omit<ShotT, 'track' | 'params'>;
export type AudioClipV3T = Omit<AudioClipT, 'link'>;
/** Документ v3: как v4, но шоты без дорожки и параметров, клипы без связи с шотом, нет видеодорожек, медиа и настроек проекта. */
export type ProjectV3Doc = Omit<ProjectDoc, 'version' | 'shots' | 'videoTracks' | 'settings' | 'media' | 'audio' | 'audioAssets' | 'compositions' | 'browser'> & { version: 3; shots: ShotV3T[]; audio: AudioClipV3T[] };
