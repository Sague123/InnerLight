import { isAutoMarker } from './marker-ops.js';
import { TIME_PRESETS, timePresetCommands } from './time-presets.js';
import { KEY_OPERATIONS } from './keys-edit.js';
/**
 * Все действия окна — с id, названием и биндами из keybindings.json. Их используют клавиатура и палитра Mod+K
 * (а позже — Claude через MCP). Действие меняет проект только через команды модели.
 */
import { rangeOf } from '../../core/range.js';
import { getSpec, listSpecs } from '../../core/registry.js';
import binds from './keybindings.json';
import type { AppModel } from './model.js';
import { addLayerCommands, LOCAL_TYPES, newComposition, starterParams } from './params.js';
import { resolveTime, timeContext } from '../../core/time.js';
import { clampZoom, shotSpans } from './timeline-math.js';
import { PANELS } from './panels.js';
import { isParticleLayer } from './particles/editor-state.js';

/** Где показывают контекстное меню: по объекту под курсором или по пустому месту панели. */
export type MenuTarget = 'shot' | 'audio' | 'marker' | 'audioTrack' | 'videoTrack' | 'layer' | 'key' | 'timeline' | 'sceneTimeline' | 'layers' | 'viewport';

/**
 * Что показать в меню каждого места: id действий (те же, что у палитры Mod+K и клавиш), '-' — разделитель.
 * Показывается только то, что сейчас доступно (`when`), поэтому у клипа — действия клипа, а не весь список.
 */
export const MENUS: Record<MenuTarget, string[]> = {
  shot: ['shot.open', 'comp.open', 'shot.split', 'range.shot', '-', 'comp.precompose', '-', 'claude.mark', '-', 'edit.delete'],
  audio: ['shot.split', 'audio.analyze', 'audio.mute', '-', 'comp.precompose', '-', 'edit.delete'],
  marker: ['marker.seek', '-', 'marker.removeAutoSelected', 'marker.removeAuto', '-', 'edit.delete'],
  audioTrack: ['audio.analyze', '-', 'track.addVideo', 'track.addAudio', '-', 'edit.delete'],
  videoTrack: ['shot.add', 'shot.add2', '-', 'track.addVideo', 'track.addAudio', '-', 'track.deleteVideo'],
  layer: ['comp.open', 'comp.precompose', '-', 'layer.duplicate', 'layer.enable', 'layer.hide', 'layer.solo', 'particles.open', '-', 'claude.mark', '-', 'edit.delete'],
  key: ['keys.copy', 'keys.cut', 'keys.paste', '-', 'keys.selectAll', '-', 'edit.delete'],
  timeline: ['marker.add', 'shot.add', 'shot.add2', '-', 'comp.precompose', '-', 'track.addVideo', 'track.addAudio', '-', 'select.all', 'select.invert', '-', 'audio.import', 'media.import', 'hlae.import'],
  sceneTimeline: ['comp.precompose', '-', 'keys.paste', 'key.add', '-', 'select.all', 'select.invert'],
  layers: ['select.all', 'select.invert', '-', 'media.import'],
  viewport: ['select.all', 'select.invert', '-', 'view.grid', 'view.safe', 'gizmo.translate', 'gizmo.rotate'],
};

export interface Action { id: string; label: string; group: string; keys: string[]; when?: (m: AppModel) => boolean; run: (m: AppModel) => void }

const KEYS = binds as unknown as Record<string, string[]>;
const scene = (m: AppModel) => m.mode === 'scene';
function timePresetTarget(m: AppModel): string | null {
  const s = m.selection;
  if (s?.kind === 'shot') return `shots/${s.id}`;
  if (s?.kind === 'layer' && ['media', 'comp'].includes(m.layerOf(s)?.type ?? '')) return m.layerPath(s.shot, s.id);
  return null;
}
/** Композиция под выделением: клип-экземпляр на монтаже или слой «Композиция». */
function selectedComp(m: AppModel): string | null {
  const s = m.selection;
  if (s?.kind === 'layer') return m.nestedOf(m.layerOf(s));
  const id = s?.kind === 'shot' && !m.activeComposition ? m.doc?.shots.find((x) => x.id === s.id)?.comp : null;
  return id && m.doc?.compositions.some((c) => c.id === id) ? id : null;
}
const hasShot = (m: AppModel) => !!m.doc?.shots.length;

