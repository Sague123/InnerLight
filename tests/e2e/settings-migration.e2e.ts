/**
 * Обновление со старой версии: окно раньше грузилось из file://, теперь — из app://innerlight. localStorage привязан
 * к origin, поэтому настройки окна (последний экспорт, магнит, «Новый проект») один раз переносятся в новый origin.
 * Раскладка и пространства — в файле настроек (ui.json), проект — в своей папке: им переезд не нужен, но проверяем,
 * что новая версия их не трогает.
 *
 * Старая версия — настоящая сборка до окон панелей (file://): папка с package.json и dist/ в INNERLIGHT_OLD_APP
 * (например, git worktree от 7bfa718 или 6e00729 + node scripts/build-app.mjs). Без неё тест пропускается.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, it } from 'vitest';
import { legacyKeyColorToScreen } from '../../src/core/keying/color.js';
import { saveProject } from '../../src/node/project-file.js';
import { demoStore } from './demo-project.js';
import { launch, out } from './launch.js';

const OLD = process.env.INNERLIGHT_OLD_APP;
const gl = process.platform === 'darwin' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const measure: Record<string, unknown> = {};
const apps: ElectronApplication[] = [];
const M = <T,>(page: Page, fn: string) => page.evaluate(`(async (m) => { ${fn} })(window.__innerlight)`) as Promise<T>;
const KEYS = ['innerlight.export', 'innerlight.snap', 'innerlight.newProject'];
const storage = (page: Page) => page.evaluate((keys) => Object.fromEntries([...keys, 'чужой.ключ'].map((k) => [k, localStorage.getItem(k)])), KEYS);

/** Хэши всех файлов папки проекта (относительный путь → sha256). */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const res: Record<string, string> = {};
  const walk = async (d: string) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else res[path.relative(dir, p).split(path.sep).join('/')] = createHash('sha256').update(await fs.readFile(p)).digest('hex');
    }
  };
  await walk(dir);
  return res;
}

async function launchOld(dir: string, userData: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as unknown as string,
    args: [OLD!, ...gl, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, INNERLIGHT_OPEN: dir, INNERLIGHT_USER_DATA: userData },
  });
  apps.push(app);
  const page = await app.firstWindow();
  await page.waitForSelector('.app', { timeout: 30000 });
  return { app, page };
}

afterAll(async () => {
  for (const a of apps) await a.close().catch(() => undefined);
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, 'settings-migration-measure.json'), JSON.stringify(measure, null, 2));
});

