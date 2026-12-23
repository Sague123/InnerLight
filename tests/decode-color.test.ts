/**
 * Согласование цветов декодирования на уровне FFmpeg (без Electron): разбор тегов, явная матрица/диапазон при чтении оригинала
 * (экспорт), прокси с полными тегами BT.709 limited (превью). Сравнение Chromium↔FFmpeg — в tests/e2e/decode-color.e2e.ts.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveFfmpeg } from '../src/node/export.js';
import { cacheName, makeProxy, probeVideoColor, VideoFrameReader } from '../src/node/media.js';
import { parseVideoColor, scaleInputOptions, scaleProxyOptions } from '../src/node/video-color.js';
import { centre, COLORS, encodeProfile, EXTRA_PROFILES, PROFILES, rgbOf, type Profile } from './e2e/decode-helpers.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'inner-deccolor-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ffmpeg = resolveFfmpeg();
const info = (f: string) => { try { execFileSync(ffmpeg, ['-hide_banner', '-i', f], { stdio: 'pipe' }); return ''; } catch (e) { return String((e as { stderr?: Buffer }).stderr ?? ''); } };
const clip = (p: Profile) => { const f = path.join(dir, `${p.id}.mp4`); encodeProfile(f, p); return f; };
const decode = async (f: string, w: number, h: number) => {
  const r = new VideoFrameReader(f, w, h, 20, ffmpeg); const buf = await r.frame(5); r.close();
  return (i: number) => { const [x, y] = centre(w, h, i); return [...buf.subarray((y * w + x) * 4, (y * w + x) * 4 + 3)]; };
};
const worst = (at: (i: number) => number[]) => Math.max(...COLORS.map((c, i) => Math.max(...at(i).map((v, k) => Math.abs(v - rgbOf(c)[k]!)))));
/** Неоднозначный случай: SD-клип в BT.709 без тегов — плеер не может знать матрицу, все читают как BT.601. */
const AMBIGUOUS = new Set(['bt709-tv-untagged-360']);

describe('разбор тегов цвета из вывода FFmpeg', () => {
  const cases: [string, { matrix: string; range: string; gm: boolean; gr: boolean }][] = [
    ['bt709-tv', { matrix: 'bt709', range: 'tv', gm: false, gr: false }],
    ['bt709-pc', { matrix: 'bt709', range: 'pc', gm: false, gr: false }],
    ['bt601-tv', { matrix: 'smpte170m', range: 'tv', gm: false, gr: false }],
    ['bt470bg-tv', { matrix: 'bt470', range: 'tv', gm: false, gr: false }],
    ['bt709-tv-matrix-only', { matrix: 'bt709', range: 'tv', gm: false, gr: false }],     // x264 при любой записи цвета пишет и диапазон
    ['bt709-tv-untagged-360', { matrix: 'smpte170m', range: 'tv', gm: true, gr: true }],
    ['bt709-tv-untagged-720', { matrix: 'bt709', range: 'tv', gm: true, gr: true }],
    ['bt601-tv-untagged-480', { matrix: 'smpte170m', range: 'tv', gm: true, gr: true }],
    ['bt709-tv-1080p', { matrix: 'bt709', range: 'tv', gm: false, gr: false }],
  ];
  for (const [id, e] of cases) it(id, () => {
    const c = parseVideoColor(info(clip(PROFILES.find((p) => p.id === id)!)))!;
    expect(c.yuv).toBe(true);
    expect({ matrix: c.matrix, range: c.range, gm: c.guessed.matrix, gr: c.guessed.range }).toEqual(e);
  });
  it('RGB-источник не YUV; PQ — HDR', () => {
    expect(parseVideoColor(info(clip(EXTRA_PROFILES[0]!)))!.yuv).toBe(false);
    expect(parseVideoColor(info(clip(EXTRA_PROFILES[1]!)))).toMatchObject({ hdr: true, matrix: 'bt2020' });
  });
  it('опции scale: явная матрица и диапазон; для прокси — ещё и перевод в BT.709 limited; HDR не трогаем', () => {
    const c = parseVideoColor(info(clip(PROFILES[1]!)))!;
    expect(scaleInputOptions(c)).toBe(':in_color_matrix=bt709:in_range=pc');
    expect(scaleProxyOptions(c)).toBe(':in_color_matrix=bt709:in_range=pc:out_color_matrix=bt709:out_range=tv');
    expect(scaleProxyOptions(parseVideoColor(info(clip(EXTRA_PROFILES[1]!))))).toBe('');
    expect(scaleProxyOptions(parseVideoColor(info(clip(EXTRA_PROFILES[0]!))))).toBe(':out_color_matrix=bt709:out_range=tv');
  });
});

