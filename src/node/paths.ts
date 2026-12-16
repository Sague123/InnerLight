import path from 'node:path';
import { isLinkedFile } from '../core/media.js';

/** Путь документа → путь на диске: 'media/…' — внутри папки проекта, иначе ссылка (путь ОС как есть). */
export const resolveFile = (projectDir: string, file: string) => (isLinkedFile(file) ? path.normalize(file) : path.join(projectDir, ...file.split('/')));
