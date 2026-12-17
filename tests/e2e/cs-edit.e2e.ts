/**
 * Короткий сценарий «CS-эдит»: импорт двух видео и музыки → склейка по метке → спидрамп на одном клипе →
 * подрезка после спидрампа → сохранение и повторное открытие → экспорт выбранного отрезка.
 * Результат экспорта проверяется сам: кадры на границах отрезка, звук, синхронизация звука и картинки.
 *
 * Источники с известной «правдой» (30 к/с, 160×90, 2 с):
 *   A — серый, кадр k = яркость 4k; звук: тон 1 кГц на 0,5…1,0 с файла.
 *   B — красный 255, зелёный = 4k; звук: тон 2 кГц на 0,5…1,0 с файла.
 * Музыка: щелчки (3 мс, 3 кГц) на 0,2 с + 0,4 с · n — по ним видно сдвиг звука относительно отрезка.
 *
 * Раскладка на таймлайне: A 0…1,5 (конец привязан к метке «cut»), B от метки 1,5 до 3,5.
 * Спидрамп на A: 100 % → 150 % за 0…1,5 с (время файла u(t) = t + t²/6). Подрезка: начало A → 0,5 с.
 * Экспорт отрезка 0,6…2,1 с: A (0,6…1,5) → склейка на кадре 27 → B (1,5…2,1).
 */
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { createProject } from '../../src/core/defaults.js';
import type { ProjectDoc } from '../../src/core/schema.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

const FPS = 30, W = 320, H = 180, SR = 48000;
const IN = 0.6, OUT = 2.1, CUT = 1.5, TRIM = 0.5;
const ffmpeg = resolveFfmpeg();
let gl = true;
let app: ElectronApplication, page: Page, dir: string, src: string, work: string, userData: string;
let videoA: string, videoB: string, music: string;
let A = '', B = '', LA = '';

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const dispatch = async (cmds: unknown[], label: string) => {
  const ok = await withModel<boolean>(`return m.dispatch(${JSON.stringify(cmds)}, ${JSON.stringify(label)});`);
  if (!ok) throw new Error(`команда не прошла: ${label} — ${await withModel<string>('return String(m.error ?? m.status ?? "")')}`);
};
const frame = (t: number) => page.evaluate(`window.__frame(${t}, ${W})`) as Promise<string>;
const centre = async (png: string): Promise<[number, number, number]> => page.evaluate(`(async () => {
  const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
  const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
  const d = g.getImageData(Math.round(i.width / 2) - 2, Math.round(i.height / 2) - 2, 5, 5).data;
  const s = [0, 0, 0]; for (let k = 0; k < d.length; k += 4) for (let j = 0; j < 3; j++) s[j] += d[k + j];
  return s.map((x) => Math.round(x / 25));
})()`) as Promise<[number, number, number]>;

function ff(args: string[]) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
}
function pcm(file: string): Float32Array {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 256 * 1024 * 1024 });
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + r.stdout.byteLength));
}
/** Все кадры PNG-секвенции как RGB (по кадру на элемент). */
function sequence(folder: string): Buffer[] {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-start_number', '1', '-i', path.join(folder, 'frame_%05d.png'), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 512 * 1024 * 1024 });
  const size = W * H * 3, frames: Buffer[] = [];
  for (let o = 0; o + size <= r.stdout.length; o += size) frames.push(r.stdout.subarray(o, o + size));
  return frames;
}
const centreOf = (f: Buffer): [number, number, number] => { const o = (Math.floor(H / 2) * W + Math.floor(W / 2)) * 3; return [f[o]!, f[o + 1]!, f[o + 2]!]; };
/** Номер кадра источника и откуда он: красный 255 — клип B, иначе клип A. */
const readFrame = (f: Buffer) => { const [r, g, b] = centreOf(f); return r > 200 && b < 40 ? { clip: 'B' as const, n: Math.round(g / 4) } : { clip: 'A' as const, n: Math.round(g / 4), black: r + g + b < 6 }; };
/** Время файла A при спидрампе 100 → 150 % за 0…1,5 с. */
const uA = (t: number) => t + (0.5 / CUT) * (t * t) / 2;

