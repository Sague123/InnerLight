/** Описание той части opentype.js, которой пользуются 2D-текст (src/core/text) и объёмный 3D-текст (render/glyphs.ts). */
declare module 'opentype.js' {
  export interface PathCommand { type: 'M' | 'L' | 'C' | 'Q' | 'Z'; x?: number; y?: number; x1?: number; y1?: number; x2?: number; y2?: number }
  export interface Glyph { index: number; advanceWidth?: number; path: { commands: PathCommand[] }; getPath(x: number, y: number, fontSize: number): { commands: PathCommand[] } }
  export interface Font {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    charToGlyph(c: string): Glyph;
    hasChar(c: string): boolean;
    getKerningValue(a: Glyph, b: Glyph): number;
    /** Вариативный шрифт. */
    variation?: { getTransform(g: Glyph, coords: Record<string, number>): Glyph };
    tables: { os2?: { sCapHeight?: number }; gvar?: unknown; hvar?: unknown };
    toArrayBuffer(): ArrayBuffer;
  }
  export function parse(buffer: ArrayBuffer): Font;
  const opentype: { parse: typeof parse };
  export default opentype;
}
