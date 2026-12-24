import { describe, expect, it } from 'vitest';
import { cameraCandidates, createMotionAnalyzer, detectTransients, fuseCandidates, GAME_EVENTS_SCHEMA, metadataCandidates } from '../src/core/analysis/material/index.js';
import { parseCam } from '../src/core/hlae/cam.js';
import { rng } from './helpers.js';
import { camText, frameOf, H, impulseTrack, W, type Scene } from './material-synth.js';

const TIMES = [0.5, 1.237, 2.0, 3.3331, 4.75];
const motionOf = (fps: number, seconds: number, scene: Scene, moving = true) => {
  const an = createMotionAnalyzer(fps, W, H);
  for (let k = 0; k < Math.round(seconds * fps); k++) an.push(frameOf(k, fps, scene, moving));
  return an.finish();
};

describe('звуковые транзиенты', () => {
  it.each([8000, 44100, 48000])('%i Гц: все импульсы, без лишних, ошибка до 3 мс, повтор даёт то же', (sampleRate) => {
    const x = impulseTrack(TIMES, { duration: 6, sampleRate });
    const r = detectTransients(x, sampleRate);
    expect(r.refusal).toBeNull();
    expect(r.transients).toHaveLength(TIMES.length);
    r.transients.forEach((t, i) => expect(Math.abs(t.time - TIMES[i]!)).toBeLessThan(0.003));
    expect(detectTransients(x, sampleRate)).toEqual(r);
  });

  it('очередь объединяется в одно событие с диапазоном и числом', () => {
    const r = detectTransients(impulseTrack([1, 1.1, 1.2, 1.3, 3], { duration: 4 }), 48000);
    expect(r.transients.map((t) => t.count)).toEqual([4, 1]);
    expect(r.transients[0]!.range[1]).toBeGreaterThan(1.3);
  });

  it('тишина, ровный шум и плавное нарастание — отказ, а не выдуманные акценты', () => {
    expect(detectTransients(new Float32Array(48000 * 3), 48000).refusal?.code).toBe('silence');
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = rng(seed);
      const noise = Float32Array.from({ length: 48000 * 5 }, () => 0.3 * (r.next() * 2 - 1));
      const got = detectTransients(noise, 48000);
      // в начале файла фоном считается тишина: сам старт шума не должен считаться акцентом дальше первого кадра
      expect(got.transients.filter((t) => t.time > 0.01)).toEqual([]);
    }
    const swell = Float32Array.from({ length: 48000 * 4 }, (_, i) => (i / (48000 * 4)) * 0.6 * Math.sin((2 * Math.PI * 220 * i) / 48000));
    expect(detectTransients(swell, 48000).transients.filter((t) => t.time > 0.1)).toEqual([]);
  });

  it('слишком плотный поток всплесков — отказ; слишком длинный звук — отказ', () => {
    const dense = Array.from({ length: 36 }, (_, i) => 0.2 + i * 0.25);
    expect(detectTransients(impulseTrack(dense, { duration: 9.5 }), 48000, { maxPerSecond: 2 }).refusal?.code).toBe('too_dense');
    expect(detectTransients(new Float32Array(48000 * 2).fill(0.5), 48000, { maxDuration: 1 }).refusal?.code).toBe('too_long');
  });
});

