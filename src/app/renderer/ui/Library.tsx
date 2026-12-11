import type { AppModel } from '../model.js';
import { newShotRange, shotAt } from '../timeline-math.js';

interface Tile { name: string; mark: string; bg: string; run: (m: AppModel) => void }

/** Шот под плейхедом или выделенный. */
function targetShot(m: AppModel): string | null {
  const doc = m.doc!;
  if (m.selection?.kind === 'shot') return m.selection.id;
  if (m.selection?.kind === 'layer') return m.selection.shot;
  return shotAt(doc, m.time)?.shot.id ?? null;
}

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

const TILES: Tile[] = [
  { name: 'Шот · 1 такт', mark: '1 BAR', bg: '#20283A', run: (m) => m.addShot(1) },
  { name: 'Шот · 2 такта', mark: '2 BARS', bg: '#20283A', run: (m) => m.addShot(2) },
  {
    name: '3D-текст', mark: 'TEXT', bg: '#2E2420',
    run: (m) => withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'text3d', name: 'Текст', params: { text: 'ТЕКСТ' } } }], 'текст'),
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