async function exportPng(target: string, range: { from: number; to: number } | null) {
  const have = await withModel<unknown>('return m.doc.comp.range ?? null;');
  if (range) await dispatch([{ type: 'set_range', range: { in: { s: range.from }, out: { s: range.to } } }], 'отрезок');
  else if (have) await dispatch([{ type: 'set_range', range: null }], 'без отрезка');
  const dlg = page.getByRole('dialog', { name: 'Экспорт' });
  if (!(await dlg.count())) {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+E' : 'Control+E');
    await dlg.waitFor();
  }
  if (range) await page.getByRole('combobox', { name: 'Что экспортировать' }).selectOption('range'); // диапазон — только по явному выбору
  await page.getByRole('combobox', { name: 'Формат' }).selectOption('png');
  await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
  await page.getByRole('combobox', { name: 'Motion blur' }).selectOption('1');
  await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
  const err = await page.locator('.palette.export .err').count();
  if (err) throw new Error(await page.locator('.palette.export .err').textContent() ?? 'ошибка экспорта');
  await dlg.getByRole('button', { name: 'Закрыть' }).click();
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight склейка '));
  src = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight исходники '));
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight out '));
  userData = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-ud-cs-'));
  videoA = path.join(src, 'клип А.mp4');
  videoB = path.join(src, 'клип Б.mp4');
  music = path.join(src, 'музыка.wav');
  const tone = (hz: number) => `aevalsrc='if(between(t,0.5,1),0.3*sin(2*PI*${hz}*t),0)':s=48000:d=2`;
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2', '-f', 'lavfi', '-i', tone(1000), '-vf', "format=gbrp,geq=r='N*4':g='N*4':b='N*4'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '0', '-c:a', 'aac', '-b:a', '192k', '-shortest', videoA]);
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=2', '-f', 'lavfi', '-i', tone(2000), '-vf', "format=gbrp,geq=r='255':g='N*4':b='0'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '0', '-c:a', 'aac', '-b:a', '192k', '-shortest', videoB]);
  const dur = 4, mus = new Float32Array(dur * SR);
  for (let t = 0.2; t < dur - 0.1; t += 0.4) for (let i = 0; i < 0.003 * SR; i++) mus[Math.round(t * SR) + i] = 0.9 * Math.sin((2 * Math.PI * 3000 * i) / SR);
  await fs.writeFile(music, encodeWav([mus], SR));

  await saveProject(dir, createProject({ duration: 4, fps: FPS, w: W, h: H, bpm: 120 }), 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir, userData));
  gl = await webglOk(page);
  await until('m.doc');
}, 120000);

afterAll(async () => {
  await app?.close();
  for (const d of [dir, src, work, userData]) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
});

