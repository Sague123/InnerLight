/**
 * Что можно прочитать о звуковом файле по заголовку: частота и число каналов.
 * Декодер браузера отдаёт буфер на частоте звуковой карты, поэтому по нему настоящую частоту файла не узнать.
 * WAV, FLAC, MP3, Ogg (Vorbis / Opus); остальное (M4A, AAC, AIFF…) — без частоты, не гадаем.
 */
export interface Sniffed { sampleRate?: number; channels?: number }

const u16 = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u32 = (b: Uint8Array, i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

const MP3_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

export function sniffAudio(b: Uint8Array): Sniffed {
  if (b.length < 32) return {};
  // WAV: ищем блок «fmt »
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') {
    for (let i = 12; i + 16 <= b.length;) {
      const id = ascii(b, i, 4), size = u32(b, i + 4);
      if (id === 'fmt ') return { channels: u16(b, i + 10), sampleRate: u32(b, i + 12) };
      i += 8 + size + (size & 1);
    }
    return {};
  }
  // FLAC: STREAMINFO сразу после метки
  if (ascii(b, 0, 4) === 'fLaC' && b.length > 21) return { sampleRate: (b[18]! << 12) | (b[19]! << 4) | (b[20]! >> 4), channels: ((b[20]! >> 1) & 7) + 1 };
  // Ogg: заголовок Vorbis или Opus в первой странице
  if (ascii(b, 0, 4) === 'OggS') {
    const head = b.subarray(0, Math.min(b.length, 120));
    const at = (s: string) => { for (let i = 0; i + s.length <= head.length; i++) if (ascii(head, i, s.length) === s) return i; return -1; };
    const v = at('vorbis');
    if (v >= 0 && head.length >= v + 16) return { channels: head[v + 11]!, sampleRate: u32(head, v + 12) };
    const o = at('OpusHead');
    if (o >= 0) return { channels: head[o + 9]!, sampleRate: 48000 }; // Opus всегда играет на 48 кГц
    return {};
  }
  // MP3: пропустить ID3v2, найти кадр
  let i = 0;
  if (ascii(b, 0, 3) === 'ID3') i = 10 + (((b[6]! & 0x7f) << 21) | ((b[7]! & 0x7f) << 14) | ((b[8]! & 0x7f) << 7) | (b[9]! & 0x7f));
  for (let n = i; n < Math.min(b.length - 4, i + 4096); n++) {
    if (b[n] !== 0xff || (b[n + 1]! & 0xe0) !== 0xe0) continue;
    const version = (b[n + 1]! >> 3) & 3, layer = (b[n + 1]! >> 1) & 3, idx = (b[n + 2]! >> 2) & 3;
    if (version === 1 || layer === 0 || idx === 3) continue;
    const rate = MP3_RATES[version]?.[idx];
    if (rate) return { sampleRate: rate, channels: ((b[n + 3]! >> 6) & 3) === 3 ? 1 : 2 };
  }
  return {};
}
