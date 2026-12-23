/**
 * Скрытое окно экспорта: кадры клипа в полном размере тем же FrameRenderer, что и превью.
 * Motion blur — среднее N подкадров внутри открытого затвора (угол затвора / 360 от длительности кадра).
 */
import { evaluate, type Frame } from '../../core/evaluate.js';
import { fontsReady } from './fonts.js';
import { ContextWatch, readFrame } from './render/context-guard.js';
import { FrameRenderer, prepareSamples } from './render/frame-renderer.js';
import { MediaTextures } from './render/media.js';
import { textFonts } from './render/text-fonts.js';

async function main() {
  const api = window.innerlight;
  const job = await api.exportJob();
  if (!job) return;
  let watch: ContextWatch | null = null;
  /** Номер кадра, который сейчас рисуется (−1 — ещё подготовка): на нём останавливаемся, если что-то пошло не так. */
  let at = -1;
  const where = () => (at < 0 ? 'при подготовке' : `на кадре ${at + 1} из ${job.frames} (${((job.first + at) / job.fps).toFixed(3)} с)`);
  try {
    await fontsReady();
    const canvas = document.createElement('canvas');
    const r = new FrameRenderer(canvas);
    watch = new ContextWatch(canvas, r.renderer.getContext());
    r.setSize(job.w, job.h, 1);
    r.assets.read = (rel) => api.readMedia(job.dir, rel);
    textFonts.open((family, file) => api.readFont(job.dir, family, file));
    await r.prepare(job.doc);
    // видео — точными кадрами оригинала (FFmpeg), а не прокси превью
    const media = new MediaTextures(api, job.dir, true);
    r.media = media;
    await media.prepare(job.doc);
    // явное правило экспорта (resolveShutter): при выбранном «глобальном» затворе локальный Motion Blur слоёв не применяется (двойного размытия нет)
    r.globalShutter = job.localOff;
    const frameAt = async (t: number): Promise<Frame> => {
      const f = evaluate(job.doc, t);
      // кадры видео на моменты эха и выборок затвора локального Motion Blur подгружаются заранее (рендер синхронный)
      await prepareSamples(r, media, job.doc, f);
      return f;
    };
    const gl = r.renderer.getContext();
    /** Кадр из видеокарты в буфер. Потерянный контекст — ошибка: такой кадр в файл не идёт. */
    const grab = (buf: Uint8Array) => {
      if (!readFrame(gl, job.w, job.h, buf) || watch!.lost) throw new Error('потерян WebGL-контекст');
    };
    /** Нарисовать кадр; кадры записи, которых не оказалось под рукой, дочитать и нарисовать заново — не соседний вместо нужного. */
    const draw = async (f: Frame) => {
      r.render(f, job.doc);
      for (let n = 0; n < 3 && (await media.settle()); n++) r.render(f, job.doc);
    };
    const px = job.w * job.h * 4;
    const shot = new Uint8Array(px), out = new Uint8Array(px);
    const acc = job.mb > 1 ? new Float32Array(px) : null;
    const open = (job.shutter / 360) / job.fps;
    const dur = job.doc.comp.duration;
    for (let i = 0; i < job.frames; i++) {
      at = i;
      const t = (job.first + i) / job.fps;
      if (!acc) {
        await draw(await frameAt(t));
        grab(out);
      } else {
        acc.fill(0);
        for (let k = 0; k < job.mb; k++) {
          const ts = Math.min(dur, Math.max(0, t + ((k + 0.5) / job.mb - 0.5) * open));
          await draw(await frameAt(ts));
          grab(shot);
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
    // после потери контекста любая ошибка — её следствие; файл основной процесс удаляет целиком
    const why = e instanceof Error ? e.message : String(e);
    await api.exportFinish(watch?.lost ? `экспорт остановлен ${where()}: потерян WebGL-контекст (видеокарта сбросилась). Файл не сохранён — запустите экспорт ещё раз.`
      : e instanceof Error && e.name === 'SequenceFrameError' ? `экспорт остановлен ${where()}: ${why}. Файл не сохранён.` : why);
  }
}
void main();
