/**
 * Запуск ударного пресета Distortion FX (Shockwave, Beat Distortion): эффекты + ключи — ОДНА пачка команд (`add_stack` и `set_keys`),
 * значит один `Store.dispatch`, одна запись истории и один Undo. Чистая функция документа.
 *
 * Удар — `{marker}` (метка проекта: ключи ссылаются на метку, сдвиг метки двигает удар) или `{s}` (секунды). Эффекты запускаются с
 * часами `track`: ключи идут по времени родительского таймлайна (там, где метки и плейхед), поэтому удар попадает в метку
 * при ускорении/замедлении, реверсе, стоп-кадре и смещении времени шота.
 */
import type { CommandT } from '../commands.js';
import type { ProjectDoc } from '../schema.js';
import { resolveTime, timeContext } from '../time.js';
import type { Anchor, TimeRef } from '../motion/bind.js';
import { clampKeys, stackIds, type LaunchHit, type LaunchOptions, type LaunchResult } from '../motion/launch.js';
import { buildPreset, launchOps, PRESET_DEFAULTS, PRESET_IDS } from './presets.js';

export const DISTORTION_PRESET_PREFIX = 'distortion-';
/** Короткий id (`shockwave`) из id пресета реестра (`distortion-shockwave`); null — это не пресет Distortion FX. */
export function distortionPresetShortId(id: string): string | null {
  const short = id.startsWith(DISTORTION_PRESET_PREFIX) ? id.slice(DISTORTION_PRESET_PREFIX.length) : id;
  return PRESET_IDS.includes(short) ? short : null;
}
/** Пресет, которому нужны удары (в покое ничего не искажает). */
export const isLaunchDistortionPreset = (id: string): boolean => { const s = distortionPresetShortId(id); return !!s && !PRESET_DEFAULTS[s]!.continuous; };

const MAX_HITS = 300;

export function launchDistortionPreset(doc: ProjectDoc, presetId: string, target: string, hitsIn: LaunchHit[], opts: LaunchOptions = {}): LaunchResult {
  const short = distortionPresetShortId(presetId);
  if (!short) return { ok: false, error: `«${presetId}» — не пресет Distortion FX` };
  if (PRESET_DEFAULTS[short]!.continuous) return { ok: false, error: `«${presetId}» — непрерывный пресет: добавьте его как обычный, удары не нужны` };
  const used = stackIds(doc, target);
  if (!used) return { ok: false, error: `цель «${target}» не найдена: нужен шот (shots/<id>) или слой (shots/<id>/layers/<id>)` };
  const tc = timeContext(doc), minGap = opts.minGap ?? 0.01;
  const anchors: Anchor[] = [];
  for (const h of hitsIn) {
    if ('marker' in h) {
      const m = doc.markers.find((x) => x.id === h.marker);
      if (!m) return { ok: false, error: `метка «${h.marker}» не найдена` };
      anchors.push({ marker: h.marker, at: resolveTime(tc, m.time) });
    } else if (Number.isFinite(h.s) && h.s >= 0) anchors.push({ s: h.s });
    else return { ok: false, error: 'момент удара — число секунд ≥ 0' };
  }
  const at = (a: Anchor) => ('marker' in a ? a.at : a.s);
  anchors.sort((a, b) => at(a) - at(b));
  const hits = anchors.filter((a, i) => i === 0 || at(a) - at(anchors[i - 1]!) > minGap);
  if (!hits.length) return { ok: false, error: 'нет ударов: поставьте плейхед или выберите метки' };
  if (hits.length > MAX_HITS) return { ok: false, error: `слишком много ударов (${hits.length}); максимум ${MAX_HITS} за один запуск` };

  const built = buildPreset(short, { ...(opts.intensity !== undefined ? { intensity: opts.intensity } : {}), ...(opts.decay !== undefined ? { decay: opts.decay } : {}) });
  const ops = launchOps(built, hits);
  const commands: CommandT[] = [], ids: string[] = [];
  const abs = (r: TimeRef): number => ('s' in r ? r.s : 'beat' in r ? NaN : resolveTime(tc, r));
  built.preset.items.forEach((item, idx) => {
    let n = 1, id = `${short}-${idx + 1}`;
    while (used.has(id)) id = `${short}-${idx + 1}-${++n}`;
    used.add(id); ids.push(id);
    commands.push({ type: 'add_stack', target, item: { id, type: item.type, params: { ...(item.params as Record<string, number | string | boolean | number[]>), clock: 'track' } } });
    const path = (p: string) => (target.includes('/layers/') ? `${target}/stack/${id}/params/${p}` : `${target}/post/${id}/params/${p}`);
    for (const op of ops.filter((o) => o.item === idx)) {
      commands.push({ type: 'set_keys', target: path(op.param), keys: clampKeys(op.keys, abs).map((k) => ({ time: k.time, v: k.v, ease: 'linear' as const })) });
    }
  });
  return { ok: true, commands, ids, hits: hits.length };
}
