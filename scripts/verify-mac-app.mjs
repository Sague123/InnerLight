// Проверка готового macOS-приложения (InnerLight.app из DMG) без запуска: печать для CI и для ручной проверки.
//   node scripts/verify-mac-app.mjs <путь/InnerLight.app> <arm64|x64>
// Работает на любой системе (разбирает файлы сам), поэтому ею можно проверять приложение, распакованное из DMG и на Linux.
// Подпись Apple (`codesign --verify --deep --strict`) проверяет scripts/verify-mac-package.sh — это уже только на macOS.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, lstatSync, existsSync, openSync, readSync, closeSync } from 'node:fs';
import path from 'node:path';

const [appArg, wantArg] = process.argv.slice(2);
if (!appArg || !['arm64', 'x64'].includes(wantArg ?? '')) {
  console.error('Использование: node scripts/verify-mac-app.mjs <InnerLight.app> <arm64|x64>');
  process.exit(2);
}
const app = path.resolve(appArg);
const want = wantArg === 'x64' ? 'x86_64' : 'arm64';
const problems = [];
const bad = (m) => problems.push(m);

const CPU = { 0x0100000c: 'arm64', 0x01000007: 'x86_64' };
const MH_MAGIC_64 = 0xfeedfacf, FAT_MAGIC = 0xcafebabe, LC_CODE_SIGNATURE = 0x1d;

/** Для Mach-O: архитектуры и есть ли у каждой подпись (LC_CODE_SIGNATURE); для остальных файлов — null. */
function macho(file) {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(8);
    if (readSync(fd, head, 0, 8, 0) < 8) return null;
    const be = head.readUInt32BE(0), le = head.readUInt32LE(0);
    const slice = (off) => {
      const h = Buffer.alloc(32);
      readSync(fd, h, 0, 32, off);
      if (h.readUInt32LE(0) !== MH_MAGIC_64) return { cpu: 'не 64-бит', signed: false };
      const ncmds = h.readUInt32LE(16), sz = h.readUInt32LE(20);
      const cmds = Buffer.alloc(sz);
      readSync(fd, cmds, 0, sz, off + 32);
      let p = 0, signed = false;
      for (let i = 0; i < ncmds; i++) {
        const cmd = cmds.readUInt32LE(p), size = cmds.readUInt32LE(p + 4);
        if (cmd === LC_CODE_SIGNATURE) signed = true;
        p += size;
      }
      return { cpu: CPU[h.readUInt32LE(4)] ?? `0x${h.readUInt32LE(4).toString(16)}`, signed };
    };
    if (le === MH_MAGIC_64) return [slice(0)];
    if (be === FAT_MAGIC) {
      const n = head.readUInt32BE(4);
      const t = Buffer.alloc(20 * n);
      readSync(fd, t, 0, t.length, 8);
      return Array.from({ length: n }, (_, i) => slice(t.readUInt32BE(20 * i + 8)));
    }
    return null;
  } finally { closeSync(fd); }
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue; // symlink'и фреймворков (Versions/Current) ведут к тем же файлам
    if (st.isDirectory()) yield* walk(p); else yield p;
  }
}

const contents = path.join(app, 'Contents');
if (!existsSync(contents)) { console.error(`Нет ${contents}`); process.exit(2); }

// 1. Печать на самом приложении: без неё macOS на Apple Silicon считает пакет повреждённым
//    («code has no resources but signature indicates they must be present»).
const seal = path.join(contents, '_CodeSignature', 'CodeResources');
if (!existsSync(seal)) bad('Нет Contents/_CodeSignature/CodeResources: приложение не запечатано подписью (electron-builder пропустил подпись?)');

// 2. Info.plist: главный исполняемый файл и хэш app.asar для проверки целостности Electron
const plist = readFileSync(path.join(contents, 'Info.plist'), 'utf8');
const exe = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
const version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
const asarHash = /<key>Resources\/app\.asar<\/key>\s*<dict>[\s\S]*?<key>hash<\/key>\s*<string>([0-9a-f]+)<\/string>/.exec(plist)?.[1];
if (!exe || !existsSync(path.join(contents, 'MacOS', exe))) bad(`Главный исполняемый файл «${exe}» из Info.plist не найден в Contents/MacOS`);
const asar = path.join(contents, 'Resources', 'app.asar');
if (!existsSync(asar)) bad('Нет Contents/Resources/app.asar');
else if (asarHash) {
  const fd = openSync(asar, 'r');
  const h = Buffer.alloc(16);
  readSync(fd, h, 0, 16, 0);
  const len = h.readUInt32LE(12);
  const hdr = Buffer.alloc(len);
  readSync(fd, hdr, 0, len, 16);
  closeSync(fd);
  const got = createHash('sha256').update(hdr).digest('hex');
  if (got !== asarHash) bad(`Хэш заголовка app.asar (${got.slice(0, 12)}…) не совпадает с ElectronAsarIntegrity в Info.plist (${asarHash.slice(0, 12)}…): приложение не запустится`);
}

// 3. Все Mach-O: нужная архитектура и у каждого есть подпись (на Apple Silicon без неё процесс убивается)
let machos = 0;
for (const file of walk(contents)) {
  let m;
  try { m = macho(file); } catch { continue; }
  if (!m) continue;
  machos++;
  const rel = path.relative(app, file);
  for (const s of m) {
    if (s.cpu !== want) bad(`${rel}: архитектура ${s.cpu}, ожидалась ${want}`);
    if (!s.signed) bad(`${rel}: нет подписи (LC_CODE_SIGNATURE)`);
  }
}
if (machos < 10) bad(`Нашлось всего ${machos} исполняемых файлов Mach-O — пакет собран не полностью`);

console.log(`${path.basename(app)} ${version ?? '?'} (${wantArg}): Mach-O проверено ${machos}`);
if (problems.length) {
  console.error(`\nНайдено проблем: ${problems.length}`);
  for (const p of problems) console.error(` ✗ ${p}`);
  process.exit(1);
}
console.log(' ✓ печать, исполняемые файлы, архитектуры и целостность app.asar в порядке');