describe('сценарий CS-эдита', () => {
  it('импорт двух видео и музыки; склейка по метке', async () => {
    await withModel(`await m.importMedia(${JSON.stringify([videoA, videoB])}, { t: 0 });`);
    await until('m.doc.shots.length === 2 && m.doc.audio.length === 2'); // у каждого видео — связанный звук
    await withModel(`await m.importAudio(${JSON.stringify([music])}, { t: 0 });`);
    await until('m.doc.audio.length === 3');
    const ids = await withModel<{ a: string; b: string; la: string }>(`const s = [...m.doc.shots].sort((x, y) => x.start.s - y.start.s); return { a: s[0].id, b: s[1].id, la: s[0].layers[0].id };`);
    ({ a: A, b: B, la: LA } = ids);
    // обе вставки лежат встык на одной дорожке: A 0…2, B 2…4
    expect(await withModel<number[][]>(`return [...m.doc.shots].sort((x, y) => x.start.s - y.start.s).map((s) => [s.start.s, s.end.s]);`)).toEqual([[0, 2], [2, 4]]);
    // склейка по метке: A кончается на метке, B начинается с неё — привязка к метке, а не к секундам
    await dispatch([
      { type: 'add_marker', marker: { id: 'cut', time: { s: CUT }, name: 'Склейка' } },
      { type: 'set_shot', shot: A, end: { marker: 'cut', offset: 0 } },
      { type: 'move_shot', shot: B, start: { marker: 'cut', offset: 0 }, end: { marker: 'cut', offset: 2 } },
    ], 'склейка по метке');
    const doc = await withModel<ProjectDoc>('return m.doc;');
    const a = doc.shots.find((s) => s.id === A)!, b = doc.shots.find((s) => s.id === B)!;
    expect(a.end).toEqual({ marker: 'cut', offset: 0 });
    expect(b.start).toEqual({ marker: 'cut', offset: 0 });
    // связанный звук ушёл вместе с шотами: B звучит с метки
    const link = (id: string) => doc.audio.find((c) => c.link === id)!;
    expect(link(B).offset).toBeCloseTo(CUT, 3);
    expect(link(A).offset).toBeCloseTo(0, 3);
    expect((link(A).dur ?? 0) + (link(A).in ?? 0)).toBeLessThanOrEqual(CUT + 1e-3);
    if (!gl) return;
    // на кадрах до и после метки — разные клипы, склейка ровно на метке
    const before = await centre(await frame(CUT - 0.5 / FPS)), after = await centre(await frame(CUT + 0.5 / FPS));
    expect(before[0]).toBe(before[1]); // серый — A
    expect(after[0]).toBeGreaterThan(200); // красный — B
    expect(after[1]).toBe(0); // кадр 0 клипа B
  }, 120000);

  it('спидрамп на клипе A, подрезка начала после спидрампа: кадры и звук не уехали', async () => {
    if (!gl) return;
    await dispatch([{ type: 'set_keys', target: `shots/${A}/layers/${LA}/params/speed`, keys: [{ time: { s: 0 }, v: 100, ease: 'linear' }, { time: { s: CUT }, v: 150, ease: 'linear' }] }], 'спидрамп');
    const times: number[] = [];
    for (let k = 15; k < 45; k++) times.push((k + 0.5) / FPS); // кадры 0,5…1,5 с — то, что останется после подрезки
    const sample = async () => Promise.all(times.map(async (t) => Math.round((await centre(await frame(t)))[1] / 4)));
    const ramped = await sample();
    const want = times.map((t) => Math.floor(FPS * uA(t) + 1e-6));
    // кадр = интеграл скорости; рядом с целым значением допускаем соседний кадр (округление на границе)
    const off = ramped.flatMap((g, i) => (Math.abs(FPS * uA(times[i]!) - Math.round(FPS * uA(times[i]!))) < 0.03 || g === want[i] ? [] : [`${times[i]!.toFixed(3)}: ${g}≠${want[i]}`]));
    expect(off).toEqual([]);
    // подрезка начала: те же моменты времени показывают те же кадры источника
    await dispatch([{ type: 'set_shot', shot: A, start: { s: TRIM } }], 'подрезка после спидрампа');
    expect(await sample()).toEqual(ramped);
    // перед подрезанным началом клипа A кадра нет: там фон проекта — тот же, что после конца последнего шота
    const bg = await centre(await frame(3.9));
    expect(bg[2]).toBeGreaterThan(bg[0]); // фон не серый клип
    expect(await centre(await frame(TRIM / 2))).toEqual(bg);
    // звук A подрезан вместе с картинкой: окно клипа — 0,5…1,5 с
    const la = await withModel<{ offset: number; in: number; dur: number | null }>(`const c = m.doc.audio.find((x) => x.link === '${A}'); return { offset: c.offset, in: c.in, dur: c.dur };`);
    expect(la.offset + la.in).toBeGreaterThanOrEqual(TRIM - 1e-3);
  }, 180000);

  it('сохранение и повторное открытие: проект и кадры те же', async () => {
    if (!gl) return;
    const sampleAt = [0.75, 1.2, CUT + 0.25, 2.2];
    const shots = async () => Promise.all(sampleAt.map(async (t) => (await centre(await frame(t))).join(',')));
    const beforeFrames = await shots();
    await withModel('await m.flush();');
    const saved = await withModel<ProjectDoc>('return m.doc;');
    await app.close();
    ({ app, page } = await launch(dir, userData));
    await until('m.doc && m.doc.shots.length === 2');
    const reopened = await withModel<ProjectDoc>('return m.doc;');
    expect(JSON.stringify(reopened)).toBe(JSON.stringify(saved)); // документ после перезапуска тот же
    expect(reopened.shots.find((s) => s.id === B)!.start).toEqual({ marker: 'cut', offset: 0 }); // привязка к метке пережила сохранение
    expect(await shots()).toEqual(beforeFrames);
  }, 180000);

  it('экспорт выбранного отрезка 0,6…2,1 с: границы, склейка, звук и синхронизация', async () => {
    if (!gl) return;
    await exportPng(path.join(work, 'full'), null);
    await exportPng(path.join(work, 'range'), { from: IN, to: OUT });
    const full = sequence(path.join(work, 'full')), part = sequence(path.join(work, 'range'));
    expect(part).toHaveLength(Math.round((OUT - IN) * FPS));
    expect(full.length).toBe(4 * FPS);
    const first = Math.round(IN * FPS);
    // 1) отрезок — ровно кусок полного экспорта: каждый кадр, включая границы, побайтно тот же
    const differ = part.flatMap((f, i) => (f.equals(full[first + i]!) ? [] : [i]));
    expect(differ, 'кадры отрезка, которые не совпали с тем же моментом полного экспорта').toEqual([]);
    // 2) первый кадр отрезка — то, что редактор показывает на его начале; последний — кадр перед концом
    const editor = async (t: number) => centre(await frame(t));
    expect(centreOf(part[0]!)).toEqual(await editor(IN)); // кадр экспорта рисуется в начале своего интервала
    expect(centreOf(part.at(-1)!)).toEqual(await editor(OUT - 1 / FPS));
    // 3) источник и его кадр в каждом кадре отрезка; склейка — на метке (кадр 27 отрезка)
    const seen = part.map(readFrame);
    const cutAt = seen.findIndex((s) => s.clip === 'B');
    expect(cutAt).toBe(Math.round((CUT - IN) * FPS));
    seen.forEach((s, i) => {
      const t = IN + i / FPS;
      expect(s.n, `кадр ${i} (${t.toFixed(3)} с)`).toBe(s.clip === 'A' ? Math.floor(FPS * uA(t) + 1e-6) : Math.floor(FPS * (t - CUT) + 1e-6));
    });

    // 4) звук отрезка — тот же кусок полного звука; длина = число кадров
    const aFull = pcm(path.join(work, 'full', 'audio.wav')), aPart = pcm(path.join(work, 'range', 'audio.wav'));
    expect(Math.abs(aPart.length / SR - (OUT - IN))).toBeLessThan(1 / FPS);
    let worst = 0;
    for (let i = 0; i < aPart.length; i++) worst = Math.max(worst, Math.abs(aPart[i]! - (aFull[Math.round(IN * SR) + i] ?? 0)));
    expect(worst, 'звук отрезка расходится с тем же местом полного экспорта').toBeLessThan(0.01);
    // 5) музыка: щелчки (0,2 + 0,4n) — на 0, 0,4, 0,8, 1,2 с отрезка
    const clicks: number[] = [];
    for (let i = 0, quiet = true; i < aPart.length; i++) {
      if (Math.abs(aPart[i]!) > 0.55 && quiet) { clicks.push(i / SR); quiet = false; }
      if (Math.abs(aPart[i]!) < 0.05 && i / SR > (clicks.at(-1) ?? 0) + 0.02) quiet = true;
    }
    const wantClicks = [0.2, 0.6, 1.0, 1.4, 1.8].map((t) => t - IN).filter((t) => t >= -0.003 && t < OUT - IN);
    expect(clicks.length, `щелчки музыки: ${clicks.map((c) => c.toFixed(4)).join(', ')}`).toBe(wantClicks.length);
    clicks.forEach((c, i) => expect(Math.abs(c - Math.max(0, wantClicks[i]!)), `щелчок ${i}: ${c.toFixed(4)} с, ждали ${wantClicks[i]!.toFixed(4)}`).toBeLessThan(0.001));
    // 6) звук клипов против картинки: тон A (1 кГц со спидрампом) кончается, когда картинка доходит до кадра 30 файла; тон B (2 кГц) начинается на кадре 15
    const loud = (v: number) => Math.abs(v) > 0.12 && Math.abs(v) < 0.5;
    const idx = (from: number, to: number, pred: (v: number) => boolean) => { const r: number[] = []; for (let i = Math.round(from * SR); i < Math.round(to * SR); i++) if (pred(aPart[i]!)) r.push(i / SR); return r; };
    // окна выбраны так, чтобы в них не попадали щелчки музыки (на 0,4 и 1,2 с отрезка): тон A кончается к 0,3 с
    const toneA = idx(0.02, 0.35, loud), toneB = idx(1.3, 1.5, loud);
    expect(toneA.length).toBeGreaterThan(0);
    expect(toneB.length).toBeGreaterThan(0);
    const endA = toneA.at(-1)!, startB = toneB[0]!;
    const frameAt30 = seen.findIndex((s) => s.clip === 'A' && s.n >= 30);
    const frameB15 = seen.findIndex((s) => s.clip === 'B' && s.n >= 15);
    // картинка меняет кадр раз в 1/30 с, звук — непрерывный: тон A кончается не позже кадра 30 и не раньше предыдущего;
    // тон B начинается на своём кадре 15 с точностью до нескольких миллисекунд
    expect(endA, `конец тона A ${endA.toFixed(4)} с, картинка дошла до кадра 30 на ${(frameAt30 / FPS).toFixed(4)} с`).toBeLessThanOrEqual(frameAt30 / FPS + 0.003);
    expect(endA).toBeGreaterThan((frameAt30 - 1) / FPS);
    expect(Math.abs(startB - frameB15 / FPS), `начало тона B ${startB.toFixed(4)} с, картинка дошла до кадра 15 на ${(frameB15 / FPS).toFixed(4)} с`).toBeLessThan(0.005);
    // высота: A ускорен (1,2…1,3 кГц), B — 2 кГц
    const hz = (from: number, to: number) => { let n = 0; for (let i = Math.round(from * SR) + 1; i < Math.round(to * SR); i++) if ((aPart[i - 1]! < 0) !== (aPart[i]! < 0)) n++; return n / 2 / (to - from); };
    expect(hz(0.06, 0.24)).toBeGreaterThan(1150);
    expect(hz(0.06, 0.24)).toBeLessThan(1350);
    expect(hz(startB + 0.01, startB + 0.09)).toBeGreaterThan(1900);
    expect(hz(startB + 0.01, startB + 0.09)).toBeLessThan(2100);
    await fs.copyFile(path.join(work, 'range', 'frame_00028.png'), path.join(out, 'cs-edit-cut.png')).catch(() => {});
  }, 200000);

  it('метку склейки тянут мышью: звук B и конец звука A едут вместе с картинкой, музыка стоит; Undo возвращает всё', async () => {
    if (!gl) return;
    const state = () => withModel<{ cut: number; aStart: number; aEnd: number; bStart: number; bAudio: number; aAudioEnd: number; music: number }>(`
      const T = (r) => ('s' in r ? r.s : m.doc.markers.find((k) => k.id === r.marker).time.s + r.offset);
      const a = m.doc.shots.find((x) => x.id === '${A}'), b = m.doc.shots.find((x) => x.id === '${B}');
      const ca = m.doc.audio.find((c) => c.link === '${A}'), cb = m.doc.audio.find((c) => c.link === '${B}'), mu = m.doc.audio.find((c) => !c.link);
      return { cut: m.doc.markers[0].time.s, aStart: T(a.start), aEnd: T(a.end), bStart: T(b.start), bAudio: cb.offset + cb.in, aAudioEnd: ca.offset + ca.in + ca.dur, music: mu.offset };`);
    const before = await state();
    expect(before.bAudio).toBeCloseTo(before.bStart, 3); // исходно звук и картинка B вместе
    await page.locator('.timeline .scroller').evaluate((el) => { el.scrollLeft = 0; });
    const marker = page.locator('.timeline .marker').first();
    const box = (await marker.boundingBox())!;
    const zoom = await withModel<number>('return m.zoom;');
    // Shift — без привязки к долям; тянем на 0,2 с вправо
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(box.x + 2 + 0.1 * zoom, box.y + box.height / 2, { steps: 4 });
    await page.mouse.move(box.x + 2 + 0.2 * zoom, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const after = await state();
    const moved = after.cut - before.cut;
    expect(moved, 'метку сдвинули мышью').toBeGreaterThan(0.15);
    expect(after.bStart - before.bStart).toBeCloseTo(moved, 3); // картинка B поехала
    expect(after.bAudio, 'звук B начинается там же, где картинка B').toBeCloseTo(after.bStart, 3);
    expect(after.aAudioEnd, 'звук A кончается на новой границе').toBeCloseTo(after.aEnd, 3);
    expect(after.aStart).toBe(before.aStart); // начало A не привязано к метке
    expect(after.music, 'музыка не привязана к метке').toBe(before.music);
    // экспорт вокруг склейки: тон B (2 кГц) начинается на кадре 15 клипа B
    const from = 1.4, to = 2.8;
    await exportPng(path.join(work, 'dragged'), { from, to });
    const frames = sequence(path.join(work, 'dragged')).map(readFrame);
    const frameB15 = frames.findIndex((f) => f.clip === 'B' && f.n >= 15);
    const x = pcm(path.join(work, 'dragged', 'audio.wav'));
    let onsetB = -1;
    for (let i = Math.round((after.bStart - from + 0.3) * SR); i < x.length; i++) if (Math.abs(x[i]!) > 0.12 && Math.abs(x[i]!) < 0.5) { onsetB = i / SR; break; }
    expect(onsetB, 'тон B есть в экспорте').toBeGreaterThan(0);
    expect(onsetB, `тон B ${onsetB.toFixed(4)} с против кадра 15 на ${(frameB15 / FPS).toFixed(4)} с`).toBeLessThanOrEqual(frameB15 / FPS + 0.003);
    expect(onsetB).toBeGreaterThan((frameB15 - 1) / FPS - 0.003);
    // Undo — одним шагом: метка, шоты, звук как были. Перед экспортом в историю легла смена отрезка — её отменяем первой
    expect(await withModel<string>('return m.store.history.at(-1).reason ?? "";')).toBe('отрезок');
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect(await state(), 'отмена отрезка не трогает склейку').toEqual(after);
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect(await state(), 'одна отмена возвращает метку, шоты и звук').toEqual(before);
  }, 300000);
});