/**
 * Шот для действий: выделенный (или шот выделенного слоя), если плейхед в нём; иначе — шот под плейхедом;
 * если под плейхедом шота нет — выделенный.
 */
export function targetShot(m: AppModel): string | null {
  const s = m.selection;
  const sel = s?.kind === 'shot' ? s.id : s?.kind === 'layer' ? s.shot : null;
  const here = m.shotHere()?.shot.id ?? null;
  return here ?? sel;
}

function base(): Omit<Action, 'keys'>[] {
  return [
    { id: 'play.toggle', label: 'Воспроизвести / пауза', group: 'Плеер', run: (m) => m.toggle() },
    { id: 'play.play', label: 'Воспроизвести', group: 'Плеер', run: (m) => m.play() },
    { id: 'play.stop', label: 'Стоп', group: 'Плеер', when: (m) => !(m.mode === 'scene' && m.pilotPane !== null), run: (m) => m.pause() },
    { id: 'play.backBar', label: 'Назад на такт', group: 'Плеер', run: (m) => m.stepBeat(-(m.doc?.grid.beatsPerBar ?? 4)) },
    { id: 'time.start', label: 'В начало', group: 'Плеер', run: (m) => m.seek(0) },
    { id: 'time.nextFrame', label: 'Кадр вперёд', group: 'Плеер', run: (m) => m.step(1) },
    { id: 'time.prevFrame', label: 'Кадр назад', group: 'Плеер', run: (m) => m.step(-1) },
    { id: 'time.nextBeat', label: 'Доля вперёд', group: 'Плеер', run: (m) => m.stepBeat(1) },
    { id: 'time.prevBeat', label: 'Доля назад', group: 'Плеер', run: (m) => m.stepBeat(-1) },
    { id: 'mode.toggle', label: 'Переключить рабочее пространство', group: 'Рабочее пространство', run: (m) => m.setMode(m.mode === 'montage' ? 'scene' : 'montage') },
    { id: 'mode.montage', label: 'Рабочее пространство «Монтаж»', group: 'Рабочее пространство', run: (m) => m.setMode('montage') },
    { id: 'mode.scene', label: 'Рабочее пространство «Сцена»', group: 'Рабочее пространство', run: (m) => m.setMode('scene') },
    { id: 'palette.open', label: 'Поиск действий и параметров', group: 'Окно', run: (m) => { m.paletteOpen = true; m.changed(); } },
    { id: 'export.open', label: 'Экспорт видео…', group: 'Окно', run: (m) => { m.exportOpen = true; m.changed(); } },
    { id: 'shot.add', label: 'Добавить шот (1 такт)', group: 'Монтаж', run: (m) => m.addShot(1) },
    { id: 'shot.add2', label: 'Добавить шот (2 такта)', group: 'Монтаж', run: (m) => m.addShot(2) },
    { id: 'shot.split', label: 'Разрезать шот или выделенный аудиоклип', group: 'Монтаж', when: (m) => hasShot(m) || m.selection?.kind === 'audio', run: (m) => m.splitShot() },
    { id: 'track.addVideo', label: 'Добавить видеодорожку', group: 'Монтаж', run: (m) => m.addVideoTrack() },
    { id: 'track.addAudio', label: 'Добавить аудиодорожку', group: 'Монтаж', run: (m) => m.addAudioTrack() },
    { id: 'track.deleteVideo', label: 'Удалить видеодорожку', group: 'Монтаж', when: (m) => m.selection?.kind === 'videoTrack' && (m.doc?.videoTracks.length ?? 0) > 1, run: (m) => m.deleteSelection() },
    { id: 'marker.add', label: 'Поставить метку', group: 'Монтаж', run: (m) => m.addMarker() },
    { id: 'range.in', label: 'Вход отрезка в плейхед', group: 'Отрезок', run: (m) => m.setRangeEdge('in') },
    { id: 'range.out', label: 'Выход отрезка в плейхед', group: 'Отрезок', run: (m) => m.setRangeEdge('out') },
    { id: 'range.shot', label: 'Отрезок по шоту', group: 'Отрезок', when: (m) => !!targetShot(m), run: (m) => m.rangeFromShot(targetShot(m)!) },
    { id: 'range.clear', label: 'Убрать отрезок', group: 'Отрезок', when: (m) => !!m.doc?.comp.range, run: (m) => m.clearRange() },
    { id: 'range.play', label: 'Играть отрезок с начала', group: 'Отрезок', when: (m) => !!m.doc?.comp.range, run: (m) => { const r = rangeOf(m.doc!); if (r) { m.pause(); m.seek(r.a); m.play(); } } },
    { id: 'grid.tap', label: 'Tap tempo', group: 'Сетка', run: (m) => m.tap() },
    { id: 'audio.import', label: 'Добавить аудио…', group: 'Монтаж', run: (m) => void m.importAudio() },
    { id: 'media.import', label: 'Добавить медиа (фото, GIF, видео)…', group: 'Монтаж', run: (m) => void m.importMedia() },
    // запись HLAE (CS2): проходы, глубина, трек камеры — одной 3D-композицией; файлы записи только читаются
    { id: 'hlae.import', label: 'Импорт → HLAE Take…', group: 'Монтаж', run: (m) => void m.openHlaeImport() },
    { id: 'hlae.depthPick', label: 'HLAE: точка по глубине (Depth Pick)', group: 'Монтаж', run: (m) => m.startHlaePick('depth') },
    { id: 'hlae.triangulate', label: 'HLAE: точка по нескольким кадрам (триангуляция)', group: 'Монтаж', run: (m) => m.startHlaePick('tri') },
    { id: 'media.collect', label: 'Собрать файлы в проект', group: 'Проект', run: (m) => void m.collectFiles() },
    { id: 'audio.analyze', label: 'Анализ выделенной дорожки', group: 'Монтаж', when: (m) => m.selection?.kind === 'audio', run: (m) => { if (m.selection?.kind === 'audio') void m.analyze(m.selection.id); } },
    { id: 'edit.delete', label: 'Удалить выделенное', group: 'Правка', run: (m) => m.deleteSelected() },
    { id: 'shot.open', label: 'Открыть шот в «Сцене»', group: 'Монтаж', when: (m) => m.selection?.kind === 'shot', run: (m) => {
      const s = m.selection;
      const span = s?.kind === 'shot' && m.doc ? shotSpans(m.doc).find((x) => x.shot.id === s.id) : undefined;
      if (span && !(m.time >= span.start && m.time < span.end)) m.seek(span.start);
      m.setMode('scene');
    } },
    { id: 'comp.precompose', label: 'Создать прекомпозицию', group: 'Композиции', when: (m) => m.precomposeTarget() !== null, run: (m) => { m.precompose(); } },
    { id: 'comp.open', label: 'Открыть композицию во вкладке', group: 'Композиции', when: (m) => selectedComp(m) !== null, run: (m) => m.switchComposition(selectedComp(m)) },
    { id: 'claude.mark', label: 'Пометить для Claude / снять пометку', group: 'Claude', when: (m) => !m.activeComposition && (m.selection?.kind === 'shot' || m.selection?.kind === 'layer'), run: (m) => {
      for (const r of m.selectedObjects) {
        if (r.kind === 'shot') m.claude.toggleMark(`shots/${r.id}`);
        else if (r.kind === 'layer') m.claude.toggleMark(`shots/${r.shot}/layers/${r.id}`);
      }
    } },
    { id: 'audio.mute', label: 'Выключить / включить звук клипа', group: 'Монтаж', when: (m) => m.selectedObjects.some((r) => r.kind === 'audio'), run: (m) => {
      const clips = m.selectedObjects.flatMap((r) => (r.kind === 'audio' ? [m.doc?.audio.find((a) => a.id === r.id)] : [])).filter((c): c is NonNullable<typeof c> => !!c);
      if (clips.length) m.dispatch(clips.map((c) => ({ type: 'set_audio', clip: c.id, muted: !clips[0]!.muted })), clips[0]!.muted ? 'включить звук' : 'выключить звук');
    } },
    { id: 'marker.seek', label: 'Плейхед на метку', group: 'Монтаж', when: (m) => m.selection?.kind === 'marker', run: (m) => {
      const s = m.selection;
      const mk = s?.kind === 'marker' ? m.doc?.markers.find((x) => x.id === s.id) : undefined;
      if (mk && m.doc) m.seek(resolveTime(timeContext(m.doc), mk.time));
    } },
    { id: 'marker.removeAuto', label: 'Удалить все авто-метки', group: 'Монтаж', when: (m) => !!m.doc?.markers.some(isAutoMarker), run: (m) => { m.removeAutoMarkers(); } },
    { id: 'marker.removeAutoSelected', label: 'Удалить только авто из выбранных', group: 'Монтаж', when: (m) => m.selectedMarkerIds.length > 1 && !!m.doc?.markers.some((k) => isAutoMarker(k) && m.selectedMarkerIds.includes(k.id)), run: (m) => { m.removeAutoMarkers(true); } },
    { id: 'layer.duplicate', label: 'Дублировать слой', group: 'Слои', when: (m) => m.selectedLayers.length > 0, run: (m) => {
      const first = m.selectedLayers[0]!;
      m.duplicateLayers(first.shot, m.selectedLayers.filter((l) => l.shot === first.shot).map((l) => l.id));
    } },
    { id: 'layer.enable', label: 'Включить / выключить слой (из кадра и экспорта)', group: 'Слои', when: (m) => m.selectedLayers.length > 0, run: (m) => {
      const doc = m.doc, ls = m.selectedLayers;
      const first = doc && ls[0] ? m.layerOf(ls[0]) : undefined;
      if (!first) return;
      m.dispatch(ls.map((l) => m.layerCommand(l.shot, l.id, { enabled: !first.enabled })), ls.length > 1 ? `слои: ${first.enabled ? 'выключить' : 'включить'} (${ls.length})` : undefined);
    } },
    { id: 'layer.hide', label: 'Скрыть / показать во вьюпорте', group: 'Слои', when: (m) => m.selectedLayers.length > 0, run: (m) => {
      const on = !m.hiddenLayers.has(m.selectedLayers[0]!.id);
      m.selectedLayers.forEach((l) => m.toggleHidden(l.id, on));
    } },
    { id: 'select.all', label: 'Выделить всё (слои шота, клипы монтажа или ключи — где работаешь)', group: 'Выделение', run: (m) => { m.selectAll(); } },
    { id: 'select.invert', label: 'Инвертировать выделение', group: 'Выделение', run: (m) => { m.invertSelection(); } },
    // Escape: сначала ключи (как раньше), потом объекты
    { id: 'select.none', label: 'Снять выделение', group: 'Выделение', when: (m) => m.sel.items.length > 0, run: (m) => { if (m.selectedKeys.length) { m.selectedKeys = []; m.changed(); } else m.clearSelection(); } },
    { id: 'edit.undo', label: 'Отменить', group: 'Правка', run: (m) => m.undo() },
    { id: 'edit.redo', label: 'Повторить', group: 'Правка', run: (m) => m.redo() },
    { id: 'snap.toggle', label: 'Снап к долям вкл/выкл', group: 'Таймлайн', run: (m) => { m.snap = !m.snap; m.changed(); } },
    { id: 'zoom.in', label: 'Приблизить таймлайн', group: 'Таймлайн', run: (m) => { m.zoom = clampZoom(m.zoom * 1.25); m.changed(); } },
    { id: 'zoom.out', label: 'Отдалить таймлайн', group: 'Таймлайн', run: (m) => { m.zoom = clampZoom(m.zoom / 1.25); m.changed(); } },
    { id: 'layout.focus', label: 'Только вьюпорт (спрятать остальные панели) / вернуть', group: 'Окно', run: (m) => m.toggleFocusLayout() },
    { id: 'layout.reset', label: 'Сбросить раскладку окна к стандартной', group: 'Окно', run: (m) => m.resetLayout() },
    ...PANELS.flatMap((p): Omit<Action, 'keys'>[] => [
      { id: `panel.toggle.${p.kind}`, label: `Панель «${p.title}»: показать/скрыть`, group: 'Окно', run: (m) => m.dock?.toggle(p.kind) },
      ...(p.multi ? [{ id: `panel.add.${p.kind}`, label: `Ещё одна панель «${p.title}»`, group: 'Окно', run: (m: AppModel) => m.openPanel(p.kind, true) }] : []),
    ]),
    { id: 'particles.open', label: 'Редактор частиц', group: 'Сцена', when: (m) => { const s = m.selection; return s?.kind === 'layer' && isParticleLayer(m.layerOf(s)?.type); }, run: (m) => { const s = m.selection; if (s?.kind === 'layer') m.openParticles(s.shot, s.id); } },
    { id: 'hotkeys.open', label: 'Горячие клавиши', group: 'Общее', run: (m) => { m.hotkeysOpen = true; m.changed(); } },
    { id: 'help.open', label: 'Справка: управление мышью и трекпадом', group: 'Общее', run: (m) => { m.helpOpen = true; m.changed(); } },
    { id: 'lyrics.open', label: 'Текст песни…', group: 'Монтаж', run: (m) => { m.lyricsOpen = true; m.changed(); } },
    { id: 'preview.prerender', label: 'Пререндер шота (или клипа) в память', group: 'Превью', run: (m) => (m.prerender ? m.stopPrerender() : m.startPrerender()) },
    { id: 'preview.auto', label: 'Качество превью: авто', group: 'Превью', run: (m) => m.setPreviewQuality('auto') },
    { id: 'preview.full', label: 'Качество превью: полное', group: 'Превью', run: (m) => m.setPreviewQuality('full') },
    { id: 'preview.half', label: 'Качество превью: ½', group: 'Превью', run: (m) => m.setPreviewQuality('half') },
    { id: 'preview.quarter', label: 'Качество превью: ¼', group: 'Превью', run: (m) => m.setPreviewQuality('quarter') },
    { id: 'view.camera', label: 'Вид из камеры', group: 'Вьюпорт', when: scene, run: (m) => m.setView('camera') },
    { id: 'view.free', label: 'Свободный вид', group: 'Вьюпорт', when: scene, run: (m) => m.setView('free') },
    { id: 'view.top', label: 'Вид сверху', group: 'Вьюпорт', when: scene, run: (m) => m.setView('top') },
    { id: 'view.side', label: 'Вид сбоку', group: 'Вьюпорт', when: scene, run: (m) => m.setView('side') },
    { id: 'view.front', label: 'Вид спереди', group: 'Вьюпорт', when: scene, run: (m) => m.setView('front') },
    { id: 'view.focus', label: 'Подлететь к выделенному (или ко всей сцене)', group: 'Вьюпорт', when: scene, run: (m) => m.paneApi.get(m.activePane)?.focusSelected() },
    { id: 'view.frameAll', label: 'Показать всю сцену', group: 'Вьюпорт', when: scene, run: (m) => m.paneApi.get(m.activePane)?.frameAll() },
    { id: 'view.panes1', label: 'Один вьюпорт', group: 'Вьюпорт', when: scene, run: (m) => m.setPaneLayout(1) },
    { id: 'view.panes2', label: 'Два вьюпорта: правка и камера', group: 'Вьюпорт', when: scene, run: (m) => m.setPaneLayout(2) },
    { id: 'view.panes4', label: 'Четыре вьюпорта', group: 'Вьюпорт', when: scene, run: (m) => m.setPaneLayout(4) },
    { id: 'view.pilot', label: 'Пилот камеры вкл/выкл', group: 'Вьюпорт', when: scene, run: (m) => { m.pilotPane = m.pilotPane === null ? m.activePane : null; if (m.pilotPane !== null && m.view !== 'free') m.setView('free'); m.changed(); } },
    { id: 'view.path', label: 'Правка пути вкл/выкл', group: 'Вьюпорт', when: scene, run: (m) => { m.pathEdit = !m.pathEdit; m.pathPick = null; m.changed(); } },
    { id: 'view.grid', label: 'Сетка вкл/выкл', group: 'Вьюпорт', when: scene, run: (m) => m.toggleGrid() },
    { id: 'pilot.key', label: 'Пилот: ключ позиции и цели камеры в этом кадре', group: 'Вьюпорт', when: (m) => m.mode === 'scene' && m.pilotPane !== null, run: (m) => { m.paneApi.get(m.pilotPane!)?.keyPilot(); } },
    { id: 'gizmo.translate', label: 'Гизмо: перемещение', group: 'Вьюпорт', when: scene, run: (m) => { m.gizmo = 'translate'; m.changed(); } },
    { id: 'gizmo.rotate', label: 'Гизмо: поворот', group: 'Вьюпорт', when: scene, run: (m) => { m.gizmo = 'rotate'; m.changed(); } },
    { id: 'view.safe', label: 'Safe zones вкл/выкл', group: 'Вьюпорт', when: scene, run: (m) => { m.safeZones = !m.safeZones; m.changed(); } },
    { id: 'layer.solo', label: 'Solo выделенных слоёв', group: 'Слои', when: (m) => m.selection?.kind === 'layer', run: (m) => { const on = !m.solo.has(m.selectedLayers[0]!.id); m.selectedLayers.forEach((l) => m.toggleSolo(l.id, on)); } },
    { id: 'graph.toggle', label: 'Graph Editor: раскрыть или свернуть', group: 'Сцена', run: (m) => m.toggleGraph() },
    { id: 'graph.detach', label: 'Graph Editor: вынести отдельной панелью', group: 'Сцена', run: (m) => { void m.detachGraph(); } },
    { id: 'tree.all', label: 'Строки таймлайна: ключи / все параметры', group: 'Сцена', run: (m) => m.setTreeAll(!m.treeAll) },
    { id: 'keys.selectAll', label: 'Выделить все ключи слоя', group: 'Сцена', when: (m) => m.mode === 'scene' && m.selection?.kind === 'layer', run: (m) => { m.selectAllKeys(); } },
    { id: 'keys.copy', label: 'Копировать ключи', group: 'Сцена', when: (m) => m.selectedKeys.length > 0, run: (m) => { m.copyKeys(); } },
    { id: 'keys.cut', label: 'Вырезать ключи', group: 'Сцена', when: (m) => m.selectedKeys.length > 0, run: (m) => { if (m.copyKeys()) m.deleteSelected(); } },
    { id: 'keys.paste', label: 'Вставить ключи в плейхед', group: 'Сцена', when: (m) => !!m.keyClip, run: (m) => { m.pasteKeys(); } },
    { id: 'keys.nudgeLeft', label: 'Ключи на кадр назад', group: 'Сцена', when: (m) => m.selectedKeys.length > 0, run: (m) => { m.nudgeKeys(-1); } },
    { id: 'keys.nudgeRight', label: 'Ключи на кадр вперёд', group: 'Сцена', when: (m) => m.selectedKeys.length > 0, run: (m) => { m.nudgeKeys(1); } },
    ...KEY_OPERATIONS.map(({ id, label }) => ({
      id: `keys.${id}`, label, group: 'Ключи', when: (m: AppModel) => m.selectedKeys.length > 0,
      run: (m: AppModel) => { m.runKeyOperation(id); },
    })),
    ...TIME_PRESETS.map((preset) => ({
      id: `time.${preset.id}`, label: `Пресет времени · ${preset.label}`, group: 'Анимация',
      when: (m: AppModel) => timePresetTarget(m) !== null,
      run: (m: AppModel) => {
        const target = timePresetTarget(m);
        const commands = target && m.doc && timePresetCommands(m.doc, target, preset.id, m.time);
        if (commands) m.dispatch(commands, preset.label);
      },
    })),
    { id: 'key.add', label: 'Ключ на параметре graph editor в этом кадре', group: 'Сцена', when: (m) => !!m.graphPath, run: (m) => m.addKeyHere(m.graphPath!) },
  ];
}

