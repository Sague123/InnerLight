/**
 * Пресеты кинетической типографики. Пресет — не картинка и не код в рендере, а список ОБЫЧНЫХ команд движка (add_layer, set_param,
 * add_stack, set_key, add_behavior): применяется одним Store.dispatch, отменяется одним Undo, дальше правится руками как всё остальное.
 *
 * Что принадлежит пресету: аниматоры с пометкой `preset` ('<пресет>/<часть>') и ключи и поведения внутри них с id на PRESET_KEY.
 * При повторном применении заменяется только это. Аниматоры, ключи, поведения и эффекты человека остаются; вид слоя (шрифт, кегль,
 * цвет) меняется только по явному выбору (restyle). Пресет не запоминает слова: двигается любой текст, который сейчас в слое.
 *
 * Тексты-заглушки нейтральные; шрифты — встроенные, с открытой лицензией (OFL).
 */
import { PRESET_KEY } from '../commands.js';
import { getSpec } from '../registry.js';
import type { InstanceT, LayerT, ProjectDoc, TimeRefT, ValueT } from '../schema.js';
import { collectIds } from '../store.js';
import { resolveTime, shiftTime, timeContext } from '../time.js';
import { TEXT_LAYER, type AnimatorType } from './specs.js';

export type Cmd = { type: string } & Record<string, unknown>;
type Values = Record<string, ValueT>;

export interface PresetOptions {
  /** Сцена: 'shots/<id>' или 'compositions/<id>'. */
  scene: string;
  /** Готовый слой текста; нет — создаётся новый. */
  layer?: string;
  /** Новый текст. У готового слоя без него текст остаётся прежним. */
  text?: string;
  /** Метки, на которые ложится движение (по порядку фрагментов). Нет — доли сетки. */
  markers?: string[];
  /** Момент старта у пресетов без событий и начало ключей; нет — начало сцены. В композиции — её время. */
  at?: TimeRefT;
  /** Добавить уход к концу слоя. */
  exit?: boolean;
  /** Готовому слою: заменить и вид (шрифт, кегль, цвет). По умолчанию вид готового слоя не трогаем. */
  restyle?: boolean;
  /** Имя нового слоя. */
  name?: string;
}

/** Аниматор пресета: значения, ключи и поведения. part — постоянное имя части, по нему повторное применение находит своё. */
interface Part { part: string; type: AnimatorType; params: Values; keys?: Record<string, { time: TimeRefT; v: ValueT; ease?: string }[]>; behaviors?: Record<string, { type: string; params: Values }> }

interface Tools {
  /** Событие пресета: метки, если они выбраны, иначе доли. Вместе с ним — часы таймлайна: музыка не зависит от скорости шота. */
  sync: Values;
  source: Values;
  /** Поведение «Триггер» на то же событие. */
  trigger: (amount: number, release: number) => { type: string; params: Values };
  time: (offset: number) => TimeRefT;
  markers: string[];
  /** «Сдвиг старта» для аниматоров от начала сцены: столько секунд от начала слоя до at. */
  start: number;
}

export interface TextPreset {
  id: string;
  version: 1;
  name: string;
  hint: string;
  tags: readonly ('клип' | 'cs2')[];
  /** Нужны ли события: 'markers' — ложится на метки (или доли), 'audio' — слушает удары анализа, 'start' — от начала сцены. */
  timing: 'start' | 'markers' | 'audio';
  sample: string;
  /** Вид: у нового слоя — всегда, у готового — только с restyle. */
  style: Values;
  /** Ширина блока в долях ширины кадра (вид): подгонка под кадр любого формата. */
  box?: number;
  parts: (t: Tools) => Part[];
  /** Свой уход; нет — общий. */
  exit?: Values;
}

const EXIT: Values = { unit: 'letter', position: [0, 0.35], opacity: 0, blur: 0.12, duration: 0.35, stagger: 0.012, ease: 'expo-in' };

const F = { unbounded: 'bundled:unbounded', oswald: 'bundled:oswald', russo: 'bundled:russo-one', mono: 'bundled:jetbrains-mono', playfair: 'bundled:playfair-display' };

