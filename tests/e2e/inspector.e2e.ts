/**
 * Инспектор по референсу: контекст «Главная › Шот › Слой», плотная сетка подпись · значения · ромб,
 * кривая под параметром (общие ключи с graph editor, один Undo), локальное меню, эффект-карточка,
 * карточка клипа и громкость в дБ. Три снимка приёмки — в test-results/inspector-*.png.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeWav } from '../../src/core/analysis/wav.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out } from './launch.js';

let app: ElectronApplication, page: Page, dir: string, other: string;
const SCALE = 'shots/a/layers/title/params/scale';
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const keysOf = () => M<{ id: string; time: { beat?: number; s?: number }; v: number; ease: string }[]>(`return structuredClone(m.doc.shots[0].layers.find((l) => l.id === 'title').params.scale.keys);`);
const panel = () => page.locator('[data-panel="inspector"]');
const row = (name: string) => page.locator(`[data-path="${name}"]`);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
/** Снимок инспектора: только правая панель, как её видит человек. */
async function snap(name: string) {
  const b = (await panel().boundingBox())!;
  await page.screenshot({ path: path.join(out, `${name}.png`), clip: b });
}
async function dragBy(loc: Locator, dx: number, dy: number) {
  const b = (await loc.boundingBox())!;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
  await page.mouse.up();
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight inspector '));
  other = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight other '));
  await fs.mkdir(path.join(dir, 'media'));
  const sr = 48000, s = new Float32Array(sr);
  for (let i = 0; i < 48; i++) s[Math.round(0.25 * sr) + i] = i % 2 ? -0.9 : 0.9;
  await fs.writeFile(path.join(dir, 'media', 'click.wav'), encodeWav([s], sr));
  await fs.writeFile(path.join(other, 'short.wav'), encodeWav([new Float32Array(sr / 4)], sr)); // 0.25 с — короче окна клипа
  const st = demoStore();
  const r = st.dispatch({ author: 'user', commands: [
    // масштаб заголовка: 100 % → 320 % → 100 %, как кривая скорости в референсе
    { type: 'set_keys', target: SCALE, keys: [{ time: { beat: 0 }, v: 1, ease: 'ease' }, { time: { beat: 4 }, v: 3.2, ease: 'ease' }, { time: { beat: 8 }, v: 1 }] },
    { type: 'add_audio', clip: { id: 'clip1', name: 'click.wav', file: 'media/click.wav', role: 'sfx', offset: 0, dur: 0.8 } },
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  // INNERLIGHT_2X=1 — снимки в двойном масштабе (медленно: программный WebGL); окно большое, чтобы инспектор влез целиком
  ({ app, page } = await launch(dir, process.env.INNERLIGHT_2X ? ['--force-device-scale-factor=2'] : []));
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setSize(1500, 1180); });
  await page.waitForTimeout(400);
  await M(`m.setWorkspace('Сцена'); m.select({ kind: 'layer', shot: 'a', id: 'title' }); m.seek(2);`);
  await page.waitForTimeout(300);
});

afterAll(async () => {
  await app?.close();
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(other, { recursive: true, force: true }).catch(() => {});
});

