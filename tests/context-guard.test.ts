/** Потеря WebGL-контекста: readPixels без записи и событие потери ловятся, даже если контекст уже вернули. */
import { describe, expect, it } from 'vitest';
import { ContextWatch, readFrame, type PixelReader } from '../src/app/renderer/render/context-guard.js';

const gl = (write: boolean): PixelReader => ({
  RGBA: 0x1908, UNSIGNED_BYTE: 0x1401,
  readPixels: (_x, _y, _w, _h, _f, _t, out) => { if (write) out.fill(0); },
});

describe('readFrame', () => {
  it('кадр прочитан — даже чёрный прозрачный', () => {
    const out = new Uint8Array(16 * 4);
    expect(readFrame(gl(true), 4, 4, out)).toBe(true);
    expect(out.every((v) => v === 0)).toBe(true);
  });
  it('readPixels ничего не записал — это не кадр, в том числе после хорошего', () => {
    const out = new Uint8Array(16 * 4).fill(200);
    expect(readFrame(gl(false), 4, 4, out)).toBe(false);
  });
});

describe('ContextWatch', () => {
  it('потерянный и возвращённый контекст остаётся испорченным', () => {
    const canvas = new EventTarget();
    let down = false;
    const watch = new ContextWatch(canvas, { isContextLost: () => down });
    expect(watch.lost).toBe(false);
    down = true;
    expect(watch.lost).toBe(true); // ещё до события
    down = false;
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(watch.lost).toBe(true);
  });
});
