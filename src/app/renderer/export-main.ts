/**
 * Скрытое окно экспорта: кадры клипа в полном размере тем же FrameRenderer, что и превью.
 * Motion blur — среднее N подкадров внутри открытого затвора (угол затвора / 360 от длительности кадра).
 */
import { evaluate, type Frame } from '../../core/evaluate.js';
import { fontsReady } from './fonts.js';
import { FrameRenderer } from './render/frame-renderer.js';
import { MediaTextures } from './render/media.js';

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
    // видео — точными кадрами оригинала (FFmpeg), а не прокси превью
    const media = new MediaTextures(api, job.dir, true);
    r.media = media;
    await media.prepare(job.doc);
    // явное правило экспорта (resolveShutter): при выбранном «глобальном» затворе локальный Motion Blur слоёв не применяется (двойного размытия нет)
    r.globalShutter = job.localOff;
    const frameAt = async (t: number): Promise<Frame> => {
      const f = evaluate(job.doc, t);
      // выборки затвора локального Motion Blur: кадры видео на эти моменты подгружаются заранее (рендер синхронный)
      const extra = r.temporalTimes(f, job.doc).flatMap((ts) => evaluate(job.doc, ts).tracks.flatMap((x) => x.shots));
      await media.prepareFrame(job.doc, f.tracks.flatMap((x) => x.shots), extra);
      return f;
    };
    const gl = r.renderer.getContext();
    const px = job.w * job.h * 4;
    const shot = new Uint8Array(px), out = new Uint8Array(px);
    const acc = job.mb > 1 ? new Float32Array(px) : null;
    const open = (job.shutter / 360) / job.fps;
    const dur = job.doc.comp.duration;
    for (let i = 0; i < job.frames; i++) {
      const t = (job.first + i) / job.fps;
      if (!acc) {
        r.render(await frameAt(t), job.doc);
        gl.readPixels(0, 0, job.w, job.h, gl.RGBA, gl.UNSIGNED_BYTE, out);
      } else {
        acc.fill(0);
        for (let k = 0; k < job.mb; k++) {
          const ts = Math.min(dur, Math.max(0, t + ((k + 0.5) / job.mb - 0.5) * open));
          r.render(await frameAt(ts), job.doc);
          gl.readPixels(0, 0, job.w, job.h, gl.RGBA, gl.UNSIGNED_BYTE, shot);
          for (let p = 0; p < px; p++) acc[p]! += shot[p]!;
        }
        for (let p = 0; p < px; p++) out[p] = Math.round(acc[p]! / job.mb);
      }
      if (!(await api.exportFrame(i, out))) return; // отменён
    }
    r.dispose();
    media.dispose();
    await api.exportFinish(null);
  } catch (e) {
    await api.exportFinish(e instanceof Error ? e.message : String(e));
  }
}
void main();
