import { z } from 'zod';
import type { ProjectDoc } from './schema.js';

/**
 * Схема v4 (этап 15…25) — только то, что отличает её от v5: номер версии. Форма документа не менялась; миграция v4 → v5
 * меняет СМЫСЛ одного параметра: `keyColor` у Chroma Key / Color Key / Despill был значением в цепочке эффектов, а с v5 —
 * цвет «как на экране» (его даёт пипетка), кейер сам переводит его обратной тональной кривой.
 */
export const ProjectV4 = z.object({ version: z.literal(4) }).passthrough();

/** Документ v4: как v5, но с прежним смыслом keyColor. */
export type ProjectV4Doc = Omit<ProjectDoc, 'version'> & { version: 4 };
