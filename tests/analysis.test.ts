import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeAudio, tapTempo } from '../src/core/analysis/analyze.js';
import { decodeWav, encodeWav, WavError } from '../src/core/analysis/wav.js';
import { evaluate } from '../src/core/evaluate.js';
import { Analysis } from '../src/core/schema.js';
import { analyzeAudioFile, readAudioFile } from '../src/node/audio-file.js';
import { fixtureStore, rng, SCALE } from './helpers.js';
import { matchOnsets, synthModern, synthSfx, synthTrack } from './synth.js';

const FRAME = 1 / 60;
const tracks = [
  { bpm: 75, pattern: 'rock', music: false },
  { bpm: 90, pattern: 'rock', music: true },
  { bpm: 110, pattern: 'four', music: true },
  { bpm: 120, pattern: 'rock', music: true },
  { bpm: 129, pattern: 'rock', music: true },
  { bpm: 140, pattern: 'four', music: false },
  { bpm: 160, pattern: 'rock', music: true },
  { bpm: 174, pattern: 'rock', music: true },
] as const;

describe('анализ аудио: плотный современный микс (бас, сайдчейн, 16-е хэты, насыщение)', () => {
  // старый анализ по громкости полос находил здесь 20 % бочек и 0 % снейров
  it.each([[95, 95, 0], [128, 128, 0], [128, 3, -35]] as const)('%s BPM (сид %s, шум %s дБ): бочка, снейр, хэты, бас', (bpm, seed, noise) => {
    const s = synthModern({ bpm, duration: 30, seed, ...(noise ? { noiseDb: noise } : {}) });
    const r = analyzeAudio(s.samples, s.sampleRate);
    expect(Analysis.safeParse(r.analysis).success).toBe(true);
    expect(Math.abs(r.analysis.bpm - bpm)).toBeLessThan(0.5);
    const want = { kick: [0.95, 0.75], snare: [0.95, 0.7], hat: [0.9, 0.95], bass: [0.55, 0.75] } as const;
    for (const band of ['kick', 'snare', 'hat', 'bass'] as const) {
      const m = matchOnsets(r.analysis.onsets[band] ?? [], s.truth[band], FRAME);
      expect(m.recall, `${band}: полнота`).toBeGreaterThanOrEqual(want[band][0]);
      expect(m.precision, `${band}: точность`).toBeGreaterThanOrEqual(want[band][1]);
      expect(m.maxError, `${band}: ошибка времени`).toBeLessThan(FRAME);
    }
  });
  it('808 (длинный хвост бочки поверх баса): темп верный с точностью до октавы, бочки — хотя бы две трети', () => {
    for (const bpm of [86, 140]) {
      const s = synthModern({ bpm, duration: 30, seed: bpm, longKick: true });
      const r = analyzeAudio(s.samples, s.sampleRate);
      // 86 и 172 в трэпе неотличимы на слух по сетке — в интерфейсе для этого есть ×2 / ÷2
      expect(Math.min(Math.abs(r.analysis.bpm - bpm), Math.abs(r.analysis.bpm - 2 * bpm))).toBeLessThan(0.5);
      expect(matchOnsets(r.analysis.onsets.kick, s.truth.kick, FRAME).recall).toBeGreaterThanOrEqual(0.6);
    }
  });
  it('чувствительность: выше — ударов больше, ниже — меньше', () => {
    const s = synthModern({ bpm: 128, duration: 20, seed: 4 });
    const n = (v: number) => analyzeAudio(s.samples, s.sampleRate, { sensitivity: { kick: v, snare: v, hat: v, bass: v } }).analysis.onsets;
    const lo = n(0.1), mid = n(0.5), hi = n(0.9);
    for (const b of ['kick', 'snare', 'hat', 'bass'] as const) {
      expect(lo[b]!.length).toBeLessThanOrEqual(mid[b]!.length);
      expect(hi[b]!.length).toBeGreaterThanOrEqual(mid[b]!.length);
    }
  });
});

