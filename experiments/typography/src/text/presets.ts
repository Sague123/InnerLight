/**
 * Пресеты кинетической типографики. Пресет — не картинка и не код в рендере, а список ОБЫЧНЫХ команд движка (add_layer, set_param,
 * add_stack, set_keys, add_behavior): применяется одним Store.dispatch, отменяется одним Undo, дальше правится руками как всё остальное.
 *
 * Тексты — только нейтральные заглушки; шрифты — встроенные, с открытой лицензией (OFL, см. fonts/).
 */
import { getSpec } from '../../../../src/core/registry.js';
import type { LayerT, ProjectDoc, TimeRefT, ValueT } from '../../../../src/core/schema.js';
import { collectIds } from '../../../../src/core/store.js';
import { resolveTime, shiftTime, timeContext } from '../../../../src/core/time.js';
import { clusters } from './layout.js';
import { ANIMATORS, TEXT_LAYER, type AnimatorType } from './specs.js';

export type Cmd = { type: string } & Record<string, unknown>;
type Values = Record<string, ValueT>;

export interface PresetOptions {
  /** Сцена: 'shots/<id>' или 'compositions/<id>'. */
  scene: string;
  /** Готовый слой текста; нет — создаётся новый. */
  layer?: string;
  text?: string;
  /** Метки, на которые ложится движение (по порядку слов). Нет — доли сетки. */
  markers?: string[];
  /** Момент старта у пресетов без событий и начало ключей; нет — начало сцены. */
  at?: TimeRefT;
  /** Добавить уход к концу сцены. */
  exit?: boolean;
  /** Готовому слою: заменить и вид (шрифт, кегль, цвет). По умолчанию у готового слоя вид не трогаем. */
  restyle?: boolean;
  /** Убрать прежние аниматоры текста слоя (по умолчанию — да: пресеты не громоздятся друг на друга). */
  replace?: boolean;
}

interface Tools {
  text: string;
  /** Событие пресета: метки, если они выбраны, иначе доли. */
  sync: Values & { sync: string };
  source: Values & { source: string };
  /** Поведение «Триггер» на то же событие. */
  trigger: (amount: number, release: number, extra?: Values) => { type: 'trigger'; params: Values };
  time: (offset: number) => TimeRefT;
  markers: string[];
  compW: number;
  /** «Сдвиг старта» для аниматоров от начала сцены: столько секунд от начала сцены до at. */
  start: number;
  animator: (type: AnimatorType, suffix: string, params: Values) => string;
  keys: (path: string, keys: { time: TimeRefT; v: ValueT; ease?: string }[]) => void;
  behave: (path: string, b: { type: string; params: Values }) => void;
  set: (name: string, v: ValueT) => void;
  /** Путь параметра слоя. */
  layerParam: (name: string) => string;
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
  style: Values;
  build: (t: Tools) => void;
  /** Свой уход; нет — общий. */
  exit?: Values;
}

const EXIT: Values = { unit: 'letter', position: [0, 0.35], opacity: 0, blur: 0.12, duration: 0.35, stagger: 0.012, ease: 'expo-in' };

