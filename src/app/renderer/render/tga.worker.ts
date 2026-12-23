/// <reference lib="webworker" />
import { decodeTga } from '../../../core/hlae/tga.js';

/** Кадр записи TGA → RGBA снизу вверх (как ждёт WebGL). Байты туда и обратно передаются без копий. */
self.onmessage = (e: MessageEvent<{ id: number; bytes: Uint8Array }>) => {
  const { id, bytes } = e.data;
  try {
    const { w, h, data } = decodeTga(bytes, true);
    self.postMessage({ id, w, h, data }, { transfer: [data.buffer as ArrayBuffer] });
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
