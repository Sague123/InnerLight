/**
 * Роль прохода по имени и содержимому. Имена в HLAE задаёт человек (`mirv_streams add normal <имя>`), поэтому
 * правила — эвристика с уверенностью и причиной; неизвестное остаётся 'unknown' и назначается вручную.
 */
import type { PassRole, SourceInfo } from './types.js';

interface Rule { role: PassRole; re: RegExp; confidence: number; why: string }

// порядок важен: от узкого к широкому (hudBlack раньше hud, particlesWhite раньше particles, depth раньше всего)
const RULES: Rule[] = [
  { role: 'depth', re: /depth|dpth|zbuf|^z$|^d$/i, confidence: 0.9, why: 'имя похоже на глубину' },
  { role: 'depth', re: /^d[A-Z]/, confidence: 0.6, why: 'имя вида dNoEnts — глубина в примерах HLAE' },
  { role: 'hudBlack', re: /hud.*(black|blk)|(black|blk).*hud/i, confidence: 0.95, why: 'HUD на чёрном (hudBlack)' },
  { role: 'hudWhite', re: /hud.*(white|wht)|(white|wht).*hud/i, confidence: 0.95, why: 'HUD на белом (hudWhite)' },
  { role: 'particlesBlack', re: /(particle|ptcl|smoke|fx).*(black|blk)|(black|blk).*(particle|ptcl)/i, confidence: 0.95, why: 'частицы на чёрном' },
  { role: 'particlesWhite', re: /(particle|ptcl|smoke|fx).*(white|wht)|(white|wht).*(particle|ptcl)/i, confidence: 0.95, why: 'частицы на белом' },
  { role: 'hud', re: /hud|panorama|(^|[^a-z])ui([^a-z]|$)/i, confidence: 0.8, why: 'имя похоже на HUD' },
  { role: 'particles', re: /particle|ptcl|smoke|(^|[^a-z])fx([^a-z]|$)|effects?/i, confidence: 0.7, why: 'имя похоже на частицы' },
  { role: 'viewmodel', re: /view.?model|(^|[^a-z])vm([^a-z]|$)|hands|arms/i, confidence: 0.85, why: 'руки и оружие от первого лица' },
  { role: 'weapons', re: /weapon|wpn|gun/i, confidence: 0.85, why: 'имя похоже на оружие' },
  { role: 'players', re: /player|plyr|agent|character|people|ppl/i, confidence: 0.85, why: 'имя похоже на игроков' },
  { role: 'world', re: /world|wrld|(^|[^a-z])env([^a-z]|$)|environment|background|(^|[^a-z])bg([^a-z]|$)|(^|[^a-z])map([^a-z]|$)/i, confidence: 0.8, why: 'имя похоже на мир' },
  { role: 'matte', re: /matte|mask|alpha|(^|[^a-z])key([^a-z]|$)/i, confidence: 0.7, why: 'имя похоже на маску' },
  { role: 'beauty', re: /^(normal|screen|beauty|main|color|colou?r|rgb|default|all|n|clean|final|master)$/i, confidence: 0.9, why: 'основной поток' },
  { role: 'beauty', re: /normal|screen|beauty/i, confidence: 0.6, why: 'имя похоже на основной поток' },
  // русские имена (папки называет человек)
  { role: 'depth', re: /глубин/iu, confidence: 0.9, why: 'глубина' },
  { role: 'hud', re: /худ|интерфейс/iu, confidence: 0.75, why: 'HUD' },
  { role: 'particles', re: /частиц|дым|эффект/iu, confidence: 0.65, why: 'частицы' },
  { role: 'viewmodel', re: /рук[иа]/iu, confidence: 0.75, why: 'руки и оружие от первого лица' },
  { role: 'weapons', re: /оруж/iu, confidence: 0.8, why: 'оружие' },
  { role: 'players', re: /игрок|персонаж/iu, confidence: 0.8, why: 'игроки' },
  { role: 'world', re: /^мир|карт[аы]|окружени|фон/iu, confidence: 0.75, why: 'мир' },
  { role: 'matte', re: /маск|матт?е/iu, confidence: 0.7, why: 'маска' },
  { role: 'beauty', re: /^(кадр|основн|чист)/iu, confidence: 0.7, why: 'основной поток' },
];

export interface Classification { role: PassRole; confidence: number; reason: string }

export function classifyName(name: string): Classification | null {
  for (const r of RULES) if (r.re.test(name)) return { role: r.role, confidence: r.confidence, reason: `${r.why} («${name}»)` };
  return null;
}

/** Роль источника: по содержимому (EXR с каналом Z — глубина) и по имени прохода, затем — по настройке multi-потока. */
export function classifySource(s: Pick<SourceInfo, 'pass' | 'setting' | 'kind' | 'format' | 'exr' | 'alpha'>): Classification {
  if (s.kind !== 'video' && s.kind !== 'sequence') return { role: 'ignore', confidence: 1, reason: 'не изображение' };
  const byName = classifyName(s.pass) ?? (s.setting ? classifyName(s.setting) : null);
  const exrDepth = s.format === 'exr' && s.exr?.depthChannel != null && (s.exr.channels.length === 1 || s.exr.depthChannel === 'Z');
  if (exrDepth) {
    if (byName && byName.role !== 'depth') {
      return { role: 'depth', confidence: 0.6, reason: `EXR с каналом ${s.exr!.depthChannel} — похоже на глубину, хотя имя «${s.pass}» говорит «${byName.role}»` };
    }
    return { role: 'depth', confidence: 0.97, reason: `EXR с каналом глубины ${s.exr!.depthChannel}` };
  }
  if (byName) return byName;
  return { role: 'unknown', confidence: 0, reason: `имя «${s.pass}» не похоже ни на один проход HLAE — назначьте вручную` };
}
