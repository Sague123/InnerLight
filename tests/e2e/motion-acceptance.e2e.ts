/**
 * Приёмка 25C (часы удара): реальный короткий клип (H.264, testsrc2), speed ramp шота (100 → 400 % → реверс), три метки-удара.
 * Bass Impact запускается через интерфейс на выбранных метках, экспортируется настоящий MP4 «до» и «после» (+ контроль со старыми часами «scene»).
 * Попадание удара в кадр метки измеряется по разнице кадров MP4 (ffmpeg signalstats), снимаются график ключей и редактор.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

const ffmpeg = () => {
  let bin = process.env.INNERLIGHT_FFMPEG ?? 'ffmpeg';
  try { const p = createRequire(import.meta.url)('ffmpeg-static') as string | null; if (!process.env.INNERLIGHT_FFMPEG && p && existsSync(p)) bin = p; } catch { /* ffmpeg из PATH */ }
  return bin;
};
/** Средняя яркость |A − B| по кадрам двух роликов (YAVG signalstats), индекс = номер кадра. */
const frameDiffs = (a: string, b: string): number[] => {
  const log = execFileSync(ffmpeg(), ['-loglevel', 'error', '-i', a, '-i', b, '-lavfi', '[0:v][1:v]blend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  return [...log.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+(?:e[-+]?\d+)?)/g)].map((m) => Number(m[1]));
};
const FPS = 20, HITS = { k1: 0.8, k2: 2.0, k3: 3.3 } as const;

it('Bass Impact на метках при speed ramp / 400 % / реверсе: удар в кадре метки, реальный MP4 до/после, график ключей', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-acc-project-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-acc-src-'));
  const clip = path.join(mediaDir, 'clip.mp4');
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=640x360:r=${FPS}:d=5`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '5', clip]);
  const st = new Store(createProject({ duration: 4, fps: FPS, w: 640, h: 360 }));
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 4 }, camera: false },
    ...Object.entries(HITS).map(([id, s]) => ({ type: 'add_marker', marker: { id, time: { s }, name: id } })),
  ] as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const report: Record<string, unknown> = {};
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as never; }, clip);
    const browser = page.locator('section.browser'); await browser.waitFor(); await page.waitForTimeout(500);
    const b = (await browser.locator('.br-body').boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height - 6, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Импорт…', exact: true }).click();
    await expect.poll(() => page.evaluate('window.__innerlight.doc.media.length'), { timeout: 20000 }).toBe(1);
    const mediaId = await page.evaluate('window.__innerlight.doc.media[0].id') as string;
    const dispatch = (cmds: unknown[]) => page.evaluate((c) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(c), cmds);
    expect(await dispatch([
      { type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Клип', type: 'media', source: `media:${mediaId}`, params: { fit: 'fill' } } },
      // speed ramp шота: 100 % → 400 % (1.2–1.7 с) → реверс −100 % (с 3.1 с); метки: k1 на обычной скорости, k2 внутри 400 %, k3 в реверсе
      { type: 'set_keys', target: 'shots/s/params/speed', keys: [{ time: { s: 0 }, v: 100 }, { time: { s: 1.2 }, v: 100 }, { time: { s: 1.7 }, v: 400 }, { time: { s: 2.6 }, v: 400 }, { time: { s: 3.1 }, v: -100 }] },
    ])).toBe(true);
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.setPreviewQuality('full');m.seek(0.8);m.renderNow()})(window.__innerlight)`);
    await page.screenshot({ path: path.join(out, 'acc-editor-before.png') });

    // Bass Impact — через интерфейс, на выбранных метках (одна запись истории)
    const seq0 = await page.evaluate('window.__innerlight.store.seq') as number;
    await page.getByRole('button', { name: 'Добавить эффект: Клип' }).click();
    await page.getByRole('button', { name: 'Превью и пресеты…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Эффекты' });
    for (const id of Object.keys(HITS)) await page.evaluate(`window.__innerlight.pick({kind:'marker',id:'${id}'},'toggle')`);
    await dialog.getByRole('radio', { name: /на выбранных метках \(3\)/ }).check();
    await dialog.getByRole('searchbox').fill('Zoom Punch');
    await dialog.locator('[data-fx=zoomPunch]').getByRole('button', { name: /^Bass Impact/ }).click();
    expect(await page.evaluate('window.__innerlight.store.seq')).toBe(seq0 + 1);
    const stack = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.map(x => ({id:x.id,type:x.type,clock:x.params.clock?.value}))`) as { id: string; type: string; clock: string }[];
    expect(stack.map((x) => x.type)).toEqual(['zoomPunch', 'shake']);
    expect(stack.every((x) => x.clock === 'track')).toBe(true);
    await page.screenshot({ path: path.join(out, 'acc-effect-browser.png') });
    await page.keyboard.press('Escape');
    // ключи привязаны к меткам, а не к секундам
    const timeKeys = await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack[0].params.time.keys.map(k=>k.time)`) as { marker?: string; s?: number }[];
    for (const id of Object.keys(HITS)) expect(timeKeys.some((k) => k.marker === id), id).toBe(true);

    // график ключей: «возраст удара» Zoom Punch в graph editor (режим «Сцена»), скриншот
    const zp = stack[0]!.id;
    await page.evaluate(`(m=>{m.setMode('scene');m.select({kind:'layer',shot:'s',id:'l'});m.openGraph('shots/s/layers/l/stack/${zp}/params/time');m.changed()})(window.__innerlight)`);
    await page.locator('section.graph-panel').waitFor();
    await expect.poll(() => page.locator('section.graph-panel .gk').count(), { timeout: 15000 }).toBeGreaterThan(5);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, 'acc-key-graph.png') });
    await page.evaluate(`(m=>{m.setMode('montage');m.seek(0.85);m.renderNow()})(window.__innerlight)`);

    // три настоящих MP4: без эффектов, с Bass Impact (часы track), контроль — те же ключи на часах сцены (поведение до этого коммита)
    await page.getByRole('button', { name: 'Экспорт', exact: true }).click();
    await page.getByRole('combobox', { name: 'Формат', exact: true }).selectOption('mp4');
    await page.getByRole('combobox', { name: 'Размер', exact: true }).selectOption('1');
    const exportTo = async (file: string) => { await page.evaluate((p) => (window as unknown as { __exportStart: (o: string) => Promise<void> }).__exportStart(p), file); expect(existsSync(file), file).toBe(true); };
    const toggle = (on: boolean) => Promise.all(stack.map((x) => dispatch([{ type: 'set_stack', target: 'shots/s/layers/l', item: x.id, enabled: on }])));
    const setClock = (v: string) => Promise.all(stack.map((x) => dispatch([{ type: 'set_param', target: `shots/s/layers/l/stack/${x.id}/params/clock`, value: v }])));
    const before = path.join(out, 'acc-before.mp4'), after = path.join(out, 'acc-after.mp4'), scene = path.join(out, 'acc-scene-clock.mp4');
    await toggle(false); await exportTo(before);
    await toggle(true); await exportTo(after);
    await setClock('scene'); await exportTo(scene);
    await setClock('track');

    const dTrack = frameDiffs(before, after), dScene = frameDiffs(before, scene);
    expect(dTrack.length).toBeGreaterThanOrEqual(78);
    const peakNear = (d: number[], hit: number) => { const n = Math.round(hit * FPS); let best = n - 6; for (let i = n - 6; i <= n + 6; i++) if (d[i]! > d[best]!) best = i; return best - n; };
    const base = (d: number[], hit: number) => Math.max(...d.slice(Math.round(hit * FPS) - 4, Math.round(hit * FPS) - 1));
    const rows: Record<string, unknown> = {};
    for (const [id, hit] of Object.entries(HITS)) {
      const n = Math.round(hit * FPS), pk = peakNear(dTrack, hit), pkScene = peakNear(dScene, hit);
      rows[id] = { hitFrame: n, peakOffsetTrack: pk, peakOffsetSceneClock: pkScene, peakDiffTrack: +dTrack[n + pk]!.toFixed(2), preHit: +base(dTrack, hit).toFixed(2) };
      expect(pk, `${id}: пик удара (track) в 0…+2 кадров от метки`).toBeGreaterThanOrEqual(0);
      expect(pk, `${id}`).toBeLessThanOrEqual(2);
      expect(dTrack[n + pk]!, `${id}: удар заметно выше фона до метки`).toBeGreaterThan(base(dTrack, hit) * 1.5 + 0.5);
    }
    // контроль: со старыми часами «scene» хотя бы один удар в ускоренной/реверсной части уезжает от метки
    const displaced = Object.values(HITS).filter((h) => { const o = peakNear(dScene, h); return o < 0 || o > 2; }).length;
    console.log('удары:', JSON.stringify(rows), 'уехали при scene-часах:', displaced);
    expect(displaced).toBeGreaterThanOrEqual(1);
    report.hits = rows; report.sceneClockDisplaced = displaced;
    report.diffTrack = dTrack.map((x) => +x.toFixed(2)); report.diffScene = dScene.map((x) => +x.toFixed(2));

    // контактный лист: до / после / scene-часы в кадрах метки (-1, 0, +2) для трёх ударов
    const picks = Object.values(HITS).flatMap((h) => { const n = Math.round(h * FPS); return [n - 1, n, n + 2]; });
    const sel = picks.map((n) => `eq(n\\,${n})`).join('+');
    const sheet = (file: string, name: string) => execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-i', file, '-vf', `select='${sel}',scale=240:-1,tile=${picks.length}x1`, '-frames:v', '1', path.join(out, name)]);
    sheet(before, 'acc-sheet-before.png'); sheet(after, 'acc-sheet-after.png'); sheet(scene, 'acc-sheet-scene-clock.png');
    execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-i', path.join(out, 'acc-sheet-before.png'), '-i', path.join(out, 'acc-sheet-after.png'), '-i', path.join(out, 'acc-sheet-scene-clock.png'), '-filter_complex', 'vstack=inputs=3', path.join(out, 'acc-contact-sheet.png')]);
    // редактор «после» на кадре удара + график снят выше
    await page.keyboard.press('Escape');
    await page.evaluate(`(m=>{m.setMode('montage');m.select({kind:'layer',shot:'s',id:'l'});m.seek(0.85);m.renderNow()})(window.__innerlight)`);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, 'acc-editor-after.png') });
    await writeFile(path.join(out, 'motion-acceptance-measurements.json'), JSON.stringify(report, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); await rm(mediaDir, { recursive: true, force: true }); }
}, 480000);