describe('контекст и «Главная»', () => {
  it('слой: «Главная › Шот › Слой»; клик по шагу поднимает выше, «Главная» — на главную', async () => {
    const nav = page.getByRole('navigation', { name: 'Контекст инспектора' });
    expect(norm(await nav.innerText())).toMatch(/^Главная › Вступление › Заголовок/);
    await nav.getByRole('button', { name: 'Вступление' }).click();
    expect(norm(await nav.innerText())).toMatch(/^Главная › Вступление/);
    expect(await M<string>(`return m.selection.kind;`)).toBe('shot');
    await nav.getByRole('button', { name: 'Главная' }).click();
    expect(await M<unknown>(`return m.selection;`)).toBeNull();
    for (const name of ['Ширина', 'Высота', 'FPS', 'Длина клипа', 'Вход отрезка', 'Выход отрезка']) expect(await page.getByRole('spinbutton', { name }).count()).toBe(1);
    expect(await M<number>(`return m.doc.comp.w;`)).toBe(await page.getByRole('spinbutton', { name: 'Ширина' }).inputValue().then(Number));
  });

  it('вход и выход правятся на «Главной», «Весь клип» снимает отрезок, всё откатывается', async () => {
    const f = async (label: string, v: string) => { const el = page.getByRole('spinbutton', { name: label }); await el.fill(v); await el.press('Enter'); };
    await f('Вход отрезка', '1');
    await f('Выход отрезка', '3');
    expect(await M<unknown>(`return m.doc.comp.range;`)).toEqual({ in: { s: 1 }, out: { s: 3 } });
    await page.getByRole('button', { name: 'Весь клип' }).click();
    expect(await M<unknown>(`return m.doc.comp.range ?? null;`)).toBeNull();
    await M(`m.undo(); m.undo(); m.undo();`);
    expect(await M<unknown>(`return m.doc.comp.range ?? null;`)).toBeNull();
  });

  it('дорожка карточку в инспекторе не открывает — остаётся «Главная»', async () => {
    await M(`m.select({ kind: 'audioTrack', id: m.doc.audioTracks[0].id });`);
    const nav = page.getByRole('navigation', { name: 'Контекст инспектора' });
    expect(norm(await nav.innerText())).toMatch(/^Главная/);
    expect(await page.getByRole('spinbutton', { name: 'FPS' }).count()).toBe(1);
    expect(await page.getByRole('textbox', { name: 'Имя дорожки' }).count()).toBe(0);
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
  });
});

describe('поля', () => {
  it('число тянется мышью за само поле: одна запись истории, Esc-ввод и Enter тоже работают', async () => {
    const size = page.getByRole('spinbutton', { name: 'Кегль' });
    expect(await size.inputValue()).toBe('0.42');
    await dragBy(size, 30, 0);
    const v = await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.size.value;`);
    expect(v).toBeGreaterThan(0.6);
    expect(v).toBeLessThan(0.8);
    await M(`m.undo();`); // одной отменой — обратно
    expect(await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.size.value;`)).toBe(0.42);
    await size.fill('0.5');
    await size.press('Enter');
    expect(await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.size.value;`)).toBe(0.5);
    await M(`m.undo();`);
  });

  it('щелчок без движения не двигает значение, а ставит курсор в поле', async () => {
    const size = page.getByRole('spinbutton', { name: 'Кегль' });
    const b = (await size.boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    expect(await page.evaluate(`document.activeElement?.getAttribute('aria-label')`)).toBe('Кегль');
    expect(await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.size.value;`)).toBe(0.42);
    await page.keyboard.press('Escape');
    await page.evaluate(`document.activeElement?.blur()`);
  });

  it('связь X/Y: пока оси связаны, правка одной двигает вторую пропорционально; отвязал — каждая сама', async () => {
    await M(`m.dispatch([{ type: 'set_param', target: 'shots/a/layers/key/params/kind', value: 'area' }]); m.select({ kind: 'layer', shot: 'a', id: 'key' });`);
    await page.getByRole('button', { name: /Все параметры/ }).click();
    const sz = () => M<number[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'key').params.size?.value ?? [1, 1];`);
    const fill = async (label: string, v: string) => { const el = page.getByRole('spinbutton', { name: label }); await el.fill(v); await el.press('Enter'); };
    await fill('Размер (area) X', '2');
    expect(await sz()).toEqual([2, 2]);
    await page.getByRole('button', { name: 'Связать оси: Размер (area)' }).click();
    await fill('Размер (area) X', '3');
    expect(await sz()).toEqual([3, 2]);
    await page.getByRole('button', { name: 'Связать оси: Размер (area)' }).click();
    await fill('Размер (area) Y', '4'); // связали снова: 3:2 → 6:4
    expect(await sz()).toEqual([6, 4]);
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
  });

  it('прозрачность и масштаб — в процентах, документ хранит доли', async () => {
    await M(`m.select({ kind: 'layer', shot: 'a', id: 'dissolve' });`);
    await page.getByRole('button', { name: /Все параметры/ }).click();
    const op = page.getByRole('spinbutton', { name: 'Прозрачность' });
    expect(await op.inputValue()).toBe('100');
    await op.fill('50');
    await op.press('Enter');
    // без ключей значение пишется в документ как доля: 50 % → 0.5
    expect(await M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'dissolve').params.opacity.value;`)).toBe(0.5);
    await M(`m.undo(); m.select({ kind: 'layer', shot: 'a', id: 'title' });`);
  });
});

