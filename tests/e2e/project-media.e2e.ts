import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('сохраняет три импортированных ресурса и добавляет файл на дорожку после открытия', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-media-'));
  const video = path.join(dir, 'video.mp4'), image = path.join(dir, 'image.png'), audio = path.join(dir, 'audio.wav');
  for (const args of [ ['-f','lavfi','-i','color=blue:s=64x64:r=10:d=1','-c:v','libx264','-threads','1',video], ['-f','lavfi','-i','color=red:s=64x64','-frames:v','1','-threads','1',image], ['-f','lavfi','-i','sine=frequency=440:duration=1',audio] ]) execFileSync('/usr/bin/ffmpeg', ['-loglevel','error','-y',...args]);
  await saveProject(dir, createProject(), 0);
  let {app, page} = await launch(dir);
  try {
    await page.evaluate(`(async (m) => { await m.importMedia(${JSON.stringify([video,image])}, undefined, null, true); await m.importAudio(${JSON.stringify([audio])}, undefined, true); await m.flush(); })(window.__innerlight)`);
    for (const name of ['video.mp4','image.png','audio.wav']) expect(await page.getByText(name, { exact: false }).first().isVisible()).toBe(true);
    expect(await page.evaluate('window.__innerlight.doc.shots.length')).toBe(0);
    await app.close();
    ({app, page} = await launch(dir));
    for (const name of ['video.mp4','image.png','audio.wav']) expect(await page.getByText(name, { exact: false }).first().isVisible()).toBe(true);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await mkdir(path.join(out,'project-media'), {recursive:true});
    await page.screenshot({path:path.join(out,'project-media','library.png')});
    await page.getByRole('button',{name:'Добавить image.png на видеодорожку'}).click();
    expect(await page.evaluate('window.__innerlight.doc.shots.length')).toBe(1);
    expect(await page.evaluate('window.__innerlight.doc.media.length')).toBe(2);
    await page.getByRole('button',{name:'Добавить audio.wav на аудиодорожку'}).click();
    await expect.poll(() => page.evaluate('window.__innerlight.doc.audio.length')).toBe(1);
    expect(await page.evaluate('window.__innerlight.doc.audioAssets.length')).toBe(1);
    const source = page.locator('[draggable=true]', { hasText: 'video.mp4' });
    const from = (await source.boundingBox())!;
    const track = (await page.locator('.timeline .v-head').first().boundingBox())!;
    const scroll = (await page.locator('.timeline .scroller').boundingBox())!;
    await page.mouse.move(from.x + 10, from.y + 10);
    await page.mouse.down();
    await page.mouse.move(scroll.x + 300, track.y + track.height / 2, { steps: 20 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate('window.__innerlight.doc.shots.length')).toBe(2);
    const audioSource = (await page.locator('[draggable=true]', { hasText: 'audio.wav' }).boundingBox())!;
    const audioTrack = (await page.locator('.timeline .a-head:not(.v-head)').first().boundingBox())!;
    await page.mouse.move(audioSource.x + 10, audioSource.y + 10);
    await page.mouse.down();
    await page.mouse.move(scroll.x + 500, audioTrack.y + audioTrack.height / 2, { steps: 20 });
    await page.mouse.up();
    await expect.poll(() => page.evaluate('window.__innerlight.doc.audio.length')).toBe(2);
  } finally { await app.close(); await rm(dir,{recursive:true,force:true}); }
},120000);