export const TEXT_PRESETS: readonly TextPreset[] = [
  {
    id: 'text-mask-rise-v1', version: 1, name: 'Выезд из-под строки', tags: ['клип'], timing: 'start', sample: 'ТИХИЙ\nСВЕТ',
    hint: 'Буквы поднимаются из невидимой щели под строкой, одна за другой. Чистое начало куплета или титр.',
    style: { font: F.unbounded, weight: 800, size: 190, leading: 1.05, letterCase: 'upper' },
    parts: (t): Part[] => [{ part: 'in', type: 'textStagger', params: { unit: 'letter', start: t.start, position: [0, -1.25], rotation: 7, opacity: 1, mask: 'line', duration: 0.85, stagger: 0.035, ease: 'expo-out', pivot: 'left' } }],
    exit: { unit: 'letter', position: [0, 1.3], opacity: 1, mask: 'line', duration: 0.5, stagger: 0.02, ease: 'expo-in' },
  },
  {
    id: 'text-word-slam-v1', version: 1, name: 'Удар словом', tags: ['cs2', 'клип'], timing: 'markers', sample: 'ОДИН *ТОЧНЫЙ* УДАР',
    hint: 'Слово прилетает из глубины и приземляется ровно на метку; блок вздрагивает от каждого удара.',
    style: { font: F.russo, size: 230, leading: 1.02, wrap: 'word', letterCase: 'upper' }, box: 0.78,
    parts: (t): Part[] => [
      { part: 'hit', type: 'textStagger', params: { ...t.sync, unit: 'word', per: 'word', land: 1, scale: [3.4, 3.4], rotation: -6, opacity: 0, blur: 0.22, duration: 0.24, stagger: 0, ease: 'ease-in' } },
      { part: 'kickback', type: 'textPulse', params: { ...t.source, unit: 'all', order: 'forward', stagger: 0, position: [0, 0], scale: [1.09, 1.09], attack: 0, release: 0.09 } },
      { part: 'shake', type: 'textWiggle', params: { clock: 'track', unit: 'all', freq: 26, mode: 'step', position: [0.09, 0.07], rotation: 2.2, amount: 0 }, behaviors: { amount: t.trigger(1, 0.11) } },
    ],
  },
  {
    id: 'text-word-flash-v1', version: 1, name: 'Слово в кадр', tags: ['cs2'], timing: 'markers', sample: 'БЫСТРО ТОЧНО ГРОМКО СНОВА',
    hint: 'По одному слову на весь кадр: смена — на каждой метке, удар масштаба и смена цвета. Слова берутся из текста слоя.',
    style: { font: F.russo, size: 300, fit: 'block', maxSize: 620, letterCase: 'upper', tracking: -0.01 }, box: 0.86,
    parts: (t): Part[] => [
      { part: 'step', type: 'textStep', params: { ...t.source, unit: 'word', before: 'first', after: 'hold', color: '#FFB020', colorAmount: 1 } },
      { part: 'punch', type: 'textPulse', params: { ...t.source, unit: 'all', order: 'forward', stagger: 0, position: [0, 0], scale: [1.16, 1.16], attack: 0.005, release: 0.1 } },
      { part: 'jolt', type: 'textWiggle', params: { clock: 'track', unit: 'letter', freq: 30, mode: 'step', position: [0.03, 0.12], rotation: 6, amount: 0 }, behaviors: { amount: t.trigger(1, 0.07) } },
    ],
  },
  {
    id: 'text-kick-wave-v1', version: 1, name: 'Волна от бочки', tags: ['клип', 'cs2'], timing: 'audio', sample: 'НИЗКИЕ ЧАСТОТЫ',
    hint: 'Каждый удар бочки поднимает буквы волной от центра: рост, насыщенность и цвет. Нужен анализ трека.',
    style: { font: F.unbounded, weight: 500, size: 128, letterCase: 'upper' },
    parts: (t): Part[] => [
      { part: 'in', type: 'textStagger', params: { unit: 'letter', order: 'center', start: t.start, position: [0, -0.4], opacity: 0, duration: 0.5, stagger: 0.02, ease: 'quint-out' } },
      { part: 'wave', type: 'textPulse', params: { clock: 'track', source: 'kick', unit: 'letter', order: 'center', stagger: 0.022, position: [0, 0.16], scale: [1.04, 1.6], weight: 380, pivot: 'baseline', attack: 0.02, release: 0.17, color: '#FFB020', colorAmount: 0.95 } },
    ],
  },
  {
    id: 'text-hud-decode-v1', version: 1, name: 'Расшифровка HUD', tags: ['cs2'], timing: 'start', sample: 'ЦЕЛЬ ОБНАРУЖЕНА\nСЕКТОР B — 00:38',
    hint: 'Моноширинные строки печатаются случайными знаками и встают на место. Подписи, статистика, плашки игрока.',
    style: { font: F.mono, weight: 700, size: 92, leading: 1.45, align: 'left', position: [-560, 0, 0], fillColor: '#E9FFF2', letterCase: 'upper' },
    parts: (t): Part[] => [
      { part: 'type', type: 'textStagger', params: { unit: 'letter', start: t.start, position: [0, 0], opacity: 0, duration: 0.02, stagger: 0.028, ease: 'linear' } },
      { part: 'code', type: 'textStagger', params: { unit: 'letter', start: t.start, position: [0, 0], opacity: 1, scramble: 1, color: '#35F29A', colorAmount: 1, duration: 0.55, stagger: 0.028, ease: 'linear', scrambleRate: 24 } },
    ],
    exit: { unit: 'letter', order: 'random', position: [0, 0], opacity: 0, scramble: 1, color: '#35F29A', colorAmount: 1, duration: 0.25, stagger: 0.006, ease: 'linear' },
  },
  {
    id: 'text-glitch-jolt-v1', version: 1, name: 'Глитч-рывок', tags: ['cs2', 'клип'], timing: 'markers', sample: 'СБОЙ СИСТЕМЫ',
    hint: 'Текст стоит спокойно, а на каждой метке буквы на мгновение рвёт: сдвиг, наклон, чужие знаки и цвет.',
    style: { font: F.oswald, weight: 700, size: 270, letterCase: 'upper' },
    parts: (t): Part[] => [
      { part: 'tear', type: 'textWiggle', params: { clock: 'track', unit: 'letter', freq: 24, mode: 'step', correlation: 0.45, position: [0.34, 0.1], rotation: 0, skew: 26, color: '#28E0FF', colorAmount: 1, scramble: 0.55, scrambleRate: 24, amount: 0 }, behaviors: { amount: t.trigger(1.3, 0.13) } },
      { part: 'slip', type: 'textWiggle', params: { clock: 'track', unit: 'word', freq: 18, mode: 'step', position: [0.4, 0.05], rotation: 0, scale: [1.25, 0.8], amount: 0 }, behaviors: { amount: t.trigger(1, 0.09) } },
    ],
  },
  {
    id: 'text-elastic-pop-v1', version: 1, name: 'Пружина', tags: ['клип'], timing: 'start', sample: 'ПРЫГ-СКОК',
    hint: 'Буквы выскакивают в случайном порядке и пружинят. Лёгкий, игровой акцент в припеве.',
    style: { font: F.unbounded, weight: 900, size: 215, fillColor: '#FFD34E', letterCase: 'upper' },
    parts: (t): Part[] => [{ part: 'in', type: 'textStagger', params: { unit: 'letter', order: 'random', start: t.start, position: [0, -0.35], scale: [0, 0], rotation: -40, opacity: 1, duration: 1.05, stagger: 0.055, ease: 'elastic', pivot: 'baseline' } }],
    exit: { unit: 'letter', order: 'random', position: [0, 0], scale: [0, 0], rotation: 30, opacity: 1, duration: 0.3, stagger: 0.02, ease: 'anticipate' },
  },
  {
    id: 'text-outline-sweep-v1', version: 1, name: 'Контур → заливка', tags: ['клип', 'cs2'], timing: 'markers', sample: 'НАД ГОРОДОМ',
    hint: 'Пустой контур заполняется бегущей полосой (диапазон с ключами). Две метки — начало и конец пробега.',
    style: { font: F.russo, size: 210, stroke: true, strokeWidth: 4, strokeColor: '#F4F5F7', strokeAlign: 'outside', tracking: 0.04, letterCase: 'upper' },
    parts: (t): Part[] => {
      const m = t.markers, clock: Values = m.length ? { clock: 'track' } : {};
      const from = m[0] ? { marker: m[0], offset: 0 } : t.time(0.4), to = m[1] ? { marker: m[1], offset: 0 } : m[0] ? { marker: m[0], offset: 1.2 } : t.time(1.6);
      return [
        { part: 'empty', type: 'textRange', params: { ...clock, unit: 'letter', start: 0, end: 1.4, feather: 0.22, position: [0, 0], opacity: 1, fillOpacity: 0 }, keys: { offset: [{ time: from, v: -0.15, ease: 'ease' }, { time: to, v: 1.15 }] } },
        { part: 'crest', type: 'textRange', params: { ...clock, unit: 'letter', start: -0.2, end: 0.2, shape: 'smooth', position: [0, 0.16], scale: [1.12, 1.12], opacity: 1, color: '#FFB020', colorAmount: 1 }, keys: { offset: [{ time: from, v: -0.25, ease: 'ease' }, { time: to, v: 1.25 }] } },
      ];
    },
  },
  {
    id: 'text-cinema-tracking-v1', version: 1, name: 'Кино: дыхание трекинга', tags: ['клип'], timing: 'start', sample: 'где-то далеко',
    hint: 'Медленный титр: буквы проявляются из размытия от центра, строка едва заметно расходится весь план.',
    style: { font: F.playfair, weight: 500, italic: true, size: 170, tracking: 0.02 },
    parts: (t): Part[] => [
      { part: 'in', type: 'textStagger', params: { unit: 'letter', order: 'center', start: t.start, position: [0, 0], opacity: 0, blur: 0.28, duration: 1.7, stagger: 0.07, ease: 'ease-out' } },
      { part: 'drift', type: 'textRange', params: { unit: 'letter', position: [0, 0], opacity: 1, tracking: 0.22 }, keys: { amount: [{ time: t.time(0), v: 0, ease: 'linear' }, { time: t.time(6), v: 1.2 }] } },
    ],
    exit: { unit: 'letter', order: 'edges', position: [0, 0], opacity: 0, blur: 0.25, duration: 0.8, stagger: 0.03, ease: 'ease-in' },
  },
  {
    id: 'text-karaoke-marks-v1', version: 1, name: 'Караоке по меткам', tags: ['клип'], timing: 'markers', sample: 'каждое слово\nждёт свою *метку*',
    hint: 'Строка видна целиком, слово загорается на своей метке и чуть приподнимается. Для слов песни — старт «Слова песни».',
    style: { font: F.unbounded, weight: 700, size: 132, leading: 1.35 },
    parts: (t): Part[] => [
      { part: 'light', type: 'textStagger', params: { ...t.sync, unit: 'word', per: 'word', position: [0, 0], opacity: 0.32, color: '#8A93A6', colorAmount: 1, duration: 0.09, stagger: 0, ease: 'linear' } },
      { part: 'lift', type: 'textPulse', params: { ...t.source, unit: 'word', order: 'forward', hits: 'turn', position: [0, 0.14], scale: [1.08, 1.08], attack: 0.03, release: 0.22 } },
    ],
  },
  {
    id: 'text-flip-cascade-v1', version: 1, name: 'Каскад переворота', tags: ['клип', 'cs2'], timing: 'markers', sample: 'ПОВОРОТ\nСЮЖЕТА',
    hint: 'Буквы переворачиваются из ребра от краёв к центру; каждая строка — со своей метки.',
    style: { font: F.oswald, weight: 700, size: 250, leading: 1.12, tracking: 0.03, letterCase: 'upper' },
    parts: (t): Part[] => [{ part: 'in', type: 'textStagger', params: { ...t.sync, unit: 'letter', per: 'line', order: 'edges', position: [0, 0.32], flip: [96, 0], skew: 14, opacity: 0, duration: 0.55, stagger: 0.045, ease: 'back-out', color: '#FF4D5E', colorAmount: 1 } }],
  },
  {
    id: 'text-scatter-assemble-v1', version: 1, name: 'Сборка из осколков', tags: ['cs2', 'клип'], timing: 'markers', sample: 'ФИНАЛ',
    hint: 'Буквы летят со всех сторон и собираются точно к первой метке; в момент сборки — удар.',
    style: { font: F.unbounded, weight: 900, size: 260, letterCase: 'upper' },
    parts: (t): Part[] => {
      const one: Values = t.markers.length ? { markers: t.markers[0]! } : {};
      return [
        { part: 'fly', type: 'textStagger', params: { ...t.sync, ...one, unit: 'letter', per: 'all', order: 'random', land: 1, position: [0, 0], scatter: [3.4, 1.9], spin: 220, scale: [0.4, 0.4], opacity: 0, blur: 0.14, duration: 0.9, stagger: 0, ease: 'ease-in' } },
        { part: 'boom', type: 'textPulse', params: { ...t.source, ...one, unit: 'letter', order: 'center', stagger: 0.012, position: [0, 0], scale: [1.22, 1.22], attack: 0, release: 0.16, color: '#FFB020', colorAmount: 1 } },
      ];
    },
  },
];

