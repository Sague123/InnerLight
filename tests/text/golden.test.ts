/**
 * Геометрия всех пресетов — одна и та же на Windows, macOS и Linux: отпечатки букв (место, контур, цвет, прозрачность) по 6 моментов.
 * Намеренная правка пресета: UPDATE_GOLDEN=1 npx vitest run tests/text/golden.test.ts
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { geometryHash } from '../../src/core/text/geometry.js';
import { TEXT_PRESETS, textPresetCommands } from '../../src/core/text/presets.js';
import { frame, project, run, type Cmd } from './kit.js';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'golden.json');
const TIMES = [2.05, 2.4, 3.04, 4.1, 5.55, 7.8];

it('геометрия 12 пресетов совпадает с записанной', async () => {
  const now = Object.fromEntries(TEXT_PRESETS.map((p) => {
    const s = project();
    run(s, [3, 4, 5, 6].map((t, i) => ({ type: 'add_marker', marker: { id: `m${i + 1}`, time: { s: t } } })));
    run(s, textPresetCommands(s.doc, p.id, { scene: 'shots/s1', layer: 't1', markers: ['m1', 'm2', 'm3', 'm4'], restyle: true, text: p.sample, exit: true })!.commands as Cmd[]);
    return [p.id, TIMES.map((t) => geometryHash(frame(s.doc, t)))];
  }));
  if (process.env.UPDATE_GOLDEN) await fs.writeFile(FILE, `${JSON.stringify(now, null, 1)}\n`);
  expect(now).toEqual(JSON.parse(await fs.readFile(FILE, 'utf8')));
});