/** Добавить слой туда, где работает человек: в открытую композицию или в шот под плейхедом. Новый слой выделяется. */
export function addLayerHere(m: AppModel, type: string, params: Record<string, unknown> = {}, name = getSpec('layer', type)!.label): boolean {
  const comp = m.composition;
  if (comp) {
    const fresh = type === 'comp' ? newComposition(m.doc!, comp) : null;
    if (!m.dispatch([...(fresh ? [fresh.command] : []), { type: 'add_local_layer', comp: comp.id, layer: { type, name: fresh?.name ?? name, ...(fresh ? { source: `comp:${fresh.id}` } : {}), params: { ...starterParams(type, comp), ...params } } }], 'слой')) return false;
    const added = m.composition?.layers.at(-1), shot = m.compositionShot;
    if (added && shot) m.select({ kind: 'layer', shot, id: added.id });
    return true;
  }
  const shot = targetShot(m);
  if (!shot) { m.toast('Поставь плейхед в шот или выдели его', 'error'); return false; }
  const { id, commands } = addLayerCommands(m.doc!, shot, type, name);
  const layer = (commands.at(type === 'comp' ? 1 : 0) as { layer: { params: Record<string, unknown> } }).layer;
  Object.assign(layer.params, params);
  if (!m.dispatch(commands, 'слой')) return false;
  m.select({ kind: 'layer', shot, id });
  return true;
}

