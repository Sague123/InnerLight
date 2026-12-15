/**
 * Метки из анализа: по ударам бочки, баса, снейра или по тактам сетки.
 * Такие метки — kind 'auto': их можно убрать разом, не трогая поставленные руками.
 */
import { clipOnsets } from './audio.js';
import type { ProjectDoc } from './schema.js';
import { beatLength } from './time.js';

export type AutoMarkerSource = 'kick' | 'bass' | 'snare' | 'bar';
export const AUTO_MARKER_STYLE: Record<AutoMarkerSource, { name: string; color: string }> = {
  kick: { name: 'Бочка', color: '#FF9F43' },
  bass: { name: 'Бас', color: '#B388FF' },
  snare: { name: 'Снейр', color: '#4C8DFF' },
  bar: { name: 'Такт', color: '#E6E7EA' },
};

export interface AutoMarkerOptions {
  /** Отрезок клипа, с. */
  from?: number; to?: number;
  /** Каждый N-й удар или такт. */
  every?: number;
}

/** Готовые метки: время (удары — в секундах клипа, такты — в долях сетки) и имя. */
export function autoMarkers(doc: ProjectDoc, trackId: string, source: AutoMarkerSource, o: AutoMarkerOptions = {}): { time: { s: number } | { beat: number }; name: string; color: string }[] {
  const from = o.from ?? 0, to = Math.min(o.to ?? doc.comp.duration, doc.comp.duration), every = Math.max(1, Math.floor(o.every ?? 1));
  const st = AUTO_MARKER_STYLE[source];
  const out: { time: { s: number } | { beat: number }; name: string; color: string }[] = [];
  if (source === 'bar') {
    const g = doc.grid, P = beatLength(g.bpm);
    const first = Math.ceil((from - g.downbeat) / (P * g.beatsPerBar) - 1e-9);
    for (let k = first, n = 0; g.downbeat + k * P * g.beatsPerBar <= to + 1e-9; k++, n++) {
      if (n % every) continue;
      out.push({ time: { beat: k * g.beatsPerBar + 0 }, name: `${st.name} ${k + 1}`, color: st.color });
    }
    return out;
  }
  const tr = doc.audio.find((a) => a.id === trackId);
  const times = (tr ? clipOnsets(tr, source) : []).filter((t) => t >= from - 1e-9 && t <= to + 1e-9);
  times.forEach((t, i) => { if (i % every === 0) out.push({ time: { s: Math.round(t * 10000) / 10000 }, name: `${st.name} ${i + 1}`, color: st.color }); });
  return out;
}

/** Авто-метки этого вида, уже стоящие в проекте (по kind 'auto' и имени). */
export const existingAuto = (doc: ProjectDoc, source: AutoMarkerSource) =>
  doc.markers.filter((m) => m.kind === 'auto' && m.name.startsWith(`${AUTO_MARKER_STYLE[source].name} `));
