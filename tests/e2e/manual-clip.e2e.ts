/**
 * Критерий этапа 6: 12-секундный клип собирается руками, без единой строки кода.
 * Только клики и клавиши в окне: трек, анализ, шоты плитками, текст с правкой двойным кликом, появление,
 * свет, пульс, ключи камеры через инспектор, переходы, пост через инспектор — и кадры отличаются.
 */
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { createProject } from '../../src/core/defaults.js';
import { loadProject, saveProject } from '../../src/node/project-file.js';
import { synthTrack } from '../synth.js';

const root = path.join(import.meta.dirname, '..', '..');
const out = path.join(root, 'test-results');
let app: ElectronApplication, page: Page, dir: string, wav: string;
/** Только чтение состояния (проверки), без правок. */
const read = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const key = (k: string) => page.keyboard.press(k);

/** Поставить плейхед кликом по линейке тактов. */
async function seekRuler(t: number) {
  const ruler = page.getByLabel('Линейка тактов');
  const b = (await ruler.boundingBox())!;
  const scroll = await read<number>(`return document.querySelector('.timeline .scroller').scrollLeft;`);
  const zoom = await read<number>(`return m.zoom;`);
  await page.mouse.click(b.x + t * zoom - scroll + 1, b.y + 10);
}

async function until(expr: string, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await page.evaluate(`!!(${expr})`)) return; await page.waitForTimeout(100); }
  throw new Error(`не дождался: ${expr}`);
}

async function fill(label: string, value: string, nth = 0) {
  const el = page.getByRole('spinbutton', { name: label }).nth(nth);
  await el.fill(value);
  await el.press('Enter');
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight manual '));
  await fs.mkdir(path.join(dir, 'media'));
  await saveProject(dir, createProject(), 0);
  const { samples, sampleRate } = synthTrack({ bpm: 120, duration: 12, downbeat: 0, music: true });
  wav = path.join(os.tmpdir(), `innerlight-manual-${process.pid}.wav`);
  await fs.writeFile(wav, encodeWav([samples], sampleRate));
  await fs.mkdir(out, { recursive: true });
  const packaged = process.env.INNERLIGHT_EXE;
  app = await electron.launch({
    executablePath: packaged ?? (createRequire(import.meta.url)('electron') as unknown as string),
    args: [...(packaged ? [] : [root]), '--use-angle=swiftshader', '--enable-unsafe-swiftshader', ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, INNERLIGHT_OPEN: dir },
  });
  page = await app.firstWindow();
  page.on('pageerror', (e) => console.error('[окно]', e.message));
  page.on('console', (msg) => { if (msg.type() === 'error' || msg.type() === 'warning') console.error('[консоль]', msg.text().slice(0, 300)); });
  await page.waitForSelector('.app', { timeout: 30000 });
  // трек «перетаскивается» в окно: в тесте — тем же путём, что и drop (без диалога)
  await page.evaluate(`window.__innerlight.importAudio(${JSON.stringify([wav])})`);
  await until(`window.__innerlight.doc.audio.length === 1 && window.__innerlight.audio.has(window.__innerlight.doc.audio[0].file)`);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(wav, { force: true }).catch(() => {});
});

describe('клип руками', () => {
  it('анализ и сетка — кнопками', async () => {
    await page.locator('.clip.track').first().click({ position: { x: 5, y: 5 } });
    await page.getByRole('button', { name: 'Анализ аудио…' }).first().click();
    await until(`window.__innerlight.doc.audio[0].analysis`);
    await page.getByRole('button', { name: 'Взять сетку из анализа' }).click();
    expect(await read<number>(`return Math.round(m.doc.grid.bpm);`)).toBe(120);
  });

  it('три шота по 2 такта плитками, переходы плитками', async () => {
    await page.locator('.viewport').click({ position: { x: 5, y: 5 } });
    for (const t of [0.1, 4.1, 8.1]) {
      await seekRuler(t);
      await page.locator('.tile', { hasText: 'Шот · 2 такта' }).click();
    }
    expect(await read<number>(`return m.doc.shots.length;`)).toBe(3);
    await seekRuler(1);
    await page.locator('.tile', { hasText: 'Переход: вспышка' }).click();
    await seekRuler(5);
    await page.locator('.tile', { hasText: 'Переход: затемнение' }).click();
  });

  it('в каждом шоте: текст (правка двойным кликом), появление, свет, пульс', async () => {
    const words = ['ПЕРВЫЙ', 'ВТОРОЙ', 'ТРЕТИЙ'];
    for (let i = 0; i < 3; i++) {
      await seekRuler(i * 4 + 2);
      await page.locator('.tile', { hasText: '3D-текст' }).click();
      await page.locator('.tile', { hasText: 'Появление текста' }).click();
      await page.locator('.tile', { hasText: 'Пульс на долю' }).click();
      // двойной клик по тексту в центре превью → поле правки
      const c = (await page.locator('[data-testid=viewport]').boundingBox())!;
      await page.waitForTimeout(150);
      await page.mouse.dblclick(c.x + c.width / 2, c.y + c.height / 2);
      const edit = page.getByRole('textbox', { name: 'Текст слоя' });
      await edit.fill(words[i]!);
      await edit.press('Enter');
      await page.locator('.tile', { hasText: i === 2 ? 'Неон-контровой' : 'Ключевой свет' }).click();
    }
    const texts = await read<string[]>(`return m.doc.shots.map((s) => s.layers.find((l) => l.type === 'text3d').params.text.value);`);
    expect(texts).toEqual(words);
  });

  it('камера третьего шота: два ключа через инспектор «Сцены»', async () => {
    await seekRuler(8.0);
    await key('Tab');
    await page.locator('.layers .item', { hasText: 'Камера' }).click();
    await fill('Позиция Z', '8');
    await page.getByRole('button', { name: 'Поставить ключ' }).first().click();
    await seekRuler(11.5);
    await fill('Позиция Z', '3.5');
    const keys = await read<number>(`return m.doc.shots[2].layers.find((l) => l.type === 'camera').params.position.keys.length;`);
    expect(keys).toBe(2);
  });

  it('пост шота через инспектор: bloom и виньетка', async () => {
    await page.getByRole('button', { name: /^Шот 3$/ }).click();
    const add = page.getByRole('combobox', { name: 'Добавить в пост' });
    await add.selectOption('bloom');
    await add.selectOption('vignette');
    expect(await read<string[]>(`return m.doc.shots[2].post.map((p) => p.type);`)).toEqual(['bloom', 'vignette']);
    await key('Tab');
  });

  it('клип живой: кадры в разные моменты различаются, проект на диске', async () => {
    const frame = async (t: number) => page.evaluate(`(() => { const m = window.__innerlight; m.seek(${t}); m.renderNow(); return document.querySelector('[data-testid=viewport]').toDataURL('image/png'); })()`) as Promise<string>;
    const shots = [await frame(0.3), await frame(2.5), await frame(4.0), await frame(9), await frame(11.5)];
    expect(new Set(shots).size).toBe(shots.length);
    for (const [i, s] of shots.entries()) await fs.writeFile(path.join(out, `manual-${i}.png`), Buffer.from(s.split(',')[1]!, 'base64'));
    await page.screenshot({ path: path.join(out, 'manual-montage.png') });
    await page.evaluate(`window.__innerlight.flush()`);
    const { doc } = await loadProject(dir);
    expect(doc.shots).toHaveLength(3);
    expect(doc.shots.every((s) => s.layers.some((l) => l.type === 'text3d' && l.stack.some((x) => x.type === 'reveal')))).toBe(true);
  });
});
