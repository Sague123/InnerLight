/** Заголовки звуковых файлов: частота и каналы без декодирования. */
import { describe, expect, it } from 'vitest';
import { encodeWav } from '../src/core/analysis/wav.js';
import { sniffAudio } from '../src/app/renderer/audio-sniff.js';

const bytes = (...n: number[]) => new Uint8Array(n);

describe('заголовки звука', () => {
  it('WAV: частота и каналы из блока fmt', () => {
    expect(sniffAudio(encodeWav([new Float32Array(100)], 48000))).toEqual({ channels: 1, sampleRate: 48000 });
    expect(sniffAudio(encodeWav([new Float32Array(100), new Float32Array(100)], 44100))).toEqual({ channels: 2, sampleRate: 44100 });
  });
  it('FLAC: 20 бит частоты и 3 бита каналов из STREAMINFO', () => {
    const b = new Uint8Array(64);
    b.set([0x66, 0x4c, 0x61, 0x43]); // fLaC
    // 44100 = 0x0AC44 → биты 20: 0x0AC44; каналы 2 → (2−1) в трёх битах
    b[18] = 0x0a; b[19] = 0xc4; b[20] = (0x4 << 4) | ((2 - 1) << 1);
    expect(sniffAudio(b)).toEqual({ sampleRate: 44100, channels: 2 });
  });
  it('MP3: пропускает ID3v2 и читает кадр (MPEG-1 Layer III, 44,1 кГц, стерео)', () => {
    const b = new Uint8Array(64);
    b.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 4]); // ID3, размер тела 4
    b.set([0xff, 0xfb, 0x90, 0x00], 14); // кадр: 0xFFFB — MPEG-1 L3; 0x90 — 128 кбит/с, 44,1 кГц; режим 0 — стерео
    expect(sniffAudio(b)).toEqual({ sampleRate: 44100, channels: 2 });
    b.set([0xff, 0xfb, 0x94, 0xc0], 14); // 48 кГц, режим 3 — моно
    expect(sniffAudio(b)).toEqual({ sampleRate: 48000, channels: 1 });
  });
  it('Ogg Opus: всегда 48 кГц; Vorbis: из заголовка', () => {
    const o = new Uint8Array(64);
    o.set([0x4f, 0x67, 0x67, 0x53]); o.set([...'OpusHead'].map((c) => c.charCodeAt(0)), 28); o[28 + 9] = 2;
    expect(sniffAudio(o)).toEqual({ sampleRate: 48000, channels: 2 });
    const v = new Uint8Array(64);
    v.set([0x4f, 0x67, 0x67, 0x53]); v.set([...'vorbis'].map((c) => c.charCodeAt(0)), 29);
    v[29 + 11] = 2; v.set([0x44, 0xac, 0, 0], 29 + 12);
    expect(sniffAudio(v)).toEqual({ sampleRate: 44100, channels: 2 });
  });
  it('неизвестное и короткое — пусто, ничего не выдумывается', () => {
    expect(sniffAudio(bytes(1, 2, 3))).toEqual({});
    expect(sniffAudio(new Uint8Array(64))).toEqual({});
  });
});
