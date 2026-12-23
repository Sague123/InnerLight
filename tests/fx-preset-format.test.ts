import { describe, expect, it } from 'vitest';
import { BASE_FX_PRESETS, exportFxPresetJson, FX_PRESET_VERSION, importFxPresetJson, listBuiltInFxPresets, makeUserFxPreset, normalizeUserFxPreset, normalizeUserFxPresets } from '../src/core/effect-presets.js';
import { hexToRgb, keyerToScreen, legacyKeyColorToScreen, rgbToHex } from '../src/core/keying/color.js';

const legacyV1 = () => ({ id: 'my-a', name: 'Зелёный фон', version: 1, items: [
  { type: 'chromaKey', params: { keyColor: '#00A33C', tolerance: 0.2 } },
  { type: 'colorKey', params: { keyColor: '#808080' } },
  { type: 'grade', params: { saturation: 0.5, keyColor: '#123456' } },          // не ключ: поле с таким именем не трогаем
] });

describe('пользовательский пресет: кодировка keyColor в версионированном JSON', () => {
  it('текущая версия 2; встроенные пресеты помечены screen', () => {
    expect(FX_PRESET_VERSION).toBe(2);
    for (const p of listBuiltInFxPresets()) { expect(p.version).toBe(2); expect(p.keyColorEncoding).toBe('screen'); }
    expect(BASE_FX_PRESETS.chromaKey!.length).toBeGreaterThan(0);
  });
  it('старый пресет (версия 1, поля нет) = legacy: цвет переводится один раз, пометка screen', () => {
    const raw = legacyV1(), before = structuredClone(raw);
    const p = normalizeUserFxPreset(raw)!;
    expect(raw).toEqual(before);                                                  // вход не изменён
    expect(p.version).toBe(2); expect(p.keyColorEncoding).toBe('screen');
    expect(p.items[0]!.params.keyColor).toBe(legacyKeyColorToScreen('#00A33C'));
    expect(p.items[0]!.params.keyColor).toBe(rgbToHex(keyerToScreen(hexToRgb('#00A33C'))));
    expect(p.items[1]!.params.keyColor).toBe(legacyKeyColorToScreen('#808080'));
    expect(p.items[0]!.params.tolerance).toBe(0.2);
    expect(p.items[2]!.params).toEqual({ saturation: 0.5, keyColor: '#123456' });
  });
  it('явный legacy тоже конвертируется один раз; screen не конвертируется повторно', () => {
    const explicit = normalizeUserFxPreset({ ...legacyV1(), version: 2, keyColorEncoding: 'legacy' })!;
    expect(explicit.items[0]!.params.keyColor).toBe(legacyKeyColorToScreen('#00A33C'));
    const screen = normalizeUserFxPreset({ ...legacyV1(), version: 2, keyColorEncoding: 'screen' })!;
    expect(screen.items[0]!.params.keyColor).toBe('#00A33C');                    // новый — как есть
    expect(screen.keyColorEncoding).toBe('screen');
  });
  it('round-trip: импорт legacy → экспорт → импорт → то же; ещё круг — снова то же', () => {
    const first = normalizeUserFxPreset(legacyV1())!;
    const json = exportFxPresetJson(first);
    expect(JSON.parse(json)).toMatchObject({ version: 2, keyColorEncoding: 'screen' });
    const second = importFxPresetJson(json)![0]!;
    expect(second).toEqual(first);
    const third = importFxPresetJson(exportFxPresetJson(second))![0]!;
    expect(third).toEqual(first);
    expect(third.items[0]!.params.keyColor).toBe(legacyKeyColorToScreen('#00A33C'));   // а не двойное преобразование
  });
  it('новый пресет пользователя: сохранён как screen и не меняется при загрузке', () => {
    const p = makeUserFxPreset('my-b', 'Мой', [{ type: 'chromaKey', params: { keyColor: '#00B140' } }]);
    expect(p.keyColorEncoding).toBe('screen');
    const { presets, changed } = normalizeUserFxPresets([p]);
    expect(changed).toBe(false);
    expect(presets[0]!.items[0]!.params.keyColor).toBe('#00B140');
  });
  it('настройки: пачка старых пресетов → переведены и помечены changed, повторная загрузка ничего не меняет', () => {
    const a = normalizeUserFxPresets([legacyV1(), { id: 'bad' }, makeUserFxPreset('c', 'C', [{ type: 'despill', params: { keyColor: '#00B140' } }])]);
    expect(a.changed).toBe(true);
    expect(a.presets.map((p) => p.id)).toEqual(['my-a', 'c']);
    const b = normalizeUserFxPresets(a.presets);
    expect(b.changed).toBe(false);
    expect(b.presets).toEqual(a.presets);
    expect(normalizeUserFxPresets(undefined)).toEqual({ presets: [], changed: false });
  });
  it('неизвестная кодировка и битый JSON отвергаются', () => {
    expect(normalizeUserFxPreset({ ...legacyV1(), keyColorEncoding: 'display' })).toBeNull();
    expect(normalizeUserFxPreset({ ...legacyV1(), version: 3 })).toBeNull();
    expect(importFxPresetJson('{не json')).toBeNull();
    expect(importFxPresetJson(JSON.stringify([legacyV1(), { id: 1 }]))).toBeNull();
  });
});