describe.skipIf(!OLD)('обновление со старой версии (file:// → app://innerlight)', () => {
  it('настройки окна переезжают один раз, чужие ключи — нет; раскладка и проект не меняются', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight переезд проект '));
    const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'innerlight-ud-migrate-'));
    // старая сборка читает формат v4; в демо нет цветов ключа, поэтому v4 и v5 отличаются только номером
    await saveProject(dir, { ...demoStore().doc, version: 4 } as never, 0);

    // 1. старая версия: правка проекта, раскладка, настройки окна
    const old = await launchOld(dir, userData);
    expect(old.page.url()).toMatch(/^file:\/\//);
    await M(old.page, `m.dispatch([{ type: 'set_param', target: 'shots/a/layers/title/params/size', value: 0.91 }], 'кегль'); m.dock.open('graph'); await m.flush();`);
    const values = {
      'innerlight.export': JSON.stringify({ format: 'png', scale: 0.5, mb: 1, shutter: 180 }),
      'innerlight.snap': JSON.stringify({ ...(await M<object>(old.page, 'return m.snapCfg;')), beats: false }),
      'innerlight.newProject': JSON.stringify({ fps: 25, w: 1080, h: 1920 }),
      'чужой.ключ': 'не переносить',
    };
    await old.page.evaluate((v) => { for (const [k, x] of Object.entries(v)) localStorage.setItem(k, x); }, values);
    // свой пресет старой версии (лежит в ui.json): цвет ключа — ещё в значениях цепочки, без номера формата
    await M(old.page, `m.saveFxPreset('Мой ключ', [{ type: 'chromaKey', params: { keyColor: '#00A33C', tolerance: 0.2 } }, { type: 'glow', params: {} }]);`);
    await old.page.waitForTimeout(800); // раскладка пишется в ui.json с задержкой
    const oldDoc = await M<string>(old.page, 'return JSON.stringify(m.doc);');
    const oldIds = await M<string[]>(old.page, 'return m.dock.ids().sort();');
    await old.app.close();
    const projectBefore = await snapshot(dir);
    const prefsBefore = JSON.parse(await fs.readFile(path.join(userData, 'ui.json'), 'utf8')) as Record<string, unknown>;
    expect(prefsBefore.appOrigin).toBeUndefined();

    // 2. новая версия с теми же папками
    let { app, page } = await launch(dir, userData);
    apps.push(app);
    expect(page.url()).toBe('app://innerlight/index.html');
    await expect.poll(() => M<boolean>(page, 'return !!(m.doc && m.dock && m.dock.ids().length);')).toBe(true);
    const got = await storage(page);
    measure.migrated = got;
    for (const k of KEYS) expect(got[k], k).toBe(values[k as keyof typeof values]);
    expect(got['чужой.ключ']).toBeNull();
    expect(JSON.stringify(await M<object>(page, 'return m.snapCfg;'))).toBe(values['innerlight.snap']);
    // размер экспорта — тот же, что выбирали в старой версии (формат диалог берёт из настроек проекта)
    await M(page, 'm.exportOpen = true; m.changed();');
    await expect.poll(() => page.getByRole('combobox', { name: 'Размер' }).inputValue()).toBe('0.5');
    await M(page, 'm.exportOpen = false; m.changed();');
    // свой пресет: цвет ключа пересчитан и сразу сохранён с пометкой формата
    const preset = async () => (JSON.parse(await fs.readFile(path.join(userData, 'ui.json'), 'utf8')) as { fxPresets: { version?: number }[] }).fxPresets;
    expect((prefsBefore.fxPresets as { version?: number }[])[0]!.version).toBeUndefined();
    await expect.poll(async () => (await preset())[0]!.version).toBe(2);
    const presets = await preset();
    expect(presets).toEqual([{ id: expect.any(String), name: 'Мой ключ', version: 2, keyColorEncoding: 'screen', items: [{ type: 'chromaKey', params: { keyColor: legacyKeyColorToScreen('#00A33C'), tolerance: 0.2 } }, { type: 'glow', params: {} }] }]);
    // проект и раскладка — без изменений (кроме номера формата: v4 → v5)
    expect(JSON.parse(await M<string>(page, 'return JSON.stringify(m.doc);'))).toEqual({ ...JSON.parse(oldDoc), version: 5 });
    expect(await M<string[]>(page, 'return m.dock.ids().sort();')).toEqual(oldIds);
    const prefsAfter = JSON.parse(await fs.readFile(path.join(userData, 'ui.json'), 'utf8')) as Record<string, unknown>;
    expect(prefsAfter.appOrigin).toBe('app');
    expect(prefsAfter.workspaces).toEqual(prefsBefore.workspaces);
    // новая правка настроек в новой версии; закрыли без правок проекта
    await page.evaluate(() => localStorage.setItem('innerlight.export', JSON.stringify({ format: 'mp4', scale: 1, mb: 1, shutter: 180 })));
    await app.close();
    const projectAfter = await snapshot(dir);
    measure.projectFiles = { before: Object.keys(projectBefore).length, after: Object.keys(projectAfter).length, changed: Object.keys(projectBefore).filter((k) => projectBefore[k] !== projectAfter[k]) };
    // открыть старый проект — значит один раз перевести project.json в v5; прежний файл лежит рядом байт в байт, остальное не тронуто
    const BAK = 'project.v4.json.bak';
    expect(projectAfter[BAK]).toBe(projectBefore['project.json']);
    const rest = ({ 'project.json': _p, 'journal.jsonl': _j, [BAK]: _b, ...x }: Record<string, string>) => x;
    expect(rest(projectAfter)).toEqual(rest(projectBefore));

    // 3. повторный запуск: перенос не повторяется и не затирает новое значение старым
    ({ app, page } = await launch(dir, userData));
    apps.push(app);
    expect(JSON.parse((await storage(page))['innerlight.export']!).format).toBe('mp4');
    await page.waitForTimeout(800);
    expect(await preset()).toEqual(presets); // второй раз цвет пресета не пересчитывается
    await app.close();
    expect(await snapshot(dir)).toEqual(projectAfter); // проект уже v5: второй раз его не переписывают

    // 4. и обратно: старая версия v5 не читает, но открывает тот же проект из резервной копии
    await fs.copyFile(path.join(dir, BAK), path.join(dir, 'project.json'));
    const back = await launchOld(dir, userData);
    expect(await M<string>(back.page, 'return JSON.stringify(m.doc);')).toBe(oldDoc);
    await back.app.close();
    await fs.rm(dir, { recursive: true, force: true });
  }, 240000);
});
