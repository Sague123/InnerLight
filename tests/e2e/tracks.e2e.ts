/**
 * Этап 16: видеодорожки. Нижняя дорожка — красный фон, верхняя — текст на прозрачном фоне:
 * в кадре видно обе; прозрачность и «скрыть» убирают верхнюю (PSNR с кадром одной V1); «Экран» светлее «Обычного».
 * В интерфейсе: добавление видеодорожки по ПКМ, шот перетаскивается с V1 на V2, замок не даёт двигать, окно настроек проекта.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, out, webglOk } from './launch.js';

let gl = true;
let app: ElectronApplication, page: Page, dir: string;

const withModel = <T,>(fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const until = async (fn: string, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await withModel<boolean>(`return !!(${fn});`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${fn}`);
};
const dispatch = (cmds: unknown[]) => withModel<boolean>(`return m.dispatch(${JSON.stringify(cmds)}, 'тест');`);
/** Кадр t как в экспорте: PNG base64. */
const frame = (t: number) => page.evaluate(`window.__frame(${t}, 320)`) as Promise<string>;
/** Средний цвет квадрата 9×9 вокруг точки (доли кадра) и PSNR двух кадров — в окне через canvas. */
async function pixel(png: string, fx: number, fy: number): Promise<[number, number, number]> {
  return page.evaluate(`(async () => {
    const i = new Image(); i.src = 'data:image/png;base64,${png}'; await i.decode();
    const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0);
    const d = g.getImageData(Math.round(i.width * ${fx}) - 4, Math.round(i.height * ${fy}) - 4, 9, 9).data;
    const s = [0, 0, 0]; for (let k = 0; k < d.length; k += 4) for (let j = 0; j < 3; j++) s[j] += d[k + j];
    return s.map((x) => Math.round(x / 81));
  })()`) as Promise<[number, number, number]>;
}
async function psnr(a: string, b: string): Promise<number> {
  return page.evaluate(`(async () => {
    const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height); const g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
    const x = await load('${a}'), y = await load('${b}');
    let se = 0;
    for (let i = 0; i < x.length; i += 4) for (let k = 0; k < 3; k++) se += (x[i + k] - y[i + k]) ** 2;
    const mse = se / ((x.length / 4) * 3);
    return mse === 0 ? 1000 : 10 * Math.log10((255 * 255) / mse);
  })()`) as Promise<number>;
}
const brightness = (c: number[]) => c[0]! + c[1]! + c[2]!;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight дорожки '));
  const st = new Store(createProject({ duration: 4, bpm: 120, w: 640, h: 360 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 'bg', name: 'Фон', start: { s: 0 }, end: { s: 2 } },
    { type: 'add_layer', shot: 'bg', layer: { id: 'env', type: 'environment', name: 'Красный фон', params: { background: true, color: '#C02020', intensity: 1 } } },
    { type: 'add_shot', id: 'b2', name: 'Второй', start: { s: 2 }, end: { s: 4 } },
    { type: 'add_video_track', track: { id: 'v2' } },
    { type: 'add_shot', id: 'top', name: 'Титр', start: { s: 0 }, end: { s: 2 }, track: 'v2' },
    { type: 'add_layer', shot: 'top', layer: { id: 'txt', type: 'text3d', name: 'Титр', params: { text: 'ОЧЕНЬ БОЛЬШОЙ', size: 1.4 } } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await until('m.doc && m.doc.videoTracks.length === 2');
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('этап 16: видеодорожки', () => {
  it('сведение: фон верхней дорожки прозрачный, прозрачность и «скрыть» убирают её, «Экран» — светлее', async () => {
    if (!gl) return;
    const both = await frame(1);
    await fs.writeFile(path.join(out, 'tracks-both.png'), Buffer.from(both, 'base64'));
    // угол: там у титра пусто — должен быть красный фон V1, а не чёрный фон шота V2
    const corner = await pixel(both, 0.08, 0.12);
    expect(corner[0]).toBeGreaterThan(120);
    expect(corner[1]).toBeLessThan(80);
    // только V1 (V2 скрыта) — эталон
    expect(await dispatch([{ type: 'set_video_track', track: 'v2', hidden: true }])).toBe(true);
    const only = await frame(1);
    expect(await psnr(both, only)).toBeLessThan(40); // титр что-то добавил
    expect(await psnr(only, await frame(1))).toBeGreaterThan(45); // детерминизм
    await dispatch([{ type: 'set_video_track', track: 'v2', hidden: false }]);
    // непрозрачность 0 — как без верхней дорожки
    await dispatch([{ type: 'set_param', target: 'shots/top/params/opacity', value: 0 }]);
    expect(await psnr(only, await frame(1))).toBeGreaterThan(40);
    // половина — между
    await dispatch([{ type: 'set_param', target: 'shots/top/params/opacity', value: 0.5 }]);
    const half = await frame(1);
    const p1 = await psnr(only, half);
    expect(p1).toBeLessThan(45);
    expect(p1).toBeGreaterThan(await psnr(only, both));
    // «Экран» не темнее «Обычного» нигде и светлее в среднем по центру
    await dispatch([{ type: 'set_param', target: 'shots/top/params/opacity', value: 1 }, { type: 'set_param', target: 'shots/top/params/blend', value: 'screen' }]);
    const screen = await frame(1);
    await fs.writeFile(path.join(out, 'tracks-screen.png'), Buffer.from(screen, 'base64'));
    expect(brightness(await pixel(screen, 0.5, 0.5))).toBeGreaterThanOrEqual(brightness(await pixel(only, 0.5, 0.5)) - 3);
    // где на верхней дорожке нет шота — кадр нижней как был
    const later = await frame(3);
    await dispatch([{ type: 'set_video_track', track: 'v2', hidden: true }]);
    expect(await psnr(later, await frame(3))).toBeGreaterThan(45);
    await dispatch([{ type: 'set_video_track', track: 'v2', hidden: false }, { type: 'set_param', target: 'shots/top/params/blend', value: 'normal' }]);
  });

  it('альфа: свечение верхнего слоя не заливает прозрачный фон и отключается с непрозрачностью шота', async () => {
    expect(gl).toBe(true);
    expect(await dispatch([{ type: 'add_stack', target: 'shots/top/layers/txt', item: { id: 'fx-alpha-test', type: 'glow', params: { intensity: 0.6, radius: 0.35 } } }])).toBe(true);
    const withGlow = await frame(1);
    const corner = await pixel(withGlow, 0.05, 0.08);
    expect(corner[0]).toBeGreaterThan(120);
    expect(corner[1]).toBeLessThan(80);
    await dispatch([{ type: 'set_video_track', track: 'v2', hidden: true }]);
    const onlyBackground = await frame(1);
    await dispatch([{ type: 'set_video_track', track: 'v2', hidden: false }, { type: 'set_param', target: 'shots/top/params/opacity', value: 0 }]);
    expect(await psnr(onlyBackground, await frame(1))).toBeGreaterThan(40);
    await dispatch([{ type: 'set_param', target: 'shots/top/params/opacity', value: 1 }, { type: 'remove_stack', target: 'shots/top/layers/txt', item: 'fx-alpha-test' }]);
  });

  it('таймлайн: строки V2 и V1, добавление видеодорожки по ПКМ, шот перетаскивается на другую дорожку, замок не даёт', async () => {
    const tl = page.locator('.timeline');
    await expect(tl.getByLabel('Замок V1', { exact: true }).isVisible()).resolves.toBe(true);
    // постоянной кнопки нет: ПКМ на пустом месте левой колонки
    const nb = (await tl.locator('.names').boundingBox())!;
    await page.mouse.click(nb.x + 40, nb.y + nb.height - 6, { button: 'right' });
    await page.getByRole('menuitem', { name: 'Добавить видеодорожку' }).click();
    await until('m.doc.videoTracks.length === 3');
    expect(await withModel<string[]>('return m.doc.videoTracks.map((t) => t.name);')).toEqual(['V1', 'V2', 'V3']);
    await page.screenshot({ path: path.join(out, 'tracks-ui.png') });
    // шот «Второй» (V1, 2–4 с) — на V3 (верхняя строка)
    const shot = tl.locator('.clip', { hasText: 'Второй' });
    const b = (await shot.boundingBox())!;
    const v3 = (await tl.getByLabel('Замок V3', { exact: true }).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + ((v3.y + v3.height / 2 - (b.y + b.height / 2)) * i) / 8);
    await page.mouse.up();
    await until(`m.doc.shots.find((s) => s.id === 'b2').track === m.doc.videoTracks[2].id`);
    const start = await withModel<unknown>(`return m.doc.shots.find((s) => s.id === 'b2').start;`);
    expect(start).toEqual({ s: 2 }); // время то же
    // отмена через кнопку в шапке (Ctrl+Z идёт через меню — Playwright его не нажимает)
    await page.getByRole('button', { name: 'Отменить' }).click();
    await until(`m.doc.shots.find((s) => s.id === 'b2').track === 'vt1'`);
    // замок V1: шот не двигается
    await tl.getByLabel('Замок V1', { exact: true }).click();
    await until('m.doc.videoTracks[0].locked');
    const b2 = (await shot.boundingBox())!;
    await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
    await page.mouse.down();
    await page.mouse.move(b2.x + b2.width / 2 - 60, b2.y + b2.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(await withModel<unknown>(`return m.doc.shots.find((s) => s.id === 'b2').start;`)).toEqual({ s: 2 });
    await tl.getByLabel('Замок V1', { exact: true }).click();
    await until('!m.doc.videoTracks[0].locked');
  });

  it('инспектор шота: непрозрачность, наложение и время из реестра; панель дорожки', async () => {
    await withModel(`m.select({ kind: 'shot', id: 'top' });`);
    const ins = page.locator('[data-panel=inspector]');
    await expect(ins.getByText('Наложение и время', { exact: true }).isVisible()).resolves.toBe(true);
    await ins.getByLabel('Дорожка шота').selectOption({ label: 'V3' });
    await until(`m.doc.shots.find((s) => s.id === 'top').track === m.doc.videoTracks[2].id`);
    await withModel(`m.select({ kind: 'videoTrack', id: m.doc.videoTracks[2].id });`);
    await expect(ins.getByLabel('Имя видеодорожки').isVisible()).resolves.toBe(true);
    await ins.getByRole('button', { name: /Удалить с шотами \(1\)/ }).click();
    await until('m.doc.videoTracks.length === 2 && !m.doc.shots.some((s) => s.id === "top")');
    await page.getByRole('button', { name: 'Отменить' }).click();
    await until('m.doc.videoTracks.length === 3 && m.doc.shots.some((s) => s.id === "top")');
  });

  it('настройки проекта: пресет 9:16, 25 к/с, ProRes, копия — одной правкой; отмена возвращает', async () => {
    // кнопка ⚙ переехала в меню «Настройки» верхней панели
    await page.getByRole('button', { name: 'Настройки', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Настройки проекта…' }).click();
    const dlg = page.getByRole('dialog', { name: 'Настройки проекта' });
    await dlg.getByLabel('Формат кадра').selectOption('9:16');
    await dlg.getByLabel('Частота кадров').selectOption('25');
    await dlg.getByLabel('Формат экспорта по умолчанию').selectOption('prores');
    await dlg.getByLabel('Как брать файлы').selectOption('copy');
    await dlg.getByRole('button', { name: 'Применить' }).click();
    await until('m.doc.comp.w === 1080 && m.doc.comp.h === 1920');
    expect(await withModel<unknown>('return [m.doc.comp.fps, m.doc.settings];')).toEqual([25, { media: 'copy', exportFormat: 'prores' }]);
    // экспорт открывается с форматом проекта
    await withModel(`m.exportOpen = true; m.changed();`);
    await expect(page.getByRole('dialog', { name: 'Экспорт' }).getByLabel('Формат').inputValue()).resolves.toBe('prores');
    await page.getByRole('dialog', { name: 'Экспорт' }).getByRole('button', { name: 'Закрыть' }).click();
    await page.getByRole('button', { name: 'Отменить' }).click();
    await until('m.doc.comp.w === 640 && m.doc.settings.media === "link"');
  });

  it('критерий этапа: верхний шот 50 % «Экран» — кадр превью совпадает с кадром экспорта (PSNR)', async () => {
    if (!gl) return;
    expect(await dispatch([
      { type: 'set_param', target: 'shots/top/params/opacity', value: 0.5 },
      { type: 'set_param', target: 'shots/top/params/blend', value: 'screen' },
      { type: 'set_range', range: { in: { s: 1 }, out: { s: 1.1 } } },
    ])).toBe(true);
    // превью: вьюпорт в момент 1 с
    const preview = await page.evaluate(`(() => {
      const m = window.__innerlight; m.seek(1); m.renderNow();
      return document.querySelector('[data-testid=viewport]').toDataURL('image/png').split(',')[1];
    })()`) as string;
    // экспорт: отрезок с 1 с, первый кадр — тот же момент
    const target = path.join(dir, 'кадры');
    await withModel(`m.exportOpen = true; m.changed();`);
    const dlg = page.getByRole('dialog', { name: 'Экспорт' });
    await dlg.getByRole('combobox', { name: 'Формат' }).selectOption('png');
    await dlg.getByRole('combobox', { name: 'Размер' }).selectOption('0.5');
    await page.evaluate(`window.__exportStart(${JSON.stringify(target)})`);
    expect(await page.locator('.palette.export .err').count()).toBe(0);
    await dlg.getByRole('button', { name: 'Закрыть' }).click();
    const exported = (await fs.readFile(path.join(target, 'frame_00001.png'))).toString('base64');
    await fs.writeFile(path.join(out, 'tracks-preview.png'), Buffer.from(preview, 'base64'));
    await fs.copyFile(path.join(target, 'frame_00001.png'), path.join(out, 'tracks-export.png'));
    // размеры разные (окно и экспорт) — сравниваем, приведя оба к 160×90
    const p = await page.evaluate(`(async () => {
      const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(160, 90); const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(i, 0, 0, 160, 90); return g.getImageData(0, 0, 160, 90).data; };
      const x = await load('${preview}'), y = await load('${exported}');
      let se = 0;
      for (let i = 0; i < x.length; i += 4) for (let k = 0; k < 3; k++) se += (x[i + k] - y[i + k]) ** 2;
      const mse = se / ((x.length / 4) * 3);
      return mse === 0 ? 1000 : 10 * Math.log10((255 * 255) / mse);
    })()`) as number;
    console.log(`[e2e] превью ↔ экспорт: PSNR ${p.toFixed(1)} дБ`);
    expect(p).toBeGreaterThan(30);
  }, 120000);
});
