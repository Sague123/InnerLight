/** Декодирование TGA — чистый разбор байтов: им пользуются окно (в отдельном потоке) и Node (тесты, стенд). */

/**
 * TGA → RGBA. Типы 2 (truecolor), 3 (gray) и их RLE (10, 11); 8/24/32 бит. Альфа — если 32 бит, иначе 255.
 * Строки сверху вниз; bottomUp — снизу вверх, как ждёт WebGL (без второго прохода с переворотом).
 */
export function decodeTga(b: Uint8Array, bottomUp = false): { w: number; h: number; data: Uint8Array } {
  if (b.length < 18) throw new Error('TGA: файл короче заголовка');
  const idLen = b[0]!, cmapType = b[1]!, type = b[2]!;
  const cmapLen = b[5]! | (b[6]! << 8), cmapDepth = b[7]!;
  const w = b[12]! | (b[13]! << 8), h = b[14]! | (b[15]! << 8), bpp = b[16]!, desc = b[17]!;
  if (![2, 3, 10, 11].includes(type)) throw new Error(`TGA: тип ${type} не поддерживается`);
  const gray = type === 3 || type === 11, rle = type >= 10;
  const px = bpp >> 3;
  if (gray ? px !== 1 : px !== 3 && px !== 4) throw new Error(`TGA: ${bpp} бит не поддерживается`);
  if (!w || !h) throw new Error('TGA: пустой кадр');
  let o = 18 + idLen + (cmapType ? cmapLen * ((cmapDepth + 7) >> 3) : 0);
  const n = w * h, src = new Uint8Array(n * px);
  if (!rle) {
    if (o + n * px > b.length) throw new Error('TGA: файл обрезан');
    src.set(b.subarray(o, o + n * px));
  } else {
    let i = 0;
    while (i < n) {
      if (o >= b.length) throw new Error('TGA: файл обрезан');
      const head = b[o++]!, count = (head & 0x7f) + 1;
      if (i + count > n) throw new Error('TGA: повреждённые данные RLE');
      if (head & 0x80) {
        const v = b.subarray(o, o + px); o += px;
        for (let k = 0; k < count; k++) src.set(v, (i + k) * px);
      } else {
        src.set(b.subarray(o, o + count * px), i * px); o += count * px;
      }
      i += count;
    }
  }
  const top = (desc & 0x20) !== 0, right = (desc & 0x10) !== 0;
  const out = new Uint8Array(n * 4);
  for (let y = 0; y < h; y++) {
    const sy = top ? y : h - 1 - y;
    for (let x = 0; x < w; x++) {
      const sx = right ? w - 1 - x : x;
      const s = (sy * w + sx) * px, d = ((bottomUp ? h - 1 - y : y) * w + x) * 4;
      if (gray) { out[d] = out[d + 1] = out[d + 2] = src[s]!; out[d + 3] = 255; }
      else { out[d] = src[s + 2]!; out[d + 1] = src[s + 1]!; out[d + 2] = src[s]!; out[d + 3] = px === 4 ? src[s + 3]! : 255; }
    }
  }
  return { w, h, data: out };
}
