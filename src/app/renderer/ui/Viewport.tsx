import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { cameraPose } from '../../../core/camera.js';
import { evalContext, evaluate, type Frame } from '../../../core/evaluate.js';
import type { ProjectDoc, ValueT } from '../../../core/schema.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { AppModel } from '../model.js';
import { paramRef } from '../params.js';
import { FrameRenderer } from '../render/frame-renderer.js';
import { shotAt } from '../timeline-math.js';
import { useModel } from './App.js';

const VIEWS: [AppModel['view'], string, string][] = [['camera', 'Камера', '1'], ['free', 'Свободный', '2'], ['top', 'Сверху', '3'], ['side', 'Сбоку', '4']];
const v3 = (x: unknown): [number, number, number] => (Array.isArray(x) && x.length === 3 ? (x as [number, number, number]) : [0, 0, 0]);

/** Какой параметр двигает гизмо у выделенного слоя. */
function gizmoParam(model: AppModel, doc: ProjectDoc): { path: string; kind: 'position' | 'rotation' } | null {
  const s = model.selection;
  if (s?.kind !== 'layer') return null;
  const layer = doc.shots.find((x) => x.id === s.shot)?.layers.find((l) => l.id === s.id);
  if (!layer) return null;
  const base = `shots/${s.shot}/layers/${s.id}/params`;
  if (layer.type === 'environment' || layer.type === 'adjustment' || layer.type === 'code') return null;
  if (model.gizmo === 'rotate' && (layer.type === 'text3d' || layer.type === 'model' || layer.type === 'emitter')) return { path: `${base}/rotation`, kind: 'rotation' };
  // камеру в виде из самой камеры двигать бессмысленно — двигаем её цель
  if (layer.type === 'camera' && model.view === 'camera') return { path: `${base}/target`, kind: 'position' };
  if (layer.type === 'light' && model.gizmo === 'rotate') return { path: `${base}/target`, kind: 'position' };
  return { path: `${base}/position`, kind: 'position' };
}

/**
 * Превью: каждый кадр — evaluate(doc, t) → FrameRenderer. Время — из часов звука.
 * В «Сцене» — виды (камера / свободный / сверху / сбоку), выбор кликом, гизмо, путь камеры, safe zones.
 */
