import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
it('uses the approved PRISM geometry in both UI and source assets', () => {
  const source = readFileSync('assets/branding/prism.svg', 'utf8');
  const tile = readFileSync('assets/branding/prism-app-icon.svg', 'utf8');
  const ui = readFileSync('src/app/renderer/ui/TopBar.tsx', 'utf8');
  for (const d of ['M20 13H48L81 80H50L20 13Z', 'M77 13H108L79 71 64 40 77 13Z', 'M48 88H109L94 115H35L48 88Z']) {
    expect(source).toContain(d); expect(tile).toContain(d); expect(ui).toContain(d);
  }
  expect(tile).toContain('#0B0D0F'); expect(source).toContain('#E8BB83');
  const png = readFileSync('build/icon.png');
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));
  expect(png.readUInt32BE(16)).toBe(1024); expect(png.readUInt32BE(20)).toBe(1024);
});