describe('кривая под параметром', () => {
  it('без ключей — графика нет, значок недоступен; пункт «Показать кривую» недоступен', async () => {
    const size = row('shots/a/layers/title/params/size');
    expect(await size.getByRole('button', { name: 'Показать кривую: Кегль' }).isDisabled()).toBe(true);
    expect(await size.locator('.pcurve').count()).toBe(0);
    await size.getByRole('button', { name: 'Меню параметра Кегль' }).click();
    expect(await page.getByRole('menuitem', { name: 'Показать кривую' }).isDisabled()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await page.getByRole('menu').count()).toBe(0);
  });

  it('локальное меню у строки: «Поставить ключ», «Показать кривую», «Сбросить»', async () => {
    await M(`m.seek(1);`); // между ключами
    const r = row(SCALE);
    await r.getByRole('button', { name: 'Меню параметра Масштаб' }).click();
    const menu = page.getByRole('menu', { name: 'Меню: Масштаб' });
    await menu.waitFor();
    for (const name of ['Поставить ключ', 'Показать кривую', 'Сбросить']) expect(await menu.getByRole('menuitem', { name }).count()).toBe(1);
    // рядом со строкой и в пределах панели, а не по центру окна
    const mb = (await menu.boundingBox())!, rb = (await r.boundingBox())!, pb = (await panel().boundingBox())!;
    expect(mb.x).toBeGreaterThanOrEqual(pb.x);
    expect(mb.x + mb.width).toBeLessThanOrEqual(pb.x + pb.width + 1);
    expect(Math.min(Math.abs(mb.y - (rb.y + rb.height)), Math.abs(mb.y + mb.height - rb.y))).toBeLessThan(24);
    await menu.getByRole('menuitem', { name: 'Показать кривую' }).click();
    expect(await page.getByRole('menu').count()).toBe(0);
    expect(await r.locator('.pcurve').count()).toBe(1);
    await M(`m.seek(2);`);
  });

  it('кривая раскрывается под строкой и сворачивается обратно в одну строку (значком графика)', async () => {
    const r = row(SCALE);
    expect(await r.locator('.prow').count()).toBe(1);
    await r.getByRole('button', { name: 'Свернуть кривую: Масштаб' }).click();
    expect(await r.locator('.pcurve').count()).toBe(0);
    expect(await r.locator('.prow').count()).toBe(1);
    await r.getByRole('button', { name: 'Показать кривую: Масштаб' }).click();
    const cb = (await r.locator('.pcurve').boundingBox())!, rb = (await r.locator('.prow').boundingBox())!;
    expect(cb.y).toBeGreaterThanOrEqual(rb.y + rb.height - 1); // график — под строкой параметра
    expect(await r.locator('.pcurve').getByRole('button', { name: /Ключ на кривой/ }).count()).toBe(3);
    await page.waitForTimeout(200);
    await snap('inspector-1-curve');
  });

  it('снимок 2: локальное меню открыто у строки', async () => {
    await M(`m.seek(1);`);
    await row(SCALE).getByRole('button', { name: 'Меню параметра Масштаб' }).click();
    await page.getByRole('menu', { name: 'Меню: Масштаб' }).waitFor();
    await page.waitForTimeout(150);
    await snap('inspector-2-menu');
    await page.keyboard.press('Escape');
    await M(`m.seek(2);`);
  });

  it('ключ тянется по кривой в инспекторе: одна запись истории — одна отмена', async () => {
    const before = await keysOf();
    const key = row(SCALE).locator('.pcurve').getByRole('button', { name: /Ключ на кривой/ }).nth(1);
    await dragBy(key, 26, -14);
    const after = await keysOf();
    expect(after[1]!.v).toBeGreaterThan(before[1]!.v); // выше по значению
    expect(after[1]!.time.beat!).toBeGreaterThan(before[1]!.time.beat!); // правее по времени, привязка к долям сохранилась
    expect(after[0]).toEqual(before[0]);
    await M(`m.undo();`);
    expect(await keysOf()).toEqual(before);
    await M(`m.redo();`);
    expect(await keysOf()).toEqual(after);
  });

  it('graph editor открывается на том же параметре и показывает те же ключи; правка в нём видна в инспекторе, откат — одним Undo', async () => {
    const r = row(SCALE);
    await r.getByRole('button', { name: 'Открыть график: Масштаб' }).click();
    expect(await M<unknown>(`return [m.mode, m.graphOpen, m.graphPath];`)).toEqual(['scene', true, SCALE]);
    const gk = page.getByRole('button', { name: /Ключ на графике/ });
    await gk.nth(1).waitFor();
    expect(await gk.count()).toBe(3);
    const before = await keysOf();
    await dragBy(gk.nth(1), 0, -24);
    const after = await keysOf();
    expect(after[1]!.v).toBeGreaterThan(before[1]!.v);
    // инспектор читает те же ключи: подпись ключа на его кривой — новое значение
    const label = await r.locator('.pcurve').getByRole('button', { name: /Ключ на кривой/ }).nth(1).locator('title').textContent();
    expect(label).toContain(`${Math.round(after[1]!.v * 100)}%`);
    await M(`m.undo();`);
    expect(await keysOf()).toEqual(before);
    const label2 = await r.locator('.pcurve').getByRole('button', { name: /Ключ на кривой/ }).nth(1).locator('title').textContent();
    expect(label2).toContain(`${Math.round(before[1]!.v * 100)}%`);
  });

  it('выделение ключа общее: клик по ключу в инспекторе подсвечивает его в graph editor', async () => {
    await r_click();
    const sel = await M<{ path: string; id: string }[]>(`return m.selectedKeys;`);
    expect(sel.length).toBe(1);
    expect(sel[0]!.path).toBe(SCALE);
    expect(await page.getByRole('button', { name: /Ключ на графике/ }).evaluateAll((els) => els.filter((e) => e.getAttribute('aria-pressed') === 'true').length)).toBe(1);
    async function r_click() { await row(SCALE).locator('.pcurve').getByRole('button', { name: /Ключ на кривой/ }).nth(2).click({ force: true }); }
  });

  it('двойной клик по пустому месту кривой — новый ключ, Delete — убрать; каждое одной отменой', async () => {
    const n0 = (await keysOf()).length;
    const svg = row(SCALE).getByRole('img', { name: 'График: Масштаб' });
    const b = (await svg.boundingBox())!;
    await page.mouse.dblclick(b.x + b.width * 0.78, b.y + b.height * 0.5);
    expect((await keysOf()).length).toBe(n0 + 1);
    await page.keyboard.press('Delete');
    expect((await keysOf()).length).toBe(n0);
    await M(`m.undo(); m.undo();`);
    expect((await keysOf()).length).toBe(n0);
    await M(`if (m.graphOpen) m.dock.toggle('graph');`);
  });
  it('«Сбросить» у анимированного параметра просит второго щелчка и откатывается одним Undo', async () => {
    const keys = () => M<number>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.scale?.keys.length ?? 0;`);
    const n = await keys();
    expect(n).toBeGreaterThan(0);
    await row(SCALE).getByRole('button', { name: 'Меню параметра Масштаб' }).click();
    const item = page.getByRole('menuitem', { name: /^(Сбросить|Убрать ключи)/ });
    await item.click();
    expect(await keys()).toBe(n); // первый щелчок только предупреждает
    expect(await item.textContent()).toMatch(/ключи \(\d+\)/);
    await item.click();
    expect(await keys()).toBe(0);
    await M(`m.undo();`);
    expect(await keys()).toBe(n);
  });
  it('«Сбросить»: в подтверждении только то, что есть у параметра (выражение, поведения); без них — сразу', async () => {
    const T = 'shots/a/layers/title/params/';
    const param = (n: string) => M<{ value: unknown; keys: unknown[]; expr?: string; behaviors: unknown[] } | null>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').params.${n} ?? null;`);
    const open = async (n: string, label: string) => { await row(T + n).getByRole('button', { name: `Меню параметра ${label}` }).click(); return page.getByRole('menuitem', { name: /^(Сбросить|Убрать )/ }); };
    // без ключей, выражения и поведений — сброс сразу, без подтверждения
    await M(`m.dispatch([{ type: 'set_param', target: '${T}size', value: 0.5 }]);`);
    let item = await open('size', 'Кегль');
    expect(await item.textContent()).toBe('Сбросить');
    await item.click();
    expect(await param('size')).toBeNull();
    await M(`m.undo();`);
    // выражение + поведение, без ключей
    await M(`m.dispatch([{ type: 'set_expr', target: '${T}size', expr: 'value * 1.25' }, { type: 'add_behavior', target: '${T}size', behavior: { type: 'trigger', params: { source: 'beat', amount: 0.1, mode: 'add', release: 0.2 } } }]);`);
    const before = await param('size');
    item = await open('size', 'Кегль');
    await item.click();
    expect(await param('size')).toEqual(before); // первый щелчок документ не меняет
    const text = (await item.textContent())!;
    expect(text).toContain('выражение');
    expect(text).toContain('поведения (1)');
    expect(text).not.toContain('ключи');
    await item.click();
    expect(await param('size')).toBeNull();
    await M(`m.undo();`);
    expect(await param('size')).toEqual(before); // один Undo возвращает всё
    await M(`m.undo(); m.undo();`); // пачка «выражение + поведение», затем исходная правка кегля
  });
});

