/** Пересчитать эталон геометрии (после намеренной правки раскладки, аниматоров или пресетов). */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { goldenGeometry } from '../src/demo/golden.js';
import { buildReel } from '../src/demo/reel.js';
import { bundledBook } from '../src/node/bundled-fonts.js';
import { HERE } from '../src/node/bundle.js';

const file = path.join(HERE, 'tests', 'golden', 'geometry.json');
await fs.mkdir(path.dirname(file), { recursive: true });
await fs.writeFile(file, JSON.stringify(goldenGeometry(buildReel(), await bundledBook()), null, 2) + '\n');
console.log(file);
