/**
 * Единая точка запуска пресетов на ударах: Motion FX (Shake, Zoom Punch, Whip…) и ударные пресеты Distortion FX (Shockwave, Beat Distortion).
 * UI и MCP зовут её, не зная, чей это пресет: эффекты и ключи — одна пачка команд, одна запись Undo.
 */
import { isLaunchDistortionPreset, launchDistortionPreset } from './distortion/launch.js';
import { launchMotionPreset, motionPresetShortId, type LaunchHit, type LaunchOptions, type LaunchResult } from './motion/launch.js';
import type { ProjectDoc } from './schema.js';

export type { LaunchHit, LaunchOptions, LaunchResult };
/** Пресет оживает только запуском на ударах (иначе в покое он ничего не делает). */
export const isLaunchPreset = (id: string): boolean => motionPresetShortId(id) !== null || isLaunchDistortionPreset(id);
export function launchFxPreset(doc: ProjectDoc, id: string, target: string, hits: LaunchHit[], opts: LaunchOptions = {}): LaunchResult {
  return motionPresetShortId(id) ? launchMotionPreset(doc, id, target, hits, opts) : launchDistortionPreset(doc, id, target, hits, opts);
}
