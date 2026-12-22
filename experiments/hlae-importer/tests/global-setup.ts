import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { makeAcceptanceSet } from '../src/synth/make.ts';

declare module 'vitest' {
  export interface ProvidedContext { acc: string }
}

/** Синтетические записи HLAE для всех тестов: 500/300 fps, видео + камера + глубина, пропуски, битые файлы, плоская раскладка. */
export default async function setup(project: TestProject) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hlae-acc-'));
  await makeAcceptanceSet(path.join(root, 'acc'));
  project.provide('acc', path.join(root, 'acc'));
  return async () => { await rm(root, { recursive: true, force: true }); };
}
