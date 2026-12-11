import { getSpec, listSpecs } from '../../../core/registry.js';
import type { AppModel } from '../model.js';
import { shotAt } from '../timeline-math.js';

const TAG: Record<string, string> = { camera: 'CAM', text3d: 'TXT', light: 'LGT', environment: 'ENV', emitter: 'PRT', model: 'MDL', adjustment: 'ADJ', code: 'COD' };

/** Режим «Сцена» (ранняя версия): слои шота под плейхедом. Ключи и поведения в таймлайне слоёв — этап 6. */
export function Layers({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const s = model.selection;
  const shotId = s?.kind === 'shot' ? s.id : s?.kind === 'layer' ? s.shot : shotAt(doc, model.time)?.shot.id;
  const shot = doc.shots.find((x) => x.id === shotId);
  if (!shot) return <div><h3>Слои</h3><p className="quiet small">Поставь плейхед в шот или выдели шот на таймлайне.</p></div>;
  return (
    <div className="layers">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>{shot.name}</h3>
        <select aria-label="Добавить слой" value="" onChange={(e) => e.target.value && model.dispatch([{ type: 'add_layer', shot: shot.id, layer: { type: e.target.value, name: getSpec('layer', e.target.value)!.label } }], 'слой')}>
          <option value="">+ Слой</option>
          {listSpecs('layer').map((sp) => <option key={sp.type} value={sp.type}>{sp.label}</option>)}
        </select>
      </div>
      {shot.layers.map((l) => (
        <div key={l.id} className={`item ${s?.kind === 'layer' && s.id === l.id ? 'sel' : ''}`} onClick={() => model.select({ kind: 'layer', shot: shot.id, id: l.id })}>
          <span className="tag">{TAG[l.type] ?? l.type}</span>
          <span style={{ opacity: l.enabled ? 1 : 0.45 }}>{l.name}</span>
          <input type="checkbox" aria-label="Видимость" checked={l.enabled} onClick={(e) => e.stopPropagation()} onChange={(e) => model.dispatch([{ type: 'set_layer', shot: shot.id, layer: l.id, enabled: e.target.checked }])} />
        </div>
      ))}
      <p className="quiet small" style={{ marginTop: 10 }}>Ранняя версия «Сцены»: параметры и стек — в инспекторе справа, ◇ ставит ключ в текущем моменте. Ключи на таймлайне слоёв, graph editor и гизмо — этап 6.</p>
    </div>
  );
}
