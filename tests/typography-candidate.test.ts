/** Типографика вместе с цветовой приёмкой и HLAE: проект v4 → 2D-текст со своим шрифтом и пресетом FX старой версии → сохранение и открытие. */
import { promises as fs } from 'node:fs';
import { expect, it } from 'vitest';
import { FX_PRESET_VERSION, normalizeUserFxPreset } from '../src/core/effect-presets.js';
import { legacyKeyColorToScreen } from '../src/core/keying/color.js';
import type { ProjectDoc } from '../src/core/schema.js';
import { Store } from '../src/core/store.js';
import { textPresetCommands } from '../src/core/text/presets.js';
import { importFont, readProjectFont } from '../src/node/fonts.js';
import { openProject, saveProject } from '../src/node/project-file.js';
import { fontFile, run } from './text/kit.js';
import { oldProject } from './v4-projects.js';

/** Документ без добавленного текста, шрифтов и пометок «кто правил». */
const without = (doc: ProjectDoc) => { const d = structuredClone(doc); delete d.fonts; const { meta: _, ...rest } = d; for (const s of [...d.shots, ...d.compositions]) s.layers = s.layers.filter((l) => l.type !== 'text2d'); return rest; };

it.each(['hlae', 'keyed'] as const)('проект v4 «%s»: текст, шрифт и пресет FX добавлены, остальное не тронуто и после второго открытия', async (name) => {
  const dir = await oldProject(name, false), { doc, seq } = await openProject(dir), s = new Store(doc, { seq } as never), was = structuredClone(doc);
  const comp = doc.compositions[0]!.id, scenes = [`shots/${doc.shots[0]!.id}`, `compositions/${comp}`], shot = doc.shots.find((x) => !x.comp);
  const [font] = await importFont(dir, fontFile('Oswald-wght.ttf'));
  run(s, [{ type: 'add_font', font: font! }]);
  const fx = normalizeUserFxPreset({ id: 'my', name: 'Мой ключ', items: [{ type: 'chromaKey', params: { keyColor: '#00A33C' } }, { type: 'glow', params: {} }] })!;
  expect(fx).toMatchObject({ version: FX_PRESET_VERSION, keyColorEncoding: 'screen' });
  for (const scene of shot ? scenes : scenes.slice(1)) {
    const r = textPresetCommands(s.doc, 'text-word-slam-v1', { scene })!, at = `${scene}/layers/${r.layer}`;
    run(s, r.commands as never);
    run(s, [{ type: 'set_param', target: `${at}/params/font`, value: font!.id }, ...fx.items.map((item) => ({ type: 'add_stack', target: at, item }))]);
    // повторный пресет текста чужих эффектов не трогает
    const other = textPresetCommands(s.doc, 'text-cinema-tracking-v1', { scene, layer: r.layer })!;
    run(s, other.commands as never);
    const [kind, id] = scene.split('/'), layer = (kind === 'shots' ? s.doc.shots : s.doc.compositions).find((x) => x.id === id)!.layers.find((l) => l.id === r.layer)!;
    expect(layer.params.font!.value).toBe(font!.id);
    expect(layer.stack.filter((i) => !i.preset).map((i) => i.type)).toEqual(['chromaKey', 'glow']);
    expect(layer.stack.find((i) => i.type === 'chromaKey')!.params.keyColor!.value).toBe(legacyKeyColorToScreen('#00A33C'));
  }
  expect(without(s.doc)).toEqual(without(was));
  await saveProject(dir, s.doc, s.seq);
  const again = await openProject(dir);
  expect(again).toMatchObject({ upgradedFrom: null, warnings: [] });
  expect(again.doc).toEqual(s.doc);
  expect((await readProjectFont(dir, again.doc.fonts![0]!.files[0]!.file!))!.length).toBeGreaterThan(1000);
  await fs.rm(dir, { recursive: true, force: true });
});
