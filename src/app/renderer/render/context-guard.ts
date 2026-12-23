/**
 * Потерянный WebGL-контекст ничего не рисует и не жалуется: readPixels молча оставляет буфер как был, снимок холста
 * получается чёрным. Кадр после потери нельзя ни отдавать в экспорт, ни класть в пререндер.
 */

/** Следит за контекстом холста. Однажды потерянный остаётся «испорченным», даже если браузер его уже вернул. */
export class ContextWatch {
  #lost = false;
  constructor(canvas: EventTarget, readonly gl: { isContextLost(): boolean }) {
    canvas.addEventListener('webglcontextlost', () => { this.#lost = true; });
  }
  get lost() { return this.#lost || this.gl.isContextLost(); }
}

/** Метка в двух углах буфера до чтения: настоящий кадр такой пары пикселей не даёт (альфа 1/255 в обоих углах именно этих цветов). */
const MARK = [0x5a, 0xa5, 0x3c, 0x01];
const marked = (b: Uint8Array, at: number) => MARK.every((v, i) => b[at + i] === v);

export interface PixelReader {
  readonly RGBA: number;
  readonly UNSIGNED_BYTE: number;
  readPixels(x: number, y: number, w: number, h: number, format: number, type: number, out: Uint8Array): void;
}

/** Прочитать кадр. false — readPixels ничего не записал (событие потери контекста могло ещё не дойти). */
export function readFrame(gl: PixelReader, w: number, h: number, out: Uint8Array): boolean {
  const end = out.length - 4;
  out.set(MARK, 0);
  out.set(MARK, end);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return !(marked(out, 0) && marked(out, end));
}
