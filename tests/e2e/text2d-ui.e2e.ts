/**
 * «2D-текст» в редакторе: библиотека пресетов, инспектор, правка двойным щелчком (шот и композиция), шрифты — импорт, система,
 * пропажа, замена одним Undo, запрет удаления без замены, перенос папки проекта. Рендер — в text2d-render.e2e.ts.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createProject } from '../../src/core/defaults.js';
import { Store } from '../../src/core/store.js';
import { TEXT_PRESETS } from '../../src/core/text/presets.js';
import { saveProject } from '../../src/node/project-file.js';
import { launch, openTab, out, webglOk } from './launch.js';

let app: ElectronApplication, page: Page, base: string, dir: string, sys: string, gl = true;
const M = <T,>(body: string) => page.evaluate(`(async (m) => { ${body} })(window.__innerlight)`) as Promise<T>;
const until = async (expr: string, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await M<boolean>(`return !!(${expr});`)) return; await page.waitForTimeout(50); }
  throw new Error(`не дождался: ${expr}`);
};
const shot = (name: string) => page.screenshot({ path: path.join(out, name) });
const file = (name: string) => path.join(import.meta.dirname, '..', '..', 'src', 'app', 'renderer', 'font-files', name);
/** Тот же шрифт с другим именем гарнитуры (длина имени та же) и другим правом на встраивание. */
const variant = async (from: string, to: string, fsType: number) => {
  const b = new Uint8Array(await fs.readFile(file('RussoOne-Regular.ttf'))), v = new DataView(b.buffer);
  const utf16 = (s: string) => [...s].flatMap((c) => [0, c.charCodeAt(0)]), latin = (s: string) => [...s].map((c) => c.charCodeAt(0));
  for (const enc of [utf16, latin]) { const a = enc(from), z = enc(to); for (let i = 0; i < b.length - a.length; i++) if (a.every((x, k) => b[i + k] === x)) b.set(z, i); }
  for (let i = 0; i < v.getUint16(4); i++) if (String.fromCharCode(...b.subarray(12 + i * 16, 16 + i * 16)) === 'OS/2') v.setUint16(v.getUint32(12 + i * 16 + 8) + 8, fsType);
  return b;
};
/** Щёлкнуть по месту кадра: пиксели композиции от центра, y вверх. */
const frameAt = async (x: number, y: number) => {
  const r = (await page.getByTestId('viewport').boundingBox())!, w = await M<number>('return (m.composition ?? m.doc.comp).w;');
  return [r.x + r.width / 2 + (x * r.width) / w, r.y + r.height / 2 - (y * r.width) / w] as const;
};
const layers = () => M<{ id: string; type: string; text: string; font: string; stack: { type: string; preset?: string }[] }[]>(`return (m.composition ?? m.doc.shots[0]).layers.map((l) => ({ id: l.id, type: l.type, text: l.params.text?.value, font: l.params.font?.value, stack: l.stack.map((i) => ({ type: i.type, preset: i.preset })) }));`);
const text = async (id = 'text') => (await layers()).find((l) => l.id === id)!;

beforeAll(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight шрифты '));
  dir = path.join(base, 'проект'); sys = path.join(base, 'данные');
  await fs.mkdir(path.join(sys, 'fonts'), { recursive: true });
  await fs.writeFile(path.join(sys, 'fonts', 'open.ttf'), await variant('Russo One', 'Otkry One', 0));
  await fs.writeFile(path.join(sys, 'fonts', 'closed.ttf'), await variant('Russo One', 'Zakry One', 2));
  const st = new Store(createProject({ duration: 6, bpm: 120, fps: 30, w: 1920, h: 1080 }));
  const r = st.dispatch({ author: 'user', commands: [
    { type: 'add_shot', id: 's1', name: 'Шот', start: { s: 0 }, end: { s: 6 } },
    ...[1, 1.7, 2.6].map((s, i) => ({ type: 'add_marker', marker: { id: `mk${i}`, time: { s }, name: `слово ${i + 1}` } })),
  ] as never });
  if (!r.ok) throw new Error(r.error.message);
  await saveProject(dir, st.doc, 0);
  await fs.mkdir(out, { recursive: true });
  process.env.XDG_DATA_HOME = sys;
  ({ app, page } = await launch(dir));
  gl = await webglOk(page);
  await page.waitForFunction('window.__innerlight?.doc?.shots.length === 1');
  await M('m.seek(3);');
}, 90000);
afterAll(async () => { delete process.env.XDG_DATA_HOME; await app?.close(); await fs.rm(base, { recursive: true, force: true }).catch(() => {}); });

