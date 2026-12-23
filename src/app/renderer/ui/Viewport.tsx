import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { cameraPose } from '../../../core/camera.js';
import { evalContext, evaluate, frameShot, type Frame, evaluateParam } from '../../../core/evaluate.js';
import type { ProjectDoc, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import { frameQualityGap, gapSummary, type QualityGap } from '../../../core/distortion/quality.js';
import { parseEffectPath } from '../../../core/second-input.js';
import type { AppModel, ViewKind } from '../model.js';
import { paramRef } from '../params.js';
import { SequencePrefetch } from '../render/seq-prefetch.js';
import { FrameRenderer, inFrame, PLANES } from '../render/frame-renderer.js';
import { Grid, type GridPlane } from '../render/grid.js';
import { NavControls, OrthoNav } from '../render/nav-controls.js';
import { handleCommand, handlePoint, keyMoveCommand, PathOverlay, sortedKeys } from '../render/path-edit.js';
import { autoScale, QUALITY_SCALE, type PreviewQuality } from '../render/preview-cache.js';
import { isAudioPath, isMediaDrag } from '../timeline-math.js';
import { useModel } from './App.js';
import { Icon } from './Icons.js';
import { frameFraction } from '../../../core/hlae/frame-rect.js';
import { actualSize, clampFramePan, fitView, framePercent, wheelFactor, wheelIntent, zoomFrameAt, type FrameView } from '../frame-nav.js';
import { iconPosition, iconSprite, lightGizmo } from '../render/scene-icons.js';
import { allWindows, winOf } from '../host-windows.js';

export const VIEWS: [ViewKind, string, string][] = [['camera', 'Камера', '1'], ['free', 'Свободный', '2'], ['top', 'Сверху', '3'], ['side', 'Сбоку', '4'], ['front', 'Спереди', '5']];
const NO_SOLO: ReadonlySet<string> = new Set();
const v3 = (x: unknown): [number, number, number] => (Array.isArray(x) && x.length === 3 ? (x as [number, number, number]) : [0, 0, 0]);
const AXES: { id: string; dir: [number, number, number]; color: string; label: string }[] = [
  { id: 'x', dir: [1, 0, 0], color: '#FF5C5C', label: 'X' }, { id: 'y', dir: [0, 1, 0], color: '#6BD66B', label: 'Y' }, { id: 'z', dir: [0, 0, 1], color: '#4C8DFF', label: 'Z' },
  { id: '-x', dir: [-1, 0, 0], color: '#FF5C5C', label: '' }, { id: '-y', dir: [0, -1, 0], color: '#6BD66B', label: '' }, { id: '-z', dir: [0, 0, -1], color: '#4C8DFF', label: '' },
];

/** Что умеет вьюпорт для горячих клавиш (F — подлететь, пилот — K). */
export interface PaneApi {
  focusSelected(): void; frameAll(): void; keyPilot(): boolean;
  /** Где свободная камера вида и куда смотрит (для подписи и проверок). */
  freeCamera(): { position: number[]; direction: number[]; speed: number; animating: boolean };
  /** Масштаб и положение кадра в 2D-виде (только показ): процент от пикселей кадра, null — вид не 2D. */
  frame: { percent(): number | null; fit(): void; actual(): void };
}

/** Какой параметр двигает гизмо у выделенного слоя. */
function gizmoParam(model: AppModel, doc: ProjectDoc, view: ViewKind): { path: string; kind: 'position' | 'rotation' } | null {
  const s = model.selection;
  if (s?.kind !== 'layer') return null;
  const layer = doc.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id);
  if (!layer) return null;
  const base = `${model.layerPath(s.shot, s.id)}/params`;
  if (layer.type === 'environment' || layer.type === 'adjustment' || layer.type === 'code') return null;
  // слой «в кадре» привязан к камере шота: двигается в её виде, по пикселям кадра
  const plane = PLANES.has(layer.type), flat = plane && layer.params.space?.value !== 'scene';
  if (flat && view !== 'camera') return null;
  if (model.gizmo === 'rotate' && ((plane && !flat) || layer.type === 'text3d' || layer.type === 'model' || layer.type === 'emitter' || layer.type === 'null')) return { path: `${base}/rotation`, kind: 'rotation' };
  // камеру в виде из самой камеры двигать бессмысленно — двигаем её цель
  if (layer.type === 'camera' && view === 'camera') return { path: `${base}/target`, kind: 'position' };
  if (layer.type === 'light' && model.gizmo === 'rotate') return { path: `${base}/target`, kind: 'position' };
  return { path: `${base}/position`, kind: 'position' };
}

/** Вьюпорты: один в «Монтаже», 1 / 2 / 4 в «Сцене». Панель видов действует на активный (обведён). */
export function Viewport({ model }: { model: AppModel }) {
  useModel(model);
  const scene = model.mode === 'scene';
  const n = scene ? model.paneLayout : 1;
  const active = model.panes[model.activePane];
  return (
    <div className="viewport-wrap" data-area="viewport">
      {scene && (
        <div className="viewbar" role="toolbar" aria-label="Вид">
          <span className="layouts" role="group" aria-label="Раскладка вьюпортов">
            {([1, 2, 4] as const).map((k) => <button key={k} className={model.paneLayout === k ? 'on' : ''} aria-label={`Вьюпортов: ${k}`} title={`Вьюпортов: ${k} · Alt+${k}`} onClick={() => model.setPaneLayout(k)}>{k === 1 ? '▢' : k === 2 ? '◫' : '⊞'}</button>)}
          </span>
          <span className="sep" />
          {VIEWS.map(([v, label, key]) => <button key={v} className={active?.view === v ? 'on' : ''} title={`${label} · ${key}`} onClick={() => model.setView(v)}>{label}</button>)}
          <span className="sep" />
          <button className={model.gizmo === 'translate' ? 'on' : ''} title="Перемещение · W" onClick={() => { model.gizmo = 'translate'; model.changed(); }}>Перемещение</button>
          <button className={model.gizmo === 'rotate' ? 'on' : ''} title="Поворот (у света и камеры — цель) · E" onClick={() => { model.gizmo = 'rotate'; model.changed(); }}>Поворот</button>
          <span className="sep" />
          <button className={model.pilotPane !== null ? 'on' : ''} disabled={active?.view !== 'free' && model.pilotPane === null}
            title="Пилот: лететь камерой шота в свободном виде (ПКМ + WASD), K — ключ позиции и цели в этом кадре"
            onClick={() => { model.pilotPane = model.pilotPane === null ? model.activePane : null; model.changed(); }}>Пилот</button>
          <button className={model.pathEdit ? 'on' : ''} title="Правка пути · P: ключи позиции выделенного объекта и их ручки тянутся прямо во вьюпорте (Alt — разорвать ручки)"
            onClick={() => { model.pathEdit = !model.pathEdit; model.pathPick = null; model.changed(); }}>Путь</button>
          <button className={model.showGrid ? 'on' : ''} title="Сетка координат в свободных видах" onClick={() => model.toggleGrid()}>Сетка</button>
          <button className={model.safeZones ? 'on' : ''} onClick={() => { model.safeZones = !model.safeZones; model.changed(); }}>Safe zones</button>
          {model.solo.size > 0 && <button className="on" onClick={() => { model.solo = new Set(); model.changed(); }}>Solo · {model.solo.size} <Icon name="close" /></button>}
        </div>
      )}
      <div className={`panes panes-${n}`}>
        {Array.from({ length: n }, (_, i) => <ViewPane key={`${n}:${i}`} model={model} index={i} multi={n > 1} />)}
      </div>
    </div>
  );
}

/**
 * Один вьюпорт: каждый кадр — evaluate(doc, t) → свой FrameRenderer. Время — из часов звука.
 * Первый вьюпорт главный: он ведёт воспроизведение, пререндер и авто-качество.
 */