export function Viewport({ model }: { model: AppModel }) {
  useModel(model);
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [hud, setHud] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  const [edit, setEdit] = useState<{ path: string; text: string; x: number; y: number } | null>(null);
  const scene = model.mode === 'scene';

  useEffect(() => {
    let renderer: FrameRenderer;
    try { renderer = new FrameRenderer(canvas.current!); } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    const el = canvas.current!;
    // свободные виды
    const persp = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 1000);
    persp.position.set(6, 4, 9);
    const ortho = new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, -100, 100);
    const controls = new OrbitControls(persp, el);
    controls.enableDamping = false;
    const orthoControls = new OrbitControls(ortho, el);
    orthoControls.enableRotate = false;
    orthoControls.screenSpacePanning = true;
    const syncControls = () => {
      const free = model.mode === 'scene' && model.view !== 'camera';
      controls.enabled = free && model.view === 'free';
      orthoControls.enabled = free && model.view !== 'free';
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
    const selBox = new THREE.BoxHelper(new THREE.Object3D(), 0x4c8dff);
    overlay.add(pathLine, camHelper, icons, selBox);
    let gizmoTarget: { path: string; kind: 'position' | 'rotation' } | null = null;
    let pathKey = '';

    gizmo.addEventListener('dragging-changed', (e) => {
      const dragging = (e as unknown as { value: boolean }).value;
      if (dragging) { controls.enabled = orthoControls.enabled = false; } else syncControls();
      if (!dragging && gizmoTarget && model.dragDoc) model.commitParam(gizmoTarget.path, valueOfProxy(), gizmoTarget.kind === 'rotation' ? 'поворот' : 'перемещение');
    });
    gizmo.addEventListener('objectChange', () => { if (gizmoTarget && gizmo.dragging) model.previewParam(gizmoTarget.path, valueOfProxy()); });
    const round = (x: number) => Math.round(x * 1000) / 1000;
    const valueOfProxy = (): ValueT => gizmoTarget?.kind === 'rotation'
      ? [proxy.rotation.x, proxy.rotation.y, proxy.rotation.z].map((r) => round(THREE.MathUtils.radToDeg(r)))
      : [proxy.position.x, proxy.position.y, proxy.position.z].map(round);

    let raf = 0, lastHud = '', frames = 0, since = performance.now();
    const viewCam = () => (model.mode !== 'scene' || model.view === 'camera' ? undefined : model.view === 'free' ? persp : ortho);
    const fit = () => {
      syncControls();
      const doc = model.doc, b = box.current, c = canvas.current;
      if (!doc || !b || !c) return;
      const aspect = doc.comp.w / doc.comp.h;
      const w = Math.max(1, Math.min(b.clientWidth, b.clientHeight * aspect)), h = w / aspect;
      c.style.width = `${w}px`; c.style.height = `${h}px`;
      const scale = Math.min(1, (doc.comp.w / 2) / w); // превью — не больше половины разрешения клипа
      renderer.setSize(Math.round(w * scale * devicePixelRatio), Math.round(h * scale * devicePixelRatio));
      persp.aspect = aspect; persp.updateProjectionMatrix();
      const half = ortho.top;
      ortho.left = -half * aspect; ortho.right = half * aspect; ortho.updateProjectionMatrix();
    };

    const syncOverlay = (frame: Frame, doc: ProjectDoc) => {
      const shot = FrameRenderer.visibleShot(frame);
      const free = viewCam();
      // путь и тело камеры — только в свободных видах
      camHelper.visible = pathLine.visible = !!free && !!shot;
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
            const f = evaluate(doc, t, ctx).shots.find((x) => x.id === shot.id);
            if (f) pts.push(new THREE.Vector3(...cameraPose(f.layers.find((l) => l.type === 'camera'), t, doc.comp.seed).position));
          }
          pathLine.geometry.dispose();
          pathLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
        }
      }
      // значки света
      for (const c of icons.children) { (c as THREE.Mesh).geometry.dispose(); }
      icons.clear();
      if (shot) for (const l of shot.layers) {
        if (l.type !== 'light') continue;
        const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.12), new THREE.MeshBasicMaterial({ color: String(l.params.color ?? '#FFFFFF'), wireframe: true, depthTest: false }));
        m.position.set(...v3(l.params.position));
        m.userData.layer = l.id;
        icons.add(m);
      }
      // выделение и гизмо
      const sel = model.selection;
      const target = gizmoParam(model, doc);
      const obj = sel?.kind === 'layer' && shot ? renderer.objectOf(shot.id, sel.id) : undefined;
      selBox.visible = !!obj && obj.visible && obj.type === 'Group' && obj.children.length > 0;
      if (selBox.visible) selBox.setFromObject(obj!);
      if (target && shot && sel?.kind === 'layer' && sel.shot === shot.id) {
        if (!gizmo.dragging) {
          const v = model.paramValue(target.path, frame.t) ?? [0, 0, 0];
          if (target.kind === 'rotation') {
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

    const draw = () => {
      const doc = model.renderDoc;
      if (!doc) return;
      const t = model.time;
      const frame = evaluate(doc, t);
      const free = viewCam();
      const hidden = new Set<string>();
      const shot = FrameRenderer.visibleShot(frame);
      if (model.solo.size && shot) for (const l of shot.layers) if (!model.solo.has(l.id) && l.type !== 'camera' && l.type !== 'light' && l.type !== 'environment') hidden.add(l.id);
      if (free === ortho) {
        const tg = orthoControls.target;
        if (model.view === 'top') { ortho.position.set(tg.x, 50, tg.z + 0.001); ortho.up.set(0, 0, -1); }
        else { ortho.position.set(50, tg.y, tg.z); ortho.up.set(0, 1, 0); }
        ortho.lookAt(tg);
        ortho.updateMatrixWorld();
      }
      renderer.poseCamera(frame, doc);
      const sceneMode = model.mode === 'scene';
      if (sceneMode) syncOverlay(frame, doc);
      else if (gizmo.object) gizmo.detach();
      renderer.render(frame, doc, { ...(free ? { view: free } : {}), ...(sceneMode ? { overlay } : {}), hidden });
    };
    model.renderHook = draw;

    const loop = () => {
      const doc = model.doc;
      if (doc) {
        const t = model.time;
        if (model.playing && t >= doc.comp.duration) model.pause();
        draw();
        if (model.playing) model.tick(t);
        const s = shotAt(doc, t);
        const next = s ? s.shot.name : '';
        if (next !== lastHud) { lastHud = next; setHud(next); }
        frames++;
        const now = performance.now();
        if (now - since > 500) { setFps(Math.round((frames * 1000) / (now - since))); frames = 0; since = now; }
      }
      raf = requestAnimationFrame(loop);
    };

    // выбор кликом (без перетаскивания)
    let down: { x: number; y: number } | null = null;
    const ndc = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const pickAt = (e: MouseEvent) => {
      const doc = model.doc;
      if (!doc) return null;
      const shot = FrameRenderer.visibleShot(evaluate(doc, model.time));
      if (!shot) return null;
      const cam = viewCam() ?? renderer.camera;
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc(e), cam);
      const icon = model.mode === 'scene' ? (ray.intersectObjects(icons.children)[0]?.object.userData.layer as string | undefined) : undefined;
      const id = icon ?? renderer.pick(ndc(e), cam, shot.id);
      return id ? { shot: shot.id, id } : null;
    };
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      const moved = !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
      down = null;
      if (moved || gizmo.dragging || (gizmo as unknown as { axis: string | null }).axis) return;
      const hit = pickAt(e);
      if (hit) model.select({ kind: 'layer', shot: hit.shot, id: hit.id });
      else if (model.mode === 'scene' && model.selection?.kind === 'layer') model.select(null);
    };
    const onDbl = (e: MouseEvent) => {
      const hit = pickAt(e);
      const doc = model.doc;
      if (!hit || !doc) return;
      const layer = doc.shots.find((s) => s.id === hit.shot)?.layers.find((l) => l.id === hit.id);
      if (layer?.type !== 'text3d') return;
      const r = box.current!.getBoundingClientRect();
      setEdit({ path: `shots/${hit.shot}/layers/${hit.id}/params/text`, text: String(layer.params.text?.value ?? 'ТЕКСТ'), x: e.clientX - r.left, y: e.clientY - r.top });
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('dblclick', onDbl);
    const ro = new ResizeObserver(fit);
    ro.observe(box.current!);
    const unsub = model.subscribe(fit);
    fit();
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); unsub();
      el.removeEventListener('pointerdown', onDown); el.removeEventListener('pointerup', onUp); el.removeEventListener('dblclick', onDbl);
      gizmo.dispose(); controls.dispose(); orthoControls.dispose();
      model.renderHook = null;
      renderer.dispose();
    };
  }, [model]);

  const doc = model.doc!;
  const commitText = () => {
    if (edit && paramRef(doc, edit.path)) model.commitParam(edit.path, edit.text, 'текст');
    setEdit(null);
  };
  return (
    <div className="viewport-wrap">
      {scene && (
        <div className="viewbar" role="toolbar" aria-label="Вид">
          {VIEWS.map(([v, label, key]) => <button key={v} className={model.view === v ? 'on' : ''} title={`${label} · ${key}`} onClick={() => model.setView(v)}>{label}</button>)}
          <span className="sep" />
          <button className={model.gizmo === 'translate' ? 'on' : ''} title="Перемещение · W" onClick={() => { model.gizmo = 'translate'; model.changed(); }}>Перемещение</button>
          <button className={model.gizmo === 'rotate' ? 'on' : ''} title="Поворот (у света и камеры — цель) · E" onClick={() => { model.gizmo = 'rotate'; model.changed(); }}>Поворот</button>
          <span className="sep" />
          <button className={model.safeZones ? 'on' : ''} onClick={() => { model.safeZones = !model.safeZones; model.changed(); }}>Safe zones</button>
          {model.solo.size > 0 && <button className="on" onClick={() => { model.solo = new Set(); model.changed(); }}>Solo · {model.solo.size} ✕</button>}
        </div>
      )}
      <div className="viewport" ref={box}>
        <canvas ref={canvas} data-testid="viewport" />
        {hud && <span className="hud">{hud}{scene && model.view !== 'camera' ? ` · ${VIEWS.find((v) => v[0] === model.view)![1]}` : ''}</span>}
        <span className="hud fps mono small" title="Кадров в секунду в превью">{fps} fps</span>
        {model.safeZones && scene && <div className="safe" aria-hidden><div style={{ inset: '5%' }} /><div style={{ inset: '10%' }} /></div>}
        {edit && (
          <input className="text-edit" autoFocus aria-label="Текст слоя" style={{ left: edit.x, top: edit.y }} value={edit.text}
            onChange={(e) => setEdit({ ...edit, text: e.target.value })} onBlur={commitText}
            onKeyDown={(e) => { if (e.key === 'Enter') commitText(); if (e.key === 'Escape') setEdit(null); e.stopPropagation(); }} />
        )}
        {failed && <div className="empty">Не удалось включить WebGL — превью недоступно.<br />Обнови драйвер видеокарты. Монтаж и сохранение работают.<br /><span className="small quiet">{failed}</span></div>}
        {!doc.shots.length && <div className="empty">Шотов пока нет.<br />Поставь плейхед и нажми «+ Шот» внизу или плитку «Шот» слева.</div>}
      </div>
    </div>
  );
}
