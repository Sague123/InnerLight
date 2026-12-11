import * as THREE from 'three';
import { cameraPose } from '../../../core/camera.js';
import { EASES, type Frame, type InstanceFrame, type LayerFrame, type ShotFrame } from '../../../core/evaluate.js';
import type { ProjectDoc } from '../../../core/schema.js';

/**
 * Рисует Frame из evaluate(doc, t). Сам ничего не анимирует: всё, что меняется во времени,
 * уже посчитано в кадре. Объекты кэшируются по id слоя, текстуры текста — по содержимому.
 *
 * Пока (этап 5): камера, 3D-текст (плоскость с текстурой), свет, фон окружения, аниматор «Появление»,
 * переходы fade/flash (остальные — склейкой). Эффекты, частицы, модели, HDRI — этапы 6–7.
 */

const deg = (x: number) => (x * Math.PI) / 180;
const v3 = (x: unknown, d: [number, number, number] = [0, 0, 0]) => (Array.isArray(x) && x.length === 3 ? (x as [number, number, number]) : d);
const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);

interface TextCache { key: string; mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>; aspect: number }

export class FrameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.05, 500);
  #scenes = new Map<string, { scene: THREE.Scene; objects: Map<string, THREE.Object3D> }>();
  #texts = new Map<string, TextCache>();
  #overlay: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  #overlayScene = new THREE.Scene();
  #overlayCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.autoClear = false;
    this.#overlay = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, depthTest: false }));
    this.#overlayScene.add(this.#overlay);
  }

  setSize(w: number, h: number, pixelRatio = 1) {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
  }

  render(frame: Frame, doc: ProjectDoc) {
    const r = this.renderer;
    r.setClearColor(0x0b0b0e, 1);
    r.clear();
    const tr = frame.transition;
    const shot = tr ? frame.shots[tr.progress < 0.5 ? 0 : 1] : frame.shots[0];
    if (shot) {
      const { scene } = this.#build(shot, doc);
      const pose = cameraPose(shot.layers.find((l) => l.type === 'camera'), frame.t, doc.comp.seed);
      const c = this.camera;
      c.fov = pose.fov;
      c.position.set(...pose.position);
      c.up.set(0, 1, 0);
      c.lookAt(...pose.target);
      c.rotateZ(deg(pose.roll));
      c.updateProjectionMatrix();
      r.render(scene, c);
    }
    // переход: затемнение/вспышка вокруг склейки
    if (tr && (tr.type === 'fade' || tr.type === 'flash')) {
      const k = 1 - Math.abs(tr.progress - 0.5) * 2;
      this.#overlay.material.color.set(tr.type === 'flash' ? str(tr.params.color, '#FFFFFF') : '#000000');
      this.#overlay.material.opacity = Math.max(0, Math.min(1, k));
      r.render(this.#overlayScene, this.#overlayCam);
    }
  }

  dispose() {
    for (const { scene } of this.#scenes.values()) scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); });
    for (const t of this.#texts.values()) { t.mesh.material.map?.dispose(); t.mesh.material.dispose(); t.mesh.geometry.dispose(); }
    this.renderer.dispose();
  }

  /* ─── сцена шота ─── */

  #build(shot: ShotFrame, doc: ProjectDoc) {
    let entry = this.#scenes.get(shot.id);
    if (!entry) {
      entry = { scene: new THREE.Scene(), objects: new Map() };
      entry.scene.add(new THREE.HemisphereLight(0xffffff, 0x202028, 0.35));
      this.#scenes.set(shot.id, entry);
    }
    const { scene, objects } = entry;
    const alive = new Set<string>();
    scene.background = null;
    for (const l of shot.layers) {
      alive.add(l.id);
      let obj = objects.get(l.id);
      const want = kindOf(l);
      if (obj && obj.userData.kind !== want) { scene.remove(obj); objects.delete(l.id); obj = undefined; }
      if (!obj) {
        obj = this.#create(l);
        obj.userData.kind = want;
        objects.set(l.id, obj);
        scene.add(obj);
      }
      this.#update(obj, l, shot, doc, scene);
    }
    // родители: прикрепляем к объекту родителя, сохраняя локальные трансформации
    for (const l of shot.layers) {
      const obj = objects.get(l.id)!;
      const parent = l.parent ? objects.get(l.parent) : undefined;
      const want = parent ?? scene;
      if (obj.parent !== want) want.add(obj);
    }
    for (const [id, obj] of objects) if (!alive.has(id)) { obj.removeFromParent(); objects.delete(id); }
    return entry;
  }

  #create(l: LayerFrame): THREE.Object3D {
    switch (kindOf(l)) {
      case 'text': return new THREE.Group();
      case 'directional': { const d = new THREE.DirectionalLight(); d.add(d.target); return d; }
      case 'spot': { const s = new THREE.SpotLight(); s.add(s.target); return s; }
      case 'point': case 'area': return new THREE.PointLight();
      default: return new THREE.Group();
    }
  }

  #update(obj: THREE.Object3D, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc, scene: THREE.Scene) {
    const p = l.params;
    obj.visible = true;
    if (l.type === 'environment') {
      scene.background = p.background === true ? new THREE.Color(str(p.color, '#0B0B0E')) : null;
      return;
    }
    if (l.type === 'light') {
      const light = obj as THREE.Light;
      light.color.set(str(p.color, '#FFFFFF'));
      light.intensity = num(p.intensity, 1) * (l.params.kind === 'directional' ? 2 : 20);
      light.position.set(...v3(p.position, [2, 3, 4]));
      if (light instanceof THREE.SpotLight) { light.angle = deg(num(p.angle, 30)) / 2; light.penumbra = num(p.softness, 0.3); }
      if (light instanceof THREE.DirectionalLight || light instanceof THREE.SpotLight) light.target.position.set(...v3(p.target).map((x, i) => x - v3(p.position, [2, 3, 4])[i]!) as [number, number, number]);
      return;
    }
    if (l.type === 'text3d') {
      this.#text(obj as THREE.Group, l, shot, doc);
      return;
    }
    // пока не рисуются: частицы, модели, код, корректирующие (этапы 6–7)
    obj.visible = false;
  }

  #text(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const p = l.params;
    let text = str(p.text, '');
    if (l.source?.startsWith('lyric:')) text = doc.words.find((w) => w.id === l.source!.slice(6))?.text.replace(/\*/g, '') ?? text;
    const font = str(p.font, 'Unbounded'), color = str(p.color, '#F4F5F7'), align = str(p.align, 'center'), tracking = num(p.tracking, 0);
    const key = JSON.stringify([text, font, color, align, tracking]);
    let cache = this.#texts.get(l.id);
    if (!cache || cache.key !== key) {
      if (cache) { group.remove(cache.mesh); cache.mesh.material.map?.dispose(); cache.mesh.material.dispose(); cache.mesh.geometry.dispose(); }
      const { texture, aspect } = textTexture(text, font, color, tracking);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({
        // свет слоёв красит текст; слабое свечение — чтобы текст был виден и без света
        map: texture, emissiveMap: texture, emissive: 0xffffff, emissiveIntensity: 0.35,
        roughness: 0.55, metalness: 0, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      }));
      cache = { key, mesh, aspect };
      this.#texts.set(l.id, cache);
      group.add(mesh);
    }
    const size = num(p.size, 1);
    const w = size * cache.aspect;
    cache.mesh.scale.set(w, size, 1);
    cache.mesh.position.x = align === 'left' ? w / 2 : align === 'right' ? -w / 2 : 0;

    // аниматор «Появление» (пока на весь слой; по буквам/словам — этап 6)
    let pos = v3(p.position), sc = num(p.scale, 1), op = num(p.opacity, 1);
    for (const a of l.stack.filter((i) => i.type === 'reveal')) ({ pos, sc, op } = reveal(a, shot.local, pos, sc, op));
    group.position.set(...pos);
    group.rotation.set(...(v3(p.rotation).map(deg) as [number, number, number]), 'YXZ');
    group.scale.setScalar(sc);
    cache.mesh.material.opacity = Math.max(0, Math.min(1, op));
  }
}