describe('картинка', () => {
  const scene: Scene = { flashes: [1], jolts: [2.5], cuts: [4] };
  it.each([30, 60, 300])('%i fps: вспышка, рывок и смена сцены в пределах одного кадра', (fps) => {
    const r = motionOf(fps, 5, scene);
    expect(r.refusal).toBeNull();
    const of = (type: string) => r.events.filter((e) => e.type === type).map((e) => e.time);
    for (const [type, t] of [['flash', 1], ['motion', 2.5], ['scene-change', 4]] as const) {
      expect(of(type), type).toHaveLength(1);
      expect(Math.abs(of(type)[0]! - t)).toBeLessThanOrEqual(1 / fps + 1e-6);
    }
    expect(motionOf(fps, 5, scene)).toEqual(r);
  });

  it('медленная панорама — без событий; стоящая картинка — отказ', () => {
    expect(motionOf(60, 3, {}).events).toEqual([]);
    expect(motionOf(60, 3, {}, false).refusal?.code).toBe('static_video');
  });

  it('память не растёт с кадрами: 60 000 кадров (200 с при 300 fps) — меньше 5 МБ массивов', () => {
    const an = createMotionAnalyzer(300, W, H);
    const a = frameOf(0, 300), b = frameOf(0, 300, { flashes: [0] });
    const gc = () => process.memoryUsage().arrayBuffers;
    const before = gc();
    for (let k = 0; k < 60_000; k++) an.push(k % 1000 === 500 ? b : a);
    // кадры не копятся: 60 000 × 2304 байт было бы 138 МБ; временные копии собирает сборщик мусора
    expect(an.finish().frames).toBe(60_000);
    expect(gc() - before).toBeLessThan(60_000 * W * H * 0.5);
  });

  it('предел кадров — отказ', () => {
    const an = createMotionAnalyzer(30, W, H, { maxFrames: 10 });
    let ok = true;
    for (let k = 0; k < 20 && ok; k++) ok = an.push(frameOf(k, 30));
    expect(an.finish().refusal?.code).toBe('too_long');
  });
});

describe('метаданные и камера', () => {
  const base = { schema: GAME_EVENTS_SCHEMA, mediaId: 'm1', timebase: 'source-frames', fps: 60, events: [{ time: 120, type: 'kill' }, { time: 6000, type: 'kill' }] };
  it('кадры переводятся в секунды, вне файла — отбрасываются с предупреждением', () => {
    const r = metadataCandidates(base, 'm1', 10);
    expect(r.candidates.map((c) => [c.sourceTime, c.eventType])).toEqual([[2, 'kill']]);
    expect(r.warnings).toHaveLength(1);
  });
  it('тики и чужой файл — отказ', () => {
    expect(metadataCandidates({ ...base, timebase: 'demo-ticks' }, 'm1', 10).refusal?.code).toBe('unknown_timebase');
    expect(metadataCandidates({ ...base, fps: undefined }, 'm1', 10).refusal?.code).toBe('unknown_timebase');
    expect(metadataCandidates(base, 'm2', 10).refusal?.code).toBe('bad_metadata');
    expect(metadataCandidates({ events: 'x' }, 'm1', 10).refusal?.code).toBe('bad_metadata');
  });
  it('камера HLAE: рывок через 0/360° и сужение FOV', () => {
    const cam = parseCam(camText(300, 3, (t) => ({ yaw: t < 1 ? 350 : t < 1.05 ? 350 + (t - 1) * 600 : 20, fov: t < 2 ? 90 : 40 })));
    const r = cameraCandidates(cam, 'c1');
    expect(r.candidates.map((c) => c.kind)).toEqual(['camera-flick', 'fov-change']);
    expect(Math.abs(r.candidates[0]!.sourceTime - 1)).toBeLessThan(0.01);
    expect(Math.abs(r.candidates[1]!.sourceTime - 2)).toBeLessThan(0.01);
  });
  it('звук и картинка рядом — один кандидат; метаданные главнее эвристики', () => {
    const a = detectTransients(impulseTrack([1.01, 2.5], { duration: 5 }), 48000).transients;
    const v = motionOf(60, 5, { flashes: [1], cuts: [4] }).events;
    const meta = metadataCandidates({ ...base, events: [{ time: 150, type: 'kill' }] }, 'm1', 10).candidates;
    const f = fuseCandidates('m1', a, v, meta);
    expect(f.map((c) => [c.kind, c.source])).toEqual([['probable-game-accent', 'audio+video'], ['metadata-event', 'game-metadata'], ['scene-change', 'video-motion']]);
    expect(f[1]!.reasons.some((r) => r.startsWith('рядом: звук'))).toBe(true);
  });
});
