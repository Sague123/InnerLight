/**
 * Декодер и кодер WAV без зависимостей. Декодер сводит каналы в моно Float32 [-1, 1].
 * Поддержка: PCM 8/16/24/32 бит, float 32/64, WAVE_FORMAT_EXTENSIBLE.
 * Другие форматы (MP3, AAC, FLAC) декодируются снаружи: в приложении — декодером Chromium,
 * в Node — через FFmpeg (src/node/audio-file.ts).
 */
export interface Pcm {
  sampleRate: number;
  channels: number;
  /** Моно-сведение. */
  samples: Float32Array;
}

export class WavError extends Error {
  override name = 'WavError';
}

export function decodeWav(bytes: Uint8Array): Pcm {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new WavError('это не WAV-файл');
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  let data: { off: number; len: number } | null = null;
  for (let o = 12; o + 8 <= bytes.length; ) {
    const id = tag(o), size = dv.getUint32(o + 4, true), body = o + 8;
    if (id === 'fmt ') {
      let format = dv.getUint16(body, true);
      const bits = dv.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = dv.getUint16(body + 24, true); // подформат EXTENSIBLE
      fmt = { format, channels: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true), bits };
    } else if (id === 'data') {
      data = { off: body, len: Math.min(size, bytes.length - body) };
    }
    o = body + size + (size & 1);
  }
  if (!fmt) throw new WavError('в WAV нет блока fmt');
  if (!data) throw new WavError('в WAV нет данных');
  const { format, channels, rate, bits } = fmt;
  if (channels < 1) throw new WavError('в WAV нет каналов');
  const bps = bits / 8;
  if (!((format === 1 && [8, 16, 24, 32].includes(bits)) || (format === 3 && (bits === 32 || bits === 64))))
    throw new WavError(`формат WAV не поддерживается (format=${format}, ${bits} бит)`);
  const frames = Math.floor(data.len / (bps * channels));
  const out = new Float32Array(frames);
  const read = (o: number): number => {
    if (format === 3) return bits === 32 ? dv.getFloat32(o, true) : dv.getFloat64(o, true);
    switch (bits) {
      case 8: return (dv.getUint8(o) - 128) / 128;
      case 16: return dv.getInt16(o, true) / 32768;
      case 24: { const v = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getInt8(o + 2) << 16); return v / 8388608; }
      default: return dv.getInt32(o, true) / 2147483648;
    }
  };
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += read(data.off + (i * channels + c) * bps);
    out[i] = s / channels;
  }
  return { sampleRate: rate, channels, samples: out };
}

/** Кодер WAV (16 бит PCM или float32). Нужен тестам и экспорту превью звука. */
export function encodeWav(channels: Float32Array[], sampleRate: number, bits: 16 | 32 = 16): Uint8Array {
  const n = channels[0]?.length ?? 0, ch = channels.length, bps = bits / 8;
  const buf = new Uint8Array(44 + n * ch * bps);
  const dv = new DataView(buf.buffer);
  const str = (o: number, s: string) => { for (let i = 0; i < 4; i++) buf[o + i] = s.charCodeAt(i); };
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * ch * bps, true); str(8, 'WAVE');
  str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, bits === 32 ? 3 : 1, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * ch * bps, true); dv.setUint16(32, ch * bps, true); dv.setUint16(34, bits, true);
  str(36, 'data'); dv.setUint32(40, n * ch * bps, true);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, channels[c]![i]!));
      if (bits === 32) dv.setFloat32(o, v, true);
      else dv.setInt16(o, Math.round(v < 0 ? v * 32768 : v * 32767), true);
      o += bps;
    }
  return buf;
}