export const TEXT_PRESETS: readonly TextPreset[] = [
  {
    id: 'text-mask-rise-v1', version: 1, name: 'Выезд из-под строки', tags: ['клип'], timing: 'start', sample: 'ТИХИЙ\nСВЕТ',
    hint: 'Буквы поднимаются из невидимой щели под строкой, одна за другой. Чистое начало куплета или титр.',
    style: { font: 'Unbounded', weight: 800, size: 190, leading: 1.05, letterCase: 'upper' },
    build: (t) => { t.animator('textStagger', 'in', { unit: 'letter', start: t.start, position: [0, -1.25], rotation: 7, opacity: 1, mask: 'line', duration: 0.85, stagger: 0.035, ease: 'expo-out', pivot: 'left' }); },
    exit: { unit: 'letter', position: [0, 1.3], opacity: 1, mask: 'line', duration: 0.5, stagger: 0.02, ease: 'expo-in' },
  },
  {
    id: 'text-word-slam-v1', version: 1, name: 'Удар словом', tags: ['cs2', 'клип'], timing: 'markers', sample: 'ОДИН *ТОЧНЫЙ* УДАР',
    hint: 'Слово прилетает из глубины и приземляется ровно на метку; блок вздрагивает от каждого удара.',
    style: { font: 'Russo One', size: 230, leading: 1.02, wrap: 'word', boxWidth: 1500, letterCase: 'upper' },
    build: (t) => {
      t.animator('textStagger', 'hit', { ...t.sync, unit: 'word', per: 'word', land: 1, scale: [3.4, 3.4], rotation: -6, opacity: 0, blur: 0.22, duration: 0.24, stagger: 0, ease: 'ease-in' });
      t.animator('textPulse', 'kickback', { ...t.source, unit: 'all', order: 'forward', stagger: 0, position: [0, 0], scale: [1.09, 1.09], attack: 0, release: 0.09 });
      const s = t.animator('textWiggle', 'shake', { unit: 'all', freq: 26, mode: 'step', position: [0.09, 0.07], rotation: 2.2, amount: 0 });
      t.behave(`${s}/params/amount`, t.trigger(1, 0.11));
    },
  },
  {
    id: 'text-word-flash-v1', version: 1, name: 'Слово в кадр', tags: ['cs2'], timing: 'markers', sample: 'БЫСТРО ТОЧНО ГРОМКО СНОВА',
    hint: 'По одному слову на весь кадр: смена — на каждой метке (обычные ключи текста), удар масштаба и смена цвета.',
    style: { font: 'Russo One', size: 300, fit: 'block', maxSize: 620, letterCase: 'upper', tracking: -0.01 },
    build: (t) => {
      const words = clusters(t.text).flat().map((c) => c.ch).join('').split(/\s+/).filter(Boolean);
      const at = (i: number) => (t.markers.length ? { marker: t.markers[Math.min(i, t.markers.length - 1)]!, offset: Math.max(0, i - t.markers.length + 1) * 0.25 } : t.time(i * 0.5));
      t.set('boxWidth', Math.round(t.compW * 0.86));
      if (!words.length) return;
      t.keys(t.layerParam('text'), words.map((v, i) => ({ time: at(i), v, ease: 'hold' })));
      t.keys(t.layerParam('fillColor'), words.map((_, i) => ({ time: at(i), v: i % 2 ? '#FFB020' : '#F4F5F7', ease: 'hold' })));
      t.behave(t.layerParam('scale'), t.trigger(0.16, 0.1, { mode: 'multiply' }));
      const s = t.animator('textWiggle', 'jolt', { unit: 'letter', freq: 30, mode: 'step', position: [0.03, 0.12], rotation: 6, amount: 0 });
      t.behave(`${s}/params/amount`, t.trigger(1, 0.07));
    },
  },
  {
    id: 'text-kick-wave-v1', version: 1, name: 'Волна от бочки', tags: ['клип', 'cs2'], timing: 'audio', sample: 'НИЗКИЕ ЧАСТОТЫ',
    hint: 'Каждый удар бочки поднимает буквы волной от центра: рост, насыщенность и цвет. Нужен анализ трека.',
    style: { font: 'Unbounded', weight: 500, size: 128, letterCase: 'upper' },
    build: (t) => {
      t.animator('textStagger', 'in', { unit: 'letter', order: 'center', start: t.start, position: [0, -0.4], opacity: 0, duration: 0.5, stagger: 0.02, ease: 'quint-out' });
      t.animator('textPulse', 'wave', { source: 'kick', unit: 'letter', order: 'center', stagger: 0.022, position: [0, 0.16], scale: [1.08, 1.65], pivot: 'baseline', attack: 0.02, release: 0.17, color: '#FFB020', colorAmount: 0.95 });
      t.behave(t.layerParam('weight'), { type: 'trigger', params: { source: 'kick', amount: 380, attack: 0.01, release: 0.16 } });
    },
  },
  {
    id: 'text-hud-decode-v1', version: 1, name: 'Расшифровка HUD', tags: ['cs2'], timing: 'start', sample: 'ЦЕЛЬ ОБНАРУЖЕНА\nСЕКТОР B — 00:38',
    hint: 'Моноширинные строки печатаются случайными знаками и встают на место. Подписи, статистика, плашки игрока.',
    style: { font: 'JetBrains Mono', weight: 700, size: 92, leading: 1.45, align: 'left', position: [-560, 0, 0], fillColor: '#E9FFF2', letterCase: 'upper' },
    build: (t) => {
      t.animator('textStagger', 'type', { unit: 'letter', start: t.start, position: [0, 0], opacity: 0, duration: 0.02, stagger: 0.028, ease: 'linear' });
      t.animator('textStagger', 'code', { unit: 'letter', start: t.start, position: [0, 0], opacity: 1, scramble: 1, color: '#35F29A', colorAmount: 1, duration: 0.55, stagger: 0.028, ease: 'linear', scrambleRate: 24 });
    },
    exit: { unit: 'letter', order: 'random', position: [0, 0], opacity: 0, scramble: 1, color: '#35F29A', colorAmount: 1, duration: 0.25, stagger: 0.006, ease: 'linear' },
  },
  {
    id: 'text-glitch-jolt-v1', version: 1, name: 'Глитч-рывок', tags: ['cs2', 'клип'], timing: 'markers', sample: 'СБОЙ СИСТЕМЫ',
    hint: 'Текст стоит спокойно, а на каждой метке буквы на мгновение рвёт: сдвиг, наклон, чужие знаки и цвет.',
    style: { font: 'Oswald', weight: 700, size: 270, letterCase: 'upper' },
    build: (t) => {
      const a = t.animator('textWiggle', 'tear', { unit: 'letter', freq: 24, mode: 'step', correlation: 0.45, position: [0.34, 0.1], rotation: 0, skew: 26, color: '#28E0FF', colorAmount: 1, scramble: 0.55, scrambleRate: 24, amount: 0 });
      const b = t.animator('textWiggle', 'slip', { unit: 'word', freq: 18, mode: 'step', position: [0.4, 0.05], rotation: 0, scale: [1.25, 0.8], amount: 0 });
      t.behave(`${a}/params/amount`, t.trigger(1.3, 0.13));
      t.behave(`${b}/params/amount`, t.trigger(1, 0.09));
    },
  },
  {
    id: 'text-elastic-pop-v1', version: 1, name: 'Пружина', tags: ['клип'], timing: 'start', sample: 'ПРЫГ-СКОК',
    hint: 'Буквы выскакивают в случайном порядке и пружинят. Лёгкий, игровой акцент в припеве.',
    style: { font: 'Unbounded', weight: 900, size: 215, fillColor: '#FFD34E', letterCase: 'upper' },
    build: (t) => { t.animator('textStagger', 'in', { unit: 'letter', order: 'random', start: t.start, position: [0, -0.35], scale: [0, 0], rotation: -40, opacity: 1, duration: 1.05, stagger: 0.055, ease: 'elastic', pivot: 'baseline' }); },
    exit: { unit: 'letter', order: 'random', position: [0, 0], scale: [0, 0], rotation: 30, opacity: 1, duration: 0.3, stagger: 0.02, ease: 'anticipate' },
  },
  {
    id: 'text-outline-sweep-v1', version: 1, name: 'Контур → заливка', tags: ['клип', 'cs2'], timing: 'markers', sample: 'НАД ГОРОДОМ',
    hint: 'Пустой контур заполняется бегущей полосой (диапазон с ключами). Две метки — начало и конец пробега.',
    style: { font: 'Russo One', size: 210, stroke: true, strokeWidth: 4, strokeColor: '#F4F5F7', strokeAlign: 'outside', tracking: 0.04, letterCase: 'upper' },
    build: (t) => {
      const m = t.markers, from = m[0] ? { marker: m[0], offset: 0 } : t.time(0.4), to = m[1] ? { marker: m[1], offset: 0 } : t.time(1.6);
      const a = t.animator('textRange', 'empty', { unit: 'letter', start: 0, end: 1.4, feather: 0.22, position: [0, 0], opacity: 1, fillOpacity: 0 });
      const b = t.animator('textRange', 'crest', { unit: 'letter', start: -0.2, end: 0.2, shape: 'smooth', position: [0, 0.16], scale: [1.12, 1.12], opacity: 1, color: '#FFB020', colorAmount: 1 });
      t.keys(`${a}/params/offset`, [{ time: from, v: -0.15, ease: 'ease' }, { time: to, v: 1.15 }]);
      t.keys(`${b}/params/offset`, [{ time: from, v: -0.25, ease: 'ease' }, { time: to, v: 1.25 }]);
    },
  },
  {
    id: 'text-cinema-tracking-v1', version: 1, name: 'Кино: дыхание трекинга', tags: ['клип'], timing: 'start', sample: 'где-то далеко',
    hint: 'Медленный титр: буквы проявляются из размытия от центра, строка едва заметно расходится весь план.',
    style: { font: 'Playfair Display', weight: 500, italic: true, size: 170, tracking: 0.02 },
    build: (t) => {
      t.animator('textStagger', 'in', { unit: 'letter', order: 'center', start: t.start, position: [0, 0], opacity: 0, blur: 0.28, duration: 1.7, stagger: 0.07, ease: 'ease-out' });
      const a = t.animator('textRange', 'drift', { unit: 'letter', position: [0, 0], opacity: 1, tracking: 0.22 });
      t.keys(`${a}/params/amount`, [{ time: t.time(0), v: 0, ease: 'linear' }, { time: t.time(6), v: 1.2 }]);
    },
    exit: { unit: 'letter', order: 'edges', position: [0, 0], opacity: 0, blur: 0.25, duration: 0.8, stagger: 0.03, ease: 'ease-in' },
  },
  {
    id: 'text-karaoke-marks-v1', version: 1, name: 'Караоке по меткам', tags: ['клип'], timing: 'markers', sample: 'каждое слово\nждёт свою *метку*',
    hint: 'Строка видна целиком, слово загорается на своей метке и чуть приподнимается. Для слов песни — старт «Слова песни».',
    style: { font: 'Unbounded', weight: 700, size: 132, leading: 1.35 },
    build: (t) => {
      t.animator('textStagger', 'light', { ...t.sync, unit: 'word', per: 'word', position: [0, 0], opacity: 0.32, color: '#8A93A6', colorAmount: 1, duration: 0.09, stagger: 0, ease: 'linear' });
      t.animator('textPulse', 'lift', { ...t.source, unit: 'word', order: 'forward', hits: 'turn', position: [0, 0.14], scale: [1.08, 1.08], attack: 0.03, release: 0.22 });
    },
  },
  {
    id: 'text-flip-cascade-v1', version: 1, name: 'Каскад переворота', tags: ['клип', 'cs2'], timing: 'markers', sample: 'ПОВОРОТ\nСЮЖЕТА',
    hint: 'Буквы переворачиваются из ребра от краёв к центру; каждая строка — со своей метки.',
    style: { font: 'Oswald', weight: 700, size: 250, leading: 1.12, tracking: 0.03, letterCase: 'upper' },
    build: (t) => { t.animator('textStagger', 'in', { ...t.sync, unit: 'letter', per: 'line', order: 'edges', position: [0, 0.32], flip: [96, 0], skew: 14, opacity: 0, duration: 0.55, stagger: 0.045, ease: 'back-out', color: '#FF4D5E', colorAmount: 1 }); },
  },
  {
    id: 'text-scatter-assemble-v1', version: 1, name: 'Сборка из осколков', tags: ['cs2', 'клип'], timing: 'markers', sample: 'ФИНАЛ',
    hint: 'Буквы летят со всех сторон и собираются точно к первой метке; в момент сборки — удар.',
    style: { font: 'Unbounded', weight: 900, size: 260, letterCase: 'upper' },
    build: (t) => {
      const one: Values = t.markers.length ? { markers: t.markers[0]! } : {};
      t.animator('textStagger', 'fly', { ...t.sync, ...one, unit: 'letter', per: 'all', order: 'random', land: 1, position: [0, 0], scatter: [3.4, 1.9], spin: 220, scale: [0.4, 0.4], opacity: 0, blur: 0.14, duration: 0.9, stagger: 0, ease: 'ease-in' });
      t.animator('textPulse', 'boom', { ...t.source, ...one, unit: 'letter', order: 'center', stagger: 0.012, position: [0, 0], scale: [1.22, 1.22], attack: 0, release: 0.16, color: '#FFB020', colorAmount: 1 });
    },
  },
];