/** Действия, собранные из реестра: добавить слой любого типа, эффект в пост. */
function registryActions(): Omit<Action, 'keys'>[] {
  const out: Omit<Action, 'keys'>[] = [];
  for (const sp of listSpecs('layer')) {
    out.push({
      id: `layer.add.${sp.type}`, label: `Добавить слой: ${sp.label}`, group: 'Слои',
      when: (m) => { const c = m.composition; return c ? LOCAL_TYPES[c.kind].includes(sp.type) : !!targetShot(m); },
      run: (m) => { addLayerHere(m, sp.type); },
    });
  }
  for (const sp of listSpecs('effect')) {
    out.push({
      id: `post.add.${sp.type}`, label: `Пост шота: ${sp.label}`, group: 'Пост', when: (m) => !!m.activeComposition || !!targetShot(m),
      run: (m) => {
        if (m.activeComposition) { m.dispatch([{ type: 'add_stack', target: `compositions/${m.activeComposition}`, item: { type: sp.type } }], 'пост'); return; }
        const shot = targetShot(m)!; if (m.dispatch([{ type: 'add_stack', target: `shots/${shot}`, item: { type: sp.type } }], 'пост')) m.select({ kind: 'shot', id: shot }); },
    });
  }
  return out;
}

let cached: Action[] | null = null;
export function allActions(): Action[] {
  cached ??= [...base(), ...registryActions()].map((a) => ({ ...a, keys: KEYS[a.id] ?? [] }));
  return cached;
}

