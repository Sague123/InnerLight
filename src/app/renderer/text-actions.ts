/** Действия интерфейса над 2D-текстом: пресеты и шрифты. Всё — обычные команды документа одной записью истории. */
import type { FontAssetT, LayerT } from '../../core/schema.js';
import { fontAsset, fontName, fontUses, usedFonts } from '../../core/text/fonts.js';
import { TEXT_PRESETS, textPresetCommands } from '../../core/text/presets.js';
import { TEXT_LAYER } from '../../core/text/specs.js';
import { resolveTime, timeContext } from '../../core/time.js';
import { targetShot } from './actions.js';
import type { AppModel } from './model.js';
import { textFonts, type FontState } from './render/text-fonts.js';

type Start = 'scene' | 'playhead' | 'markers' | 'all';
/** Как применить пресет (выбор в библиотеке; вид, не документ). start: null — по выбранным меткам, а без них от начала. */
export interface TextPresetOpts { start: Start | null; exit: boolean; restyle: boolean }
export const presetStart = (m: AppModel): Start => m.textPreset.start ?? (m.selectedMarkerIds.length ? 'markers' : 'scene');

type Target = { shot: string; layer: LayerT };
/** Выделенный слой 2D-текста — на него ляжет пресет. Метки можно добавить к выделению (Ctrl/Cmd): слой при этом остаётся целью. */
export function selectedText(m: AppModel): Target | null {
  const s = m.selection, all = m.selectedLayers, r = s?.kind === 'layer' ? s : all.length === 1 ? all[0] : undefined;
  const layer = r && m.layerOf(r);
  return r && layer?.type === TEXT_LAYER ? { shot: r.shot, layer } : null;
}
/** Метки человека по порядку; у шота (или клипа с открытой композицией) — только те, что в него попадают. */
export function sceneMarkers(m: AppModel, shot: string | null): string[] {
  const doc = m.doc!, tc = timeContext(doc), s = doc.shots.find((x) => x.id === shot), a = s ? resolveTime(tc, s.start) : 0, b = s ? resolveTime(tc, s.end) : doc.comp.duration;
  return doc.markers.filter((x) => x.kind === 'user').map((x) => ({ id: x.id, t: resolveTime(tc, x.time) })).filter((x) => x.t >= a - 1e-6 && x.t < b).sort((x, y) => x.t - y.t).map((x) => x.id);
}

/** Применить пресет: к выделенному тексту (слова остаются) или новым слоем в открытой сцене. */
export function applyTextPreset(m: AppModel, id: string, target?: Target): boolean {
  const doc = m.doc!, preset = TEXT_PRESETS.find((p) => p.id === id), had = target ?? selectedText(m), comp = m.composition;
  const shot = had?.shot ?? (comp ? m.compositionShot : targetShot(m));
  if (!preset || !shot) { m.toast('Поставь плейхед в шот или выдели его', 'error'); return false; }
  const start = presetStart(m), markers = start === 'markers' ? m.selectedMarkerIds : start === 'all' ? sceneMarkers(m, shot) : [];
  if ((start === 'markers' || start === 'all') && !markers.length) { m.toast(start === 'all' ? 'В этом клипе нет меток' : 'Выдели метки на таймлайне', 'error'); return false; }
  const at = start === 'playhead' ? { s: Math.round(Math.max(0, m.time) * 1e4) / 1e4 } : undefined;
  if (at && !comp) {
    const s = doc.shots.find((x) => x.id === shot)!, tc = timeContext(doc);
    if (at.s < resolveTime(tc, s.start) || at.s >= resolveTime(tc, s.end)) { m.toast('Плейхед стоит вне шота с этим текстом', 'error'); return false; }
  }
  const r = textPresetCommands(doc, id, {
    scene: comp ? `compositions/${comp.id}` : `shots/${shot}`, markers, exit: m.textPreset.exit, restyle: m.textPreset.restyle,
    ...(at ? { at } : {}), ...(had ? { layer: had.layer.id } : {}),
  });
  if (!r) return false;
  if (!r.commands.length) { m.toast(`«${preset.name}» уже стоит в точности так`); return true; }
  if (!m.dispatch(r.commands, `пресет текста: ${preset.name.toLowerCase()}`)) return false;
  if (!had) m.select({ kind: 'layer', shot, id: r.layer });
  if (r.lost) m.toast(`Вместе с прежним пресетом ушли ваши правки внутри него (${r.lost}): ключи и поведения. Свои аниматоры и эффекты на месте.`, 'info', { label: 'Отменить', run: () => m.undo() });
  return true;
}

/* ───────────── Шрифты ───────────── */

/** Положить шрифты в проект; вернуть id первой записи (уже бывшей или новой). then — ещё команды в ту же запись истории. */
function addFonts(m: AppModel, fonts: FontAssetT[], then: (id: string) => unknown[] = () => []): string | null {
  const has = (f: FontAssetT, d = m.doc!) => d.fonts?.find((x) => x.source === f.source && x.family === f.family && x.files.some((a) => f.files.some((b) => a.hash === b.hash)))?.id;
  const first = fonts[0];
  if (!first) return null;
  const fresh = fonts.filter((f) => !f.files.every((x) => m.doc!.fonts?.some((h) => h.source === f.source && h.family === f.family && h.files.some((y) => y.hash === x.hash))));
  const was = has(first);
  if (was) {
    const cmds = [...fresh.map((font) => ({ type: 'add_font', font })), ...then(was)];
    return !cmds.length || m.dispatch(cmds, 'шрифт') ? was : null;
  }
  // запись может слиться с начертаниями той же гарнитуры — её id узнаём после первой команды
  if (!m.dispatch(fresh.map((font) => ({ type: 'add_font', font })), `шрифт ${first.family}`)) return null;
  const id = has(first) ?? null, more = id ? then(id) : [];
  if (more.length) m.dispatch(more, 'шрифт');
  return id;
}

