/**
 * Motion FX в связке с Keying и Glow на мягкой кромке (альфа/HDR), без тёмных ореолов, и замер времени кадра в приложении.
 * ВАЖНО: рендер в этом окружении — программный (SwiftShader, CPU), а не физический GPU; цифры времени — только относительные.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright-core';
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

/** Белый квадрат с МЯГКОЙ кромкой (boxblur) едет по чёрному: после Luma Key кромка полупрозрачная, под ней синий фон. */
function softBox(dir: string): string {
  const file = path.join(dir, 'soft.mp4');
  execFileSync(ffmpeg(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=20:d=2', '-f', 'lavfi', '-i', 'color=white:s=80x80:r=20,boxblur=5:2',
    '-filter_complex', "[0][1]overlay=x='t*240':y=140:shortest=1", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '1', '-t', '2', file]);
  return file;
}

const darkAround = (page: Page, png: string) => page.evaluate(async (src) => {
  const i = await new Promise<HTMLImageElement>((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = `data:image/png;base64,${src}`; });
  const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(i, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data; let dark = 0, bright = 0, blueBg = 0;
  for (let k = 0; k < d.length; k += 4) {
    const r = d[k]!, gg = d[k + 1]!, b = d[k + 2]!, l = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
    if (l < 40) dark++; if (r > 200 && gg > 200 && b > 200) bright++; if (b > 150 && r < 80) blueBg++;
  }
  return { dark, bright, blueBg, w: c.width, h: c.height };
}, png);

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

it('Motion FX + Keying + Glow: без тёмных ореолов на мягкой кромке; замер времени кадра (SwiftShader)', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-mfx-alpha-'));
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), 'inner-mfx-alpha-src-'));
  const video = softBox(mediaDir);
  const st = new Store(createProject({ duration: 2, fps: 20, w: 1920, h: 1080 }));
  expect(st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's', name: 'Сцена', start: { s: 0 }, end: { s: 2 }, camera: false },
    { type: 'add_layer', shot: 's', layer: { id: 'bg', name: 'Синий фон', type: 'environment', params: { background: true, color: '#1b42e8' } } },
  ] }).ok).toBe(true);
  await saveProject(dir, st.doc, 0); await mkdir(out, { recursive: true });
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as never; }, video);
    const browser = page.locator('section.browser'); await browser.waitFor(); await page.waitForTimeout(500);
    const bb = (await browser.locator('.br-body').boundingBox())!;
    await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height - 6, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Импорт…', exact: true }).click();
    await expect.poll(() => page.evaluate('window.__innerlight.doc.media.length'), { timeout: 20000 }).toBe(1);
    const mediaId = await page.evaluate('window.__innerlight.doc.media[0].id') as string;
    const dispatch = (cmds: unknown[]) => page.evaluate((c) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(c), cmds);
    expect(await dispatch([{ type: 'add_layer', shot: 's', layer: { id: 'l', name: 'Свет', type: 'media', source: `media:${mediaId}`, params: { fit: 'fill' } } }])).toBe(true);
    const L = 'shots/s/layers/l';
    const frame = (t: number, w = 960) => page.evaluate(`window.__frame(${t}, ${w})`) as Promise<string>;
    const clear = async () => { const ids = await page.evaluate(`window.__innerlight.doc.shots[0].layers.find(l=>l.id==='l').stack.map(x=>x.id)`) as string[]; if (ids.length) await dispatch(ids.map((item) => ({ type: 'remove_stack', target: L, item }))); };
    const add = async (...items: { id: string; type: string; params?: Record<string, unknown> }[]) => { expect(await dispatch(items.map((item) => ({ type: 'add_stack', target: L, item })))).toBe(true); };

    // Keying (Luma Key убирает чёрное, кромка полупрозрачная) + Glow (HDR-свет) → Motion; сравниваем с тем же без Motion
    const KEY = { id: 'k', type: 'lumaKey', params: { source: 'channel', low: 0.0005, high: 1, softness: 1, ramp: 'linear', edgeClean: 1, space: 'linear' } };
    await add(KEY, { id: 'g', type: 'deepGlow', params: { intensity: 1.2 } });
    const keyGlow = await frame(1.0); const kg = await darkAround(page, keyGlow);
    const cases: [string, { id: string; type: string; params?: Record<string, unknown> }[]][] = [
      ['directionalBlur', [{ id: 'm', type: 'directionalBlur', params: { length: 120, angle: 0, samples: 32 } }]],
      ['radialBlur', [{ id: 'm', type: 'radialBlur', params: { zoom: 0.25, samples: 32 } }]],
      ['shake', [{ id: 'm', type: 'shake', params: { mode: 'continuous', amount: 60, frequency: 14, edge: 'transparent' } }]],
      ['zoomPunch', [{ id: 'm', type: 'zoomPunch', params: { strength: 0.3, attack: 0, decay: 0.5, time: 0.05, edge: 'transparent' } }]],
      ['motionBlur', [{ id: 'm', type: 'motionBlur', params: { shutterAngle: 360, shutterPhase: -180, samples: 16 } }]],
    ];
    const halos: Record<string, unknown> = { keyGlow: kg };
    for (const [name, items] of cases) {
      await add(...items);
      const f = await frame(1.0); const s = await darkAround(page, f);
      await writeFile(path.join(out, `mfx-alpha-${name}.png`), Buffer.from(f, 'base64'));
      halos[name] = s;
      console.log(name, JSON.stringify(s), 'Keying+Glow:', JSON.stringify(kg));
      // край кромки не «чернеет»: тёмных пикселей не больше, чем без Motion, плюс запас на прозрачную кромку у краёв кадра (edge: transparent)
      expect(s.dark, name).toBeLessThanOrEqual(kg.dark + (name === 'shake' || name === 'zoomPunch' ? 0.02 * s.w * s.h : 0.001 * s.w * s.h));
      expect(s.bright, name).toBeGreaterThan(0);
      await dispatch([{ type: 'remove_stack', target: L, item: 'm' }]);
    }

    // замер: медиана времени кадра 1280×720 из 5 повторов; базовая линия — слой без эффектов (кодирование PNG и чтение входят в каждый замер)
    const time = async (label: string) => {
      await frame(1.0, 1280);                                         // прогрев (компиляция шейдеров, видеокадры)
      const xs: number[] = [];
      for (let i = 0; i < 5; i++) { const t0 = Date.now(); await frame(1.0, 1280); xs.push(Date.now() - t0); }
      console.log(`время кадра [${label}]: ${median(xs)} мс (медиана, SwiftShader)`);
      return median(xs);
    };
    const perf: Record<string, number> = {};
    await clear(); perf.base = await time('слой без эффектов');
    const one = async (label: string, ...items: { id: string; type: string; params?: Record<string, unknown> }[]) => { await clear(); await add(...items); perf[label] = await time(label); };
    await one('shake', { id: 'm', type: 'shake', params: { mode: 'continuous', amount: 40 } });
    await one('zoomPunch', { id: 'm', type: 'zoomPunch', params: { strength: 0.3, time: 0.05 } });
    await one('directionalBlur 64', { id: 'm', type: 'directionalBlur', params: { length: 120, samples: 64 } });
    await one('radialBlur 48', { id: 'm', type: 'radialBlur', params: { zoom: 0.25, samples: 48 } });
    await one('vectorMotionBlur 32', { id: 'm', type: 'vectorMotionBlur', params: { velocityX: 900, samples: 32 } });
    await one('motionBlur 4 выб.', { id: 'm', type: 'motionBlur', params: { shutterAngle: 180, samples: 4 } });
    await one('motionBlur 16 выб.', { id: 'm', type: 'motionBlur', params: { shutterAngle: 180, samples: 16 } });
    await one('motionBlur 64 выб.', { id: 'm', type: 'motionBlur', params: { shutterAngle: 180, samples: 64 } });
    await one('lumaKey+deepGlow+motionBlur 16', KEY, { id: 'g', type: 'deepGlow', params: { intensity: 1.2 } }, { id: 'm', type: 'motionBlur', params: { shutterAngle: 180, samples: 16 } });
    await writeFile(path.join(out, 'motion-alpha-perf.json'), JSON.stringify({ renderer: 'SwiftShader (программный), не физический GPU', frame: '1280×720 из проекта 1920×1080, медиана 5', ms: perf, halos }, null, 2));
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); await rm(mediaDir, { recursive: true, force: true }); }
}, 600000);
