/**
 * Приёмка согласования цветов декодирования видео: один и тот же исходный кадр (плашки с известным RGB) в разных цветовых
 * профилях проходит preview (Chromium на прокси) → prerender → export (FFmpeg на оригинале); везде должны выйти те же цвета.
 * Фаза 2: пипетка по зелёному экрану → узкий хромакей → маска и цвет в трёх путях. Рендер — SwiftShader (программный, не физический GPU).
 * DECODE_STAGE=before|after — под каким именем сохранить таблицу и кадры (до/после исправления).
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, openTab, out } from './launch.js';
import { centreFrac, COLORS, encodeProfile, hexOf, PROFILES, rgbOf } from './decode-helpers.js';
import { pixelAt } from './matte-helpers.js';

const STAGE = process.env.DECODE_STAGE ?? 'after';
const FRAMES_OF = ['bt709-tv', 'bt709-tv-untagged-720'];                       // кадры для отчёта
const KEY_PROFILES = ['bt709-tv', 'bt709-pc', 'bt601-tv', 'bt709-tv-matrix-only', 'bt709-tv-untagged-720'];
const AMBIGUOUS = new Set(['bt709-tv-untagged-360']);                          // SD без тегов, закодированный в BT.709: все читают как BT.601
const maxDiff = (a: number[], b: number[]) => Math.max(...a.map((v, k) => Math.abs(v - b[k]!)));
const worst = (a: number[][], b: number[][]) => Math.max(...a.map((c, i) => maxDiff(c, b[i]!)));

it('декод: preview, prerender и export дают одинаковые цвета и маску ключа', async () => {
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'inner-deccol-'));
  const st = new Store(createProject({ duration: PROFILES.length, fps: 20, w: 640, h: 360 }));
  const cmds: unknown[] = [];
  PROFILES.forEach((p, k) => {
    const f = path.join(dir, `${p.id}.mp4`);
    encodeProfile(f, p);
    cmds.push({ type: 'add_media', media: { id: `m${k}`, name: p.id, file: f, kind: 'video', w: p.w ?? 640, h: p.h ?? 360, dur: 1, fps: 20, alpha: false, audio: false } });
  });
  expect(st.dispatch({ author: 'user', commands: cmds as never }).ok).toBe(true);
  expect(st.dispatch({ author: 'user', commands: PROFILES.flatMap((_, k) => [
    { type: 'add_shot', id: `s${k}`, name: `s${k}`, start: { s: k }, end: { s: k + 1 }, camera: false },
    { type: 'add_layer', shot: `s${k}`, layer: { id: `l${k}`, name: `l${k}`, type: 'media', source: `media:m${k}`, params: { fit: 'fill' } } },
  ]) as never }).ok).toBe(true);
  await saveProject(dir, st.doc, 0);
  const { app, page } = await launch(dir);
  const errors: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const report: Record<string, Record<string, unknown>> = {};
  const keyReport: Record<string, Record<string, unknown>> = {};
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1920, 1080));
    await page.evaluate(`(m=>{m.setMode('montage');m.setPreviewQuality('full')})(window.__innerlight)`);
    const dispatch = (c: unknown[]) => page.evaluate((x) => (window as unknown as { __innerlight: { dispatch: (c: unknown[]) => boolean } }).__innerlight.dispatch(x), c);
    const shotView = () => page.locator('[data-testid=viewport]').screenshot().then((b) => b.toString('base64'));
    const frame = (t: number) => page.evaluate(`window.__frame(${t}, 640)`) as Promise<string>;
    const plates = async (png: string) => { const r: number[][] = []; for (let i = 0; i < COLORS.length; i++) r.push((await pixelAt(page, png, ...centreFrac(i))).slice(0, 3)); return r; };
    /** Живой кадр вьюпорта на момент t: ждём, пока прокси соберётся и не-чёрная плашка 1 (синий экран / маска) появится. */
    const live = async (t: number, tag: string) => {
      await page.evaluate(`window.__innerlight.seek(${t})`);
      let png = await shotView(), waited = 0;
      while (waited < 15000 && Math.max(...(await pixelAt(page, png, ...centreFrac(1))).slice(0, 3)) < 40) { await page.waitForTimeout(400); waited += 400; await page.evaluate('window.__innerlight.renderNow()'); png = await shotView(); }
      await page.waitForTimeout(400); png = await shotView();
      process.stderr.write(`[${tag}] живой кадр через ${waited} мс\n`);
      return png;
    };
    /** Пререндер одного кадра: во вьюпорте показывается кадр из памяти. */
    const prerendered = async (t: number) => {
      await page.evaluate(`(m=>{const i=Math.floor(${t}*20+1e-6);m.prerender={from:i,to:i,next:i};m.changed()})(window.__innerlight)`);
      await page.waitForFunction(() => (window as unknown as { __innerlight: { prerender: unknown } }).__innerlight.prerender === null, undefined, { timeout: 30000 });
      await page.waitForTimeout(600);
      return shotView();
    };

    // прокси собираются при открытии проекта по одному: ждём, пока все 13 лягут в cache/ (атомарная запись — недособранных файлов нет)
    for (let i = 0; i < 120; i++) { const n = (await readdir(path.join(dir, 'cache')).catch(() => [] as string[])).filter((f) => f.endsWith('.mp4')).length; if (n >= PROFILES.length) break; await page.waitForTimeout(1000); }
    await page.waitForTimeout(1500);

    // ── Фаза 1: цвета плашек без эффектов ──
    const liveShots: string[] = [], exportShots: string[] = [];
    for (const [k, p] of PROFILES.entries()) {
      const t = k + 0.5;
      liveShots.push(await live(t, p.id)); exportShots.push(await frame(t));
    }
    for (const [k, p] of PROFILES.entries()) {
      const pre = await prerendered(k + 0.5);
      const src = COLORS.map(rgbOf), pv = await plates(liveShots[k]!), ex = await plates(exportShots[k]!), pr = await plates(pre);
      report[p.id] = {
        preview_vs_export: worst(pv, ex), prerender_vs_preview: worst(pr, pv), prerender_vs_export: worst(pr, ex), preview_vs_source: worst(pv, src), export_vs_source: worst(ex, src),
        greenScreen: { source: COLORS[0], preview: hexOf(pv[0]!), prerender: hexOf(pr[0]!), export: hexOf(ex[0]!) }, samples: { preview: pv, prerender: pr, export: ex },
      };
      if (FRAMES_OF.includes(p.id)) for (const [n, png] of [['preview', liveShots[k]!], ['prerender', pre], ['export', exportShots[k]!]] as const) await writeFile(path.join(out, `decode-${STAGE}-${p.id}-${n}.png`), Buffer.from(png, 'base64'));
    }
    await writeFile(path.join(out, `decode-color-${STAGE}.json`), JSON.stringify(report, null, 2));
    for (const [id, r] of Object.entries(report)) process.stderr.write(`${id.padEnd(26)} pv-ex ${String(r.preview_vs_export).padStart(3)}  pr-pv ${String(r.prerender_vs_preview).padStart(3)}  pr-ex ${String(r.prerender_vs_export).padStart(3)}  pv-src ${String(r.preview_vs_source).padStart(3)}  ex-src ${String(r.export_vs_source).padStart(3)}  ${JSON.stringify(r.greenScreen)}\n`);

    // ── Фаза 2: пипетка → узкий хромакей → маска в трёх путях ──
    const canvasRect = () => page.locator('[data-testid=viewport]').evaluate((c) => { const r = c.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; });
    await openTab(page, 'Эффекты');
    for (const id of KEY_PROFILES) {
      const k = PROFILES.findIndex((p) => p.id === id), t = k + 0.5, layer = `shots/s${k}/layers/l${k}`;
      expect(await dispatch([{ type: 'add_stack', target: layer, item: { id: `ka${k}`, type: 'chromaKey', params: { tolerance: 0.04, softness: 0.05, edgeSolve: 0 } } }])).toBe(true);
      await page.evaluate(`(m=>{m.select({kind:'layer',shot:'s${k}',id:'l${k}'});m.seek(${t})})(window.__innerlight)`);
      await live(t, `${id}/ключ`);
      const row = page.locator(`.param[data-path="${layer}/stack/ka${k}/params/keyColor"]`);
      await page.waitForTimeout(500);
      if (!(await row.count())) await page.locator('.fxname', { hasText: /^Chroma Key$/ }).click();         // карточка эффекта свёрнута — раскрываем
      await row.scrollIntoViewIfNeeded();
      await row.getByRole('button', { name: /Пипетка/ }).click();
      const r = await canvasRect();
      await page.mouse.click(r.l + r.w * centreFrac(0)[0], r.t + r.h * centreFrac(0)[1]);
      const picked = await page.evaluate(`window.__innerlight.doc.shots[${k}].layers[0].stack.find(x=>x.id==='ka${k}').params.keyColor.value`) as string;
      expect(await dispatch([{ type: 'set_param', target: `${layer}/stack/ka${k}/params/output`, value: 'alphaMatte' }])).toBe(true);
      const lv = await live(t, `${id}/маска`), pre = await prerendered(t), ex = await frame(t);
      const m = { preview: await plates(lv), prerender: await plates(pre), export: await plates(ex) };
      const reds = (a: number[][]) => a.map((c) => c[0]!);
      keyReport[id] = { picked, source: COLORS[0], matteRed: { preview: reds(m.preview), prerender: reds(m.prerender), export: reds(m.export) } };
      if (FRAMES_OF.includes(id)) for (const [n, png] of [['preview', lv], ['prerender', pre], ['export', ex]] as const) await writeFile(path.join(out, `decode-${STAGE}-key-${id}-${n}.png`), Buffer.from(png, 'base64'));
      process.stderr.write(`ключ ${id.padEnd(24)} пипетка ${picked}  маска плашки 0: preview ${m.preview[0]![0]} prerender ${m.prerender[0]![0]} export ${m.export[0]![0]}  остальные min: ${Math.min(...reds(m.preview).slice(1, 9))}/${Math.min(...reds(m.prerender).slice(1, 9))}/${Math.min(...reds(m.export).slice(1, 9))}\n`);
    }
    await writeFile(path.join(out, `decode-key-${STAGE}.json`), JSON.stringify(keyReport, null, 2));

    if (STAGE === 'after') {
      for (const [id, r] of Object.entries(report)) {
        const x = r as Record<string, number>;
        expect(x.prerender_vs_preview, `${id}: prerender ≠ preview`).toBeLessThanOrEqual(1);
        expect(x.preview_vs_export, `${id}: preview ≠ export`).toBeLessThanOrEqual(6);
        expect(x.prerender_vs_export, `${id}: prerender ≠ export`).toBeLessThanOrEqual(6);
        if (AMBIGUOUS.has(id)) continue;
        expect(x.export_vs_source, `${id}: export ≠ источник`).toBeLessThanOrEqual(4);
        expect(x.preview_vs_source, `${id}: preview ≠ источник`).toBeLessThanOrEqual(7);
      }
      for (const id of KEY_PROFILES) {
        const kr = keyReport[id]!.matteRed as Record<string, number[]>;
        for (const path_ of ['preview', 'prerender', 'export'] as const) {
          expect(kr[path_]![0], `${id}/${path_}: цвет с пипетки не вырезан (${JSON.stringify(kr[path_])})`).toBeLessThan(25);
          for (const i of [1, 2, 3, 4, 6, 8]) expect(kr[path_]![i], `${id}/${path_}: плашка ${COLORS[i]} вырезана зря`).toBeGreaterThan(150);
        }
      }
    }
    expect(errors.filter((e) => /WebGL|GL_|shader|THREE/i.test(e))).toEqual([]);
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
}, 1500000);
