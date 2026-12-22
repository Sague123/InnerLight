/**
 * Пресеты «Времени» шота и медиа: стоп-кадр с плейхеда, реверс, бумеранг, разгон → слоумо на дроп (по долям).
 * Каждый — обычные команды (скорость с ключами), поэтому всё правится дальше руками и отменяется одним undo.
 */
import { evalContext, compLayerTime, mediaFileTime, shotSceneTime } from '../../core/evaluate.js';
import type { ProjectDoc } from '../../core/schema.js';
import { beatLength, resolveTime, timeContext } from '../../core/time.js';

export type TimePreset = 'freeze' | 'reverse' | 'boomerang' | 'drop';
export const TIME_PRESETS: { id: TimePreset; label: string; title: string }[] = [
  { id: 'freeze', label: 'Стоп-кадр', title: 'С плейхеда картинка стоит' },
  { id: 'reverse', label: 'Реверс', title: 'Весь отрезок задом наперёд: от последнего кадра к первому' },
  { id: 'boomerang', label: 'Бумеранг', title: 'Первая половина вперёд, вторая — назад' },
  { id: 'drop', label: 'Слоумо на дроп', title: 'Разгон за такт до доли у плейхеда, на ней — 25 %, через такт — снова 100 %' },
];

type Cmd = Record<string, unknown>;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/**
 * Команды пресета. owner — 'shots/<шот>', слой «Медиа» или «Композиция» шота или композиции; t — плейхед (в композиции — её время).
 * null — пресет здесь не к месту.
 */
export function timePresetCommands(doc: ProjectDoc, owner: string, preset: TimePreset, t: number): Cmd[] | null {
  const segs = owner.split('/');
  const comp = segs[0] === 'compositions' ? doc.compositions.find((c) => c.id === segs[1]) : undefined;
  const shot = segs[0] === 'shots' ? doc.shots.find((s) => s.id === segs[1]) : undefined;
  const layer = segs[3] ? (comp ?? shot)?.layers.find((l) => l.id === segs[3]) : undefined;
  if ((!shot && !comp) || (segs[3] ? layer?.type !== 'media' && layer?.type !== 'comp' : !shot)) return null;
  const tc = timeContext(doc);
  const a = (shot ? resolveTime(tc, shot.start) : 0) + (layer?.localOrigin ?? 0);
  const b = layer?.localRange?.end ?? (shot ? resolveTime(tc, shot.end) : comp!.duration);
  const params = layer ? layer.params : shot!.params;
  const out: Cmd[] = [];
  if (params.timeMode?.value === 'remap') out.push({ type: 'set_param', target: `${owner}/params/timeMode`, value: 'speed' });
  const speed = `${owner}/params/speed`;
  const keys = (list: { time: Record<string, number>; v: number; ease: string }[]) => out.push({ type: 'set_keys', target: speed, keys: list });
  if (preset === 'freeze') {
    if (t <= a || t >= b) return null;
    keys([{ time: { s: r4(a) }, v: 100, ease: 'hold' }, { time: { s: r4(t) }, v: 0, ease: 'hold' }]);
  } else if (preset === 'boomerang') {
    const mid = r4((a + b) / 2);
    keys([{ time: { s: r4(a) }, v: 100, ease: 'hold' }, { time: { s: mid }, v: -100, ease: 'hold' }]);
  } else if (preset === 'drop') {
    // доля у плейхеда — дроп; ключи на долях, чтобы ехали вместе с сеткой
    const bl = beatLength(doc.grid.bpm), bar = doc.grid.beatsPerBar;
    const beat = Math.round((t - doc.grid.downbeat) / bl);
    keys([
      { time: { beat: beat - bar }, v: 100, ease: 'ease' },
      { time: { beat: beat - 1 }, v: 200, ease: 'ease-in' },
      { time: { beat }, v: 25, ease: 'ease' },
      { time: { beat: beat + bar }, v: 100, ease: 'linear' },
    ]);
  } else {
    // реверс: стартуем с того, что сейчас видно в конце отрезка
    const ctx = evalContext(doc);
    const sceneEnd = shot ? shotSceneTime(ctx, shot, b - 1e-6) : b - 1e-6;
    out.push({ type: 'set_keys', target: speed, keys: [] }, { type: 'set_param', target: speed, value: -100 });
    if (layer?.type === 'comp') out.push({ type: 'set_param', target: `${owner}/params/start`, value: r4(compLayerTime(ctx, owner, layer, sceneEnd, a).raw) });
    else if (layer) out.push({ type: 'set_param', target: `${owner}/params/start`, value: r4(Math.max(0, mediaFileTime(ctx, owner, layer, sceneEnd, a))) });
    else out.push({ type: 'set_param', target: `${owner}/params/timeOffset`, value: r4(sceneEnd - a) });
  }
  return out;
}