describe('библиотека и инспектор', () => {
  it('в разделе «Текст» — слой 2D-текст и 12 пресетов с живыми превью', async () => {
    await openTab(page, 'Библиотека');
    await page.getByRole('group', { name: 'Категории' }).getByRole('button', { name: 'Текст' }).click();
    const names = await page.locator('.tiles .tile .small').allTextContents();
    expect(names).toEqual(expect.arrayContaining(['2D-текст', '3D-текст', ...TEXT_PRESETS.map((p) => p.name)]));
    expect(await page.locator('.tile .thumb.preset').count()).toBe(12);
    await page.waitForFunction(`[...document.querySelectorAll('.thumb.preset canvas')].every((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((x) => x > 60))`, undefined, { timeout: 15000 });
    await shot('text2d-library.png');
  });
  it('слой из библиотеки; пресет ложится на выделенный слой и не трогает слова и вид', async () => {
    await page.locator('.tile', { hasText: '2D-текст' }).click();
    expect((await text()).type).toBe('text2d');
    await page.locator('.param[data-path$="/params/text"] textarea').fill('ТРИ СВОИХ СЛОВА');
    await page.locator('.param[data-path$="/params/size"] input').first().focus();
    expect((await text()).text).toBe('ТРИ СВОИХ СЛОВА');
    const look = await M<string>(`const l = m.doc.shots[0].layers.find((x) => x.id === 'text'); return JSON.stringify(l.params);`);
    // выбранные метки — слова встают на них
    for (const i of [0, 1, 2]) await page.locator('.timeline .marker').nth(i).click({ modifiers: ['ControlOrMeta'], position: { x: 1, y: 4 } });
    expect(await page.getByRole('combobox', { name: 'Начало движения' }).inputValue()).toBe('markers');
    await page.locator('.tile', { hasText: 'Удар словом' }).click();
    const t = await text();
    expect(t.stack.length).toBeGreaterThan(0); expect(t.stack.every((i) => i.preset?.startsWith('text-word-slam-v1/'))).toBe(true);
    expect(await M<string>(`const l = m.doc.shots[0].layers.find((x) => x.id === 'text'); return JSON.stringify(l.params);`)).toBe(look);
    expect(await M<string>(`return m.doc.shots[0].layers.find((x) => x.id === 'text').stack[0].params.markers.value;`)).toBe('mk0,mk1,mk2');
    expect((await layers()).filter((l) => l.type === 'text2d').length).toBe(1);
  });
  it('ручной аниматор и эффект переживают смену пресета; всё отменяется одним Undo', async () => {
    await M(`m.select({ kind: 'layer', shot: 's1', id: 'text' });`);
    await page.getByRole('button', { name: 'Добавить в стек' }).click();
    const names = await page.locator('.picker-pop [role=option]').evaluateAll((e) => e.map((x) => (x as HTMLElement).dataset.value));
    expect(names.sort()).toEqual(['textPulse', 'textRange', 'textStagger', 'textStep', 'textWiggle']);
    await page.locator('.picker-pop [data-value=textWiggle]').click();
    await M(`m.dispatch([{ type: 'add_stack', target: 'shots/s1/layers/text', item: { id: 'myGlow', type: 'glow' } }]);`);
    const before = JSON.stringify((await text()).stack);
    await page.getByRole('combobox', { name: 'Пресет текста' }).selectOption('text-flip-cascade-v1');
    const s = (await text()).stack;
    expect(s.filter((i) => !i.preset).map((i) => i.type)).toEqual(['textWiggle', 'glow']);
    expect(s.some((i) => i.preset?.startsWith('text-flip-cascade-v1/'))).toBe(true); expect(s.some((i) => i.preset?.startsWith('text-word-slam-v1/'))).toBe(false);
    await shot('text2d-inspector.png');
    await M('m.undo();');
    expect(JSON.stringify((await text()).stack)).toBe(before);
  });
});

