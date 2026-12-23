/** Экспорт через FFmpeg: аргументы, звук на месте (MP4 и WAV), кадры без искажений (PNG), повторяемость. */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../src/core/analysis/wav.js';
import { ffmpegArgs, FrameSink, resolveFfmpeg, type ExportSpec } from '../src/node/export.js';

const W = 64, H = 36, FPS = 24, N = 48;
let dir: string, click: string;
const ffmpeg = resolveFfmpeg();

/** Кадр i: заливка цветом от i; 4 нижние строки (первые в буфере WebGL) — красные. */
function frame(i: number): Uint8Array {
  const f = new Uint8Array(W * H * 4);
  for (let p = 0; p < W * H; p++) f.set([i * 5, 255 - i * 5, 128, 255], p * 4);
  for (let p = 0; p < W * 4; p++) f.set([255, 0, 0, 255], p * 4); // 4 нижние строки
  return f;
}
async function run(spec: Omit<ExportSpec, 'width' | 'height' | 'fps' | 'frames'>) {
  const sink = await FrameSink.open({ width: W, height: H, fps: FPS, frames: N, ...spec });
  for (let i = 0; i < N; i++) await sink.write(frame(i));
  await sink.finish();
}
/** Первый момент, где громкость превышает порог (с). */
function onset(file: string): number {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength / 2);
  const i = pcm.findIndex((v) => Math.abs(v) > 8000);
  return i / 48000;
}
function decodeFrame(file: string, index: number): Uint8Array {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${index})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 16 * 1024 * 1024 });
  return new Uint8Array(r.stdout);
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight export '));
  // щелчок через 0.25 с от начала файла
  const sr = 48000, s = new Float32Array(sr);
  for (let i = 0; i < 48; i++) s[Math.round(0.25 * sr) + i] = i % 2 ? -0.9 : 0.9;
  click = path.join(dir, 'click.wav');
  await fs.writeFile(click, encodeWav([s], sr));
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

describe('аргументы FFmpeg', () => {
  const base: ExportSpec = { format: 'mp4', out: 'x.mp4', width: W, height: H, fps: FPS, frames: N, audio: [] };
  it('сдвиг дорожки: задержка или обрезка начала; громкость; длина ровно клип', () => {
    const a = ffmpegArgs({ ...base, audio: [{ path: 'a.wav', offset: 1.5, gain: 0.5 }, { path: 'b.wav', offset: -0.25, gain: 1 }] }).join(' ');
    expect(a).toContain('adelay=delays=72000S:all=1');
    expect(a).toContain('atrim=start=0.250000');
    expect(a).toContain('volume=0.5');
    expect(a).toContain('amix=inputs=2:normalize=0');
    expect(a).toContain('atrim=0:2.000000[aout]');
  });
  it('без звука — нет аудиопотока; PNG — секвенция и audio.wav', () => {
    expect(ffmpegArgs(base).join(' ')).not.toContain('[aout]');
    const p = ffmpegArgs({ ...base, format: 'png', out: 'seq', audio: [{ path: 'a.wav', offset: 0, gain: 1 }] });
    expect(p).toContain(path.join('seq', 'frame_%05d.png'));
    expect(p).toContain(path.join('seq', 'audio.wav'));
  });
});

describe('экспорт через FFmpeg', () => {
  it('MP4: звук стоит на месте, кадры не перевёрнуты, два экспорта одинаковы', async () => {
    const a = path.join(dir, 'a.mp4'), b = path.join(dir, 'b.mp4');
    const audio = [{ path: click, offset: 0.5, gain: 1 }];
    await run({ format: 'mp4', out: a, audio });
    await run({ format: 'mp4', out: b, audio });
    expect(Buffer.compare(await fs.readFile(a), await fs.readFile(b))).toBe(0);
    expect(Math.abs(onset(a) - 0.75)).toBeLessThan(0.003); // 0.25 в файле + 0.5 сдвиг
    const f = decodeFrame(a, 10);
    expect(f.length).toBe(W * H * 4);
    const px = (x: number, y: number) => Array.from(f.subarray((y * W + x) * 4, (y * W + x) * 4 + 3));
    for (const [c, want] of px(10, 10).map((v, i) => [v, [50, 205, 128][i]!])) expect(Math.abs(c! - want!)).toBeLessThan(8);
    expect(px(10, H - 2)[0]).toBeGreaterThan(200); // красная полоса внизу кадра
    expect(px(10, 1)[0]).toBeLessThan(100);
    const probe = spawnSync(ffmpeg, ['-i', a], { encoding: 'utf8' }).stderr;
    expect(probe).toMatch(/Duration: 00:00:02\.0/);
  }, 60000);

  it('PNG-секвенция: кадры бит в бит, звук с точностью до сэмпла', async () => {
    const out = path.join(dir, 'seq');
    await run({ format: 'png', out, audio: [{ path: click, offset: -0.1, gain: 1 }] });
    const files = (await fs.readdir(out)).sort();
    expect(files.filter((f) => f.endsWith('.png'))).toHaveLength(N);
    const got = decodeFrame(path.join(out, 'frame_00011.png'), 0);
    const want = frame(10);
    // PNG сверху вниз: первая строка PNG = последняя строка буфера WebGL
    for (let y = 0; y < H; y++) expect(Buffer.compare(Buffer.from(got.subarray(y * W * 4, (y + 1) * W * 4)), Buffer.from(want.subarray((H - 1 - y) * W * 4, (H - y) * W * 4)))).toBe(0);
    expect(Math.abs(onset(path.join(out, 'audio.wav')) - 0.15)).toBeLessThan(1 / 48000 + 1e-9);
  }, 60000);

  it('отмена PNG-секвенции убирает только свои кадры: чужие файлы в выбранной папке целы', async () => {
    const write = async (out: string, frames: number) => {
      const sink = await FrameSink.open({ format: 'png', out, width: W, height: H, fps: FPS, frames: N, audio: [] });
      for (let i = 0; i < frames; i++) await sink.write(frame(i));
      // дождаться, пока FFmpeg допишет хотя бы первый кадр на диск
      await expect.poll(() => fs.stat(path.join(out, 'frame_00001.png')).then((s) => s.size > 0, () => false), { timeout: 20000 }).toBe(true);
      await sink.abort();
    };
    // папка уже была: в ней посторонний файл, подпапка и кадр от прошлого экспорта с номером дальше отмены
    const kept = path.join(dir, 'чужая папка');
    await fs.mkdir(path.join(kept, 'вложенная'), { recursive: true });
    await fs.writeFile(path.join(kept, 'заметки.txt'), 'не трогать');
    await fs.writeFile(path.join(kept, 'frame_99999.png'), 'прошлый экспорт');
    await write(kept, 8);
    expect((await fs.readdir(kept)).sort()).toEqual(['frame_99999.png', 'вложенная', 'заметки.txt'].sort());
    // папку создал сам экспорт — не остаётся ничего
    const fresh = path.join(dir, 'новая папка');
    await write(fresh, 8);
    await expect(fs.access(fresh)).rejects.toThrow();
  }, 60000);

  it('отмена удаляет недописанный файл', async () => {
    const out = path.join(dir, 'cancel.mp4');
    const sink = await FrameSink.open({ format: 'mp4', out, width: W, height: H, fps: FPS, frames: N, audio: [] });
    await sink.write(frame(0));
    await sink.abort();
    await expect(fs.access(out)).rejects.toThrow();
  });
});