describe('экспорт: FFmpeg читает оригинал с явной матрицей и диапазоном', () => {
  for (const p of PROFILES) it(p.id, async () => {
    const at = await decode(clip(p), p.w ?? 640, p.h ?? 360);
    const w = worst(at);
    if (AMBIGUOUS.has(p.id)) expect(w, 'SD без тегов читается как BT.601 — как и в превью').toBeGreaterThan(10);
    else expect(w, p.id).toBeLessThanOrEqual(2);
  });
  it('закрыли, пока узнаётся цвет: FFmpeg не запускается и не остаётся жить; закрытый читатель снова читает', async () => {
    const f = clip(PROFILES.find((p) => p.id === 'bt709-tv')!), r = new VideoFrameReader(f, 640, 360, 20, ffmpeg);
    const waiting = [r.frame(0), r.frame(1)].map((p) => p.then(() => 'кадр', (e: Error) => e.message));
    r.close();
    expect(await Promise.all(waiting)).toEqual(['чтение кадров остановлено', 'чтение кадров остановлено']);
    expect((await r.frame(0)).length).toBe(640 * 360 * 4);
    r.close();
  });
  it('регрессия: HD без тегов (BT.709) раньше читался как BT.601 с ошибкой 25', async () => {
    const f = clip(PROFILES.find((p) => p.id === 'bt709-tv-untagged-720')!);
    const w = worst(await decode(f, 1280, 720));
    expect(w).toBeLessThanOrEqual(2);
  });
});

describe('превью: прокси — BT.709 limited с полными тегами', () => {
  for (const p of [...PROFILES, EXTRA_PROFILES[0]!]) it(p.id, async () => {
    const f = clip(p);
    const proxy = await makeProxy(f, path.join(dir, 'cache'), { alpha: false }, ffmpeg);
    const c = parseVideoColor(info(proxy))!;
    expect({ matrix: c.matrix, range: c.range, gm: c.guessed.matrix, gr: c.guessed.range }).toEqual({ matrix: 'bt709', range: 'tv', gm: false, gr: false });
    expect(info(proxy)).toMatch(/yuv420p\(tv, bt709, progressive\)/);       // одно имя = матрица, примари и передача совпадают (все bt709)
    const w = Math.min(1920, p.w ?? 640), h = Math.round(w * (p.h ?? 360) / (p.w ?? 640) / 2) * 2;
    const at = await decode(proxy, w, h);
    const e = worst(at);
    // BT.601 → BT.709 в 8-битном YUV 4:2:0 с потерями (crf 20) даёт до 6 на насыщенных плашках; свои BT.709 — до 4
    if (AMBIGUOUS.has(p.id)) expect(e).toBeGreaterThan(10); else expect(e, `${p.id}: прокси vs источник`).toBeLessThanOrEqual(/601|470bg/.test(p.id) ? 7 : 4);
  });
  it('HDR (PQ): теги источника сохраняются, ничего не объявляется заново', async () => {
    const proxy = await makeProxy(clip(EXTRA_PROFILES[1]!), path.join(dir, 'cache'), { alpha: false }, ffmpeg);
    expect(info(proxy)).toMatch(/smpte2084/);
  });
  it('имя прокси версионировано: прокси прежних версий не используются', async () => {
    const f = clip(PROFILES[0]!);
    const proxy = await makeProxy(f, path.join(dir, 'cache'), { alpha: false }, ffmpeg);
    expect(path.basename(proxy)).not.toBe(await cacheName(f, '.mp4'));
    expect(await makeProxy(f, path.join(dir, 'cache'), { alpha: false }, ffmpeg)).toBe(proxy);   // повторный запрос — тот же файл
  });
  it('цвет файла запоминается', async () => {
    const f = clip(PROFILES[0]!);
    expect(await probeVideoColor(f, ffmpeg)).toBe(await probeVideoColor(f, ffmpeg) && await probeVideoColor(f, ffmpeg));
  });
});