describe('правка во вьюпорте', () => {
  it('двойной щелчок по тексту в шоте: несколько строк, превью сразу, Esc возвращает, одна запись истории', async () => {
    if (!gl) return;
    await M(`m.dispatch(m.doc.shots[0].layers.find((l) => l.id === 'text').stack.map((i) => ({ type: 'remove_stack', target: 'shots/s1/layers/text', item: i.id })));`);
    const [x, y] = await frameAt(0, 20);
    await page.mouse.dblclick(x, y);
    const box = page.getByRole('textbox', { name: 'Текст слоя' });
    await box.fill('ЧЕРНОВИК');
    expect(await M<string>(`return m.renderDoc.shots[0].layers.find((l) => l.id === 'text').params.text.value;`)).toBe('ЧЕРНОВИК');
    await box.press('Escape');
    expect((await text()).text).toBe('ТРИ СВОИХ СЛОВА');
    expect(await M<string>(`return m.renderDoc.shots[0].layers.find((l) => l.id === 'text').params.text.value;`)).toBe('ТРИ СВОИХ СЛОВА');
    await page.mouse.dblclick(x, y);
    const seq = await M<number>('return m.store.seq;');
    await box.fill('ПЕРВАЯ'); await box.press('Enter'); await box.pressSequentially('*ВТОРАЯ*');
    await shot('text2d-edit.png');
    await box.press('Control+Enter');
    expect((await text()).text).toBe('ПЕРВАЯ\n*ВТОРАЯ*');
    expect(await M<number>('return m.store.seq;')).toBe(seq + 1);
  });
  it('текст с ключами: поле открывает слово этого кадра, правка меняет ключ под плейхедом', async () => {
    if (!gl) return;
    await M(`m.dispatch([{ type: 'set_keys', target: 'shots/s1/layers/text/params/text', keys: [{ time: { s: 0 }, v: 'ДО', ease: 'hold' }, { time: { s: 3 }, v: 'СЕЙЧАС', ease: 'hold' }] }]);`);
    const [x, y] = await frameAt(0, 0);
    await page.mouse.dblclick(x, y);
    const box = page.getByRole('textbox', { name: 'Текст слоя' });
    expect(await box.inputValue()).toBe('СЕЙЧАС');
    await box.fill('НОВЫЙ'); await box.press('Control+Enter');
    expect(await M<string[]>(`return m.doc.shots[0].layers.find((l) => l.id === 'text').params.text.keys.map((k) => k.v);`)).toEqual(['ДО', 'НОВЫЙ']);
    await M('m.undo(); m.undo();');
  });
  it('то же внутри композиции; пресет работает и там', async () => {
    if (!gl) return;
    await M(`m.dispatch([{ type: 'precompose', id: 'cmp', item: 'inst', shot: 's1', layers: ['text'], name: 'Титр' }]); m.switchComposition('cmp');`);
    await until(`m.composition?.id === 'cmp'`);
    await M('m.seek(3);');
    await page.waitForTimeout(300);
    const [x, y] = await frameAt(0, 100);
    await page.mouse.dblclick(x, y);
    const box = page.getByRole('textbox', { name: 'Текст слоя' });
    await box.fill('В ПРЕКОМПЕ'); await box.press('Control+Enter');
    const id = (await layers()).find((l) => l.type === 'text2d')!.id;
    expect((await text(id)).text).toBe('В ПРЕКОМПЕ');
    await page.getByRole('combobox', { name: 'Начало движения' }).selectOption('all');
    await page.locator('.tile', { hasText: 'Караоке по меткам' }).click();
    expect((await text(id)).stack.map((i) => i.preset?.split('/')[0])).toContain('text-karaoke-marks-v1');
    expect(await M<string>(`return m.composition.layers.find((l) => l.type === 'text2d').stack[0].params.markers.value;`)).toBe('mk0,mk1,mk2');
    await shot('text2d-comp.png');
  });
});

