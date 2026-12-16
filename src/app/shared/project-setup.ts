/** Пресеты кадра и частоты для настроек проекта (без DOM — проверяются в unit-тестах). */
import type { NewProjectOptions } from '../../core/defaults.js';

export interface FramePreset { id: string; label: string; w: number; h: number }

export const FRAME_PRESETS: readonly FramePreset[] = [
  { id: '16:9', label: '16:9 — горизонтальный, 1920×1080', w: 1920, h: 1080 },
  { id: '16:9-4k', label: '16:9 — 4K, 3840×2160', w: 3840, h: 2160 },
  { id: '9:16', label: '9:16 — вертикальный (Reels, Shorts, TikTok), 1080×1920', w: 1080, h: 1920 },
  { id: '1:1', label: '1:1 — квадрат, 1080×1080', w: 1080, h: 1080 },
  { id: '4:5', label: '4:5 — пост в ленту, 1080×1350', w: 1080, h: 1350 },
];

export const FPS_PRESETS: readonly number[] = [24, 25, 30, 50, 60];

export type ExportFormat = 'mp4' | 'prores' | 'png';
export const EXPORT_FORMATS: readonly { id: ExportFormat; label: string }[] = [
  { id: 'mp4', label: 'MP4 (H.264 + AAC)' },
  { id: 'prores', label: 'ProRes 422 HQ (.mov)' },
  { id: 'png', label: 'PNG-секвенция + audio.wav' },
];

/** Какой пресет у кадра w×h ('custom' — свой размер). */
export const presetOf = (w: number, h: number) => FRAME_PRESETS.find((p) => p.w === w && p.h === h)?.id ?? 'custom';

/** Настройки нового проекта: то, что выбирается в окне перед созданием. */
export interface ProjectSetup { w: number; h: number; fps: number; duration: number; media: 'link' | 'copy'; exportFormat: ExportFormat }

export const DEFAULT_SETUP: ProjectSetup = { w: 1920, h: 1080, fps: 30, duration: 12, media: 'link', exportFormat: 'mp4' };

/** Привести введённое к допустимому: размер чётный 16…8192 (кодекам нужен чётный), fps 1…240, длина 0.1…3600 с. */
export function sanitizeSetup(x: Partial<ProjectSetup>): ProjectSetup {
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const even = (v: number) => Math.min(8192, Math.max(16, Math.round(v / 2) * 2));
  return {
    w: even(num(x.w, DEFAULT_SETUP.w)),
    h: even(num(x.h, DEFAULT_SETUP.h)),
    fps: Math.min(240, Math.max(1, Math.round(num(x.fps, DEFAULT_SETUP.fps) * 1000) / 1000)),
    duration: Math.min(3600, Math.max(0.1, Math.round(num(x.duration, DEFAULT_SETUP.duration) * 100) / 100)),
    media: x.media === 'copy' ? 'copy' : 'link',
    exportFormat: x.exportFormat === 'prores' || x.exportFormat === 'png' ? x.exportFormat : 'mp4',
  };
}

export const setupToOptions = (s: ProjectSetup): NewProjectOptions => ({ ...sanitizeSetup(s) });
