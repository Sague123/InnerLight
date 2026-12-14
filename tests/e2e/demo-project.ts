/**
 * Демо-клип на 12 секунд, собранный обычными командами (как из интерфейса): три шота, текст с появлением
 * по буквам и словам, свет, камера с ключами и толчками на долю, пост, переходы. Текст — заглушки.
 */
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';

export function demoStore(): Store {
  const s = new Store(createProject({ duration: 12, bpm: 120 }));
  const run = (commands: unknown[]) => {
    const r = s.dispatch({ author: 'user', commands: commands as never });
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  };
  const L = (shot: string, id: string) => `shots/${shot}/layers/${id}`;
  run([
    { type: 'add_shot', id: 'a', name: 'Вступление', start: { beat: 0 }, end: { beat: 8 } },
    { type: 'add_shot', id: 'b', name: 'Куплет', start: { beat: 8 }, end: { beat: 16 } },
    { type: 'add_shot', id: 'c', name: 'Припев', start: { beat: 16 }, end: { beat: 24 } },
    { type: 'set_transition', shot: 'a', transition: { type: 'flash', dur: 0.3 } },
    { type: 'set_transition', shot: 'b', transition: { type: 'zoom', dur: 0.4 } },
  ]);
  // A: слово по буквам, тёплый ключевой свет, медленный наезд
  run([
    { type: 'add_layer', shot: 'a', layer: { id: 'bg', type: 'environment', name: 'Фон', params: { background: true, color: '#120E1A' } } },
    { type: 'add_layer', shot: 'a', layer: { id: 'title', type: 'text3d', name: 'Заголовок', params: { text: 'INNER LIGHT', size: 0.42, color: '#FFE2C4' } } },
    { type: 'add_stack', target: L('a', 'title'), item: { type: 'reveal', params: { range: 'letter', duration: 0.5, stagger: 0.08, fromPosition: [0, -0.4, 0], fromBlur: 1 } } },
    { type: 'add_stack', target: L('a', 'title'), item: { type: 'glow', params: { intensity: 0.7, radius: 0.5, color: '#FF9F43' } } },
    { type: 'add_layer', shot: 'a', layer: { id: 'key', type: 'light', name: 'Ключевой', params: { kind: 'point', color: '#FFB36B', intensity: 1.2, position: [1.5, 1.5, 3] } } },
    { type: 'set_keys', target: `${L('a', 'cama')}/params/position`, keys: [{ time: { beat: 0 }, v: [0, 0, 7], ease: 'ease-out' }, { time: { beat: 8 }, v: [0.4, 0.2, 4.5] }] },
    { type: 'add_stack', target: 'shots/a', item: { type: 'bloom', params: { intensity: 0.5, threshold: 0.6 } } },
    { type: 'add_stack', target: 'shots/a', item: { type: 'vignette', params: { amount: 0.45 } } },
  ].map((c) => (c as { target?: string }).target?.includes('/cama/') ? { ...c, target: (c as { target: string }).target.replace('/cama/', `/${camOf(s, 'a')}/`) } : c));
  // B: строка по словам, холодный свет, пульс на долю, зерно и цветокор
  run([
    { type: 'add_layer', shot: 'b', layer: { id: 'bg2', type: 'environment', name: 'Фон', params: { background: true, color: '#0A1420' } } },
    { type: 'add_layer', shot: 'b', layer: { id: 'line', type: 'text3d', name: 'Строка', params: { text: 'СТРОКА КУПЛЕТА ТУТ', size: 0.3, color: '#D8ECFF' } } },
    { type: 'add_stack', target: L('b', 'line'), item: { type: 'reveal', params: { range: 'word', duration: 0.35, stagger: 0.5, fromScale: 1.6, ease: 'overshoot' } } },
    { type: 'add_behavior', target: `${L('b', 'line')}/params/scale`, behavior: { type: 'trigger', params: { source: 'beat', amount: 0.08, mode: 'multiply', release: 0.2 } } },
    { type: 'add_layer', shot: 'b', layer: { id: 'cold', type: 'light', name: 'Холодный', params: { kind: 'directional', color: '#7FB2FF', intensity: 0.6, position: [-2, 2, 4] } } },
    { type: 'add_stack', target: 'shots/b', item: { type: 'grade', params: { contrast: 1.15, saturation: 0.8, temperature: -0.5 } } },
    { type: 'add_stack', target: 'shots/b', item: { type: 'grain', params: { amount: 0.2 } } },
  ]);
  run([{ type: 'set_expr', target: `${L('b', camOf(s, 'b'))}/params/position`, expr: 'value + [sin(t * 0.7) * 0.3, 0, -local * 0.3]' }]);
  // C: припев — крупно, неон, хром. аберрация на бочку… (без анализа — на доли), кашетирование
  run([
    { type: 'add_layer', shot: 'c', layer: { id: 'bg3', type: 'environment', name: 'Фон', params: { background: true, color: '#1A0A14' } } },
    { type: 'add_layer', shot: 'c', layer: { id: 'hook', type: 'text3d', name: 'Хук', params: { text: 'ПРИПЕВ', size: 0.7, color: '#FFFFFF', rotation: [0, -12, 0] } } },
    { type: 'add_stack', target: L('c', 'hook'), item: { type: 'glow', params: { intensity: 0.9, radius: 0.4, color: '#FF5FA2' } } },
    { type: 'add_layer', shot: 'c', layer: { id: 'neon', type: 'light', name: 'Неон', params: { kind: 'point', color: '#FF5FA2', intensity: 2, position: [-1.5, 0.5, 2] } } },
    { type: 'add_layer', shot: 'c', layer: { id: 'adj', type: 'adjustment', name: 'Удар', params: {} } },
    { type: 'add_stack', target: L('c', 'adj'), item: { id: 'ca', type: 'chromatic', params: { amount: 0 } } },
    { type: 'add_behavior', target: `${L('c', 'adj')}/stack/ca/params/amount`, behavior: { type: 'trigger', params: { source: 'beat', amount: 1.2, mode: 'add', release: 0.15 } } },
    { type: 'add_stack', target: 'shots/c', item: { type: 'letterbox', params: { ratio: 2.39 } } },
    { type: 'add_stack', target: 'shots/c', item: { type: 'bloom', params: { intensity: 0.5, threshold: 0.7 } } },
  ]);
  // частицы: рассыпание заголовка, пыль во втором шоте, искры на доли в припеве
  run([
    { type: 'add_layer', shot: 'a', layer: { id: 'dissolve', type: 'emitter', name: 'Рассыпание' } },
    { type: 'add_stack', target: L('a', 'dissolve'), item: { type: 'spawnBurst', params: { count: 6000, on: 'times', times: [3.2] } } },
    { type: 'add_stack', target: L('a', 'dissolve'), item: { type: 'shape', params: { kind: 'text', source: 'title' } } },
    { type: 'add_stack', target: L('a', 'dissolve'), item: { type: 'init', params: { life: 1.5, speed: 0.25, spread: 180, size: 0.012, color: '#FFE2C4' } } },
    { type: 'add_stack', target: L('a', 'dissolve'), item: { type: 'curl', params: { strength: 1.2, scale: 1.5 } } },
    { type: 'add_stack', target: L('a', 'dissolve'), item: { type: 'overLife', params: { sizeEnd: 0.4, fadeIn: 0, fadeOut: 0.7 } } },
    { type: 'set_keys', target: `${L('a', 'title')}/params/opacity`, keys: [{ time: { s: 3.18 }, v: 1, ease: 'hold' }, { time: { s: 3.2 }, v: 0, ease: 'hold' }] },
    { type: 'add_layer', shot: 'b', layer: { id: 'dust', type: 'emitter', name: 'Пыль', params: { prewarm: 4 } } },
    { type: 'add_stack', target: L('b', 'dust'), item: { type: 'spawnRate', params: { rate: 150 } } },
    { type: 'add_stack', target: L('b', 'dust'), item: { type: 'shape', params: { kind: 'box', size: [9, 5, 5] } } },
    { type: 'add_stack', target: L('b', 'dust'), item: { type: 'init', params: { life: 4, speed: 0.05, spread: 180, size: 0.02, color: '#D8E2FF' } } },
    { type: 'add_stack', target: L('b', 'dust'), item: { type: 'curl', params: { strength: 0.25, scale: 0.6 } } },
    { type: 'add_stack', target: L('b', 'dust'), item: { type: 'overLife', params: { sizeEnd: 1, fadeIn: 0.3, fadeOut: 0.3 } } },
    { type: 'add_layer', shot: 'c', layer: { id: 'sparks', type: 'emitter', name: 'Искры', params: { position: [0, -0.3, 0.5] } } },
    { type: 'add_stack', target: L('c', 'sparks'), item: { type: 'spawnBurst', params: { count: 300, on: 'beat' } } },
    { type: 'add_stack', target: L('c', 'sparks'), item: { type: 'init', params: { life: 0.9, speed: 3, spread: 180, size: 0.025, color: '#FFB36B' } } },
    { type: 'add_stack', target: L('c', 'sparks'), item: { type: 'gravity', params: { strength: -3 } } },
    { type: 'add_stack', target: L('c', 'sparks'), item: { type: 'drag', params: { amount: 1.2 } } },
    { type: 'add_stack', target: L('c', 'sparks'), item: { type: 'render', params: { mode: 'streak', stretch: 1.2 } } },
  ]);
  run([{ type: 'set_param', target: `${L('c', camOf(s, 'c'))}/params/aperture`, value: 0.4 }, { type: 'set_param', target: `${L('c', camOf(s, 'c'))}/params/focusDistance`, value: 5 }]);
  return s;
}

const camOf = (s: Store, shot: string) => s.doc.shots.find((x) => x.id === shot)!.layers.find((l) => l.type === 'camera')!.id;
