/**
 * Команды шрифтов проекта. Компилируются в обычные патчи, поэтому Undo отдельный не нужен.
 * Файлы на диске не трогаются: удаление шрифта из проекта должно отменяться.
 */
import { CommandError, compOf, shotOf, type CompileCtx, type Compiled } from '../commands.js';
import type { Patch, Path } from '../patch.js';
import type { FontAssetT, ProjectDoc } from '../schema.js';
import { bundledFont } from './bundled.js';
import { fontAsset, fontUses, type FontCommandT } from './fonts.js';

const P = (...segs: (string | number)[]): Path => segs.map(String);
const faceKey = (f: FontAssetT['files'][number]['faces'][number]) => `${f.wght ? 'var' : f.weight}|${f.italic}|${f.style.toLowerCase()}`;

function replacePatches(doc: ProjectDoc, from: string, to: string): Patch[] {
  if (from === to) throw new CommandError('empty', 'это тот же шрифт');
  if (!bundledFont(to) && !fontAsset(doc, to)) throw new CommandError('not_found', `шрифта «${to}» нет ни среди встроенных, ни в проекте`);
  return fontUses(doc, from).flatMap((u) => {
    // замкнутая дорожка: шот менять нельзя
    if (u.root === 'shots') shotOf(doc, u.owner); else compOf(doc, u.owner);
    const base = P(u.root, u.owner, 'layers', u.layer, 'params', u.param);
    return [
      ...(u.value ? [{ op: 'set' as const, path: [...base, 'value'], value: to }] : []),
      ...u.keys.map((k) => ({ op: 'set' as const, path: [...base, 'keys', k, 'v'], value: to })),
    ];
  });
}

export function compileFont(doc: ProjectDoc, cmd: FontCommandT, ctx: CompileCtx): Compiled {
  if (cmd.type === 'replace_font') {
    const patches = replacePatches(doc, cmd.from, cmd.to);
    if (!patches.length) throw new CommandError('empty', 'этим шрифтом ничего не набрано');
    return { patches, touched: [...new Set(patches.map((p) => p.path.slice(0, 6).join('/')))], where: { global: true } };
  }
  if (ctx.author === 'claude') throw new CommandError('not_granted', 'шрифты добавляет и убирает человек — бери id из list_fonts');
  if (cmd.type === 'remove_font') {
    const index = (doc.fonts ?? []).findIndex((f) => f.id === cmd.font);
    if (index < 0) throw new CommandError('not_found', `в проекте нет шрифта «${cmd.font}»`);
    const uses = fontUses(doc, cmd.font), name = doc.fonts![index]!.family;
    if (uses.length && !cmd.replace) throw new CommandError('conflict', `«${name}» используют тексты (${uses.length}): ${[...new Set(uses.map((u) => u.layerName))].slice(0, 3).join(', ')}. Выбери замену — тогда шрифт можно убрать`);
    const patches = uses.length ? replacePatches(doc, cmd.font, cmd.replace!) : [];
    patches.push(doc.fonts!.length === 1 ? { op: 'unset', path: P('fonts') } : { op: 'remove', path: P('fonts'), index });
    return { patches, touched: patches.slice(0, -1).map((p) => p.path.slice(0, 6).join('/')), where: { global: true } };
  }
  const { font } = cmd, have = doc.fonts ?? [];
  const known = new Set(have.filter((f) => f.source === font.source && f.family === font.family).flatMap((f) => f.files.map((x) => x.hash)));
  const fresh = font.files.filter((f) => !known.has(f.hash));
  if (!fresh.length) throw new CommandError('conflict', `«${font.family}» уже в проекте`);
  const same = have.find((f) => f.source === font.source && f.family === font.family && !fresh.some((x) => x.faces.some((a) => f.files.some((y) => y.faces.some((b) => faceKey(a) === faceKey(b))))));
  if (same) return { patches: [{ op: 'set', path: P('fonts', same.id, 'files'), value: [...same.files, ...fresh] }], touched: [], where: { global: true } };
  if (have.some((f) => f.id === font.id)) throw new CommandError('conflict', `шрифт с id «${font.id}» уже есть`);
  const value: FontAssetT = { ...font, files: fresh };
  return { patches: [doc.fonts ? { op: 'insert', path: P('fonts'), index: have.length, value } : { op: 'set', path: P('fonts'), value: [value] }], touched: [], created: [`fonts/${font.id}`], where: { global: true } };
}
