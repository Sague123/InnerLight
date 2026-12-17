/**
 * Этап 17: медиа. Тестовое видео 30 к/с — номер кадра зашит в яркость (кадр k → серый 4k), в звуке щелчок на 0,5 с файла.
 * Импорт как у человека (importMedia: ссылка, исходный размер, звук связан), экспорт 60 к/с: каждый кадр — нужный кадр
 * источника, щелчок на месте. GIF идёт по кругу, PNG с альфой лежит поверх сцены. Пропавший файл виден полосой,
 * «Собрать файлы» делает проект переносимым. ProRes 422 HQ открывается FFmpeg с верным кодеком.
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string, src: string, work: string;
const ffmpeg = resolveFfmpeg();
const VIDEO_AT = 0.5; // где на таймлайне начинается видео

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const frame = (t: number) => page.evaluate(`window.__frame(${t}, 320)`) as Promise<string>;
async function pixel(png: string, fx: number, fy: number): Promise<[number, number, number]> {
  return page.evaluate(`(async () => {
    const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
    const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
    const d = g.getImageData(Math.round(i.width * ${fx}) - 2, Math.round(i.height * ${fy}) - 2, 5, 5).data;
    const s = [0, 0, 0]; for (let k = 0; k < d.length; k += 4) for (let j = 0; j < 3; j++) s[j] += d[k + j];
    return s.map((x) => Math.round(x / 25));
  })()`) as Promise<[number, number, number]>;
}
function ff(args: string[]) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
}
function onset(file: string): number {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '48000', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const pcm = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength / 2);
  return pcm.findIndex((v) => Math.abs(v) > 8000) / 48000;
}
/** Цвет точки (x, y) каждого кадра PNG-секвенции — одним вызовом FFmpeg. */
function sequencePixels(folder: string, x: number, y: number): number[][] {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-start_number', '1', '-i', path.join(folder, 'frame_%05d.png'), '-vf', `crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 });
  const px: number[][] = [];
  for (let i = 0; i + 2 < r.stdout.length; i += 3) px.push([r.stdout[i]!, r.stdout[i + 1]!, r.stdout[i + 2]!]);
  return px;
}
async function exportFromWindow(format: string, target: string) {
  const dlg = page.getByRole('dialog', { name: 'Экспорт' });
  if (!(await dlg.count())) {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
    await dlg.waitFor();
  }
  const what = page.getByRole('combobox', { name: 'Что экспортировать' });
  if (await what.locator('option[value="range"]').count()) await what.selectOption('range'); // диапазон — только по явному выбору
  await page.getByRole('combobox', { name: 'Формат' }).selectOption(format);
  await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
  await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  const err = await page.locator('.palette.export .err').count();
  if (err) throw new Error(await page.locator('.palette.export .err').textContent() ?? 'ошибка экспорта');
  await dlg.getByRole('button', { name: 'Закрыть' }).click();
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight медиа '));
  src = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight исходники '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  // видео: 2 с, 30 к/с, 160×90; кадр k — серый 4k; звук — щелчок на 0,5 с
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2', '-f', 'lavfi', '-i', "aevalsrc='if(between(t,0.5,0.502),0.9*sin(2*PI*1000*t),0)':s=48000:d=2",
    '-vf', "format=gbrp,geq=r='N*4':g='N*4':b='N*4'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '0', '-c:a', 'aac', '-b:a', '192k', '-shortest', path.join(src, 'номера кадров.mp4')]);
  // GIF: три кадра по 0,1 с — красный, зелёный, синий
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=0.3',
    '-filter_complex', "format=gbrp,geq=r='255*eq(N,0)':g='255*eq(N,1)':b='255*eq(N,2)',split[a][b];[a]palettegen[p];[b][p]paletteuse", '-loop', '0', path.join(src, 'rgb.gif')]);
  // PNG во весь кадр: левая половина прозрачная, правая — синяя
  ff(['-f', 'lavfi', '-i', 'color=c=blue@1:s=320x180,format=rgba', '-vf', "geq=r='0':g='0':b='255':a='if(lt(X,160),0,255)'", '-frames:v', '1', path.join(src, 'половина.png')]);

  const st = new Store(createProject({ duration: 4, fps: 60, w: 320, h: 180 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'scene', name: 'Сцена', start: { s: 2.5 }, end: { s: 4 } },
    { type: 'add_layer', shot: 'scene', layer: { id: 'env', type: 'environment', name: 'Красный фон', params: { background: true, color: '#C02020', intensity: 1 } } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await until('m.doc && m.doc.shots.length === 1');
}, 120000);

afterAll(async () => {
  await app?.close();
  for (const d of [dir, src, work]) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

describe('этап 17: медиа', () => {
  it('импорт: видео — ссылкой, своим шотом на свою длину, звук связан; GIF — на свободную дорожку выше; PNG — слоем в шот', async () => {
    const video = path.join(src, 'номера кадров.mp4');
    await withModel(`await m.importMedia(${JSON.stringify([video])}, { t: ${VIDEO_AT} });`);
    await withModel(`await m.importMedia(${JSON.stringify([path.join(src, 'rgb.gif')])}, { t: 2.5 });`);
    await withModel(`m.seek(3.75); await m.importMedia(${JSON.stringify([path.join(src, 'половина.png')])}, { t: 3.75 }, 'frame');`);
    const doc = await withModel<{ media: { file: string; kind: string; w: number; h: number; dur: number | null; fps: number | null; audio: boolean }[]; shots: { id: string; track: string; start: { s: number }; end: { s: number }; layers: { type: string; params: Record<string, { value: unknown }> }[] }[]; audio: { file: string; link: string | null; offset: number }[]; videoTracks: unknown[] }>('return m.doc;');
    expect(doc.media.map((x) => x.kind)).toEqual(['video', 'gif', 'image']);
    const v = doc.media[0]!;
    expect(v.file).toBe(video); // ссылка, не копия
    expect([v.w, v.h, v.fps, v.audio]).toEqual([160, 90, 30, true]);
    expect(v.dur).toBeCloseTo(2, 1);
    expect(doc.media[1]!.dur).toBeCloseTo(0.3, 2);
    const vs = doc.shots.find((s) => s.layers[0]?.type === 'media' && s.start.s === VIDEO_AT)!;
    expect(vs.end.s).toBeCloseTo(VIDEO_AT + 2, 1);
    expect(doc.audio).toHaveLength(1);
    expect(doc.audio[0]!.link).toBe(vs.id);
    expect(doc.audio[0]!.offset).toBe(VIDEO_AT);
    // GIF не влез на V1 (там сцена) — встал на новую V2 и идёт по кругу
    expect(doc.videoTracks).toHaveLength(2);
    const gs = doc.shots.find((s) => s.start.s === 2.5 && s.layers[0]?.type === 'media')!;
    expect(gs.track).not.toBe(vs.track);
    expect(gs.layers[0]!.params.end!.value).toBe('loop');
    expect(gs.end.s).toBeCloseTo(2.8, 3); // шот GIF — на длину файла; растянем до 1 с, чтобы проверить повтор
    expect(await withModel<boolean>(`return m.dispatch([{ type: 'set_shot', shot: '${gs.id}', end: { s: 3.5 } }], 'длиннее');`)).toBe(true);
    // PNG — слоем «Медиа» в шот сцены
    expect(doc.shots.find((s) => s.id === 'scene')!.layers.map((l) => l.type)).toEqual(['camera', 'environment', 'media']);
    // звук видео читается плеером (извлечён в cache/)
    await until(`m.audio.has(${JSON.stringify(video)})`);
    await page.screenshot({ path: path.join(out, 'media-import.png') });
  }, 180000);

  it('кадры Claude и экспорта: видео — точный кадр, GIF по кругу, PNG с альфой поверх сцены', async () => {
    if (!gl) return;
    for (const k of [0, 7, 30, 59]) {
      const c = await pixel(await frame(VIDEO_AT + (k + 0.5) / 30), 0.5, 0.5);
      expect(Math.round(c[1] / 4), `кадр ${k}: ${c}`).toBe(k);
    }
    // в шоте 1 с GIF длиной 0,3 с: 0,05 → красный, 0,15 → зелёный, 0,25 → синий, 0,35 → снова красный
    const gifAt = async (t: number) => { const c = await pixel(await frame(2.5 + t), 0.5, 0.5); return c.indexOf(Math.max(...c)); };
    expect([await gifAt(0.05), await gifAt(0.15), await gifAt(0.25), await gifAt(0.35), await gifAt(0.75)]).toEqual([0, 1, 2, 0, 1]);
    const scene = await frame(3.75);
    await fs.writeFile(path.join(out, 'media-png-alpha.png'), Buffer.from(scene, 'base64'));
    const left = await pixel(scene, 0.2, 0.2), right = await pixel(scene, 0.8, 0.2);
    expect(left[0], `слева видна сцена: ${left}`).toBeGreaterThan(left[2] + 60);
    expect(right[2], `справа синий PNG: ${right}`).toBeGreaterThan(235);
    expect(right[0] + right[1]).toBeLessThan(25);
  }, 120000);

  it('экспорт 60 к/с из видео 30 к/с: каждый кадр — нужный кадр источника, звук видео на месте', async () => {
    if (!gl) return;
    const target = path.join(work, 'seq');
    await exportFromWindow('png', target);
    const px = sequencePixels(target, 160, 90);
    expect(px).toHaveLength(240);
    const wrong: string[] = [];
    for (let i = Math.round(VIDEO_AT * 60); i < Math.round((VIDEO_AT + 2) * 60); i++) {
      const want = Math.floor((i - VIDEO_AT * 60) / 2 + 1e-6);
      const got = Math.round(px[i]![1]! / 4);
      if (got !== want) wrong.push(`${i}: ${got}≠${want}`);
    }
    expect(wrong).toEqual([]);
    expect(Math.abs(onset(path.join(target, 'audio.wav')) - (VIDEO_AT + 0.5))).toBeLessThan(0.003);
  }, 600000);

  it('пропавший файл — полоса «Не найдены файлы»; «Собрать файлы» копирует всё в media/, проект переносим', async () => {
    const video = path.join(src, 'номера кадров.mp4'), moved = path.join(src, 'унесли.mp4');
    await fs.rename(video, moved);
    await withModel('await m.checkMissing();');
    const bar = page.getByRole('alert', { name: 'Не найдены файлы' });
    await bar.waitFor();
    expect(await bar.textContent()).toContain('номера кадров.mp4');
    await page.screenshot({ path: path.join(out, 'media-missing.png') });
    await fs.rename(moved, video);
    await withModel('await m.checkMissing();');
    await bar.waitFor({ state: 'detached' });

    await withModel('await m.collectFiles();');
    const doc = await withModel<{ media: { file: string }[]; audio: { file: string }[] }>('return m.doc;');
    expect(doc.media.map((x) => x.file)).toEqual(['media/номера кадров.mp4', 'media/rgb.gif', 'media/половина.png']);
    expect(doc.audio[0]!.file).toBe('media/номера кадров.mp4');
    for (const f of doc.media) await fs.access(path.join(dir, f.file));
    // исходники пропали — проект всё равно цел
    await fs.rm(src, { recursive: true, force: true });
    await withModel('await m.checkMissing();');
    expect(await withModel<string[]>('return m.missing;')).toEqual([]);
    if (gl) {
      const c = await pixel(await frame(VIDEO_AT + 15.5 / 30), 0.5, 0.5);
      expect(Math.round(c[1] / 4)).toBe(15);
    }
    // отмена «Собрать файлы» — одна запись истории
    await withModel('m.undo();');
    expect(await withModel<string>('return m.doc.media[0].file;')).toBe(path.join(src, 'номера кадров.mp4'));
    await withModel('m.redo();');
  }, 120000);

  it('ProRes 422 HQ: .mov открывается FFmpeg — prores (HQ), 10 бит 4:2:2, PCM', async () => {
    if (!gl) return;
    await withModel(`m.dispatch([{ type: 'set_range', range: { in: { s: 0.5 }, out: { s: 1 } } }], 'отрезок');`);
    const file = path.join(work, 'clip.mov');
    await exportFromWindow('prores', file);
    const probe = spawnSync(ffmpeg, ['-i', file], { encoding: 'utf8' }).stderr;
    expect(probe).toMatch(/Video: prores \(HQ\)/);
    expect(probe).toMatch(/yuv422p10le/);
    expect(probe).toMatch(/Audio: pcm_s16le/);
    expect(probe).toMatch(/320x180/);
  }, 300000);
});
