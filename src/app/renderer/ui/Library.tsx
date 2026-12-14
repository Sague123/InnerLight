import type { AppModel } from '../model.js';
import { targetShot } from '../actions.js';
import { starterParams, uniqueLayerId } from '../params.js';
import { newShotRange } from '../timeline-math.js';

interface Tile { name: string; mark: string; bg: string; run: (m: AppModel) => void }

function withShot(m: AppModel, fn: (shot: string) => unknown[] | null, reason: string) {
  const shot = targetShot(m);
  if (!shot) return m.toast('Сначала добавь шот и поставь в него плейхед', 'error');
  const cmds = fn(shot);
  if (cmds && m.dispatch(cmds, reason)) {
    const last = m.doc!.shots.find((s) => s.id === shot)?.layers.at(-1);
    if (last && cmds.some((c) => (c as { type: string }).type === 'add_layer')) m.select({ kind: 'layer', shot, id: last.id });
  }
}

/** Пульс ложится на масштаб слоя, у света — на интенсивность, у камеры — на толчок вперёд. */
function pulse(m: AppModel, source: string, amount: number, release: number, reason: string) {
  const s = m.selection;
  const layer = s?.kind === 'layer' ? m.doc!.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id) : undefined;
  if (!layer || s?.kind !== 'layer') return m.toast('Выдели слой', 'error');
  if (source !== 'beat' && !m.doc!.audio.some((a) => a.analysis)) return m.toast('Сначала проанализируй музыкальную дорожку', 'error');
  const param = { light: 'intensity', camera: 'push', environment: 'intensity', emitter: 'opacity', adjustment: 'opacity' }[layer.type] ?? 'scale';
  const mode = param === 'push' ? 'add' : 'multiply';
  m.dispatch([{ type: 'add_behavior', target: `shots/${s.shot}/layers/${layer.id}/params/${param}`, behavior: { type: 'trigger', params: { source, amount: param === 'push' ? amount * 2 : amount, mode, release } } }], reason);
}

/** Слой частиц с готовым стеком модулей — одной записью истории. */
function emitter(m: AppModel, name: string, base: string, params: Record<string, unknown>, stack: [string, Record<string, unknown>][], extra: (shot: string, id: string) => unknown[] = () => []) {
  withShot(m, (shot) => {
    const id = uniqueLayerId(m.doc!, base);
    return [
      { type: 'add_layer', shot, layer: { id, type: 'emitter', name, params } },
      ...stack.map(([type, p]) => ({ type: 'add_stack', target: `shots/${shot}/layers/${id}`, item: { type, params: p } })),
      ...extra(shot, id),
    ];
  }, name.toLowerCase());
}

