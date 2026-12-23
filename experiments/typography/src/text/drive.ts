/**
 * Связь с движком: кадр evaluate(doc, t) → кадры текста всех слоёв `text2d`. События берёт eventTimes ядра — та же сетка, те же удары
 * анализа и метки, что у поведения «Триггер», — поэтому текст стоит на музыке так же, как всё остальное.
 *
 * При интеграции это место переезжает в evaluate: LayerFrame получит готовые моменты, и рендер не будет заглядывать в документ.
 */
import { eventTimes, sceneRef, strHash, type EvalContext, type LayerFrame, type ShotFrame } from '../../../../src/core/evaluate.js';
import { lyricText } from '../../../../src/core/lyrics.js';
import type { LayerT, ValueT } from '../../../../src/core/schema.js';
import { resolveTime } from '../../../../src/core/time.js';
import { animateText, type AnimatorInput, type TextClock, type TextFrame } from './animate.js';
import type { FontBook } from './font.js';
import { layoutText, textStyle } from './layout.js';
import { isTextAnimator, TEXT_LAYER } from './specs.js';

const docLayer = (ctx: EvalContext, scene: ShotFrame, id: string): LayerT | undefined =>
  (scene.comp ? ctx.comps.get(scene.comp)?.layers : ctx.doc.shots.find((s) => s.id === scene.id)?.layers)?.find((l) => l.id === id);

/** Моменты событий аниматора; null — он идёт от начала или конца сцены, события не нужны. */
function eventsOf(ctx: EvalContext, a: AnimatorInput): number[] | null {
  const source = String((a.type === 'textPulse' ? a.params.source : a.type === 'textStagger' ? a.params.sync : 'start') ?? 'start');
  if (source === 'start' || source === 'end') return null;
  if (source === 'words') return ctx.doc.words.map((w) => resolveTime(ctx.time, w.t)).sort((x, y) => x - y);
  const { division, markers, times, track } = a.params as Record<string, ValueT>;
  return eventTimes(ctx, { source, division, markers, times, track });
}

export function textClock(ctx: EvalContext, scene: ShotFrame, l: LayerFrame, t: number): TextClock {
  const own = docLayer(ctx, scene, l.id), ref = sceneRef(ctx, scene.id), range = own?.localRange;
  const from = range?.start ?? 0, dur = (range?.end ?? scene.end - scene.start) - from;
  const events = new Map<string, readonly number[]>();
  for (const i of l.stack) if (isTextAnimator(i.type)) { const e = eventsOf(ctx, i); if (e) events.set(i.id, e); }
  const start = ref?.start ?? scene.start;
  return {
    local: scene.local - from, dur, real: t,
    // слой композиции со своим началом: события считаются от него (точно при скорости 100 %, иначе — от начала сцены)
    realStart: range && ref?.shift !== null && ref ? from - ref.shift : start,
    // прежний путь слоя (salt) сохраняет случайность при сборке в прекомпозицию — как у wiggle
    seed: (ctx.doc.comp.seed + strHash(l.salt ?? `${scene.comp ? `compositions/${scene.comp}` : `shots/${scene.id}`}/layers/${l.id}`)) | 0,
    events,
  };
}

/** Кадр текста одного слоя. */
export function evalText(ctx: EvalContext, scene: ShotFrame, l: LayerFrame, t: number, book: FontBook): TextFrame {
  const lyric = lyricText(ctx.doc, ctx.time, l.source, t);
  const params = lyric === null ? l.params : { ...l.params, text: lyric };
  return animateText(layoutText(textStyle(params), book), params, l.stack, textClock(ctx, scene, l, t), book);
}

/** Все слои текста сцены (без вложенных композиций). */
export const evalTexts = (ctx: EvalContext, scene: ShotFrame, t: number, book: FontBook): { layer: LayerFrame; frame: TextFrame }[] =>
  scene.layers.filter((l) => l.type === TEXT_LAYER).map((layer) => ({ layer, frame: evalText(ctx, scene, layer, t, book) }));
