/** Бросок медиа и звука в 3D-композицию: из браузера проекта мышью и файлами, в том числе во вложенную. */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { createProject } from '../../src/core/defaults.js';
import type { LocalCompositionT } from '../../src/core/schema.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, openTab, out } from './launch.js';

/** Импорт файлов ждёт ffprobe: секунды по умолчанию мало. */
const poll = <T>(fn: () => Promise<T>) => expect.poll(fn, { timeout: 15000 });
const FF = process.env.FFMPEG ?? 'ffmpeg';

it('3D-прекомп принимает медиа и звук из браузера и файлами: место, время, порядок, один Undo', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-drop-')), src = path.join(dir, 'src');
  await mkdir(src);
  const f = (n: string) => path.join(src, n);
  const ff = (...a: string[]) => execFileSync(FF, ['-loglevel', 'error', '-y', ...a]);
  ff('-f', 'lavfi', '-i', 'color=lime:s=320x180:r=10:d=2', '-f', 'lavfi', '-i', 'sine=440:d=2', '-c:v', 'libx264', '-threads', '1', '-c:a', 'aac', f('clip.mp4'));
  ff('-f', 'lavfi', '-i', 'color=red:s=320x180', '-frames:v', '1', f('фото.png'));
  ff('-f', 'lavfi', '-i', 'color=blue:s=320x180', '-frames:v', '1', f('blue.png'));
  ff('-f', 'lavfi', '-i', 'sine=880:d=1', f('удар.wav')); ff('-f', 'lavfi', '-i', 'sine=220:d=1', f('bass.wav'));
  const s = new Store(createProject({ duration: 10 }));
  const r = s.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'v', name: 'clip.mp4', file: f('clip.mp4'), kind: 'video', w: 320, h: 180, dur: 2, fps: 10, alpha: false, audio: true } },
    { type: 'add_media', media: { id: 'i', name: 'фото.png', file: f('фото.png'), kind: 'image', w: 320, h: 180, dur: null, fps: null, alpha: false, audio: false } },
    { type: 'add_audio_asset', asset: { name: 'удар.wav', file: f('удар.wav') } },
    { type: 'add_shot', id: 's', name: 'Ангар', start: { s: 0 }, end: { s: 8 }, camera: true },
    { type: 'add_layer', shot: 's', layer: { id: 'a', type: 'null', name: 'Опора' } },
    { type: 'add_layer', shot: 's', layer: { id: 'b', type: 'shape', name: 'Метка', params: { space: 'scene', size: [40, 40], position: [2, 1, 0] } } },
    { type: 'set_keys', target: 'shots/s/layers/b/params/position', keys: [{ time: { s: 0 }, v: [2, 1, 0] }, { time: { s: 4 }, v: [-2, 1, 0] }] },
    { type: 'precompose', shot: 's', layers: ['a', 'b', s.doc.shots[0]?.layers[0]?.id].filter(Boolean), id: 'inner', item: 'n', name: 'Внутри' },
  ] });
  expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
  // весь шот — ещё одна 3D-композиция: «Внутри» лежит во вложенности 2 и идёт вдвое быстрее
  const r2 = s.dispatch({ author: 'user', commands: [{ type: 'extract_composition', shot: 's', id: 'outer', kind: '3d' }, { type: 'set_param', target: 'compositions/outer/layers/n/params/speed', value: 200 }] });
  expect(r2.ok, r2.ok ? '' : r2.error.message).toBe(true);
  expect(s.doc.compositions.map((c) => [c.id, c.kind]).sort()).toEqual([['inner', '3d'], ['outer', '3d']]);
  await saveProject(dir, s.doc, 0);
  let { app, page } = await launch(dir);
  const M = <T>(code: string) => page.evaluate(`(() => { const m = window.__innerlight; ${code} })()`) as Promise<T>;
  const comp = (id: string) => M<LocalCompositionT>(`return m.doc.compositions.find((c) => c.id === '${id}');`);
  const json = () => M<string>('return JSON.stringify(m.doc);');
  const center = async (label: string) => { const b = (await page.locator('.browser [draggable=true], section[aria-label="Браузер проекта"] [draggable=true]').filter({ hasText: label }).first().boundingBox())!; return { x: b.x + 20, y: b.y + b.height / 2 }; };
  const drag = async (label: string, to: { x: number; y: number }) => { const a = await center(label); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 15 }); await page.mouse.up(); };
  const timeline = async (t: number) => { const b = (await page.locator('.timeline.scene .scroller').boundingBox())!; return { x: b.x + t * await M<number>('return m.zoom;'), y: b.y + 60 }; };
  const viewport = async () => { const b = (await page.getByTestId('viewport').boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  /** Имена файлов — латиницей: поле выбора в тестовом Chromium без локали теряет кириллицу. Бросок файлов: File с настоящим путём даёт поле выбора файла, дальше — то же событие drop, что шлёт система. */
  const dropFiles = async (pg: Page, files: string[], selector: string, at: { x: number; y: number }) => {
    await pg.evaluate("(() => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.id = 'drop-src'; document.body.append(i); })()");
    await pg.locator('#drop-src').setInputFiles(files);
    await pg.evaluate(`(() => { const i = document.getElementById('drop-src'), dt = new DataTransfer(); for (const f of i.files) dt.items.add(f);
      const el = document.querySelector('${selector}'), o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: ${at.x}, clientY: ${at.y} };
      const over = new DragEvent('dragover', o); el.dispatchEvent(over); if (!over.defaultPrevented) throw new Error('место не принимает файлы'); el.dispatchEvent(new DragEvent('drop', o)); i.remove(); })()`);
  };
  const undo = () => page.getByRole('button', { name: 'Отменить', exact: true }).click();
  const names = async (id: string) => (await comp(id)).layers.map((l) => l.name);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1600, 960));
    await openTab(page, 'Браузер');
    await M("m.switchComposition('outer');");
    const start = await json(), layers0 = (await comp('outer')).layers;

    // 1. видео со звуком — мышью на таймлайн 3D-композиции
    await drag('clip.mp4', await timeline(1));
    await poll(async () => (await comp('outer')).layers.length).toBe(layers0.length + 1);
    let c = await comp('outer');
    const video = c.layers.at(-1)!;
    expect(c.layers.slice(0, -1)).toEqual(layers0); // порядок и ключи прежних слоёв не тронуты
    expect(video.params.space!.value).toBe('scene');
    expect(Math.abs(video.localRange!.start - 1)).toBeLessThan(0.1);
    expect(c.audio).toMatchObject([{ link: video.id, offset: video.localRange!.start, dur: 2 }]);
    expect(await page.getByRole('button', { name: 'Интервал слоя clip.mp4' }).isVisible()).toBe(true);
    expect(await page.getByRole('button', { name: 'Звук clip.mp4' }).isVisible()).toBe(true);
    // полоску видео двигают — связанный звук едет с ней
    const bar = (await page.getByRole('button', { name: 'Интервал слоя clip.mp4' }).boundingBox())!;
    await page.mouse.move(bar.x + bar.width / 2, bar.y + 8); await page.mouse.down(); await page.mouse.move(bar.x + bar.width / 2 + 40, bar.y + 8, { steps: 8 }); await page.mouse.up();
    c = await comp('outer');
    expect(c.layers.at(-1)!.localRange!.start).toBeGreaterThan(video.localRange!.start);
    expect(c.audio![0]!.offset).toBeCloseTo(c.layers.at(-1)!.localRange!.start, 3);
    await undo(); await undo();
    expect(await json()).toBe(start); // бросок — одна отмена

    // 2. фото — во вьюпорт, в плейхед; видно в кадре
    await M('m.seek(2);');
    const px = () => M<number[]>("const s = document.querySelector('[data-testid=viewport]'), k = document.createElement('canvas'); k.width = 64; k.height = 36; const g = k.getContext('2d'); g.drawImage(s, 0, 0, 64, 36); let red = 0, blue = 0; const d = g.getImageData(0, 0, 64, 36).data; for (let i = 0; i < d.length; i += 4) { if (d[i] > 90 && d[i] > 2 * d[i + 1] && d[i] > 2 * d[i + 2]) red++; if (d[i + 2] > 90 && d[i + 2] > 2 * d[i] && d[i + 2] > 2 * d[i + 1]) blue++; } return [red, blue];");
    expect((await px())[0]).toBe(0);
    await drag('фото.png', await viewport());
    await poll(() => names('outer')).toEqual([...layers0.map((l) => l.name), 'фото.png']);
    expect((await comp('outer')).layers.at(-1)!.localRange).toEqual({ start: 2, end: 3 });
    await poll(async () => (await px())[0]).toBeGreaterThan(10);

    // 3. звук — мышью на таймлайн; полоску двигают
    const beforeSound = await json();
    await drag('удар.wav', await timeline(3));
    await poll(async () => (await comp('outer')).audio?.length ?? 0).toBe(1);
    const hit = (await comp('outer')).audio![0]!;
    expect(hit).toMatchObject({ file: f('удар.wav'), link: null, dur: 1 });
    expect(Math.abs(hit.offset - 3)).toBeLessThan(0.1);
    const sb = (await page.getByRole('button', { name: 'Звук удар.wav' }).boundingBox())!;
    await page.mouse.move(sb.x + sb.width / 2, sb.y + 8); await page.mouse.down(); await page.mouse.move(sb.x + sb.width / 2 + 40, sb.y + 8, { steps: 8 }); await page.mouse.up();
    expect((await comp('outer')).audio![0]!.offset).toBeGreaterThan(hit.offset + 0.05);
    await undo(); await undo();
    expect(await json()).toBe(beforeSound);
    await drag('удар.wav', await timeline(3));
    await poll(async () => (await comp('outer')).audio?.length ?? 0).toBe(1);
    await page.screenshot({ path: path.join(out, 'comp-drop-outer.png') });

    // 4. файлы с диска — во вложенную композицию: два файла и звук; медиа — одна запись, звук — одна
    await M("m.switchComposition('inner'); m.seek(1);");
    const inner0 = await comp('inner'), beforeFiles = await json(), shots = await M<string>('return JSON.stringify(m.doc.shots);');
    await dropFiles(page, [f('blue.png'), f('clip.mp4')], '[data-testid=viewport]', await viewport());
    await poll(async () => (await comp('inner')).layers.length).toBe(inner0.layers.length + 2);
    expect((await comp('inner')).layers.slice(0, -2)).toEqual(inner0.layers);
    expect((await comp('inner')).layers.slice(-2).map((l) => [l.localRange!.start, l.params.space!.value])).toEqual([[1, 'scene'], [1, 'scene']]);
    expect(await M<string>('return JSON.stringify(m.doc.shots);')).toBe(shots); // главный монтаж не тронут
    await undo();
    expect(await json()).toBe(beforeFiles);
    await dropFiles(page, [f('blue.png')], '.timeline.scene .scroller', await timeline(1));
    await poll(async () => (await comp('inner')).layers.length).toBe(inner0.layers.length + 1);
    await dropFiles(page, [f('bass.wav')], '.timeline.scene .scroller', await timeline(2));
    await poll(async () => (await comp('inner')).audio?.length ?? 0).toBe(1);
    await page.screenshot({ path: path.join(out, 'comp-drop-inner.png') });

    // 5. главная: вложенное видно и слышно в своём времени (внутри 1…2 с при скорости 200 % — это 0,5…1 с)
    await M('m.switchComposition(null); m.seek(0.75);');
    await poll(async () => (await px())[1]).toBeGreaterThan(10);
    await M('m.seek(1.5);');
    await poll(async () => (await px())[1]).toBe(0);
    const doc = await M<Store['doc']>('return m.doc;');
    const { playClips } = await import('../../src/core/varispeed.js');
    const heard = playClips(doc);
    expect(heard.map((x) => path.basename(x.file)).sort()).toEqual(['bass.wav', 'удар.wav']);
    const bass = heard.find((x) => x.file.endsWith('bass.wav'))!, b0 = doc.compositions.find((x) => x.id === 'inner')!.audio![0]!.offset;
    expect(bass.warp!.at(b0 / 2 + 0.25)).toBeCloseTo(0.5, 2);
    expect(bass.warp!.at(b0 / 2 - 0.05)).toBeNull();

    // 6. сохранение и открытие
    await M('return m.flush();'); await app.close();
    ({ app, page } = await launch(dir));
    expect(JSON.parse(await json())).toEqual(doc);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 240000);