describe('шрифты', () => {
  const fontPop = async () => { if (!(await page.getByRole('dialog', { name: 'Шрифты' }).count())) await page.getByRole('button', { name: 'Шрифт', exact: true }).click(); return page.getByRole('dialog', { name: 'Шрифты' }); };
  const state = () => M<Record<string, unknown>[]>('return (m.doc.fonts ?? []).map((f) => ({ id: f.id, family: f.family, source: f.source, file: f.files[0].file }));');
  it('системный, который можно копировать, ложится в проект; запрещённый — только ссылкой и с предупреждением', async () => {
    const pop = await fontPop();
    await pop.locator('[data-system="Zakry One"]').waitFor();
    expect(await pop.locator('[data-system="Zakry One"]').textContent()).toContain('копировать нельзя');
    await shot('text2d-fonts.png');
    await pop.getByRole('button', { name: 'Установленный шрифт Otkry One' }).click();
    await until('m.doc.fonts?.length === 1');
    expect((await state())[0]).toMatchObject({ family: 'Otkry One', source: 'project' });
    expect((await fs.readdir(path.join(dir, 'fonts'))).length).toBe(1);
    await (await fontPop()).getByRole('button', { name: 'Установленный шрифт Zakry One' }).click();
    await until('m.doc.fonts?.length === 2');
    expect((await state())[1]).toMatchObject({ family: 'Zakry One', source: 'local', file: null });
    expect((await fs.readdir(path.join(dir, 'fonts'))).length).toBe(1);
    await page.getByRole('note', { name: 'Шрифт только здесь' }).waitFor();
    // шрифт слоя — тот, что выбран последним, по постоянному id
    const id = (await layers()).find((l) => l.type === 'text2d')!;
    expect(id.font).toBe((await state())[1]!.id);
  });
  it('импорт файла через окно выбора', async () => {
    await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, file('Oswald-wght.ttf'));
    await (await fontPop()).getByRole('button', { name: /Импорт файла/ }).click();
    await until('m.doc.fonts?.length === 3');
    expect((await state())[2]).toMatchObject({ family: 'Oswald', source: 'project' });
  });
  it('используемый шрифт не удаляется без замены; замена и удаление — одна запись Undo', async () => {
    const pop = await fontPop();
    await pop.getByRole('button', { name: 'Убрать из проекта: Oswald' }).click();
    expect((await state()).length).toBe(3);
    await shot('text2d-font-replace.png');
    await pop.getByRole('combobox', { name: 'Заменить на' }).selectOption('bundled:oswald');
    const id = (await layers()).find((l) => l.type === 'text2d')!.id, was = (await text(id)).font;
    await pop.getByRole('button', { name: 'Заменить и убрать' }).click();
    expect((await state()).length).toBe(2); expect((await text(id)).font).toBe('bundled:oswald');
    await M('m.undo();');
    expect((await state()).length).toBe(3); expect((await text(id)).font).toBe(was);
    await page.keyboard.press('Escape');
  });
  it('проект переносится папкой: копия открывается с теми же шрифтами и словами; без шрифта — предупреждение и замена', async () => {
    const local = (await state())[1]!.id as string, id = (await layers()).find((l) => l.type === 'text2d')!.id;
    // второй текст — запрещённым шрифтом
    await M(`m.dispatch([{ type: 'add_local_layer', comp: 'cmp', layer: { id: 'two', type: 'text2d', name: 'Второй', params: { text: 'ДВА', font: '${local}', position: [0, -300, 0] } } }]); await m.flush();`);
    const before = await M<string>('return JSON.stringify(m.doc);'), png = gl ? await page.evaluate('window.__frame(3, 640)') : '';
    await app.close();
    const moved = path.join(base, 'другой компьютер', 'клип');
    await fs.cp(dir, moved, { recursive: true });
    await fs.rename(path.join(sys, 'fonts'), path.join(sys, 'спрятано'));
    ({ app, page } = await launch(moved));
    await page.waitForFunction('window.__innerlight?.doc?.shots.length === 1');
    expect(JSON.parse(await M<string>('return JSON.stringify(m.doc);'))).toEqual(JSON.parse(before));
    await page.getByRole('alert', { name: 'Проблемы со шрифтами' }).waitFor();
    const rows = page.locator('.missing-fonts li');
    expect(await rows.count()).toBe(1); expect(await rows.first().textContent()).toContain('Zakry One');
    await shot('text2d-missing.png');
    await page.getByRole('combobox', { name: 'Замена для Zakry One' }).selectOption('bundled:russo-one');
    await page.getByRole('button', { name: 'Заменить Zakry One' }).click();
    await page.locator('.missing-fonts').waitFor({ state: 'detached' });
    expect(await M<string[]>(`return m.doc.compositions[0].layers.filter((l) => l.type === 'text2d').map((l) => l.params.font.value);`)).toEqual([(JSON.parse(before) as { fonts: { id: string }[] }).fonts[2]!.id, 'bundled:russo-one']);
    if (gl) {
      // запрещённый шрифт — тот же рисунок букв, что у встроенного Russo One: после замены кадр прежний до пикселя
      const now = await page.evaluate('window.__frame(3, 640)');
      const d = await page.evaluate(`(async () => { const load = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
        const [a, b] = [await load(${JSON.stringify(png)}), await load(${JSON.stringify(now)})]; let m = 0; for (let k = 0; k < a.length; k++) m = Math.max(m, Math.abs(a[k] - b[k])); return m; })()`);
      expect(d).toBeLessThanOrEqual(2);
    }
    await M('m.undo();');
    await page.getByRole('alert', { name: 'Проблемы со шрифтами' }).waitFor();
    void id;
  }, 60000);
});