describe('анализ аудио: критерий этапа 4', () => {
  it.each(tracks)('$bpm BPM, $pattern, музыка: $music — темп ±0.5, удары и первая доля в пределах кадра', ({ bpm, pattern, music }) => {
    const s = synthTrack({ bpm, duration: 30, pattern, music, jitterMs: 4, seed: bpm });
    const r = analyzeAudio(s.samples, s.sampleRate);
    expect(Analysis.safeParse(r.analysis).success).toBe(true);
    expect(Math.abs(r.analysis.bpm - bpm)).toBeLessThan(0.5);
    expect(Math.abs(r.analysis.downbeat - s.truth.downbeat)).toBeLessThan(FRAME);
    expect(r.confidence).toBeGreaterThan(0.6);
    for (const band of ['kick', 'snare', 'hat'] as const) {
      const m = matchOnsets(r.analysis.onsets[band], s.truth[band], FRAME);
      expect(m.recall, `${band}: полнота`).toBeGreaterThanOrEqual(0.95);
      expect(m.precision, `${band}: точность`).toBeGreaterThanOrEqual(0.95);
      expect(m.maxError, `${band}: ошибка времени`).toBeLessThan(FRAME);
    }
  });

  it('устойчив к шуму (−30 дБ): темп и удары бочки и снейра на месте', () => {
    const s = synthTrack({ bpm: 128, duration: 30, pattern: 'rock', music: true, jitterMs: 4, seed: 3 });
    const r0 = rng(77);
    const noisy = s.samples.map((x) => x + 0.03 * (r0.next() * 2 - 1));
    const r = analyzeAudio(noisy, s.sampleRate);
    expect(Math.abs(r.analysis.bpm - 128)).toBeLessThan(0.5);
    for (const band of ['kick', 'snare'] as const) {
      const m = matchOnsets(r.analysis.onsets[band], s.truth[band], FRAME);
      expect(m.recall).toBeGreaterThanOrEqual(0.95);
      expect(m.precision).toBeGreaterThanOrEqual(0.9);
    }
  });

  it('находит смену части (тихое вступление → полный бит) с точностью до такта', () => {
    const s = synthTrack({ bpm: 128, duration: 40, pattern: 'rock', music: true, introBars: 8, seed: 9 });
    const r = analyzeAudio(s.samples, s.sampleRate);
    expect(r.analysis.sections[0]).toEqual({ t: 0, label: 'Часть 1' });
    const bar = (4 * 60) / 128;
    expect(r.analysis.sections.some((x) => Math.abs(x.t - s.truth.sectionAt!) < bar / 2)).toBe(true);
  });

  it('трек с первой долей ровно в 0: downbeat = 0, а не через такт', () => {
    for (const bpm of [100, 120, 140]) {
      const s = synthTrack({ bpm, duration: 12, downbeat: 0, music: true });
      const r = analyzeAudio(s.samples, s.sampleRate);
      expect(r.analysis.downbeat).toBeLessThan(FRAME);
    }
  });

  it('SFX без ритма: низкая уверенность и предупреждение, а не выдуманный бит', () => {
    const r = analyzeAudio(synthSfx(4), 44100);
    expect(r.confidence).toBeLessThan(0.35);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it('тишина не ломает анализ', () => {
    const r = analyzeAudio(new Float32Array(44100 * 3), 44100);
    expect(r.confidence).toBe(0);
    expect(r.analysis.onsets.kick).toEqual([]);
  });

  it('tap tempo: BPM и первая доля по нажатиям с разбросом', () => {
    const r0 = rng(4);
    const taps = Array.from({ length: 12 }, (_, i) => 0.5 + i * (60 / 129) + (r0.next() - 0.5) * 0.02);
    const t = tapTempo(taps)!;
    expect(Math.abs(t.bpm - 129)).toBeLessThan(1);
    expect(Math.abs(t.downbeat - 0.5)).toBeLessThan(0.02);
    expect(tapTempo([1, 2])).toBeNull();
  });
});

describe('WAV и чтение файлов', () => {
  const dirs: string[] = [];
  afterAll(async () => { await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }))); });
  const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-audio-')); dirs.push(d); return d; };

  it('WAV 16 бит стерео и float32: декодер сводит в моно', () => {
    const l = Float32Array.from([0.5, -0.5, 0.25]), r = Float32Array.from([0.5, 0.5, -0.25]);
    const pcm16 = decodeWav(encodeWav([l, r], 48000, 16));
    expect(pcm16.sampleRate).toBe(48000);
    expect(pcm16.channels).toBe(2);
    expect(Array.from(pcm16.samples).map((x) => +x.toFixed(3))).toEqual([0.5, 0, 0]);
    const f32 = decodeWav(encodeWav([l], 44100, 32));
    expect(Array.from(f32.samples)).toEqual([0.5, -0.5, 0.25]);
  });

  it('не WAV — понятная ошибка', () => {
    expect(() => decodeWav(new TextEncoder().encode('это не звук'))).toThrow(WavError);
  });

  it('анализ файла WAV с диска (путь с пробелами и кириллицей)', async () => {
    const s = synthTrack({ bpm: 129, duration: 20, pattern: 'rock', music: true, seed: 11 });
    const file = path.join(await tmp(), 'Мой трек 1.wav');
    await fs.writeFile(file, encodeWav([s.samples], s.sampleRate));
    const r = await analyzeAudioFile(file);
    expect(Math.abs(r.analysis.bpm - 129)).toBeLessThan(0.5);
  });

  const hasFfmpeg = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-version']).status === 0;
  it.skipIf(!hasFfmpeg)('MP3 читается через FFmpeg и даёт тот же темп', async () => {
    const s = synthTrack({ bpm: 120, duration: 20, pattern: 'rock', music: true, seed: 12 });
    const dir = await tmp();
    const wav = path.join(dir, 'in.wav'), mp3 = path.join(dir, 'трек.mp3');
    await fs.writeFile(wav, encodeWav([s.samples], s.sampleRate));
    const enc = spawnSync(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-v', 'error', '-y', '-i', wav, '-b:a', '192k', mp3]);
    expect(enc.status).toBe(0);
    const pcm = await readAudioFile(mp3);
    expect(Math.abs(pcm.samples.length / pcm.sampleRate - 20)).toBeLessThan(0.1);
    const r = await analyzeAudioFile(mp3);
    expect(Math.abs(r.analysis.bpm - 120)).toBeLessThan(0.5);
  });

  it('без FFmpeg — понятная ошибка, а не падение', async () => {
    await expect(readAudioFile(path.join(await tmp(), 'x.mp3'), { ffmpeg: 'нет-такого-ffmpeg' })).rejects.toThrow(/FFmpeg не найден/);
  });
});

