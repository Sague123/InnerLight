/** Превью пресетов текста для плиток библиотеки: тот же расчёт кадра и те же буквы, что в клипе, на маленьком холсте. */
import { createProject } from '../../../core/defaults.js';
import { evalContext, evaluate } from '../../../core/evaluate.js';
import type { ProjectDoc } from '../../../core/schema.js';
import { Store } from '../../../core/store.js';
import { textFrame } from '../../../core/text/animate.js';
import { textPresetCommands } from '../../../core/text/presets.js';
import { drawText } from './text-raster.js';
import { textFonts } from './text-fonts.js';

/** Отрывок для плитки: 120 BPM, движение — от начала или на долях. */
export const THUMB_SECONDS = 2.4;
const docs = new Map<string, ProjectDoc>();

/** Документ-образец: один шот с пресетом. Проект человека не затрагивается. */
function demo(id: string): ProjectDoc | null {
  let d = docs.get(id);
  if (d) return d;
  const st = new Store(createProject({ duration: THUMB_SECONDS, bpm: 120, fps: 30, w: 1920, h: 1080 }));
  // слова встают на доли: первая — чуть позже начала, чтобы был виден сам приход
  const run = (commands: unknown[]) => st.dispatch({ author: 'user', commands: commands as never }).ok;
  const at = [0.2, 0.7, 1.2, 1.7], beats = at.map((s, i) => ({ type: 'add_marker', marker: { id: `d${i}`, time: { s } } }));
  if (!run([{ type: 'add_shot', id: 's', name: 's', start: { s: 0 }, end: { s: THUMB_SECONDS } }, ...beats])) return null;
  const r = textPresetCommands(st.doc, id, { scene: 'shots/s', markers: beats.map((b) => b.marker.id) });
  if (!r || !run(r.commands)) return null;
  docs.set(id, (d = st.doc));
  return d;
}

/** Нарисовать кадр t пресета. false — шрифты ещё читаются. */
export function drawPresetThumb(canvas: HTMLCanvasElement, id: string, t: number): boolean {
  const doc = demo(id), c = canvas.getContext('2d');
  if (!doc || !c) return false;
  textFonts.sync(doc);
  const l = evaluate(doc, t, evalContext(doc)).tracks.flatMap((x) => x.shots).flatMap((x) => x.layers).find((x) => x.text);
  if (!l?.text || !textFonts.ready(doc, String(l.params.font))) return false;
  const f = textFrame(l.params, l.stack, l.text, textFonts.book), k = canvas.width / 1920, w = canvas.width, h = canvas.height;
  drawText(c, f, [f.place.scale * k, 0, 0, f.place.scale * k, w / 2 + f.place.x * k, h / 2 - f.place.y * k], w, h);
  return true;
}
