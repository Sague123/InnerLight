/**
 * Скрытое окно экспорта: кадры клипа в полном размере тем же FrameRenderer, что и превью.
 * Motion blur — среднее N подкадров внутри открытого затвора (угол затвора / 360 от длительности кадра).
 */
import { evaluate } from '../../core/evaluate.js';
import { fontsReady } from './fonts.js';
import { FrameRenderer } from './render/frame-renderer.js';

async function main() {
  const api = window.innerlight;
  const job = await api.exportJob();
  if (!job) return;
  try {
    await fontsReady();
    const canvas = document.createElement('canvas');
    const r = new FrameRenderer(canvas);
    r.setSize(job.w, job.h, 1);
    r.assets.read = (rel) => api.readMedia(job.dir, rel);
    await r.prepare(job.doc);
    const gl = r.renderer.getContext();
    const px = job.w * job.h * 4;
    const shot = new Uint8Array(px), out = new Uint8Array(px);
    const acc = job.mb > 1 ? new Float32Array(px) : null;
    const open = (job.shutter / 360) / job.fps;
    const dur = job.doc.comp.duration;
    for (let i = 0; i < job.frames; i++) {
      const t = (job.first + i) / job.fps;
      if (!acc) {
        r.render(evaluate(job.doc, t), job.doc);
        gl.readPixels(0, 0, job.w, job.h, gl.RGBA, gl.UNSIGNED_BYTE, out);
      } else {
        acc.fill(0);
        for (let k = 0; k < job.mb; k++) {
          const ts = Math.min(dur, Math.max(0, t + ((k + 0.5) / job.mb - 0.5) * open));
          r.render(evaluate(job.doc, ts), job.doc);
          gl.readPixels(0, 0, job.w, job.h, gl.RGBA, gl.UNSIGNED_BYTE, shot);
          for (let p = 0; p < px; p++) acc[p]! += shot[p]!;
        }
        for (let p = 0; p < px; p++) out[p] = Math.round(acc[p]! / job.mb);
      }
      if (!(await api.exportFrame(i, out))) return; // отменён
    }
    r.dispose();
    await api.exportFinish(null);
  } catch (e) {
    await api.exportFinish(e instanceof Error ? e.message : String(e));
  }
}
void main();