describe('анализ в проекте', () => {
  it('результат кладётся командой, сетка берётся из анализа, реакция на бочку срабатывает на найденных ударах', () => {
    const s = synthTrack({ bpm: 129, duration: 12, pattern: 'rock', music: true, seed: 13 });
    const r = analyzeAudio(s.samples, s.sampleRate);
    const st = fixtureStore();
    const res = st.dispatch({ author: 'user', commands: [
      { type: 'add_audio', clip: { id: 'music', name: 'music.wav', file: 'music.wav', role: 'music' } },
      { type: 'set_analysis', clip: 'music', analysis: r.analysis },
      { type: 'apply_analysis_grid', clip: 'music' },
      { type: 'add_behavior', target: SCALE, behavior: { type: 'trigger', params: { source: 'kick', amount: 1, attack: 0, release: 0.05 } } },
    ] });
    expect(res.ok).toBe(true);
    expect(st.doc.grid.source).toBe('music');
    const kickInS3 = r.analysis.onsets.kick.find((t) => t > 3.8 && t < 5.7)!;
    const scaleAt = (t: number) => evaluate(st.doc, t).tracks[0]!.shots[0]!.layers.find((l) => l.id === 'txt3')!.params.scale as number;
    expect(scaleAt(kickInS3 + 0.001)).toBeGreaterThan(1.9);
    expect(scaleAt(kickInS3 - 0.01)).toBeLessThan(1.5);
  });
});
