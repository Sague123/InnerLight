import type { SnapTarget } from '../snap.js';

/** Подсказка привязки: вертикальная линия там, куда прилипло перетаскиваемое, и подпись, к чему. */
export function SnapGuide({ hit, left, height }: { hit: SnapTarget; left: number; height: number }) {
  return (
    <div className={`snap-guide ${hit.kind}`} style={{ left, height }} role="status" aria-label={`Прилипло: ${hit.label}`} data-snap={hit.kind}>
      <span>{hit.label}</span>
    </div>
  );
}
