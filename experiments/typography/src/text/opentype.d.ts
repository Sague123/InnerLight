/** Чего нет в описании движка (src/app/renderer/opentype.d.ts): вариативные шрифты и сборка шрифта (для тестовых OTF). Объявления складываются. */
declare module 'opentype.js' {
  export interface Glyph { path: { commands: PathCommand[] } }
  export interface Font {
    variation?: { getTransform(g: Glyph, coords: Record<string, number>): Glyph };
    tables: { os2?: { sCapHeight?: number }; gvar?: unknown; hvar?: unknown };
    toArrayBuffer(): ArrayBuffer;
  }
}
