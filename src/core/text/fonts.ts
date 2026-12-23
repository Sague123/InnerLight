/** Шрифты проекта: описания команд (сами команды — font-commands.ts), список для выбора и поиск мест, где шрифт используется. */
import { z } from 'zod';
import { getSpec } from '../registry.js';
import { FontAsset, Id, type FontAssetT, type LayerT, type ProjectDoc } from '../schema.js';
import { BUNDLED_FONTS, bundledFont } from './bundled.js';

const FontRef = z.string().min(1).max(100);
export const FONT_COMMAND_SCHEMAS = [
  /**
   * Добавить шрифт (его проверил и скопировал основной процесс). Новые начертания той же гарнитуры дописываются к ней; то же
   * начертание с другим содержимым — отдельный шрифт: тексты с прежним не меняются. Только человек.
   */
  z.object({ type: z.literal('add_font'), font: FontAsset }).strict(),
  /** Убрать шрифт из проекта. Если он используется — только вместе с заменой (replace). */
  z.object({ type: z.literal('remove_font'), font: Id, replace: FontRef.optional() }).strict(),
  /** Заменить шрифт во всех текстах проекта (значения и ключи) — одна запись истории. */
  z.object({ type: z.literal('replace_font'), from: FontRef, to: FontRef }).strict(),
] as const;
export type FontCommandT = z.infer<(typeof FONT_COMMAND_SCHEMAS)[number]>;
const TYPES = new Set(['add_font', 'remove_font', 'replace_font']);
export const isFontCommand = (cmd: { type: string }): cmd is FontCommandT => TYPES.has(cmd.type);

export const fontAsset = (doc: Pick<ProjectDoc, 'fonts'>, id: string): FontAssetT | undefined => doc.fonts?.find((f) => f.id === id);
/** Имя гарнитуры для человека. */
export const fontName = (doc: Pick<ProjectDoc, 'fonts'>, id: string): string => bundledFont(id)?.family ?? fontAsset(doc, id)?.family ?? id;
/** Все шрифты, которые можно выбрать: встроенные, затем проекта. */
export const fontList = (doc: Pick<ProjectDoc, 'fonts'>): { id: string; family: string; source: 'bundled' | 'project' | 'local'; note: string }[] => [
  ...BUNDLED_FONTS.map((f) => ({ id: f.id, family: f.family, source: 'bundled' as const, note: f.note })),
  ...(doc.fonts ?? []).map((f) => ({ id: f.id, family: f.family, source: f.source, note: f.note })),
];

export interface FontUse { root: 'shots' | 'compositions'; owner: string; layer: string; layerName: string; param: string; /** Само значение, а не только ключи. */ value: boolean; keys: string[] }
/** Где используется шрифт: значения и ключи параметров со ссылкой на шрифт во всех сценах проекта. */
export function fontUses(doc: ProjectDoc, id: string): FontUse[] {
  const out: FontUse[] = [];
  const scan = (root: FontUse['root'], sc: { id: string; layers: LayerT[] }) => {
    for (const l of sc.layers) for (const [param, p] of Object.entries(l.params)) {
      if (getSpec('layer', l.type)?.params[param]?.ref !== 'font') continue;
      const keys = p.keys.filter((k) => k.v === id).map((k) => k.id);
      if (p.value === id || keys.length) out.push({ root, owner: sc.id, layer: l.id, layerName: l.name, param, value: p.value === id, keys });
    }
  };
  for (const s of doc.shots) scan('shots', s);
  for (const c of doc.compositions) scan('compositions', c);
  return out;
}
/** id всех шрифтов, которые нужны текстам проекта. */
export function usedFonts(doc: ProjectDoc): Set<string> {
  const out = new Set<string>();
  for (const sc of [...doc.shots, ...doc.compositions]) for (const l of sc.layers) for (const [name, p] of Object.entries(l.params))
    if (getSpec('layer', l.type)?.params[name]?.ref === 'font') for (const v of [p.value, ...p.keys.map((k) => k.v)]) out.add(String(v));
  return out;
}
