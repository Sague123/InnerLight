import { useEffect } from 'react';
import { isProvisional } from '../../../core/hlae/pick.js';
import { allWindows } from '../host-windows.js';
import type { AppModel } from '../model.js';

const LABEL = { high: 'высокая', medium: 'средняя', low: 'низкая', rejected: 'отказ' } as const;

/**
 * Точка привязки записи HLAE: подсказка, результат (уверенность, предварительная ли, почему отказ) и «Создать опору».
 * Щелчки — по виду из камеры во вьюпорте. Опора — обычный слой «Опора» в композиции записи; объект привязывается через parent.
 */
export function HlaePickPanel({ model }: { model: AppModel }) {
  const p = model.hlaePick!;
  const r = p.result;
  // Esc и из окна вынесенного вьюпорта: щёлкают там
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') model.cancelHlaePick(); };
    allWindows.addEventListener('keydown', onKey);
    return () => allWindows.removeEventListener('keydown', onKey);
  }, [model]);
  const provisional = r && r.label !== 'rejected' && isProvisional(r);
  const unconfirmedDepth = r?.method === 'depth-pick' && r.encodingCheck?.status === 'unconfirmed';
  return (
    <div className="hlae-pick small" role="dialog" aria-label="Точка привязки">
      <b>{p.mode === 'depth' ? 'Точка по глубине' : 'Точка по нескольким кадрам'}</b>
      <p className="quiet" style={{ margin: '4px 0 8px' }}>
        {p.mode === 'depth'
          ? 'Щёлкните по неподвижной точке на кадре (вид из камеры). Глубина и камера — ровно этого показанного кадра.'
          : `Отметьте одну и ту же неподвижную точку на 2+ кадрах, между которыми камера сдвинулась. Отмечено кадров: ${p.views.length}.`}
      </p>
      {p.busy && <p>Читаю кадр глубины…</p>}
      {p.message && <p className="warn" role="status">{p.message}</p>}
      {r && (
        <div aria-label="Результат точки">
          {r.label === 'rejected'
            ? <p className="err" role="alert">Отказ: {r.issues.filter((i) => i.level === 'error').map((i) => i.message).join('; ')}</p>
            : <p>Уверенность: <b>{LABEL[r.label]}</b>{unconfirmedDepth ? ' · погрешность не оценить, пока кодировка глубины не подтверждена' : Number.isFinite(r.uncertainty) ? ` · ±${(r.uncertainty * 100).toFixed(1)} см` : ''}{r.method === 'triangulation' && Number.isFinite(r.reprojection.rmsPx) ? ` · промах ${r.reprojection.rmsPx.toFixed(2)} px` : ''}</p>}
          {provisional && <p className="warn">Предварительная точка: {unconfirmedDepth ? 'режим и масштаб глубины в записи не указаны и не подтверждены.' : 'низкая уверенность.'} Опора создастся с пометкой «предварительная».</p>}
          {r.label !== 'rejected' && r.issues.filter((i) => i.level !== 'error').map((i, n) => <p key={n} className="quiet">{i.message}</p>)}
        </div>
      )}
      {r && r.label !== 'rejected' && model.hlaeHasDepth() && (
        <label className="row" title="Эффект «Окклюзия по глубине (HLAE)»: объект закрывается стенами и колоннами записи. Работает, когда кодировка глубины подтверждена; в пропущенных кадрах глубины объект не закрывается.">
          <input type="checkbox" checked={p.occlude === true} onChange={(e) => { model.hlaePick = { ...p, occlude: e.target.checked }; model.changed(); }} /> Прятать объект за поверхностями записи (по глубине)
        </label>
      )}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
        {unconfirmedDepth && <button className="ghost" onClick={() => model.confirmHlaeDepth()} title="В файлах HLAE режим и масштаб глубины не записаны: подтвердите, если записывали как есть (linear, ×1)">Подтвердить кодировку глубины</button>}
        {p.mode === 'tri' && p.views.length > 0 && <button className="ghost" onClick={() => { model.hlaePick = { ...p, views: [], result: null, message: null }; model.changed(); }}>Сбросить отметки</button>}
        <button className="ghost" onClick={() => model.cancelHlaePick()}>Отмена</button>
        {r && r.label !== 'rejected' && <>
          <button onClick={() => model.createHlaeNull('text3d')}>Опора + текст</button>
          <button onClick={() => model.createHlaeNull('shape')}>Опора + фигура</button>
          <button onClick={() => model.createHlaeNull('emitter')}>Опора + частицы</button>
          <button className="primary" onClick={() => model.createHlaeNull()}>Создать опору</button>
        </>}
      </div>
    </div>
  );
}