describe('эффекты', () => {
  it('«+ Эффект» — маленькая панель рядом с кнопкой; новый эффект раскрыт сразу, у трёх параметров нет поиска', async () => {
    const btn = page.getByRole('button', { name: 'Добавить эффект: Заголовок' });
    await btn.scrollIntoViewIfNeeded();
    await btn.click();
    const pop = page.locator('.picker-pop');
    await pop.waitFor();
    const bb = (await btn.boundingBox())!, pb = (await pop.boundingBox())!;
    expect(pb.width).toBeLessThan(300); // не окно во весь экран
    expect(Math.abs(pb.x + pb.width - (bb.x + bb.width))).toBeLessThan(40); // правым краем у кнопки
    expect(await page.getByRole('dialog', { name: 'Эффекты' }).count()).toBe(0);
    const before = await M<string[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.map((i) => i.type);`);
    await pop.getByRole('searchbox').fill('аберр');
    await pop.getByRole('option', { name: 'Хром. аберрация' }).click();
    expect(await M<string[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.map((i) => i.type);`)).toEqual([...before, 'chromatic']);
    const card = page.locator('[data-item=chromatic]');
    await card.scrollIntoViewIfNeeded();
    expect(await card.locator('.fxbody').count()).toBe(1); // раскрыт сразу
    expect(await card.getByRole('spinbutton').count()).toBeGreaterThanOrEqual(3); // Сила и две оси центра
    expect(await card.getByRole('searchbox', { name: 'Найти параметр' }).count()).toBe(0);
    // прежние эффекты остаются свёрнутыми
    expect(await page.locator('[data-item=glow] .fxbody').count()).toBe(0);
    // название слева, переключатель и сворачивание справа
    const n = (await card.locator('.fxname').boundingBox())!, sw = (await card.getByRole('switch').boundingBox())!, ch = (await card.getByRole('button', { name: /^(Свернуть|Развернуть): / }).boundingBox())!;
    expect(n.x).toBeLessThan(sw.x);
    expect(sw.x).toBeLessThan(ch.x);
    await M(`m.seek(2);`);
    await page.evaluate(`(() => { const p = document.querySelector('.panel.right'); p.scrollTop = p.scrollHeight; })()`);
    await page.waitForTimeout(250);
    await snap('inspector-3-new-effect');
  });

  it('выключение эффекта и сворачивание независимы; выключение откатывается', async () => {
    const card = page.locator('[data-item=chromatic]');
    const enabled = () => M<boolean>(`return m.doc.shots[0].layers.find((l) => l.id === 'title').stack.find((i) => i.type === 'chromatic').enabled;`);
    const sw = card.getByRole('switch', { name: 'Включён: Хром. аберрация' });
    expect(await sw.getAttribute('aria-checked')).toBe('true');
    // свернули — эффект работает по-прежнему
    await card.getByRole('button', { name: 'Свернуть: Хром. аберрация' }).click();
    expect(await card.locator('.fxbody').count()).toBe(0);
    expect(await enabled()).toBe(true);
    expect(await sw.getAttribute('aria-checked')).toBe('true');
    // выключили — карточка не раскрылась и не свернулась сама
    await sw.click();
    expect(await enabled()).toBe(false);
    expect(await sw.getAttribute('aria-checked')).toBe('false');
    expect(await card.locator('.fxbody').count()).toBe(0);
    await card.getByRole('button', { name: 'Развернуть: Хром. аберрация' }).click();
    expect(await card.locator('.fxbody').count()).toBe(1);
    expect(await enabled()).toBe(false); // развернули — всё ещё выключен
    await M(`m.undo();`);
    expect(await enabled()).toBe(true);
    expect(await sw.getAttribute('aria-checked')).toBe('true');
  });

  it('у слоя с десятью и более параметрами — поиск по параметрам, он находит и скрытые «Все параметры»', async () => {
    const search = panel().getByRole('searchbox', { name: 'Найти параметр' });
    expect(await search.count()).toBe(1);
    await search.fill('фаск');
    expect(await page.locator('[data-path$="/params/bevel"]').count()).toBe(0); // у плоского текста фаски нет вовсе
    await search.fill('кегл');
    expect(await page.locator('[data-path$="/params/size"]').count()).toBe(1);
    expect(await page.locator('[data-path$="/params/color"]').count()).toBe(0);
    await search.fill('');
  });
});