function ViewPane({ model, index, multi }: { model: AppModel; index: number; multi: boolean }) {
  useModel(model);
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), cached = useRef<HTMLCanvasElement>(null), cube = useRef<SVGSVGElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [edit, setEdit] = useState<{ path: string; text: string; /** Несколько строк: Enter — перенос. */ lines: boolean; x: number; y: number } | null>(null);
  const [gpuDown, setGpuDown] = useState(false);
  const primary = index === 0;
  const scene = model.mode === 'scene';
  const pane = model.panes[index];
  const view: ViewKind = scene ? pane?.view ?? 'camera' : 'camera';

  useEffect(() => {
    /** Рендер со всеми ресурсами видеокарты. После потери контекста строится заново (см. onRestored). */
    const makeRenderer = () => {
      const r = new FrameRenderer(canvas.current!);
      r.assets.read = (rel) => window.innerlight.readMedia(model.project!.dir, rel);
      r.assets.onReady = () => { model.cache.clear(); model.renderNow(); };
      return r;
    };
    let renderer: FrameRenderer;
    try { renderer = makeRenderer(); } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    /** Медиа превью: загрузка всего из документа, видео играет вместе с плеером. */
    const syncMedia = (doc: ProjectDoc, playing = model.playing) => {
      const media = model.media;
      renderer.media = media;
      if (!media) return;
      media.begin(playing);
      media.load(doc);
    };
    const el = canvas.current!;
    // кадры — от окна, где сейчас панель (главное или окно панели на другом мониторе): свёрнутое главное окно не тормозит вынесенный вьюпорт
    const hw = winOf(el);
    const curView = (): ViewKind => (model.mode === 'scene' ? model.panes[index]?.view ?? 'camera' : 'camera');
    // свободная перспектива и ортографические виды
    const persp = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 2000);
    const nav = new NavControls(persp, el);
    nav.set(new THREE.Vector3(6, 4, 9), new THREE.Vector3(0, 0, 0));
    const ortho = new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, -500, 500);
    const orthoCenter = new THREE.Vector3();
    const orthoNav = new OrthoNav(ortho, el, orthoCenter);
    const grid = new Grid();
    const syncControls = () => {
      const v = curView();
      nav.enabled = v === 'free';
      orthoNav.enabled = v === 'top' || v === 'side' || v === 'front';
    };
    // оверлей: гизмо, путь камеры, значки
    const overlay = new THREE.Scene();
    const gizmo = new TransformControls(persp, el);
    gizmo.setSize(0.8);
    const proxy = new THREE.Object3D();
    overlay.add(proxy, gizmo.getHelper());
    const pathLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xff9f43 }));
    const camBody = new THREE.PerspectiveCamera(35, 16 / 9, 0.3, 1.2);
    const camHelper = new THREE.CameraHelper(camBody);
    const icons = new THREE.Group();
    const lightViz = new THREE.Group();
    let hiddenNow: ReadonlySet<string> = new Set();
    const selBox = new THREE.BoxHelper(new THREE.Object3D(), 0x4c8dff);
    const pathOv = new PathOverlay();
    overlay.add(pathLine, camHelper, lightViz, icons, selBox, pathOv.group);
    let gizmoTarget: { path: string; kind: 'position' | 'rotation' | 'pathKey' | 'pathHandle' } | null = null;
    let pathCmd: Record<string, unknown> | null = null;
    let alt = false;
    const onAlt = (e: KeyboardEvent) => { alt = e.altKey; };
    allWindows.addEventListener('keydown', onAlt);
    allWindows.addEventListener('keyup', onAlt);
    let pathKey = '';

    gizmo.addEventListener('dragging-changed', (e) => {
      const dragging = (e as unknown as { value: boolean }).value;
      if (dragging) { nav.enabled = orthoNav.enabled = false; } else syncControls();
      if (!dragging && gizmoTarget && (gizmoTarget.kind === 'pathKey' || gizmoTarget.kind === 'pathHandle')) {
        const cmd = pathCmd;
        pathCmd = null;
        model.dragDoc = null;
        if (cmd) model.dispatch([cmd], gizmoTarget.kind === 'pathKey' ? 'ключ пути' : 'ручка пути');
        else model.renderNow();
        return;
      }
      if (!dragging && gizmoTarget && model.dragDoc) model.commitParam(gizmoTarget.path, valueOfProxy(), gizmoTarget.kind === 'rotation' ? 'поворот' : 'перемещение');
    });
    gizmo.addEventListener('objectChange', () => {
      if (!gizmoTarget || !gizmo.dragging) return;
      const pick = model.pathPick, doc = model.renderDoc;
      if ((gizmoTarget.kind === 'pathKey' || gizmoTarget.kind === 'pathHandle') && pick && doc) {
        pathCmd = gizmoTarget.kind === 'pathKey' ? keyMoveCommand(doc, pick, proxy.position) : handleCommand(doc, pick, proxy.position, alt);
        if (pathCmd) model.previewCommands([pathCmd]);
        return;
      }
      model.previewParam(gizmoTarget.path, valueOfProxy());
    });
    const round = (x: number) => Math.round(x * 1000) / 1000;
    /** Гизмо слоя «в кадре»: точка в 5 м перед камерой шота; позиция слоя — в пикселях кадра. null — обычный слой сцены. */
    let flatZ: number | null = null;
    const flatScale = () => (2 * 5 * Math.tan(THREE.MathUtils.degToRad(renderer.camera.fov) / 2)) / (model.renderDoc?.comp.h ?? 1080);
    const flatToWorld = (p: number[]) => new THREE.Vector3(p[0]! * flatScale(), p[1]! * flatScale(), -5).applyMatrix4(renderer.camera.matrixWorld);
    const worldToFlat = (v: THREE.Vector3): number[] => { const q = v.clone().applyMatrix4(renderer.camera.matrixWorldInverse), k = flatScale(); return [Math.round((q.x / k) * 10) / 10, Math.round((q.y / k) * 10) / 10, flatZ ?? 0]; };
    const valueOfProxy = (): ValueT => gizmoTarget?.kind === 'position' && flatZ !== null ? worldToFlat(proxy.position) : gizmoTarget?.kind === 'rotation'
      ? [proxy.rotation.x, proxy.rotation.y, proxy.rotation.z].map((r) => round(THREE.MathUtils.radToDeg(r)))
      : [proxy.position.x, proxy.position.y, proxy.position.z].map(round);

    /* ─── пилот камеры ─── */
    const camLayer = () => {
      const doc = model.renderDoc;
      const s = !doc ? undefined : model.activeComposition ? doc.shots[0] : model.shotHere()?.shot;
      const l = s?.layers.find((x) => x.type === 'camera');
      return s && l ? `${model.layerPath(s.id, l.id)}/params` : null;
    };
    let pilotDist = 5;
    const pilotEntries = () => {
      const base = camLayer();
      if (!base) return [];
      const dir = new THREE.Vector3();
      persp.getWorldDirection(dir);
      const t = persp.position.clone().addScaledVector(dir, pilotDist);
      return [{ path: `${base}/position`, value: persp.position.toArray().map(round) }, { path: `${base}/target`, value: t.toArray().map(round) }];
    };
    const piloting = () => model.pilotPane === index && curView() === 'free';
    nav.onStart = () => {
      if (!piloting()) return;
      const pose = renderer.lastPose;
      if (pose) pilotDist = Math.max(0.5, new THREE.Vector3(...pose.target).distanceTo(new THREE.Vector3(...pose.position)));
    };
    nav.onChange = () => { if (piloting() && nav.mode) model.previewParams(pilotEntries()); };
    nav.onEnd = () => { if (piloting() && model.dragDoc) model.commitParams(pilotEntries(), 'пилот камеры'); };

    let raf = 0, frames = 0, since = performance.now();
    const size = { w: 0, h: 0 };
    const prefetch = new SequencePrefetch();
    /** Что нарисовано сейчас — чтобы на паузе не перерисовывать один и тот же кадр каждый тик. */
    let lastKey = '', lastDown = 0, lastCacheNotify = 0, scale = 1;
    const cache = model.cache;
    const showCached = (bmp: ImageBitmap | undefined) => {
      const cc = cached.current;
      if (!cc) return false;
      if (!bmp) { cc.style.visibility = 'hidden'; return false; }
      if (cc.width !== bmp.width || cc.height !== bmp.height) { cc.width = bmp.width; cc.height = bmp.height; }
      cc.getContext('2d')!.drawImage(bmp, 0, 0);
      cc.style.visibility = 'visible';
      return true;
    };
    /** Один кадр пререндера в память. */
    const prerenderStep = (doc: ProjectDoc, i: number): boolean => {
      const gl = renderer.renderer.getContext();
      if (gl.isContextLost()) { model.gpuLost(); return false; }
      const frame = evaluate(doc, i / doc.comp.fps);
      syncMedia(doc, false);
      // кадры видео этого и следующего кадра — заказать заранее; пока их нет, не рисуем
      const ahead = i < (model.prerender?.to ?? i) ? evaluate(doc, (i + 1) / doc.comp.fps) : null;
      const ready = renderer.media?.ensure(doc, frame.tracks.flatMap((x) => x.shots)) ?? true;
      if (ahead) renderer.media?.ensure(doc, ahead.tracks.flatMap((x) => x.shots));
      if (!ready) return false;
      renderer.poseCamera(frame, doc);
      renderer.render(frame, doc, {});
      // видео ещё перематывается — кадр не готов, повторим после перемотки
      if (renderer.media?.stale) return false;
      // на потерянном контексте кадр не нарисован: в кеш не класть
      if (gl.isContextLost()) { model.gpuLost(); return false; }
      const key = cache.key, epoch = model.gpuEpoch;
      void createImageBitmap(canvas.current!).then((bmp) => {
        if (cache.key !== key || model.gpuEpoch !== epoch || gl.isContextLost()) { bmp.close(); if (gl.isContextLost()) model.gpuLost(); return; }
        if (!cache.put(i, bmp) && model.prerender) { model.prerender = null; model.toast('Пререндер остановлен: кончилась память под кадры (1,5 ГБ). Возьми отрезок короче или качество ½.', 'error'); }
      }).catch(() => { if (gl.isContextLost()) model.gpuLost(); });
      return true;
    };
    const viewCam = () => { const v = curView(); return v === 'camera' ? undefined : v === 'free' ? persp : ortho; };
    const quality = (): PreviewQuality => (primary ? model.previewQuality : model.panes[index]?.quality ?? 'half');
    /** Масштаб и сдвиг показа 2D-вида — только CSS панели; документ, камера и экспорт не затрагиваются. */
    const viewState = (): FrameView => { let v = model.frameViews.get(index); if (!v) { v = fitView(); model.frameViews.set(index, v); } return v; };
    const fitSize = () => ({ w: parseFloat(canvas.current?.style.width ?? '') || 1, h: parseFloat(canvas.current?.style.height ?? '') || 1 });
    const boxSize = () => ({ w: box.current?.clientWidth ?? 1, h: box.current?.clientHeight ?? 1 });
    const applyView = () => {
      const b = box.current;
      if (!b) return;
      const v = curView() === 'camera' ? viewState() : fitView();
      b.style.setProperty('--fz', String(v.z)); b.style.setProperty('--fx', `${v.x}px`); b.style.setProperty('--fy', `${v.y}px`);
    };
    // перерисовка всего окна (model.changed) здесь не нужна и даже мешает тянуть границы панелей — обновляем только шапку вьюпорта
    const commitView = (v: FrameView) => { model.frameViews.set(index, v); applyView(); fit(); placeOverlay(); model.notifyFrameView(); };
    const fit = () => {
      syncControls();
      applyView();
      const doc = model.renderDoc, b = box.current, c = canvas.current;
      if (!doc || !b || !c) return;
      const aspect = doc.comp.w / doc.comp.h;
      const w = Math.max(1, Math.min(b.clientWidth, b.clientHeight * aspect)), h = w / aspect;
      c.style.width = `${w}px`; c.style.height = `${h}px`;
      const cc = cached.current;
      if (cc) { cc.style.width = `${w}px`; cc.style.height = `${h}px`; }
      // полное = пиксели экрана, но не больше разрешения клипа; дальше ½ и ¼
      const q = quality();
      const k = q === 'auto' ? scale : QUALITY_SCALE[q];
      const full = Math.min(w * (curView() === 'camera' ? Math.max(1, viewState().z) : 1) * devicePixelRatio, doc.comp.w); // при увеличении рисуем плотнее
      const pw = Math.max(16, Math.round(full * k)), ph = Math.max(9, Math.round((full * k) / aspect));
      if (pw !== size.w || ph !== size.h) { size.w = pw; size.h = ph; renderer.setSize(pw, ph); lastKey = ''; }
      persp.aspect = aspect; persp.updateProjectionMatrix();
      const half = ortho.top;
      ortho.left = -half * aspect; ortho.right = half * aspect; ortho.updateProjectionMatrix();
    };

    const syncOverlay = (frame: Frame, doc: ProjectDoc) => {
      const shot = FrameRenderer.focusShot(frame, model.focusShotId);
      const free = viewCam();
      // путь и тело камеры — только в свободных видах (в пилоте — тело не мешает)
      camHelper.visible = pathLine.visible = !!free && !!shot && !piloting();
      if (shot && free && renderer.lastPose) {
        const pose = renderer.lastPose;
        camBody.fov = pose.fov; camBody.position.set(...pose.position); camBody.lookAt(...pose.target); camBody.updateMatrixWorld(); camBody.updateProjectionMatrix();
        camHelper.update();
        const key = `${model.store?.seq}:${shot.id}`;
        if (key !== pathKey) {
          pathKey = key;
          const tc = timeContext(doc), s = doc.shots.find((x) => x.id === shot.id)!;
          const a = resolveTime(tc, s.start), b = resolveTime(tc, s.end), ctx = evalContext(doc);
          const pts: THREE.Vector3[] = [];
          for (let i = 0; i <= 60; i++) {
            const t = a + ((b - a) * i) / 60;
            const f = frameShot(evaluate(doc, t, ctx), shot.id);
            if (f) pts.push(new THREE.Vector3(...cameraPose(f.layers.find((l) => l.type === 'camera'), f.time, doc.comp.seed).position));
          }
          pathLine.geometry.dispose();
          pathLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
        }
      }
      // значки объектов (спрайты, в виде из камеры тоже — по ним выбирают) и схемы света
      for (const c of [...icons.children, ...lightViz.children]) { (c as THREE.Mesh).geometry?.dispose(); ((c as THREE.Mesh).material as THREE.Material)?.dispose(); }
      icons.clear();
      lightViz.clear();
      const sel = model.selection;
      if (shot) for (const l of shot.layers) {
        if (hiddenNow.has(l.id)) continue;
        const selected = sel?.kind === 'layer' && sel.id === l.id;
        const pos = l.type === 'camera' ? (free && renderer.lastPose && !piloting() ? renderer.lastPose.position : null) : iconPosition(l);
        if (pos) icons.add(iconSprite(l, selected, pos));
        // схема света: в свободных видах — у всех ламп (выделенная ярче), в виде из камеры — только у выделенной
        if (l.type === 'light' && (free || selected)) { const g = lightGizmo(l, selected); if (g) lightViz.add(g); }
      }
      // траектория выделенного объекта; в правке пути — ключи и ручки
      const selLayer = sel?.kind === 'layer' && shot && sel.shot === shot.id ? doc.shots.find((x) => x.id === shot.id)?.layers.find((l) => l.id === sel.id) : undefined;
      const posPath = selLayer ? `${model.layerPath(shot!.id, selLayer.id)}/params/position` : null;
      const posParam = posPath ? paramRef(doc, posPath)?.param : undefined;
      const animated = !!posParam && (posParam.keys.length > 0 || posParam.behaviors.some((b) => b.enabled) || !!posParam.expr);
      const sdoc = doc.shots.find((x) => x.id === shot?.id);
      const tcx = timeContext(doc);
      const span: [number, number] | null = sdoc ? [resolveTime(tcx, sdoc.start), resolveTime(tcx, sdoc.end)] : null;
      const pick = model.pathEdit && model.pathPick && model.pathPick.path === posPath ? model.pathPick : null;
      pathOv.update(animated ? doc : null, posPath, span, model.pathEdit, pick?.keyId ?? (model.selectedKey?.path === posPath ? model.selectedKey.id : null),
        free ?? renderer.camera, el.clientHeight, model.dragDoc ? String(performance.now()) : `${model.store?.seq}`);
      if (pick && !gizmo.dragging) {
        const keys = sortedKeys(doc, pick.path), i = keys.findIndex((k) => k.key.id === pick.keyId);
        const p = i < 0 ? null : pick.side ? handlePoint(keys, i, pick.side) : new THREE.Vector3(...v3(keys[i]!.key.v));
        if (p) proxy.position.copy(p);
        proxy.rotation.set(0, 0, 0);
      }
      if (pick || (model.pathEdit && animated)) {
        if (pick) {
          gizmoTarget = { path: pick.path, kind: pick.side ? 'pathHandle' : 'pathKey' };
          gizmo.setMode('translate');
          gizmo.camera = free ?? renderer.camera;
          if (gizmo.object !== proxy) gizmo.attach(proxy);
        } else { gizmoTarget = null; if (gizmo.object) gizmo.detach(); }
        return;
      }
      // выделение и гизмо
      const target = gizmoParam(model, doc, curView());
      const obj = sel?.kind === 'layer' && shot ? renderer.objectOf(shot.id, sel.id) : undefined;
      selBox.visible = !!obj && obj.visible && ['text', 'model', 'solid', 'shape', 'comp'].includes(obj.userData.kind as string);
      if (selBox.visible) selBox.setFromObject(obj!);
      if (target && shot && sel?.kind === 'layer' && sel.shot === shot.id && !(piloting() && target.path.includes(camLayer() ?? '\u0000'))) {
        if (!gizmo.dragging) {
          const v = model.paramValue(target.path, frame.t) ?? [0, 0, 0];
          const lf = shot.layers.find((l) => l.id === sel.id);
          const flat = !!lf && inFrame(lf);
          flatZ = flat ? v3(v)[2] : null;
          gizmo.setSpace(flat ? 'local' : 'world');
          if (flat) { proxy.position.copy(flatToWorld(v3(v))); proxy.quaternion.copy(renderer.camera.quaternion); }
          else if (target.kind === 'rotation') {
            proxy.position.set(...v3(model.paramValue(target.path.replace(/rotation$/, 'position'), frame.t)));
            proxy.rotation.set(...(v3(v).map(THREE.MathUtils.degToRad) as [number, number, number]), 'YXZ');
          } else { proxy.position.set(...v3(v)); proxy.rotation.set(0, 0, 0); }
        }
        gizmoTarget = target;
        gizmo.setMode(target.kind === 'rotation' ? 'rotate' : 'translate');
        gizmo.camera = free ?? renderer.camera;
        if (gizmo.object !== proxy) gizmo.attach(proxy);
      } else {
        gizmoTarget = null;
        if (gizmo.object) gizmo.detach();
      }
    };

    /** Куб осей: направления осей мира на экране из поворота камеры вида. */
    const syncCube = (cam: THREE.Camera | undefined) => {
      const svg = cube.current;
      if (!svg) return;
      svg.style.display = cam ? '' : 'none';
      if (!cam) return;
      const inv = cam.quaternion.clone().invert();
      for (const a of AXES) {
        const v = new THREE.Vector3(...a.dir).applyQuaternion(inv);
        const g = svg.querySelector(`[data-axis="${a.id}"]`) as SVGGElement | null;
        if (!g) continue;
        g.setAttribute('transform', `translate(${(v.x * 26).toFixed(1)} ${(-v.y * 26).toFixed(1)})`);
        // ближние оси — поверх
        g.style.opacity = v.z > 0.2 ? '1' : v.z < -0.2 ? '0.55' : '0.8';
        const line = svg.querySelector(`[data-line="${a.id}"]`);
        line?.setAttribute('x2', (v.x * 26).toFixed(1));
        line?.setAttribute('y2', (-v.y * 26).toFixed(1));
      }
    };

    const orthoPose = () => {
      const v = curView(), c = orthoCenter;
      if (v === 'top') { ortho.position.set(c.x, 200, c.z + 0.001); ortho.up.set(0, 0, -1); }
      else if (v === 'side') { ortho.position.set(200, c.y, c.z); ortho.up.set(0, 1, 0); }
      else { ortho.position.set(c.x, c.y, 200); ortho.up.set(0, 1, 0); }
      ortho.lookAt(c);
      ortho.updateMatrixWorld();
    };

    /** Пипетка: кадр нужно построить заново (с пробой), а не взять из кэша готовых кадров. */
    let skipCache = false;
    const draw = () => {
      const doc = model.renderDoc;
      if (!doc || renderer.renderer.getContext().isContextLost()) return;
      // с записью HLAE воспроизведение идёт по сетке кадров клипа, как экспорт: только такие кадры записи можно прочитать заранее
      const takes = doc.media.some((m) => m.kind === 'sequence');
      const t = model.activeComposition || (takes && model.playing) ? Math.min(Math.max(0, Math.ceil(doc.comp.duration * doc.comp.fps) - 1), Math.floor(model.time * doc.comp.fps + 1e-6)) / doc.comp.fps : model.time;
      // готовый кадр из пререндера — только в «Монтаже» (в «Сцене» поверх рисуется гизмо)
      // точный кадр Motion Blur (как в экспорте) — поверх живого, пока время и документ те же
      const exactBmp = primary && !model.activeComposition && !model.dragDoc && model.mode !== 'scene' ? model.exactFor(t) : undefined;
      if (!skipCache && exactBmp && showCached(exactBmp)) return;
      if (!skipCache && primary && !model.activeComposition && !model.dragDoc && model.mode !== 'scene' && showCached(cache.get(Math.floor(t * doc.comp.fps + 1e-6)))) { if (model.temporalInfo) model.setTemporalInfo({ ...model.temporalInfo, cached: true }); return; }
      if (!skipCache) showCached(undefined);
      const frame = evaluate(doc, t);
      syncMedia(doc);
      const v = curView();
      const hidden = new Set<string>();
      const shot = FrameRenderer.focusShot(frame, model.focusShotId);
      if (model.solo.size && shot) for (const l of shot.layers) if (!model.solo.has(l.id) && l.type !== 'camera' && l.type !== 'light' && l.type !== 'environment') hidden.add(l.id);
      // скрытые глазом — только во вьюпортах «Сцены», в кадре из камеры в нескольких вьюпортах (превью) — видны
      if (model.mode === 'scene' && !(multi && v === 'camera')) for (const id of model.hiddenLayers) hidden.add(id);
      if (v === 'top' || v === 'side' || v === 'front') orthoPose();
      const pose = renderer.poseCamera(frame, doc, model.focusShotId);
      // пилот: пока не летим, свободная камера стоит там же, где камера шота
      if (piloting() && pose && !nav.mode && !nav.animating) nav.set(new THREE.Vector3(...pose.position), new THREE.Vector3(...pose.target));
      if (pose && piloting()) { persp.fov = pose.fov; persp.updateProjectionMatrix(); }
      const free = viewCam();
      // в раскладке из нескольких вьюпортов вид из камеры — чистое превью, как в экспорте: без гизмо и значков
      const sceneMode = model.mode === 'scene' && !(multi && v === 'camera');
      hiddenNow = hidden;
      if (sceneMode) syncOverlay(frame, doc);
      else if (gizmo.object) gizmo.detach();
      const helpers: THREE.Object3D[] = [];
      if (sceneMode && free && model.showGrid) {
        const plane: GridPlane = v === 'side' ? 'yz' : v === 'front' ? 'xy' : 'xz';
        grid.update(plane, free === persp ? persp.position : orthoCenter, free === persp ? Math.max(40, persp.position.length() * 4) : 1e5);
        helpers.push(grid.mesh);
      }
      syncCube(model.mode === 'scene' ? free : undefined);
      renderer.render(frame, doc, { ...(free ? { view: free } : {}), ...(sceneMode ? { overlay } : {}), hidden, helpers, focus: model.focusShotId, soloTracks: model.activeComposition ? NO_SOLO : model.videoSolo });
      // кадры записи ближайших показов — заранее; заказы, ставшие ненужными (seek, другой кадр), отменяются
      if (primary && takes && model.media) prefetch.run(model.media, doc, model.dragDoc ? null : `${model.store?.seq ?? 0}|${model.activeComposition ?? ''}`, t, model.playing);
      if (primary) model.fxQuality = renderer.fxQuality;
      if (primary) model.setTemporalInfo(renderer.temporalInfo);
    };
    model.renderHooks.add(draw);

    /** Подлететь к объекту слоя (или к значку света/эмиттера). */
    const focusLayer = (shotId: string, layerId: string) => {
      const v = curView();
      const obj = renderer.objectOf(shotId, layerId);
      const icon = icons.children.find((c) => c.userData.layer === layerId);
      const b = new THREE.Box3();
      if (obj && obj.visible) b.setFromObject(obj);
      if (b.isEmpty() && icon) b.setFromCenterAndSize(icon.position, new THREE.Vector3(0.6, 0.6, 0.6));
      if (b.isEmpty()) return false;
      const sph = b.getBoundingSphere(new THREE.Sphere());
      if (v === 'free') nav.focus(sph.center, sph.radius);
      else if (v !== 'camera') { orthoCenter.copy(sph.center); ortho.zoom = THREE.MathUtils.clamp(4.5 / Math.max(0.2, sph.radius * 1.4), 0.02, 200); ortho.updateProjectionMatrix(); }
      return true;
    };
    const frameAll = () => {
      const doc = model.renderDoc;
      const s = doc ? model.shotHere() : undefined;
      if (!s) return;
      const b = new THREE.Box3();
      for (const l of s.shot.layers) {
        const o = renderer.objectOf(s.shot.id, l.id);
        if (o?.visible) b.expandByObject(o);
      }
      for (const c of icons.children) b.expandByPoint(c.position);
      if (renderer.lastPose) b.expandByPoint(new THREE.Vector3(...renderer.lastPose.position));
      if (b.isEmpty()) b.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(4, 4, 4));
      const sph = b.getBoundingSphere(new THREE.Sphere());
      if (curView() === 'free') nav.focus(sph.center, sph.radius);
      else { orthoCenter.copy(sph.center); ortho.zoom = THREE.MathUtils.clamp(4.5 / Math.max(0.5, sph.radius * 1.2), 0.02, 200); ortho.updateProjectionMatrix(); }
    };
    const api: PaneApi = {
      focusSelected: () => { const s = model.selection; if (!(s?.kind === 'layer' && focusLayer(s.shot, s.id))) frameAll(); },
      frameAll,
      frame: {
        percent: () => (curView() === 'camera' && model.renderDoc ? framePercent(viewState(), fitSize().w, model.renderDoc.comp.w) : null),
        fit: () => commitView(fitView()),
        actual: () => { if (model.renderDoc) commitView(clampFramePan(actualSize(viewState(), fitSize().w, model.renderDoc.comp.w), boxSize(), fitSize())); },
      },
      freeCamera: () => ({ position: persp.position.toArray(), direction: persp.getWorldDirection(new THREE.Vector3()).toArray(), speed: nav.speed, animating: nav.animating }),
      keyPilot: () => {
        if (!piloting()) return false;
        const e = pilotEntries();
        if (e.length) model.commitParams(e, 'ключ пилота', true);
        return true;
      },
    };
    model.paneApi.set(index, api);

    // потеря контекста: на нём ничего не рисуется — кадры выбросить; вернулся — построить ресурсы заново
    let contextDown = false;
    const onLost = (e: Event) => {
      e.preventDefault(); // без этого браузер не вернёт контекст
      contextDown = true; setGpuDown(true); showCached(undefined); model.gpuLost();
      renderer.dispose(); // пока контекст потерян, удаления ничего не стоят; объекты прошлого контекста потом не удалить
    };
    const onRestored = () => {
      renderer = makeRenderer();
      size.w = size.h = 0;
      lastKey = '';
      contextDown = false;
      setGpuDown(false);
      fit();
      model.gpuRestored();
    };
    el.addEventListener('webglcontextlost', onLost);
    el.addEventListener('webglcontextrestored', onRestored);

    const loop = () => {
      const doc = model.renderDoc;
      if (doc && !contextDown) {
        let t = model.time;
        if (primary && model.playing && model.loopPlayback(t)) t = model.time;
        const lim = primary && model.playing ? model.sceneLimit() : null;
        if (lim && t >= lim.b) { model.pause(); model.seek(lim.b, { free: true }); t = lim.b; } // «Сцена»: остановка на последнем кадре открытого шота
        if (primary && model.playing && t >= doc.comp.duration) model.pause();
        if (primary && !model.dragDoc && cache.sync(String(model.store?.seq ?? 0))) { model.stopPrerender(); model.changed(); }
        const pr = primary ? model.prerender : null;
        if (pr && !model.playing) {
          // пререндер: сколько успеем за ~30 мс, потом отдаём окну
          const t0 = performance.now();
          while (pr.next <= pr.to && performance.now() - t0 < 30) { if (!cache.has(pr.next) && !prerenderStep(doc, pr.next)) break; pr.next++; }
          if (pr.next > pr.to) { model.prerender = null; model.seek(pr.from / doc.comp.fps); }
          lastKey = '';
          if (!model.prerender || t0 - lastCacheNotify > 250) { lastCacheNotify = t0; model.changed(); }
          raf = hw.requestAnimationFrame(loop);
          return;
        }
        const navMoved = nav.update();
        // на паузе в монтаже кадр не меняется, пока не поменялись документ, время или размер
        const key = `${model.store?.seq}|${t}|${model.version}|${size.w}x${size.h}|${model.dragDoc ? Math.random() : ''}`;
        if (model.playing || model.mode === 'scene' || key !== lastKey || navMoved) draw();
        lastKey = key;
        if (primary && model.playing) model.tick(t);
        frames++;
        const now = performance.now();
        if (now - since > 500) {
          const f = Math.round((frames * 1000) / (now - since));
          if (primary) model.setViewportFps(f);
          frames = 0; since = now;
          if (quality() === 'auto') {
            const s = autoScale(scale, f, Math.min(doc.comp.fps, 60), model.playing, (now - lastDown) / 1000);
            if (s !== scale) { if (s < scale) lastDown = now; scale = s; if (primary) model.previewScale = s; fit(); }
          }
        }
      }
      raf = hw.requestAnimationFrame(loop);
    };

    // выбор кликом (без перетаскивания)
    let down: { x: number; y: number } | null = null;
    /** Правая кнопка: вращение/сдвиг камеры тянут ею, меню — только если мышь почти не двигалась. */
    let rdown: { x: number; y: number; t: number; keys: boolean } | null = null;
    const ndc = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const pickAt = (e: MouseEvent) => {
      const doc = model.renderDoc;
      if (!doc) return null;
      const n = ndc(e);
      if (Math.abs(n.x) > 1 || Math.abs(n.y) > 1) return null; // за краем кадра выбирать нечего
      const shot = FrameRenderer.focusShot(evaluate(doc, model.time), model.focusShotId);
      if (!shot) return null;
      const cam = viewCam() ?? renderer.camera;
      try {
        const ray = new THREE.Raycaster();
        ray.setFromCamera(n, cam);
        const icon = model.mode === 'scene' ? (ray.intersectObjects(icons.children)[0]?.object.userData.layer as string | undefined) : undefined;
        const id = icon ?? renderer.pick(n, cam, shot.id);
        return id ? { shot: shot.id, id } : null;
      } catch { return null; } // без WebGL выбрать нельзя — меню всё равно откроется
    };
    /**
     * Пипетка: клик по кадру → UV кадра (y вверх) из текущего положения канваса. Зум и сдвиг — CSS-преобразование канваса, поэтому его
     * getBoundingClientRect уже учитывает их оба. Цвет берётся из слоя до эффекта (FxChain.probe), без тональной кривой, как у keyColor.
     */
    const eyedrop = (e: MouseEvent) => {
      const eye = model.eyedropper, doc = model.renderDoc, at = eye ? parseEffectPath(eye.path) : null;
      if (!eye || !doc || !at?.owner) { model.finishEyedropper(null); return; }
      if (curView() !== 'camera') { model.toast('Пипетка работает в виде из камеры', 'error'); return; }
      const r = el.getBoundingClientRect(), u = (e.clientX - r.left) / r.width, v = 1 - (e.clientY - r.top) / r.height;
      if (u < 0 || u > 1 || v < 0 || v > 1) { model.toast('Кликните внутри кадра', 'error'); return; }
      renderer.armProbe(at.owner, at.effect, u, v, at.scope);
      skipCache = true;
      try { draw(); } finally { skipCache = false; }
      model.finishEyedropper(renderer.takeProbe());
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape' && model.eyedropper) { model.eyedropper = null; model.changed(); } };
    allWindows.addEventListener('keydown', onEsc);
    const onDown = (e: PointerEvent) => {
      if (model.activePane !== index) { model.activePane = index; model.changed(); }
      down = e.button === 0 && !e.altKey ? { x: e.clientX, y: e.clientY } : null;
      rdown = e.button === 2 ? { x: e.clientX, y: e.clientY, t: e.timeStamp, keys: false } : null;
    };
    /** Правая кнопка отпущена: меню — только если мышь не двигалась, не держали клавишу полёта и не держали долго. */
    const rightRelease = (e: MouseEvent) => {
      const r = rdown;
      rdown = null;
      if (!r) return;
      // время событий, а не обработки: на медленной видеокарте поток занят кадром
      const still = Math.hypot(e.clientX - r.x, e.clientY - r.y) <= 4 && !r.keys && e.timeStamp - r.t < 1000;
      if (still) { const hit = pickAt(e); model.openMenu(e, hit ? 'layer' : 'viewport', hit ? { kind: 'layer', shot: hit.shot, id: hit.id } : undefined); }
    };
    const onUp = (e: PointerEvent) => {
      if (e.button === 2 && rdown && model.mode === 'scene') { rightRelease(e); return; }
      const moved = !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
      down = null;
      if (moved || e.button !== 0 || gizmo.dragging || (gizmo as unknown as { axis: string | null }).axis) return;
      // точка привязки записи HLAE: щелчок по кадру (только вид из камеры — там пиксель кадра = пиксель записи)
      if (model.hlaePick) {
        if (curView() !== 'camera') { model.toast('Точку ставят в виде из камеры', 'error'); return; }
        // доли кадра — по прямоугольнику канваса кадра на экране (зум, панорама, поля вокруг)
        const f = frameFraction(e.clientX, e.clientY, el.getBoundingClientRect());
        if (f) void model.hlaeClick(f.fx, f.fy);
        return;
      }
      if (model.eyedropper) { eyedrop(e); return; }
      // правка пути: ключ или ручка под мышью
      if (model.mode === 'scene' && model.pathEdit) {
        const ray = new THREE.Raycaster();
        ray.setFromCamera(ndc(e), viewCam() ?? renderer.camera);
        const pp = pathOv.pick(ray);
        if (pp) { model.pathPick = pp; model.selectedKeys = [{ path: pp.path, id: pp.keyId }]; model.changed(); return; }
        if (model.pathPick) { model.pathPick = null; model.changed(); }
      }
      const hit = pickAt(e);
      // Ctrl/Cmd — добавить слой к выделению или убрать, Shift — диапазон по порядку слоёв шота
      if (hit) model.pick({ kind: 'layer', shot: hit.shot, id: hit.id }, model.pickMode(e), model.areaObjects('layers', hit.shot));
      else if (model.mode === 'scene' && model.selection?.kind === 'layer' && !model.pathEdit && model.pickMode(e) === 'replace') model.select(null);
    };
    /** Двойной клик: в свободных видах — подлететь к объекту (мимо — ко всей сцене), в виде из камеры — править текст. */
    const onDbl = (e: MouseEvent) => {
      const hit = pickAt(e);
      const doc = model.renderDoc;
      if (!doc) return;
      const nested = hit && model.nestedOf(model.layerOf(hit));
      if (nested) return model.switchComposition(nested);
      if (model.mode === 'scene' && curView() !== 'camera') {
        if (hit) { model.select({ kind: 'layer', shot: hit.shot, id: hit.id }); focusLayer(hit.shot, hit.id); } else frameAll();
        return;
      }
      if (!hit) return;
      const layer = model.layerOf(hit);
      if (layer?.type !== 'text3d' && layer?.type !== 'text2d') return;
      if (layer.source?.startsWith('lyric:')) return model.toast('Слова этого слоя — из текста песни: правь их в «Текст песни…»');
      const r = box.current!.getBoundingClientRect(), path = `${model.layerPath(hit.shot, hit.id)}/params/text`, ref = paramRef(doc, path);
      const text = ref?.param?.keys.length ? evaluateParam(evalContext(doc), ref.param, model.time, path) : layer.params.text?.value;
      model.select({ kind: 'layer', shot: hit.shot, id: hit.id });
      // поле нескольких строк — у края вида, напротив места щелчка: сам текст виден и меняется сразу
      setEdit({ path, text: String(text ?? 'ТЕКСТ'), lines: layer.type === 'text2d', x: layer.type !== 'text2d' ? e.clientX - r.left : Math.max(150, Math.min(r.width - 150, e.clientX - r.left)), y: layer.type !== 'text2d' ? e.clientY - r.top : e.clientY - r.top > r.height * 0.6 ? 8 : r.height - 8 });
    };
    /** Клик по оси куба: свободный вид смотрит вдоль неё, ортографический переключается на вид с этой стороны. */
    const onCube = (e: MouseEvent) => {
      const g = (e.target as Element).closest('[data-axis]');
      const a = AXES.find((x) => x.id === g?.getAttribute('data-axis'));
      if (!a) return;
      e.stopPropagation();
      if (curView() === 'free') nav.lookAlong(new THREE.Vector3(...a.dir).negate());
      else { const vk: ViewKind = a.dir[1] ? 'top' : a.dir[0] ? 'side' : 'front'; model.activePane = index; model.setView(vk); }
    };
    const cubeEl = cube.current;
    cubeEl?.addEventListener('click', onCube);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    const noMenu = (e: Event) => e.preventDefault();
    const onRKey = () => { if (rdown) rdown.keys = true; };
    allWindows.addEventListener('keydown', onRKey, true);
    el.addEventListener('contextmenu', noMenu);
    el.addEventListener('dblclick', onDbl);
    // колесо: масштаб у курсора (мышь, щипок на трекпаде), два пальца — сдвиг; средняя кнопка — тащить. Только 2D-вид; 3D-виды ведут свои контроллеры
    const bx = box.current!;
    const onWheel = (e: WheelEvent) => {
      if (curView() !== 'camera' || (e.target as HTMLElement).closest('select')) return;
      e.preventDefault(); // жест не должен прокручивать соседние панели
      const r = bx.getBoundingClientRect(), cx = e.clientX - (r.left + r.width / 2), cy = e.clientY - (r.top + r.height / 2);
      const v = viewState();
      const next = wheelIntent(e) === 'zoom' ? zoomFrameAt(v, wheelFactor(e), cx, cy) : { z: v.z, x: v.x - e.deltaX, y: v.y - e.deltaY };
      commitView(clampFramePan(next, boxSize(), fitSize()));
    };
    let pan: { x: number; y: number; v: FrameView } | null = null;
    const onPanDown = (e: PointerEvent) => {
      if (e.button !== 1 || curView() !== 'camera') return;
      e.preventDefault();
      bx.setPointerCapture(e.pointerId);
      pan = { x: e.clientX, y: e.clientY, v: { ...viewState() } };
      bx.classList.add('panning');
    };
    const onPanMove = (e: PointerEvent) => { if (pan) commitView(clampFramePan({ z: pan.v.z, x: pan.v.x + e.clientX - pan.x, y: pan.v.y + e.clientY - pan.y }, boxSize(), fitSize())); };
    const onPanUp = (e: PointerEvent) => { if (pan && e.button === 1) { pan = null; bx.classList.remove('panning'); } };
    const noAutoscroll = (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); };
    bx.addEventListener('wheel', onWheel, { passive: false });
    bx.addEventListener('pointerdown', onPanDown); bx.addEventListener('pointermove', onPanMove);
    bx.addEventListener('pointerup', onPanUp); bx.addEventListener('pointercancel', onPanUp); bx.addEventListener('mousedown', noAutoscroll);
    const ro = new ResizeObserver(() => { fit(); placeOverlay(); model.notifyFrameView(); });
    ro.observe(box.current!);
    const unsub = model.subscribe(fit);
    fit();
    raf = hw.requestAnimationFrame(loop);
    return () => {
      hw.cancelAnimationFrame(raf); ro.disconnect(); unsub();
      bx.removeEventListener('wheel', onWheel); bx.removeEventListener('pointerdown', onPanDown); bx.removeEventListener('pointermove', onPanMove);
      bx.removeEventListener('pointerup', onPanUp); bx.removeEventListener('pointercancel', onPanUp); bx.removeEventListener('mousedown', noAutoscroll);
      cubeEl?.removeEventListener('click', onCube);
      el.removeEventListener('webglcontextlost', onLost); el.removeEventListener('webglcontextrestored', onRestored);
      el.removeEventListener('pointerdown', onDown); el.removeEventListener('pointerup', onUp); el.removeEventListener('dblclick', onDbl); el.removeEventListener('contextmenu', noMenu); allWindows.removeEventListener('keydown', onRKey, true);
      gizmo.dispose(); nav.dispose(); orthoNav.dispose(); grid.dispose(); pathOv.dispose();
      allWindows.removeEventListener('keydown', onAlt); allWindows.removeEventListener('keyup', onAlt); allWindows.removeEventListener('keydown', onEsc);
      model.renderHooks.delete(draw);
      if (model.paneApi.get(index) === api) model.paneApi.delete(index);
      renderer.dispose();
    };
  }, [model, index, primary, multi]);

  // оверлей плеера лежит по низу видимой части кадра (канвас по центру панели, при зуме может выходить за неё)
  const placeOverlay = () => {
    const c = canvas.current, o = overlay.current, b = box.current;
    if (!c || !o || !b) return;
    const cr = c.getBoundingClientRect(), br = b.getBoundingClientRect();
    const l = Math.max(cr.left, br.left), r = Math.min(cr.right, br.right), bottom = Math.min(cr.bottom, br.bottom);
    o.style.left = `${l - br.left}px`; o.style.width = `${Math.max(0, r - l)}px`; o.style.top = `${bottom - br.top}px`;
  };
  useEffect(() => { placeOverlay(); });
  useEffect(() => {
    const c = canvas.current, b = box.current;
    if (!c || !b) return;
    const ro = new ResizeObserver(placeOverlay);
    ro.observe(c); ro.observe(b);
    return () => ro.disconnect();
  }, [primary]);

  const doc = model.renderDoc!;
  // Motion Blur в превью приблизителен; на паузе в полном качестве точный кадр (как в экспорте) строится сам, в остальных случаях — кнопкой
  const ti = primary ? model.temporalInfo : null;
  const exactShown = !!ti && !!model.exactFor(model.time);
  // Distortion: в живом превью и пререндере проще, чем в экспорте (сглаживание, октавы) — кадр помечается; «Точный кадр» строится как экспорт
  const exactNow = !!model.exactFor(model.time);
  const gapKey = `${model.store?.seq ?? 0}|${model.time}|${model.dragDoc ? 1 : 0}|${model.renderDoc?.comp.w}x${model.renderDoc?.comp.h}`;
  const gapMemo = useRef<{ key: string; gap: QualityGap | null }>({ key: '', gap: null });
  if (primary && model.mode !== 'scene' && gapMemo.current.key !== gapKey) gapMemo.current = { key: gapKey, gap: frameQualityGap(evaluate(doc, model.time), doc.comp.w, doc.comp.h) };
  const dGap = primary && model.mode !== 'scene' ? gapMemo.current.gap : null;
  useEffect(() => {
    if (!primary || !ti || exactShown || model.playing || model.prerender || model.exactBusy || model.previewQuality !== 'full' || model.mode === 'scene') return;
    const h = setTimeout(() => void model.renderExact(), 700);
    return () => clearTimeout(h);
    // зависимости — только то, что меняет кадр: частые перерисовки (fps и т.п.) не должны сбрасывать таймер
  }, [primary, !!ti, exactShown, model.time, model.store?.seq, model.playing, !!model.prerender, model.exactBusy, model.previewQuality, model.mode]);
  const commitText = () => {
    if (edit) {
      const ref = model.doc && paramRef(model.doc, edit.path), was = ref?.param ? (ref.param.keys.length ? evaluateParam(evalContext(model.doc!), ref.param, model.time, edit.path) : ref.param.value) : undefined;
      model.endPreview();
      if (ref && edit.text !== String(was ?? '')) model.commitParam(edit.path, edit.text, 'текст');
    }
    setEdit(null);
  };
  const cancelText = () => { model.endPreview(); setEdit(null); };
  const prerenderPercent = model.prerender ? Math.round(((model.prerender.next - model.prerender.from) / (model.prerender.to - model.prerender.from + 1)) * 100) : 0;
  const viewName = VIEWS.find((v) => v[0] === view)![1];
  const q = primary ? model.previewQuality : pane?.quality ?? 'half';
  const setQ = (v: PreviewQuality) => (primary ? model.setPreviewQuality(v) : model.setPaneQuality(index, v));
  return (
    <div className={`viewport ${multi && model.activePane === index ? 'active' : ''} ${model.eyedropper ? 'eyedropping' : ''}`} ref={box} aria-label={`Вьюпорт ${index + 1}: ${viewName}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files') || (model.activeComposition && isMediaDrag(e.dataTransfer))) e.preventDefault(); }}
      onDrop={(e) => {
        // открыта композиция — бросок попадает в неё, в плейхед
        if (model.activeComposition) { e.preventDefault(); void model.dropIntoComposition(e.dataTransfer); return; }
        // во вьюпорт: фото и видео — плоскостью в 3D в шот под плейхедом (шота нет — новым шотом), звук — как обычно
        e.preventDefault();
        const paths = [...e.dataTransfer.files].map((f) => window.innerlight.pathForFile(f)).filter(Boolean);
        const sound = paths.filter(isAudioPath), media = paths.filter((p) => !isAudioPath(p));
        void (async () => {
          if (sound.length) await model.importAudio(sound);
          if (media.length) await model.importMedia(media, { t: model.time }, 'scene');
        })();
      }}>
      <canvas ref={canvas} data-testid={primary ? 'viewport' : `viewport-${index}`} />
      {primary && <canvas ref={cached} className="cached" aria-hidden style={{ visibility: 'hidden' }} />}
      {((scene && view !== 'camera') || multi) && <span className="hud">{[scene && (view !== 'camera' || multi) ? viewName : '', model.pilotPane === index && view === 'free' ? 'пилот камеры' : ''].filter(Boolean).join(' · ')}</span>}
      <div className="view-actions">
        {primary && ti && model.mode !== 'scene' && (
          <button className={`mb-badge ${exactShown ? 'ok' : 'warn'}`} disabled={model.exactBusy || exactShown} onClick={() => void model.renderExact()}
            title="Временной Motion Blur (β): живое превью и пререндер приблизительны — часть выборок, видео показывает один кадр. «Точный кадр» строится как экспорт: все выборки, до 8 дополнительных кадров видео на файл, остальные — ближайшие подготовленные. Сбрасывается при смене времени или правке.">
            {exactShown ? 'Motion Blur: точный кадр' : model.exactBusy ? 'Motion Blur: считаю точный кадр…' : `Motion Blur ≈ превью (${ti.cached ? 'пререндер, ' : ''}${ti.used} из ${ti.full} выборок) · Точный кадр`}
          </button>
        )}
        {dGap && dGap.effects > 0 && (
          <button className={`mb-badge ${exactNow ? 'ok' : 'warn'}`} data-testid="distortion-quality" disabled={model.exactBusy || exactNow} onClick={() => void model.renderExact()}
            title="Distortion: живое превью и пререндер считают проще (меньше подвыборок сглаживания и октав шума), экспорт и «Точный кадр» — в полном качестве. Форма и движение те же, различается тонкая детализация и сглаживание краёв.">
            {exactNow ? 'Distortion: точный кадр (как в экспорте)' : model.exactBusy ? 'Distortion: считаю точный кадр…' : `Distortion ≈ превью (${gapSummary(dGap)}) · Точный кадр`}
          </button>
        )}
        {primary && <>
          <select className="on-hover" aria-label="Качество превью" title="Качество превью" value={model.previewQuality} onChange={(e) => model.setPreviewQuality(e.target.value as PreviewQuality)}><option value="auto">Авто</option><option value="full">Полное</option><option value="half">½</option><option value="quarter">¼</option></select>
          {model.prerender
            ? <button className="on prerender" onClick={() => model.stopPrerender()} title="Остановить пререндер">Пререндер <span className="prerender-bar" role="progressbar" aria-valuenow={prerenderPercent} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${prerenderPercent}%` }} /></span> {prerenderPercent} % <Icon name="close" /></button>
            : <button className="prerender on-hover" onClick={() => model.startPrerender()} title="Отрендерить выделенный шот или клип в память">Пререндер</button>}
        </>}
      
      </div>
      {primary && <div className="frame-overlay" ref={overlay} role="toolbar" aria-label="Плеер">
        <button aria-label="Кадр назад" title="Кадр назад (←)" onClick={() => model.step(-1)}><Icon name="back" /></button>
        <button className="play" aria-label={model.playing ? 'Пауза' : 'Воспроизвести'} title={`${model.playing ? 'Пауза' : 'Воспроизвести'} (Пробел)`} onClick={() => model.toggle()}><Icon name={model.playing ? 'pause' : 'play'} /></button>
        <button aria-label="Кадр вперёд" title="Кадр вперёд (→)" onClick={() => model.step(1)}><Icon name="next" /></button>
      </div>}
      <svg ref={cube} className="axis-cube" viewBox="-36 -36 72 72" width="72" height="72" role="group" aria-label="Оси: клик — смотреть вдоль оси" style={{ display: 'none' }}>
        {AXES.filter((a) => a.label).map((a) => <line key={a.id} data-line={a.id} x1="0" y1="0" x2="0" y2="0" stroke={a.color} strokeWidth="2" />)}
        {AXES.map((a) => (
          <g key={a.id} data-axis={a.id} role="button" aria-label={`Ось ${a.id.toUpperCase()}`} style={{ cursor: 'pointer' }}>
            <circle r={a.label ? 8 : 5} fill={a.label ? a.color : '#16171a'} stroke={a.color} strokeWidth="1.5" />
            {a.label && <text textAnchor="middle" y="3.5" fontSize="9" fontWeight="700" fill="#0b0b0e">{a.label}</text>}
          </g>
        ))}
      </svg>
      {!primary && <div className="previewbar">
        <select aria-label={primary ? 'Качество превью' : `Качество вьюпорта ${index + 1}`} title="Качество превью. Авто — снижает разрешение, когда превью не успевает играть" value={q} onChange={(e) => setQ(e.target.value as PreviewQuality)}>
          <option value="auto">Авто</option><option value="full">Полное</option><option value="half">½</option><option value="quarter">¼</option>
        </select>
        {primary && (model.prerender
          ? <button className="on" onClick={() => model.stopPrerender()} title="Остановить пререндер">Пререндер {Math.round(((model.prerender.next - model.prerender.from) / (model.prerender.to - model.prerender.from + 1)) * 100)} % <Icon name="close" /></button>
          : <button onClick={() => model.startPrerender()} title="Отрендерить выделенный шот (или весь клип) в память — играет без рывков. Сбрасывается при любой правке.">Пререндер</button>)}
      </div>}
      {model.safeZones && scene && view === 'camera' && <div className="safe" aria-hidden><div style={{ inset: '5%' }} /><div style={{ inset: '10%' }} /></div>}
      {edit?.lines && (
        <div className={`text-edit lines ${edit.y > 8 ? 'low' : ''}`} style={{ left: edit.x, top: edit.y }}>
          <textarea autoFocus aria-label="Текст слоя" rows={Math.min(5, Math.max(2, edit.text.split('\n').length))} value={edit.text} onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => { setEdit({ ...edit, text: e.target.value }); model.previewParam(edit.path, e.target.value); }} onBlur={commitText}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape') cancelText(); }} />
          <span className="quiet small">Enter — новая строка · {window.innerlight.platform === 'darwin' ? '⌘' : 'Ctrl'}+Enter — готово · Esc — отмена · *слово* — акцент</span>
        </div>
      )}
      {edit && !edit.lines && (
        <input className="text-edit" autoFocus aria-label="Текст слоя" style={{ left: edit.x, top: edit.y }} value={edit.text}
          onChange={(e) => setEdit({ ...edit, text: e.target.value })} onBlur={commitText}
          onKeyDown={(e) => { if (e.key === 'Enter') commitText(); if (e.key === 'Escape') setEdit(null); e.stopPropagation(); }} />
      )}
      {gpuDown && <div className="empty" data-testid="gpu-lost">Видеокарта сбросилась (потерян WebGL-контекст) — восстанавливаю превью.<br /><span className="small quiet">Если превью не вернётся, перезапустите InnerLight. Проект сохранён.</span></div>}
      {failed && <div className="empty">Не удалось включить WebGL — превью недоступно.<br />Обнови драйвер видеокарты. Монтаж и сохранение работают.<br /><span className="small quiet">{failed}</span></div>}
      {primary && !doc.shots.length && <div className="empty">Шотов пока нет.<br />Поставь плейхед и нажми «+ Шот» внизу или плитку «Шот» слева.</div>}
    </div>
  );
}
