/** Старые проекты v4 (сделаны прежним кодом): записи HLAE и ключи открываются, сохраняются и не пересчитываются дважды. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hexToRgb, keyerToScreen, rgbToHex } from '../src/core/keying/color.js';
import { applyPatches } from '../src/core/patch.js';
import type { ProjectDoc } from '../src/core/schema.js';
import { secondInputStatusAt } from '../src/core/second-input.js';
import { Store } from '../src/core/store.js';
import { Autosaver, loadProject, openProject } from '../src/node/project-file.js';
import { oldProject } from './v4-projects.js';

const onScreen = (hex: string) => rgbToHex(keyerToScreen(hexToRgb(hex)));
const read = (dir: string, f: string) => fs.readFile(path.join(dir, f), 'utf8');
/** Все keyColor документа по порядку. */
const keyColors = (x: unknown, out: string[] = []): string[] => {
  if (Array.isArray(x)) for (const y of x) keyColors(y, out);
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { if (k === 'keyColor') out.push((v as { value: string }).value); else keyColors(v, out); }
  return out;
};
/** Что было на диске: project.json с дописанным журналом, без миграции. */
async function raw(dir: string) {
  const doc = JSON.parse(await read(dir, 'project.json')).doc as ProjectDoc;
  for (const line of (await read(dir, 'journal.jsonl')).trim().split('\n')) applyPatches(doc, JSON.parse(line).patches);
  return doc;
}
/** Документ без версии и цвета ключей — всё остальное миграция менять не должна. */
const rest = (doc: ProjectDoc) => { const d = structuredClone(doc) as { version?: number }; delete d.version; return JSON.parse(JSON.stringify(d, (k, v) => (k === 'keyColor' ? null : v))); };

describe.each([['hlae', ['#7B7B7B']], ['keyed', ['#00A33C', '#00A33C', '#00A33C', '#00B140']]] as const)('проект v4 «%s»', (name, keys) => {
  it('открывается как v5: журнал дописан, цвет ключа пересчитан один раз, остальное не тронуто; прежний файл рядом', async () => {
    const dir = await oldProject(name, false), before = await read(dir, 'project.json'), was = await raw(dir);
    expect(was.version).toBe(4);
    expect(keyColors(was)).toEqual(keys);
    const open = await openProject(dir);
    expect(open).toMatchObject({ upgradedFrom: 4, replayed: 1 });
    expect(open.doc.version).toBe(5);
    expect(keyColors(open.doc)).toEqual(keys.map(onScreen));
    expect(open.warnings.join()).toContain(`цвет ключа (${keys.length})`);
    expect(rest(open.doc)).toEqual(rest(was));
    expect(await read(dir, 'project.v4.json.bak')).toBe(before);

    // повторное открытие и правка с автосохранением: второго пересчёта и новой копии нет
    const again = await openProject(dir);
    expect(again).toMatchObject({ upgradedFrom: null, replayed: 0, warnings: [] });
    expect(again.doc).toEqual(open.doc);
    const store = new Store(again.doc, { seq: again.seq } as never), save = new Autosaver(store, dir, 5);
    expect(store.dispatch({ author: 'user', commands: [{ type: 'set_comp', duration: 5 }] as never }).ok).toBe(true);
    await save.dispose();
    const third = await loadProject(dir);
    expect(third.doc.comp.duration).toBe(5);
    expect(keyColors(third.doc)).toEqual(keys.map(onScreen));
    expect((await fs.readdir(dir)).filter((f) => f.endsWith('.bak'))).toEqual(['project.v4.json.bak']);
    expect(await read(dir, 'project.v4.json.bak')).toBe(before);
    await fs.rm(dir, { recursive: true, force: true });
  });
});

it('поля записи HLAE на месте: трек камеры, последовательность, глубина, время, синхронизация, опора и ссылки', async () => {
  const dir = await oldProject('hlae'), { doc } = await openProject(dir);
  const comp = doc.compositions[0]!, media = (id: string | null) => doc.media.find((m) => `media:${m.id}` === id)!;
  expect(comp.sync).toMatchObject({ phase: 'center' });
  expect(comp.layers.some((l) => l.id === comp.sync!.display)).toBe(true);
  const cam = media(comp.layers.find((l) => l.type === 'camera')!.source);
  expect(cam).toMatchObject({ kind: 'camtrack', cam: { fovMode: expect.any(String) }, timing: { origin: 'cam-time' } });
  const depthLayer = comp.layers.find((l) => l.params.role?.value === 'depth')!, depth = media(depthLayer.source);
  expect(depth).toMatchObject({ kind: 'sequence', seq: { format: 'exr', missing: [47] }, depth: { mode: 'radial', modeSource: 'user', scaleSource: 'user' } });
  expect(comp.layers.find((l) => l.id === 'dot')!.parent).toBe('anchor');
  for (const l of comp.layers) for (const i of l.stack) if (i.type === 'hlaeOcclusion' || i.type === 'hlaePair') expect(secondInputStatusAt(doc, `compositions/${comp.id}/layers/${l.id}/stack/${i.id}`), `${l.id}/${i.type}`).toBe('ok');
  expect(comp.layers.flatMap((l) => l.stack).filter((i) => i.type === 'hlaePair').length).toBe(2);
  await fs.rm(dir, { recursive: true, force: true });
});