function kindOf(l: LayerFrame): string {
  if (l.type === 'light') return String(l.params.kind ?? 'point');
  if (l.type === 'text3d') return 'text';
  return l.type;
}

function reveal(a: InstanceFrame, local: number, pos: [number, number, number], sc: number, op: number) {
  const q = a.params;
  const u = Math.max(0, Math.min(1, (local - num(q.start, 0)) / Math.max(0.001, num(q.duration, 0.3))));
  const ease = EASES[(q.ease as keyof typeof EASES) ?? 'ease'] ?? EASES.ease;
  const k = ease(u);
  const from = v3(q.fromPosition, [0, -0.3, 0]);
  return {
    pos: pos.map((x, i) => x + from[i]! * (1 - k)) as [number, number, number],
    sc: sc * (num(q.fromScale, 1) + (1 - num(q.fromScale, 1)) * k),
    op: op * (num(q.fromOpacity, 0) + (1 - num(q.fromOpacity, 0)) * Math.min(1, u * 1.5)),
  };
}

function textTexture(text: string, font: string, color: string, tracking: number) {
  const px = 160, pad = 24;
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const css = `800 ${px}px "${font}", "Inter", "Segoe UI", "Helvetica Neue", Arial, sans-serif`;
  g.font = css;
  const letter = tracking * px;
  const width = Math.max(1, Math.ceil(g.measureText(text || ' ').width + letter * Math.max(0, text.length - 1)) + pad * 2);
  c.width = width; c.height = px + pad * 2;
  g.font = css;
  g.fillStyle = color;
  g.textBaseline = 'middle';
  if ('letterSpacing' in g) (g as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${letter}px`;
  g.fillText(text, pad, c.height / 2);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, aspect: c.width / c.height };
}