export const listTextPresets = () => TEXT_PRESETS.map(({ id, version, name, hint, tags, timing, sample }) => ({ id, version, name, hint, tags, timing, sample }));

const sceneOf = (doc: ProjectDoc, path: string): { layers: LayerT[]; start: number; kind: 'shot' | 'comp'; id: string } | null => {
  const [root, id] = path.split('/');
  if (root === 'shots') { const s = doc.shots.find((x) => x.id === id); return s && !s.comp ? { layers: s.layers, start: resolveTime(timeContext(doc), s.start), kind: 'shot', id: s.id } : null; }
  const c = root === 'compositions' ? doc.compositions.find((x) => x.id === id) : undefined;
  return c ? { layers: c.layers, start: 0, kind: 'comp', id: c.id } : null;
};

/** Пресет → команды для одного dispatch. null — нет пресета, сцены или слоя (или слой — не 2D-текст). */
export function textPresetCommands(doc: ProjectDoc, presetId: string, o: PresetOptions): { commands: Cmd[]; layer: string } | null {
  const preset = TEXT_PRESETS.find((p) => p.id === presetId), scene = sceneOf(doc, o.scene);
  if (!preset || !scene) return null;
  const had = o.layer ? scene.layers.find((l) => l.id === o.layer) : undefined;
  if (o.layer && had?.type !== TEXT_LAYER) return null;
  // id даём сами: ключам и поведениям в этой же пачке нужен путь к только что созданному аниматору
  const taken = collectIds(doc);
  const fresh = (base: string) => { let id = base, k = 2; while (taken.has(id)) id = `${base}${k++}`; taken.add(id); return id; };
  const layer = had?.id ?? fresh('type'), path = `${o.scene}/layers/${layer}`;
  const text = o.text ?? (had ? String(had.params.text?.value ?? '') : preset.sample);
  const pre: Cmd[] = [], post: Cmd[] = [], style: Values = { ...preset.style, ...(had && o.text === undefined ? {} : { text }) };
  const markers = (o.markers ?? []).filter((m) => doc.markers.some((x) => x.id === m));
  const comp = scene.kind === 'comp' ? doc.compositions.find((c) => c.id === scene.id)! : doc.comp;
  const tc = timeContext(doc), at: TimeRefT = o.at ?? { s: scene.start };
  const src = markers.length ? 'markers' : 'beat', ids: Values = markers.length ? { markers: markers.join(',') } : {};

  if (had && o.replace !== false) for (const i of had.stack) if ((ANIMATORS as readonly string[]).includes(i.type)) pre.push({ type: 'remove_stack', target: path, item: i.id });
  // и то, что прежний пресет повесил на сам слой; ключи и поведения человека (с другими id) остаются
  if (had && o.replace !== false) for (const [name, p] of Object.entries(had.params)) {
    const target = `${path}/params/${name}`;
    for (const k of p.keys) if (k.id.startsWith(`${layer}_k`)) pre.push({ type: 'delete_key', target, key: k.id });
    for (const b of p.behaviors) if (b.id.startsWith(`${layer}_b`)) pre.push({ type: 'remove_behavior', target, behavior: b.id });
  }
  const add = (type: AnimatorType, suffix: string, params: Values) => {
    const id = fresh(`${layer}_${suffix}`);
    post.push({ type: 'add_stack', target: path, item: { id, type, params } });
    return `${path}/stack/${id}`;
  };
  const must: Values = {};
  const tools: Tools = {
    text, markers, compW: comp.w, start: Math.round((resolveTime(tc, at) - scene.start) * 1e4) / 1e4,
    sync: { sync: src, ...ids }, source: { source: src, ...ids },
    trigger: (amount, release, extra = {}) => ({ type: 'trigger', params: { source: src, ...ids, amount, release, attack: 0.005, ...extra } }),
    time: (offset) => shiftTime(tc, at, offset),
    animator: add,
    keys: (target, keys) => { post.push({ type: 'set_keys', target, keys: keys.map((k) => ({ id: fresh(`${layer}_k`), ...k })) }); },
    behave: (target, behavior) => { post.push({ type: 'add_behavior', target, behavior: { id: fresh(`${layer}_b`), ...behavior } }); },
    set: (name, v) => { must[name] = v; },
    layerParam: (name) => `${path}/params/${name}`,
  };
  preset.build(tools);
  if (o.exit) add('textStagger', 'out', { ...(preset.exit ?? EXIT), phase: 'out', sync: 'end' });

  const values: Values = { ...(had && !o.restyle ? (o.text !== undefined ? { text } : {}) : style), ...must };
  if (had) for (const [k, value] of Object.entries(values)) pre.push({ type: 'set_param', target: `${path}/params/${k}`, value });
  else {
    const body = { id: layer, type: TEXT_LAYER, name: preset.name, params: values };
    // слой новый — сначала он, потом аниматоры. В композицию add_local_layer пустит text2d после строки в LOCAL_LAYER_TYPES (см. INTEGRATION.md)
    pre.push(scene.kind === 'shot' ? { type: 'add_layer', shot: scene.id, layer: body } : { type: 'add_local_layer', comp: scene.id, layer: body });
  }
  return { commands: [...pre, ...post], layer };
}

/** Проверка набора: все параметры пресетов есть в реестре (для тестов и для сборки). */
export function unknownPresetParams(): string[] {
  const spec = getSpec('layer', TEXT_LAYER)!;
  return TEXT_PRESETS.flatMap((p) => Object.keys(p.style).filter((k) => !spec.params[k]).map((k) => `${p.id}: ${k}`));
}