export const listTextPresets = () => TEXT_PRESETS.map(({ id, version, name, hint, tags, timing, sample }) => ({ id, version, name, hint, tags, timing, sample }));
/** Пресет, который сейчас стоит на слое (по пометкам его аниматоров), или null. */
export const presetOf = (l: Pick<LayerT, 'stack'>): string | null => l.stack.find((i) => i.preset)?.preset?.split('/')[0] ?? null;

const sceneOf = (doc: ProjectDoc, path: string): { layers: LayerT[]; start: number; kind: 'shot' | 'comp'; id: string; w: number } | null => {
  const [root, id] = path.split('/');
  if (root === 'shots') { const s = doc.shots.find((x) => x.id === id); return s && !s.comp ? { layers: s.layers, start: resolveTime(timeContext(doc), s.start), kind: 'shot', id: s.id, w: doc.comp.w } : null; }
  const c = root === 'compositions' ? doc.compositions.find((x) => x.id === id) : undefined;
  return c ? { layers: c.layers, start: 0, kind: 'comp', id: c.id, w: c.w } : null;
};
const mine = (id: string) => id.startsWith(PRESET_KEY);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Пресет → команды для одного dispatch. null — нет пресета, сцены или слоя (или слой — не 2D-текст). */
export function textPresetCommands(doc: ProjectDoc, presetId: string, o: PresetOptions): {
  commands: Cmd[]; layer: string;
  /** Ключи, поведения и выражения человека внутри аниматоров прежнего пресета, которых в новом нет: уйдут вместе с аниматором (Undo вернёт). */
  lost: number;
} | null {
  const preset = TEXT_PRESETS.find((p) => p.id === presetId), scene = sceneOf(doc, o.scene);
  if (!preset || !scene) return null;
  const had = o.layer ? scene.layers.find((l) => l.id === o.layer) : undefined;
  if (o.layer && had?.type !== TEXT_LAYER) return null;
  // id даём сами: ключам и поведениям в этой же пачке нужен путь к только что созданному аниматору
  const taken = collectIds(doc);
  const fresh = (base: string) => { let id = base, k = 2; while (taken.has(id)) id = `${base}${k++}`; taken.add(id); return id; };
  const layer = had?.id ?? fresh('text'), path = `${o.scene}/layers/${layer}`;
  const markers = (o.markers ?? []).filter((m) => doc.markers.some((x) => x.id === m));
  const tc = timeContext(doc), at: TimeRefT = o.at ?? { s: scene.start };
  const src = markers.length ? 'markers' : 'beat', ids: Values = markers.length ? { markers: markers.join(',') } : { markers: '' };
  const parts = preset.parts({
    markers, start: Math.round((resolveTime(tc, at) - scene.start - (had?.localRange?.start ?? had?.localOrigin ?? 0)) * 1e4) / 1e4,
    sync: { sync: src, clock: 'track', ...ids }, source: { source: src, clock: 'track', ...ids },
    trigger: (amount, release) => ({ type: 'trigger', params: { source: src, ...ids, amount, release, attack: 0.005 } }),
    time: (offset) => shiftTime(tc, at, offset),
  });
  if (o.exit) parts.push({ part: 'out', type: 'textStagger', params: { ...(preset.exit ?? EXIT), phase: 'out', sync: 'end' } });

  const commands: Cmd[] = [];
  const style: Values = { ...preset.style, ...(preset.box ? { boxWidth: Math.round(scene.w * preset.box) } : {}) };
  if (!had) {
    const body = { id: layer, type: TEXT_LAYER, name: o.name ?? preset.name, params: { ...style, text: o.text ?? preset.sample } };
    commands.push(scene.kind === 'shot' ? { type: 'add_layer', shot: scene.id, layer: body } : { type: 'add_local_layer', comp: scene.id, layer: body });
  } else {
    // «Караоке» и «Слово в кадр» без вида не меняются; вид — только по явному выбору. Ключи человека на этих параметрах остаются.
    const values: Values = { ...(o.restyle ? style : {}), ...(o.text !== undefined ? { text: o.text } : {}) };
    for (const [k, value] of Object.entries(values)) if (!same(had.params[k]?.value, value)) commands.push({ type: 'set_param', target: `${path}/params/${k}`, value });
  }

  // своё от прошлого применения: та же часть того же пресета обновляется на месте, остальное своё — уходит
  const owned = (had?.stack ?? []).filter((i) => i.preset), keep = new Map<string, InstanceT>();
  for (const p of parts) { const i = owned.find((x) => x.preset === `${preset.id}/${p.part}` && x.type === p.type && !keep.has(p.part)); if (i) keep.set(p.part, i); }
  let lost = 0;
  for (const i of owned) if (![...keep.values()].includes(i)) {
    for (const p of Object.values(i.params)) lost += p.keys.filter((k) => !mine(k.id)).length + p.behaviors.filter((b) => !mine(b.id)).length + (p.expr ? 1 : 0);
    commands.push({ type: 'remove_stack', target: path, item: i.id });
  }
  for (const p of parts) {
    const prev = keep.get(p.part), id = prev?.id ?? fresh(`${layer}_${p.part}`), base = `${path}/stack/${id}/params`;
    if (!prev) commands.push({ type: 'add_stack', target: path, item: { id, type: p.type, params: p.params, preset: `${preset.id}/${p.part}` } });
    else {
      if (!prev.enabled) commands.push({ type: 'set_stack', target: path, item: id, enabled: true });
      for (const [name, spec] of Object.entries(getSpec('animator', p.type)!.params)) {
        const cur = prev.params[name], value = p.params[name] ?? (spec.default as ValueT);
        if (!same(cur?.value, value)) commands.push({ type: 'set_param', target: `${base}/${name}`, value });
        for (const k of cur?.keys ?? []) if (mine(k.id)) commands.push({ type: 'delete_key', target: `${base}/${name}`, key: k.id });
        for (const b of cur?.behaviors ?? []) if (mine(b.id)) commands.push({ type: 'remove_behavior', target: `${base}/${name}`, behavior: b.id });
      }
    }
    for (const [name, keys] of Object.entries(p.keys ?? {})) for (const k of keys) commands.push({ type: 'set_key', target: `${base}/${name}`, key: { id: fresh(PRESET_KEY), ...k } });
    for (const [name, b] of Object.entries(p.behaviors ?? {})) commands.push({ type: 'add_behavior', target: `${base}/${name}`, behavior: { id: fresh(`${PRESET_KEY}_b`), ...b } });
  }
  return { commands, layer, lost };
}

/** Проверка набора: все параметры пресетов есть в реестре (для тестов и для сборки). */
export function unknownPresetParams(): string[] {
  const spec = getSpec('layer', TEXT_LAYER)!;
  return TEXT_PRESETS.flatMap((p) => Object.keys(p.style).filter((k) => !spec.params[k]).map((k) => `${p.id}: ${k}`));
}