describe('клип с файлом', () => {
  it('карточка: формат · частота · каналы · длина, «Показать в …» и «Заменить» рядом; громкость в дБ', async () => {
    await app.evaluate(({ shell }) => { (globalThis as unknown as { __shown: string[] }).__shown = []; (shell as unknown as { showItemInFolder: (p: string) => void }).showItemInFolder = (p) => { (globalThis as unknown as { __shown: string[] }).__shown.push(p); }; });
    await M(`m.select({ kind: 'audio', id: 'clip1' });`);
    const nav = page.getByRole('navigation', { name: 'Контекст инспектора' });
    expect(norm(await nav.innerText())).toMatch(/^Главная › click\.wav/);
    expect(norm(await panel().locator('.cline').innerText())).toBe('WAV · 48 кГц · моно · 0:01');
    const show = panel().getByRole('button', { name: /^Показать в / }), rep = panel().getByRole('button', { name: 'Заменить' });
    const a = (await show.boundingBox())!, b = (await rep.boundingBox())!;
    expect(Math.abs(a.y - b.y)).toBeLessThan(2); // в одной строке
    await show.click();
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __shown: string[] }).__shown.at(-1) ?? '')).toContain(path.join('media', 'click.wav'));
    // громкость — в дБ; в документе множитель
    const gain = page.getByRole('spinbutton', { name: 'Громкость' });
    expect(await gain.inputValue()).toBe('0');
    await gain.fill('-6'); await gain.press('Enter');
    expect(await M<number>(`return m.doc.audio[0].gain;`)).toBeCloseTo(0.5012, 3);
    await gain.fill('-60'); await gain.press('Enter');
    expect(await M<number>(`return m.doc.audio[0].gain;`)).toBe(0);
    await M(`m.undo(); m.undo();`);
    expect(await M<number>(`return m.doc.audio[0].gain;`)).toBe(1);
  });

  it('замена файла: клип остаётся, окно подгоняется под короткий файл, одна отмена возвращает прежний файл', async () => {
    const st = () => M<{ file: string; name: string; dur: number | null }>(`const c = m.doc.audio[0]; return { file: c.file, name: c.name, dur: c.dur };`);
    expect((await st()).file).toBe('media/click.wav');
    await M(`await m.replaceAudioFile('clip1', [${JSON.stringify(path.join(other, 'short.wav'))}]);`);
    const after = await st();
    expect(after.file).toBe('media/short.wav');
    expect(after.name).toBe('short.wav');
    expect(after.dur).toBeCloseTo(0.25, 2);
    await M(`m.undo();`);
    expect(await st()).toEqual({ file: 'media/click.wav', name: 'click.wav', dur: 0.8 });
  });

  it('настройки дорожки — внутри карточки клипа (громкость в дБ, solo, порядок)', async () => {
    await page.getByRole('button', { name: /^Дорожка «/ }).click();
    expect(await page.getByRole('textbox', { name: 'Имя дорожки' }).count()).toBe(1);
    const g = page.getByRole('spinbutton', { name: 'Громкость дорожки' });
    await g.fill('-12'); await g.press('Enter');
    expect(await M<number>(`return m.doc.audioTracks[0].gain;`)).toBeCloseTo(0.2512, 3);
    await M(`m.undo();`);
  });
});