const TILES: Tile[] = [
  { name: 'Шот · 1 такт', mark: '1 BAR', bg: '#20283A', run: (m) => m.addShot(1) },
  { name: 'Шот · 2 такта', mark: '2 BARS', bg: '#20283A', run: (m) => m.addShot(2) },
  {
    name: '3D-текст', mark: 'TEXT', bg: '#2E2420',
    run: (m) => withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'text3d', name: 'Текст', params: { ...starterParams('text3d'), text: 'ТЕКСТ' } } }], 'текст'),
  },
  { name: 'Появление текста', mark: 'REVEAL', bg: '#2E2420', run: (m) => {
    const s = m.selection;
    const layer = s?.kind === 'layer' ? m.doc!.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id) : undefined;
    if (!layer || layer.type !== 'text3d' || s?.kind !== 'layer') return m.toast('Выдели слой с текстом', 'error');
    m.dispatch([{ type: 'add_stack', target: `shots/${s.shot}/layers/${layer.id}`, item: { type: 'reveal' } }], 'появление');
  } },
  { name: 'Ключевой свет', mark: 'KEY', bg: '#2A2718', run: (m) => withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'light', name: 'Ключевой', params: { kind: 'directional', intensity: 1.2, position: [3, 4, 5] } } }], 'свет') },
  { name: 'Неон-контровой', mark: 'NEON', bg: '#2C1E2A', run: (m) => withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'light', name: 'Неон-контровой', params: { kind: 'point', color: '#FF5FA2', intensity: 2, position: [-2, 1.5, -2] } } }], 'неон') },
  { name: 'Фон', mark: 'BG', bg: '#1C1C22', run: (m) => withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'environment', name: 'Фон', params: { background: true, color: '#14121C' } } }], 'фон') },
  { name: 'Пульс на долю', mark: 'PULSE', bg: '#1F2A26', run: (m) => pulse(m, 'beat', 0.12, 0.2, 'пульс на долю') },
  { name: 'Реакция на бочку', mark: 'KICK', bg: '#2C2618', run: (m) => pulse(m, 'kick', 0.2, 0.25, 'реакция на бочку') },
  { name: 'Искры на бочку', mark: 'SPARK', bg: '#2E2216', run: (m) => {
    if (!m.doc!.audio.some((a) => a.analysis)) return m.toast('Сначала проанализируй музыкальную дорожку — искры летят на удары бочки', 'error');
    emitter(m, 'Искры', 'sparks', {}, [
      ['spawnBurst', { count: 160, on: 'kick' }], ['shape', { kind: 'sphere', size: [0.4, 0.4, 0.4] }],
      ['init', { life: 0.9, speed: 3, speedVar: 0.6, spread: 180, size: 0.025, color: '#FFB36B' }],
      ['gravity', { strength: -3 }], ['drag', { amount: 1.2 }], ['overLife', { sizeEnd: 0.3, fadeIn: 0, fadeOut: 0.6, colorEnd: '#FF4D2E', colorShift: 0.7 }],
      ['render', { mode: 'streak', stretch: 1.2 }],
    ]);
  } },
  { name: 'Пыль в воздухе', mark: 'DUST', bg: '#1C1F26', run: (m) => emitter(m, 'Пыль', 'dust', { prewarm: 4 }, [
    ['spawnRate', { rate: 120 }], ['shape', { kind: 'box', size: [9, 5, 5] }],
    ['init', { life: 4, lifeVar: 0.4, speed: 0.05, spread: 180, size: 0.018, sizeVar: 0.6, color: '#D8E2FF' }],
    ['curl', { strength: 0.25, scale: 0.6, speed: 0.2 }], ['overLife', { sizeEnd: 1, fadeIn: 0.3, fadeOut: 0.3 }], ['render', { softness: 0.8 }],
  ]) },
  { name: 'Текст рассыпается', mark: 'DISSOLVE', bg: '#2A1E2A', run: (m) => {
    const s = m.selection;
    const layer = s?.kind === 'layer' ? m.doc!.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id) : undefined;
    if (!layer || layer.type !== 'text3d' || s?.kind !== 'layer') return m.toast('Выдели слой с текстом — он рассыплется в момент плейхеда', 'error');
    if (targetShot(m) !== s.shot) return m.toast('Поставь плейхед в шот с этим текстом', 'error');
    const t = Math.round(m.time * 1000) / 1000;
    emitter(m, `${layer.name}: рассыпание`, `${layer.id}dust`, {}, [
      ['spawnBurst', { count: 6000, on: 'times', times: [t] }], ['shape', { kind: 'text', source: layer.id }],
      ['init', { life: 1.8, lifeVar: 0.5, speed: 0.25, spread: 180, size: 0.012, sizeVar: 0.4, color: String(layer.params.color?.value ?? '#F4F5F7') }],
      ['curl', { strength: 1.2, scale: 1.5, speed: 0.6 }], ['drag', { amount: 0.4 }], ['overLife', { sizeEnd: 0.4, fadeIn: 0, fadeOut: 0.7 }],
    ], (shot) => [{ type: 'set_keys', target: `shots/${shot}/layers/${layer.id}/params/opacity`, keys: [{ time: { s: Math.max(0, t - 0.02) }, v: 1, ease: 'hold' }, { time: { s: t }, v: 0, ease: 'hold' }] }]);
  } },
  { name: 'Переход: вспышка', mark: 'FLASH', bg: '#2A2A2A', run: (m) => withShot(m, (shot) => [{ type: 'set_transition', shot, transition: { type: 'flash', dur: 0.3 } }], 'переход') },
  { name: 'Переход: затемнение', mark: 'FADE', bg: '#18181C', run: (m) => withShot(m, (shot) => [{ type: 'set_transition', shot, transition: { type: 'fade', dur: 0.4 } }], 'переход') },
];

export function Library({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const room = newShotRange(doc, model.time, 1, model.snap);
  return (
    <div>
      <h3>Библиотека</h3>
      <div className="tiles">
        {TILES.map((t) => (
          <button key={t.name} className="tile" onClick={() => t.run(model)} disabled={t.name.startsWith('Шот') && !room}>
            <span className="thumb" style={{ background: t.bg }}>{t.mark}</span>
            <span className="small">{t.name}</span>
          </button>
        ))}
      </div>
      <p className="quiet small" style={{ marginTop: 10 }}>Плитки действуют на шот под плейхедом или на выделенный слой. Глубже — в режиме «Сцена» (Tab).</p>
    </div>
  );
}
