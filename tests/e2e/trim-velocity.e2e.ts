import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { resolveFfmpeg } from '../../src/node/export.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('подрезает и возвращает края кривой скорости с реверсом без изменения кадров и ключей', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'innerlight-trim-'));
  const file = path.join(dir, 'source.mp4');
  execFileSync(resolveFfmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
    'color=c=black:s=160x90:r=20:d=12', '-vf', "format=gbrp,geq=r='N':g='N':b='N'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', file]);
  const st = new Store(createProject({ duration: 12, fps: 20, w: 320, h: 180 }));
  const setup = st.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'vid', name: 'Источник', file, kind: 'video', w: 160, h: 90, dur: 12, fps: 20, alpha: false, audio: false } },
    { type: 'add_shot', id: 'a', name: 'Скорость', start: { s: 2 }, end: { s: 10 }, camera: false },
    { type: 'add_layer', shot: 'a', layer: { id: 'media', type: 'media', name: 'Видео', source: 'media:vid', params: { space: 'frame', fit: 'fill', start: 3 } } },
    { type: 'set_keys', target: 'shots/a/params/speed', keys: [
      { id: 'k1', time: { s: 2 }, v: 150, ease: 'bezier', out: [0.2, 0.1] },
      { id: 'k2', time: { s: 5 }, v: -100, ease: 'linear', in: [0.8, 0.9] },
      { id: 'k3', time: { s: 8 }, v: 200, ease: 'linear' },
    ] },
  ] as never });
  expect(setup.ok, setup.ok ? '' : setup.error.message).toBe(true);
  await saveProject(dir, st.doc, 0);
  const { app, page } = await launch(dir);
  const read = <T,>(expression: string) => page.evaluate(`(m => ${expression})(window.__innerlight)`) as Promise<T>;
  const frames = async () => Promise.all([4.25, 5.25, 6.25, 7.25].map((t) => page.evaluate(`window.__frame(${t}, 320)`) as Promise<string>));
  const drag = async (label: string, delta: number) => {
    const edge = page.getByLabel(label);
    const box = (await edge.boundingBox())!;
    const zoom = await read<number>('m.zoom');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + delta * zoom, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
  };
  try {
    await page.evaluate("window.__innerlight.snap = false; window.__innerlight.zoom = 70; window.__innerlight.changed()");
    const keys = await read<unknown[]>('m.doc.shots[0].params.speed.keys');
    const original = await frames();
    await drag('Начало шота Скорость', 2);
    await drag('Конец шота Скорость', -1.5);
    expect(await read('m.doc.shots[0].params.speed.keys')).toEqual(keys);
    expect(await frames()).toEqual(original);
    await page.getByRole('button', { name: 'Развернуть кривые Скорость' }).click();
    await mkdir(path.join(out, 'trim-velocity'), { recursive: true });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await page.screenshot({ path: path.join(out, 'trim-velocity', 'timeline.png') });
    await drag('Начало шота Скорость', -2);
    await drag('Конец шота Скорость', 1.5);
    expect(await read('m.doc.shots[0].params.speed.keys')).toEqual(keys);
    expect(await frames()).toEqual(original);
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect(await read('m.doc.shots[0].start')).toEqual({ s: 4 });
    expect(await read('m.doc.shots[0].end')).toEqual({ s: 8.5 });
    expect(await frames()).toEqual(original);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 120000);
