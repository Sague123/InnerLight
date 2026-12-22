/** То, что нужно перемотке от <video> (в тестах — заглушка). */
export interface SeekTarget {
  currentTime: number;
  readonly seeking: boolean;
  readonly readyState: number;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

/**
 * Поставить видео на кадр с серединой t и дождаться именно его картинки. frame — длина кадра, с; shown — метка времени
 * картинки, которую элемент отдаёт сейчас.
 *
 * Событие `seeked` прошлой перемотки может прийти уже после новой просьбы: элемент при этом ещё перематывается (`seeking`),
 * и картинка в нём прежняя. Такое событие — чужое, ждём своего. Затем сверяется сама картинка: из будущего она быть не может,
 * а слишком старой бывает только у файла с неровной частотой — ей даётся короткий срок смениться.
 */
export async function seekVideo(el: SeekTarget, t: number, frame: number, shown: () => number, grace = 250): Promise<void> {
  if (el.seeking || el.readyState < 2 || Math.abs(el.currentTime - t) >= 1e-3) {
    await new Promise<void>((res, rej) => {
      const off = () => { el.removeEventListener('seeked', ok); el.removeEventListener('error', bad); };
      const ok = () => { if (el.seeking) return; off(); res(); };
      const bad = () => { off(); rej(new Error('видео не открылось')); };
      el.addEventListener('seeked', ok);
      el.addEventListener('error', bad);
      el.currentTime = t;
    });
  }
  for (const from = performance.now(); ;) {
    const at = shown(), wait = performance.now() - from;
    if (at <= t + 1e-3 && (t - at <= frame || wait > grace)) return;
    if (wait > 4000) throw new Error('видео показывает не тот кадр');
    await new Promise((r) => setTimeout(r, 4));
  }
}
