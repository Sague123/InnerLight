/**
 * Запуск пресета Motion FX на ударах: эффекты + ключи — ОДНА пачка команд (`add_stack` и `set_keys`), значит один
 * `Store.dispatch`, одна запись истории и один Undo. Чистая функция документа: ничего не читает из окружения, id эффектов
 * выбираются по уже занятым в стеке, id ключей выдаёт Store (счётчик).
 *
 * Удар — `{marker}` (метка проекта: ключи ссылаются на метку, сдвиг метки двигает удар) или `{s}` (секунды; удары из
 * анализа звука запекаются в секунды). Скрытой привязки ко времени нет: «возраст удара» — обычный анимируемый параметр `time`.
 */
import type { CommandT } from '../commands.js';
import type { ProjectDoc } from '../schema.js';
import { resolveTime, timeContext } from '../time.js';
import type { Anchor, Key, TimeRef } from './bind.js';
import { buildPreset, launchOps, PRESET_DEFAULTS, PRESET_IDS, type BuildOpts } from './presets.js';

export type LaunchHit = { s: number } | { marker: string };
export interface LaunchOptions extends BuildOpts { /** Удары ближе этого порога (с) считаются одним. */ minGap?: number }
export type LaunchResult = { ok: true; commands: CommandT[]; ids: string[]; hits: number } | { ok: false; error: string };

export const MOTION_PRESET_PREFIX = 'motion-';
/** Короткий id (`bass-impact`) из id пресета реестра (`motion-bass-impact`) или самого короткого; null — это не пресет Motion FX. */
export function motionPresetShortId(id: string): string | null {
  const short = id.startsWith(MOTION_PRESET_PREFIX) ? id.slice(MOTION_PRESET_PREFIX.length) : id;
  return PRESET_IDS.includes(short) ? short : null;
}
export const isMotionPreset = (id: string): boolean => motionPresetShortId(id) !== null;

const MAX_HITS = 300;

/** Занятые id элементов стека цели (`shots/<шот>` — пост шота, `shots/<шот>/layers/<слой>` — стек слоя). */
export function stackIds(doc: ProjectDoc, target: string): Set<string> | null {
  const s = target.split('/'), shot = doc.shots.find((x) => x.id === s[1]);
  if (!shot || s[0] !== 'shots') return null;
  if (s[2] === 'layers') { const l = shot.layers.find((x) => x.id === s[3]); return l ? new Set(l.stack.map((i) => i.id)) : null; }
  return s.length === 2 ? new Set(shot.post.map((i) => i.id)) : null;
}

/** Ключи раньше нулевой секунды обрезаются: на нуле ставится ключ с линейно интерполированным значением (`{s}` не бывает отрицательным). */
export function clampKeys(keys: Key[], abs: (r: TimeRef) => number): Key[] {
  const ts = keys.map((k) => abs(k.time)), first = ts.findIndex((t) => t >= 0);
  if (first <= 0) return keys;
  if (ts[first] === 0) return keys.slice(first);
  const a = keys[first - 1]!, b = keys[first]!, u = (0 - ts[first - 1]!) / (ts[first]! - ts[first - 1]!);
  return [{ time: { s: 0 }, v: a.v + (b.v - a.v) * u }, ...keys.slice(first)];
}

export function launchMotionPreset(doc: ProjectDoc, presetId: string, target: string, hitsIn: LaunchHit[], opts: LaunchOptions = {}): LaunchResult {
  const short = motionPresetShortId(presetId);
  if (!short) return { ok: false, error: `«${presetId}» — не пресет Motion FX` };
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

  const built = buildPreset(short, opts);
  const decay = opts.decay ?? PRESET_DEFAULTS[short]!.decay;
  const ops = launchOps(built, hits, { tail: Math.max(1.5, 10 * decay) });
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