/** Импорт файлов TTF, OTF, TTC (paths — перетащенные; без них — диалог). */
export async function importFonts(m: AppModel, paths?: string[]): Promise<string | null> {
  const dir = m.project?.dir;
  if (!dir) return null;
  const r = await window.innerlight.importFonts(dir, paths);
  if (!r) return null;
  for (const e of r.errors) m.toast(`«${e.name}»: ${e.error}`, 'error');
  const id = addFonts(m, r.fonts);
  if (id) m.toast(`Шрифт в проекте: ${[...new Set(r.fonts.map((f) => f.family))].join(', ')}${r.fonts.every((f) => f.files.some((x) => x.faces.some((a) => a.cyrillic))) ? '' : ' — без кириллицы: русские буквы возьмутся из запасного шрифта'}`);
  return id;
}

/** Взять установленный шрифт: что можно — копируется в проект, остальное — только на этом компьютере. */
export async function useSystemFont(m: AppModel, family: string): Promise<string | null> {
  const dir = m.project?.dir;
  if (!dir) return null;
  let fonts: FontAssetT[];
  try { fonts = await window.innerlight.useSystemFont(dir, family); }
  catch (e) { m.toast(`Шрифт «${family}» не взялся: ${(e as Error).message.replace(/^Error invoking remote method '[^']+': \w*Error: /, '')}`, 'error'); return null; }
  const id = addFonts(m, fonts);
  if (id && fonts.some((f) => f.source === 'local')) m.toast(LOCAL_WARNING(family), 'error');
  return id;
}
export const LOCAL_WARNING = (family: string) => `«${family}» нельзя копировать в проект: он работает только на этом компьютере, на другом тексты покажутся запасным шрифтом.`;

/** Заменить шрифт во всех текстах — один Undo. */
export function replaceFont(m: AppModel, from: string, to: string): boolean {
  const doc = m.doc!, n = new Set(fontUses(doc, from).map((u) => `${u.owner}/${u.layer}`)).size;
  if (!m.dispatch([{ type: 'replace_font', from, to }], `шрифт: ${fontName(doc, from)} → ${fontName(doc, to)}`)) return false;
  m.toast(`«${fontName(doc, from)}» заменён на «${fontName(doc, to)}»: текстов — ${n}`, 'info', { label: 'Отменить', run: () => m.undo() });
  return true;
}
/** Убрать шрифт из проекта; если им что-то набрано — только с заменой. */
export function removeFont(m: AppModel, font: string, replace?: string): boolean {
  const doc = m.doc!, name = fontName(doc, font);
  if (!m.dispatch([{ type: 'remove_font', font, ...(replace ? { replace } : {}) }], `убрать шрифт ${name}`)) return false;
  m.toast(`Шрифт «${name}» убран из проекта`, 'info', { label: 'Отменить', run: () => m.undo() });
  return true;
}

export interface FontIssue { id: string; family: string; state: Exclude<FontState, 'ok' | 'loading'>; uses: number }
/** Использованные шрифты с числом текстов: пересчёт только после правки документа (окно перерисовывается намного чаще). */
let used: { store: unknown; seq: number; list: { id: string; uses: number }[] } | null = null;
function usage(m: AppModel): { id: string; uses: number }[] {
  if (used?.store !== m.store || used?.seq !== m.store!.seq) {
    const doc = m.doc!;
    used = { store: m.store, seq: m.store!.seq, list: [...usedFonts(doc)].map((id) => ({ id, uses: new Set(fontUses(doc, id).map((u) => `${u.owner}/${u.layer}`)).size })) };
  }
  return used.list;
}
/** Шрифты, которыми набраны тексты, но показать их нечем (или на машине другая версия). */
export function fontIssues(m: AppModel): FontIssue[] {
  const doc = m.doc;
  if (!doc) return [];
  textFonts.sync(doc);
  return usage(m).flatMap(({ id, uses }) => {
    const state = textFonts.state(doc, id);
    return state === 'ok' || state === 'loading' ? [] : [{ id, family: fontName(doc, id), state, uses }];
  });
}
/** Использованные шрифты, которых нет в папке проекта: вместе с ней они не переедут. */
export const localFonts = (m: AppModel): string[] => (m.doc ? [...usedFonts(m.doc)].flatMap((id) => { const f = fontAsset(m.doc!, id); return f?.source === 'local' ? [f.family] : []; }) : []);

/** «Найти файл…»: человек показывает файл шрифта — он импортируется и заменяет пропавший везде. */
export async function locateFont(m: AppModel, id: string): Promise<void> {
  const next = await importFonts(m);
  if (next && next !== id) replaceFont(m, id, next);
  textFonts.retry();
  m.renderNow();
  m.changed();
}