/** Параметры шота (для поиска в палитре): «Слой › Параметр». */
export function paramEntries(m: AppModel): { label: string; shot: string; layer: string; path: string }[] {
  const doc = m.doc, shotId = targetShot(m);
  const shot = doc?.shots.find((s) => s.id === shotId);
  if (!shot) return [];
  return shot.layers.flatMap((l) => Object.entries(getSpec('layer', l.type)?.params ?? {}).map(([k, p]) => ({ label: `${l.name} › ${p.label}`, shot: shot.id, layer: l.id, path: `shots/${shot.id}/layers/${l.id}/params/${k}` })));
}

/** Сочетание клавиш события в виде «Mod+Shift+K». */
export function comboOf(e: KeyboardEvent, mac: boolean): string {
  const parts: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (mac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && e.key.length > 1) parts.push('Shift');
  // буквы — по физической клавише, чтобы работало в русской раскладке
  const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (e.shiftKey && key.length === 1 && /[A-Z]/.test(key)) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** Действие на сочетание: первое, которое сейчас доступно (K — ключ в пилоте, иначе стоп). */
export function actionForCombo(combo: string, m?: AppModel): Action | undefined {
  const all = allActions().filter((a) => a.keys.includes(combo));
  return (m && all.find((a) => !a.when || a.when(m))) ?? all[0];
}

/** Подпись сочетания для текущей системы. */
export function keyLabel(combo: string, mac: boolean): string {
  return combo.replace('Mod', mac ? '⌘' : 'Ctrl').replace('ArrowRight', '→').replace('ArrowLeft', '←').replace('Space', 'Пробел');
}

/** Пункты контекстного меню места: действия из MENUS, которые сейчас доступны; разделители без пустых соседей. */
export function menuEntries(m: AppModel, target: MenuTarget): (Action | '-')[] {
  const all = new Map(allActions().map((a) => [a.id, a]));
  const out: (Action | '-')[] = [];
  for (const id of MENUS[target]) {
    if (id === '-') { if (out.length && out.at(-1) !== '-') out.push('-'); continue; }
    const a = all.get(id);
    if (a && (!a.when || a.when(m))) out.push(a);
  }
  while (out.at(-1) === '-') out.pop();
  return out;
}
