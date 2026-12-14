/// <reference lib="webworker" />
import { analyzeAudio } from '../../core/analysis/analyze.js';
import type { Sensitivity } from '../../core/analysis/onsets.js';

/** Анализ в фоне, чтобы окно не подвисало на длинных треках. */
self.onmessage = (e: MessageEvent<{ id: number; samples: Float32Array; sampleRate: number; sensitivity?: Sensitivity }>) => {
  const { id, samples, sampleRate, sensitivity } = e.data;
  try {
    self.postMessage({ id, ok: true, result: analyzeAudio(samples, sampleRate, { sensitivity }) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