describe('H.264 в 4 потока против эталонного 1', () => {
  const w = 640, h = 368, n = 90;
  /** Движение, градиент и зерно — чтобы кодировщику было что решать (и что путать при гонках). */
  const busy = (i: number) => {
    const f = new Uint8Array(w * h * 4);
    let seed = 1 + i;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      seed = (seed * 48271) % 2147483647;
      const box = Math.hypot(x - ((i * 7) % w), y - h / 2) < 60 ? 160 : 0;
      f.set([((x + i * 4) & 255) ^ box, (y + (seed & 15)) & 255, ((x + y) >> 2) + box, 255], (y * w + x) * 4);
    }
    return f;
  };
  const frames = Array.from({ length: n }, (_, i) => busy(i));
  const source = () => path.join(dir, 'source.rgba');
  const encode = async (out: string, x264Threads?: number) => {
    const sink = await FrameSink.open({ format: 'mp4', out, width: w, height: h, fps: 30, frames: n, audio: [], ...(x264Threads ? { x264Threads } : {}) });
    for (const f of frames) await sink.write(f);
    await sink.finish();
    return fs.readFile(out);
  };
  const psnr = (file: string) => {
    const r = spawnSync(ffmpeg, ['-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', '30', '-i', source(),
      '-lavfi', '[0:v]format=yuv420p[a];[1:v]vflip,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[b];[a][b]psnr', '-f', 'null', '-'], { encoding: 'utf8' });
    return Number(/PSNR .*average:([\d.]+)/.exec(r.stderr)?.[1]);
  };

  beforeAll(async () => { await fs.writeFile(source(), Buffer.concat(frames)); });

  it('по умолчанию 4 потока, эталон — 1', () => {
    const base: ExportSpec = { format: 'mp4', out: 'x.mp4', width: W, height: H, fps: FPS, frames: N, audio: [] };
    expect(ffmpegArgs(base).join(' ')).toContain('-x264-params threads=4');
    expect(ffmpegArgs({ ...base, x264Threads: 1 }).join(' ')).toContain('-x264-params threads=1');
  });

  it('повторяемость: одинаковые файлы при повторах, в том числе когда кодировщики мешают друг другу', async () => {
    const out = (k: string) => path.join(dir, `t4-${k}.mp4`);
    const alone = await encode(out('a'));
    const [b, c, d] = await Promise.all([encode(out('b')), encode(out('c')), encode(out('d'))]);
    for (const other of [b!, c!, d!, await encode(out('e'))]) expect(Buffer.compare(alone, other)).toBe(0);
    const one = await encode(path.join(dir, 't1-a.mp4'), 1), again = await encode(path.join(dir, 't1-b.mp4'), 1);
    expect(Buffer.compare(one, again)).toBe(0);
  }, 180000);

  it('качество не хуже эталона (PSNR к исходнику) и размер почти тот же', async () => {
    const four = path.join(dir, 'q4.mp4'), one = path.join(dir, 'q1.mp4');
    const a = await encode(four), b = await encode(one, 1);
    const p4 = psnr(four), p1 = psnr(one);
    console.log(`[x264] PSNR 4 потока ${p4} дБ, 1 поток ${p1} дБ; размер ${a.length} против ${b.length}`);
    expect(p1).toBeGreaterThan(30);
    expect(p4).toBeGreaterThan(p1 - 0.1);
    expect(a.length).toBeLessThan(b.length * 1.05);
  }, 180000);
});
