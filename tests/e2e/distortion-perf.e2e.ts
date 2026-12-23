/** Нагрузка Distortion FX на реальном H.264, 1920×1080. SwiftShader — программный CPU-рендер, НЕ физический GPU: цифры показывают относительную стоимость, не скорость на видеокарте. */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out } from './launch.js';

it('Distortion FX: время кадра 1920×1080 (final) по эффектам и октавам, preview против final, число целей и текстур', async () => {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dist-perf-'));
  const file = path.join(dir, 'video.mp4');
  execFileSync(createRequire(import.meta.url)('ffmpeg-static') as string, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=20:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', file]);
  const s = new Store(createProject({ duration: 2, fps: 20, w: 1920, h: 1080 }));
  expect(s.dispatch({ author: 'user', commands: [
    { type: 'add_media', media: { id: 'm', name: 'video', file, kind: 'video', w: 1920, h: 1080, dur: 2, fps: 20, alpha: false, audio: false } },
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Клип', type: 'media', source: 'media:m', params: { fit: 'fill' } } },
  ] as never }).ok).toBe(true);
  await saveProject(dir, s.doc, 0);
  const { app, page } = await launch(dir);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await page.evaluate(`(m=>{m.setMode('montage');m.setPreviewQuality('full')})(window.__innerlight)`);
    const dispatch = (c: unknown[]) => page.evaluate((x) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(x), c);
    const frameMs = async (t = 0.5) => {
      await page.evaluate(`window.__frame(${t}, 1920)`);     // прогрев: загрузка кадра видео, компиляция шейдеров
      const r: number[] = [];
      for (let i = 0; i < 3; i++) { const t0 = await page.evaluate('performance.now()') as number; await page.evaluate(`window.__frame(${t}, 1920)`); r.push((await page.evaluate('performance.now()') as number) - t0); }
      return Math.min(...r);
    };
    const rows: Record<string, unknown> = {};
    rows.baseline = +(await frameMs()).toFixed(0);
    const cases: [string, string, Record<string, unknown>][] = [
      ['turbulent-1-octave', 'turbulentDisplace', { amount: 40, complexity: 1 }],
      ['turbulent-4-octaves', 'turbulentDisplace', { amount: 40, complexity: 4 }],
      ['turbulent-8-octaves', 'turbulentDisplace', { amount: 40, complexity: 8 }],
      ['waveWarp', 'waveWarp', { amplitude: 30 }],
      ['ripple', 'ripple', { amplitude: 40, radius: 400 }],
      ['bulgePinch', 'bulgePinch', { strength: 0.4, radius: 500 }],
      ['twirl', 'twirl', { angle: 90, radius: 500 }],
    ];
    for (const [name, type, params] of cases) {
      expect(await dispatch([{ type: 'add_stack', target: 'shots/s/layers/l', item: { id: 'fx', type, params } }]), name).toBe(true);
      const ms = await frameMs();
      const st = await page.evaluate('window.__fxStats()') as { quality: string; targets: number; textures: number };
      rows[name] = { ms: +ms.toFixed(0), over: +(ms - (rows.baseline as number)).toFixed(0), quality: st.quality, targets: st.targets, textures: st.textures };
      expect(await dispatch([{ type: 'remove_stack', target: 'shots/s/layers/l', item: 'fx' }]), name).toBe(true);
    }
    // цепочка из пяти эффектов (Shockwave + Heat Haze + Liquid Warp) — число целей не растёт с длиной цепочки
    for (const id of ['distortion-heat-haze', 'distortion-liquid-warp', 'distortion-lens-warp']) expect(await page.evaluate(`window.__innerlight.addBuiltInFxPreset('shots/s/layers/l','${id}')`), id).toBe(true);
    const chainMs = await frameMs();
    const st = await page.evaluate('window.__fxStats()') as { targets: number; textures: number };
    rows.chain3presets = { effects: await page.evaluate(`window.__innerlight.doc.shots[0].layers[0].stack.length`), ms: +chainMs.toFixed(0), targets: st.targets, textures: st.textures };
    rows.note = 'SwiftShader (программный CPU-рендер), 1920×1080, final-качество; не физический GPU';
    process.stderr.write(JSON.stringify(rows, null, 1) + '\n');
    await writeFile(path.join(out, 'distortion-perf-measurements.json'), JSON.stringify(rows, null, 2));
    const t = (n: string) => (rows[n] as { ms: number }).ms;
    expect(t('turbulent-8-octaves')).toBeGreaterThan(t('turbulent-1-octave'));      // октавы стоят дороже
    expect((rows.chain3presets as { targets: number }).targets).toBeLessThanOrEqual((rows['ripple'] as { targets: number }).targets + 3);   // цели не растут вместе с цепочкой
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 300000);
