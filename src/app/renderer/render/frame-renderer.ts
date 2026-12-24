import * as THREE from 'three';
import { dataSources, drawOrder, inFrame, inScene, isData, isGuide, needsChain, occlusionOf, ownBlend, pairOf, PLANES, VISUAL } from '../../../core/draw-order.js';
import { secondInputStatus } from '../../../core/second-input.js';
import { temporalTaps, type TemporalTaps } from '../../../core/motion/temporal.js';
import { occlusionFrameStatus } from '../../../core/hlae/occlusion.js';
import { cameraForRect, takePlacement } from '../../../core/hlae/frame-rect.js';
import { HlaeComposite } from './hlae.js';
import { pairFrameStatus } from '../../../core/hlae/bw.js';
import { evaluate, frameShot, scenesOf, trackOfShot, visibleShot, visibleShots } from '../../../core/evaluate.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { attenuation, kelvinTint, spotFactor } from '../../../core/light.js';
import { AssetStore, EnvCache } from './assets.js';
import { buildText3D, glyphFontReady, glyphFontTried, loadGlyphFont } from './glyphs.js';
import { defaultMaterial, syncMaterial, type AnyMaterial } from './materials.js';
import { CHAIN_FX, POST_CHAIN_ONLY, type ChainItem, type FxChain } from './fx-chain.js';
import { bokehAlphaOf, nestedMaterial, setAdditive, Stage, TrackBlend, type NestedImage } from './nested.js';
import { cameraPose, type CameraPose } from '../../../core/camera.js';
import { ParticleSim, type ParticleFrame } from '../../../core/particles.js';
import type { Frame, InstanceFrame, LayerFrame, ShotFrame, TransitionFrame } from '../../../core/evaluate.js';
import { BLEND_MODES, type BlendMode } from '../../../core/registry.js';
import type { ProjectDoc } from '../../../core/schema.js';
import { collectPost, type PostState } from './post.js';
import { layoutText, revealUnit, TEXT_PX, textPoints, type TextLayout } from './text.js';
import { mediaFrameSize, mediaOf, mediaTime } from '../../../core/media.js';
import { ACES_INVERSE_GLSL } from './aces.js';
import type { MediaTextures } from './media.js';
import { syncShape, worldPerPixel } from './shapes.js';
import { syncLightArcs } from './light-arcs.js';
import { lightArcs } from '../../../core/light-arcs.js';
import { SHAPE_PX_PER_M } from '../../../core/shape.js';
import { textFrame } from '../../../core/text/animate.js';
import { layoutText as layoutText2D, textStyle } from '../../../core/text/layout.js';
import { TEXT_LAYER } from '../../../core/text/specs.js';
import { textFonts } from './text-fonts.js';
import { drawText, textSheet } from './text-raster.js';
import { TextImages, textMaterial } from './text2d.js';

/**
 * Рисует Frame из evaluate(doc, t). Сам ничего не анимирует: всё, что меняется во времени,
 * уже посчитано в кадре. Объекты кэшируются по id слоя, атлас текста — по содержимому.
 *
 * Есть: камера с DOF, 3D-текст (по буквам / словам / строкам, размытие, свечение, вспышка, свет слоёв),
 * свет, фон окружения, пост шота и корректирующие слои (bloom, цветокор, виньетка, зерно, хром. аберрация,
 * размытия, искажение, вспышка, кашетирование), переходы fade / flash / zoom / whip.
 * Пока нет: частицы (этап 7), модели, код-слои, HDRI, тени, «жидкость».
 */

const deg = (x: number) => (x * Math.PI) / 180;
const v3 = (x: unknown, d: [number, number, number] = [0, 0, 0]) => (Array.isArray(x) && x.length === 3 ? (x as [number, number, number]) : d);
const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);

/** Материал одной буквы/слова: маска по своему прямоугольнику атласа, размытие через мипы, цвет без освещения three. */
const UNIT_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const UNIT_FRAG = /* glsl */ `
uniform sampler2D map;
uniform vec4 rect;      // прямоугольник своего фрагмента в UV атласа
uniform vec2 texel;     // 1 / размер атласа
uniform float blur;     // σ размытия, px атласа
uniform vec3 tint;
uniform float opacity;
varying vec2 vUv;
void main() {
  // атлас: R — резкий, G/B/A — размытые σ 6/16/40 px; между ними — интерполяция
  vec4 s = texture2D(map, clamp(vUv, rect.xy, rect.zw));
  float a = blur < 6.0 ? mix(s.r, s.g, blur / 6.0)
          : blur < 16.0 ? mix(s.g, s.b, (blur - 6.0) / 10.0)
          : mix(s.b, s.a, clamp((blur - 16.0) / 24.0, 0.0, 1.0));
  a *= opacity;
  if (a < 0.003) discard;
  gl_FragColor = vec4(tint, a);
}`;

const BLACK = new THREE.Color(0x0b0b0e);
/**
 * Каналы three.js (их 32): 0 — сцена целиком, 1…MAX_CHANNEL — группы сведения, MAP_CHANNEL — сюда на время чтения переносится слой-источник,
 * PARK_CHANNEL — слои «только источник», которым своего канала не хватило: в кадр они не попадают.
 */
const MAX_CHANNEL = 29, MAP_CHANNEL = 30, PARK_CHANNEL = 31;

export { inFrame, needsChain, PLANES };
const fxOf = (l: LayerFrame) => l.stack.filter((i) => CHAIN_FX.has(i.type));

/** Материал слота: у текста лицо и фаска отдельно ('all' — на оба). */
function materialFor(l: LayerFrame, slot: 'face' | 'bevel'): InstanceFrame | undefined {
  const mats = l.stack.filter((i) => i.type === 'material');
  return mats.find((m) => m.params.slot === slot) ?? mats.find((m) => (m.params.slot ?? 'all') === 'all') ?? (slot === 'bevel' ? mats.find((m) => m.params.slot === 'face') : undefined);
}

interface Text3DState { src: unknown; meshes: THREE.Mesh[]; mats: [AnyMaterial | null, AnyMaterial | null][] }

/** Канал three.js для объекта слоя и его мешей (не трогая вложенные слои-потомки). */
function setChannel(obj: THREE.Object3D, ch: number, root = true) {
  if (!root && obj.userData.kind !== undefined) return;
  if (obj instanceof THREE.Light) obj.layers.enableAll();
  else obj.layers.set(ch);
  for (const c of obj.children) setChannel(c, ch, false);
}
/** Канал, на котором слой стоит сейчас. */
const channelOf = (obj: THREE.Object3D) => Math.max(0, 31 - Math.clz32(obj.layers.mask));
/** Частицы: круглый спрайт с мягким краем, размер — в единицах мира (диаметр). */
const POINT_VERT = /* glsl */ `
attribute float psize;
attribute vec4 pcolor;
uniform float scale;
uniform float ortho;
varying vec4 vColor;
void main() {
  vColor = pcolor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float px = ortho > 0.0 ? psize * ortho : psize * scale / max(0.001, -mv.z);
  gl_PointSize = clamp(px, 1.0, 256.0);
  if (px < 1.0) vColor.a *= px; // мельче пикселя — гаснет, а не мерцает
}`;
const POINT_FRAG = /* glsl */ `
uniform float softness;
varying vec4 vColor;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = (1.0 - smoothstep(1.0 - max(0.02, softness), 1.0, d)) * vColor.a;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColor.rgb, a);
}`;

interface ParticleObjects { points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>; lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>; cap: number }

type UnitMesh = THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
interface TextCache { key: string; layout: TextLayout; texture: THREE.DataTexture; units: UnitMesh[]; glows: UnitMesh[] }

function unitMaterial(texture: THREE.Texture, additive: boolean) {
  return new THREE.ShaderMaterial({
    vertexShader: UNIT_VERT, fragmentShader: UNIT_FRAG, transparent: true, side: THREE.DoubleSide,
    depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      map: { value: texture }, rect: { value: new THREE.Vector4() }, texel: { value: new THREE.Vector2() },
      blur: { value: 0 }, tint: { value: new THREE.Color() }, opacity: { value: 1 },
    },
  });
}

export interface RenderOptions {
  /** Свободный вид (сверху, сбоку, орбита). Без него — камера шота. */
  view?: THREE.Camera;
  /** Пост и DOF. По умолчанию — только в виде из камеры. */
  post?: boolean;
  /** Рисуется поверх кадра в той же камере: гизмо, путь камеры, значки света. */
  overlay?: THREE.Scene;
  /** Слои, которые не рисуются (solo/скрытие во вьюпорте — только вид, не документ). */
  hidden?: ReadonlySet<string>;
  /** Рисуется вместе со сценой, с глубиной (сетка): прячется за объектами. Только для вида, не для кадра. */
  helpers?: THREE.Object3D[];
  /** Шот, который правят (выделенный): его камерой рисуются гизмо, в свободном виде виден только он. */
  focus?: string | null;
  /** Solo видеодорожек — только вид, не документ: рисуются лишь эти дорожки. */
  soloTracks?: ReadonlySet<string>;
}

export class FrameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.05, 500);
  #scenes = new Map<string, { scene: THREE.Scene; objects: Map<string, THREE.Object3D> }>();
  #texts = new Map<string, TextCache>();
  /** Пост кадра и вложенных композиций; #st — тот, что рисует сейчас. */
  #main: Stage;
  #st: Stage;
  #stages = new Map<string, Stage>();
  #nested = new Map<string, NestedImage>();
  #blend: TrackBlend;
  #depth = 0;
  #tick = 0;
  #aspect = 16 / 9;
  /** Сцена рисуется на прозрачном фоне и потом ложится в родителя: свет не должен добавлять альфу. */
  #lightOnly = false;
  #empty = new THREE.Scene();
  #lastPose: CameraPose | null = null;
  #sim = new ParticleSim();
  #t = 0;
  /** Время сцены шота, который сейчас собирается (для анимации материалов). */
  #sceneT = 0;
  /** Время сцены шота: им живут эффекты с часами scene (Distortion FX) — цепочка должна видеть то же значение. */
  #setSceneT(t: number) { this.#sceneT = t; this.#st.chain.context.sceneT = t; }
  #view: THREE.Camera | null = null;
  #textPts = new Map<string, Float32Array>();
  /** Документ кадра, который сейчас рисуется (шрифты источника частиц). */
  #docNow: ProjectDoc | null = null;
  #fontsVersion = textFonts.book.version;
  #hiddenNow: ReadonlySet<string> | undefined;
  #particleCounts = new Map<string, number>();
  /** Сколько частиц нарисовано у каждого эмиттера в последнем render() (по id слоя) — счётчик Particle Editor. */
  get particleCounts(): ReadonlyMap<string, number> { return this.#particleCounts; }
  /** Файлы проекта (HDRI, текстуры); read задаёт тот, кто знает папку проекта. */
  readonly assets = new AssetStore();
  /** Картинки слоёв 2D-текста: память ограничена (text2d.ts). */
  readonly textImages: TextImages;
  /** Текстуры фото, GIF и видео (превью или точные кадры экспорта); null — медиа не рисуется. */
  media: MediaTextures | null = null;
  #env: EnvCache;
  /** Что рисуется отдельно и кладётся поверх по порядку: слой с эффектами, композиция со своим сведением или группа обычных слоёв над ней. */
  #groups: { ch: number; l: LayerFrame | null; blend: boolean; guide?: boolean }[] = [];
  #hlae: HlaeComposite;
  #postChain: ChainItem[] = [];
  #ctx: { doc: ProjectDoc; shot: ShotFrame; hidden?: ReadonlySet<string>; t: number; cam: THREE.Camera } | null = null;
  /** Экспорт с глобальным затвором (`mb > 1`) ставит true: локальный Motion Blur тогда ничего не размывает (нет двойного размытия). */
  globalShutter = false;
  /** Выделено промежуточных целей цепочек эффектов, вместе с вложенными композициями (диагностика/тесты памяти). */
  get fxTargetCount(): number { return [this.#main, ...this.#stages.values()].reduce((n, s) => n + s.chain.targetCount, 0); }
  /** Бюджет Distortion FX последнего кадра: preview — живой просмотр и пререндер, final — экспорт и точный кадр. */
  get fxQuality(): 'draft' | 'preview' | 'final' { return this.#main.chain.context.quality; }
  /**
   * Временной Motion Blur в последнем кадре: сколько слоёв, сколько выборок использовано из полного числа и взяты ли кадры видео по выборкам.
   * null — в кадре нет локального Motion Blur. `exact` — кадр построен как в экспорте (все выборки, точные кадры видео).
   */
  temporalInfo: { layers: number; used: number; full: number; exact: boolean } | null = null;
  /** Собирается сцена другого момента (выборка затвора или эхо): вложенный Motion Blur не запускается, пипетка не читает. */
  #sampling = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.autoClear = false;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    RectAreaLightUniformsLib.init();
    this.#env = new EnvCache(this.renderer, this.assets);
    this.textImages = new TextImages(this.renderer);
    this.#blend = new TrackBlend(this.renderer);
    this.#hlae = new HlaeComposite(this.renderer);
    this.#main = this.#st = this.#newStage(true);
  }

  #newStage(output: boolean): Stage {
    const st = new Stage(this.renderer, this.camera, { layers: (write, read) => this.#composeLayers(write, read), post: (write, read) => this.#runPostChain(write, read) }, output);
    st.chain.secondInputs = { get: (ref, w, h, space) => this.#secondInput(ref, w, h, space) };
    return st;
  }

  setSize(w: number, h: number, pixelRatio = 1) {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(w, h, false);
    const s = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.#main.setPixels(s.x, s.y);
    this.camera.aspect = this.#aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Шот, который правится и чьей камерой смотрят гизмо: предпочтённый (выделенный), если он виден в кадре,
   * иначе — видимый шот самой верхней дорожки.
   */
  static focusShot(frame: Frame, prefer?: string | null): ShotFrame | undefined {
    const vis = visibleShots(frame);
    return (prefer ? vis.find((s) => s.id === prefer) : undefined) ?? vis[vis.length - 1];
  }

  /** Поставить камеру кадра (камеру шота) и вернуть её позу. shot не задан — шот в фокусе. */
  poseCamera(frame: Frame, doc: ProjectDoc, prefer?: string | null): CameraPose | null {
    const shot = FrameRenderer.focusShot(frame, prefer);
    return shot ? this.#pose(shot, shot.time, doc) : null;
  }

  #pose(shot: ShotFrame, t: number, doc: ProjectDoc): CameraPose {
    const pose = cameraPose(shot.layers.find((l) => l.type === 'camera'), t, doc.comp.seed);
    const c = this.camera;
    c.fov = pose.fov;
    c.aspect = this.#depth ? this.#st.w / this.#st.h : this.#aspect;
    // запись в кадре другой формы (или сдвинута, увеличена): пирамида камеры записи — ровно в прямоугольник её картинки
    const pl = takePlacement(doc, shot);
    if (pl && typeof pl !== 'string' && (Math.abs(pl.rect.x) > 1e-6 || Math.abs(pl.rect.y) > 1e-6 || Math.abs(pl.rect.w - pl.frame.w) > 1e-6 || Math.abs(pl.rect.h - pl.frame.h) > 1e-6)) {
      const k = cameraForRect(pose.fov, pl);
      c.fov = k.vfov;
      c.setViewOffset(pl.frame.w, pl.frame.h, -k.dx, -k.dy, pl.frame.w, pl.frame.h);
    } else if (c.view?.enabled) c.clearViewOffset();
    c.position.set(...pose.position);
    c.up.set(0, 1, 0);
    c.lookAt(...pose.target);
    c.rotateZ(deg(pose.roll));
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    this.#lastPose = pose;
    return pose;
  }

  /**
   * Кадр: видеодорожки снизу вверх, каждая — своим шотом через пост; нижняя непрозрачна (как до дорожек),
   * верхние — с прозрачным фоном, сводятся по непрозрачности и режиму наложения шота. Одна дорожка без прозрачности
   * рисуется сразу на экран, как раньше. В свободном виде (o.view) — только шот в фокусе.
   */
  render(frame: Frame, doc: ProjectDoc, o: RenderOptions = {}) {
    const r = this.renderer;
    this.temporalInfo = null;
    this.#particleCounts.clear();
    this.#tick++;
    this.textImages.begin();
    this.#docNow = doc;
    // шрифты догрузились — частицы, рождённые из 2D-текста, считаются заново от его настоящих букв
    if (this.#fontsVersion !== textFonts.book.version) { this.#fontsVersion = textFonts.book.version; this.#sim = new ParticleSim(); }
    // камера с непрочитанным треком записи: поза ещё не та — кадр не готов (в пререндер не идёт), трек начинает читаться
    this.media?.checkCameras(doc, frame.tracks.flatMap((x) => x.shots));
    const focus = FrameRenderer.focusShot(frame, o.focus);
    let tracks = frame.tracks;
    if (o.soloTracks?.size) tracks = tracks.filter((tr) => o.soloTracks!.has(tr.id));
    if (o.view) { const tr = focus ? trackOfShot(frame, focus.id) : tracks[tracks.length - 1]; tracks = tr ? [tr] : []; }
    const first = tracks[0] ? visibleShot(tracks[0]) : undefined;
    const direct = tracks.length <= 1 && (!first || (first.opacity >= 0.999 && first.blend === 'normal'));
    if (direct) this.#renderTrack(tracks[0] && visibleShot(tracks[0]), tracks[0]?.transition ?? null, frame.t, doc, o, { screen: true, opaque: true });
    else {
      const size = r.getDrawingBufferSize(new THREE.Vector2());
      const acc = [this.#accRT(0, size), this.#accRT(1, size)];
      let cur = 0;
      tracks.forEach((tr, i) => {
        const shot = visibleShot(tr)!;
        if (i === 0 && shot.opacity >= 0.999 && shot.blend === 'normal') {
          this.#renderTrack(shot, tr.transition, frame.t, doc, o, { screen: false, opaque: true });
          this.#st.chain.copy(this.#st.composer.readBuffer.texture, acc[cur]!);
          return;
        }
        if (i === 0) {
          // под нижней дорожкой с прозрачностью — фон клипа (пустой кадр через тот же пост)
          this.#renderTrack(undefined, null, frame.t, doc, o, { screen: false, opaque: true });
          this.#st.chain.copy(this.#st.composer.readBuffer.texture, acc[cur]!);
        }
        this.#renderTrack(shot, tr.transition, frame.t, doc, o, { screen: false, opaque: i === 0 });
        this.#st.chain.pass('blendTrack', acc[cur]!.texture, acc[1 - cur]!, { top: this.#st.composer.readBuffer.texture, w: shot.opacity, mode: Math.max(0, BLEND_MODES.indexOf(shot.blend as BlendMode)) });
        cur = 1 - cur;
      });
      if (!tracks.length) this.#renderTrack(undefined, null, frame.t, doc, o, { screen: true, opaque: true });
      else this.#st.chain.copy(acc[cur]!.texture, null);
    }
    this.#sweep();
    // гизмо, значки и замеры — в камере шота в фокусе
    if (focus && !o.view) this.#pose(focus, focus.time, doc);
    if (o.overlay) {
      r.setRenderTarget(null);
      r.clearDepth();
      r.render(o.overlay, o.view ?? this.camera);
    }
  }

  #acc: THREE.WebGLRenderTarget[] = [];
  #accRT(i: number, size: THREE.Vector2): THREE.WebGLRenderTarget {
    let t = this.#acc[i];
    if (!t) { t = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthBuffer: false }); this.#acc[i] = t; }
    if (t.width !== size.x || t.height !== size.y) t.setSize(size.x, size.y);
    return t;
  }

  /** Один шот дорожки (или пустой кадр) через весь пост: на экран или в composer.readBuffer. */
  /** Рисуется ли сейчас непрозрачная (нижняя) дорожка — для прозрачных пустота остаётся прозрачной. */
  #opaque = true;

  #renderTrack(shot: ShotFrame | undefined, transition: TransitionFrame | null, t: number, doc: ProjectDoc, o: RenderOptions, out: { screen: boolean; opaque: boolean }) {
    const r = this.renderer;
    // сначала — картинки вложенных композиций: у них своя камера и свой пост
    if (shot) this.#renderNested(shot, t, doc, o.hidden, out.opaque);
    // камера и материалы — по времени сцены шота (слоумо, стоп-кадр); частицы сами переводят реальное время в сценное
    const pose = shot ? this.#pose(shot, shot.time, doc) : null;
    const cam = o.view ?? this.camera;
    this.#t = t;
    this.#st.chain.context = { fps: doc.comp.fps, seed: doc.comp.seed, sceneT: shot?.time ?? t, quality: this.media?.exact ? 'final' : 'preview' };
    this.#setSceneT(shot?.time ?? t);
    this.#view = cam;
    this.#hiddenNow = o.hidden;
    const scene = shot ? this.#build(shot, doc, o.hidden).scene : this.#empty;
    if (shot) this.#lightText(shot, scene);
    this.#ctx = shot ? { doc, shot, hidden: o.hidden, t, cam } : null;
    if (shot) this.#assignChannels(shot);
    else this.#groups = [];
    const usePost = o.post ?? !o.view;
    const post: PostState = collectPost(shot, transition, t);
    this.#postChain = usePost && shot ? postChainItems(shot) : [];
    this.#st.layerPass.enabled = this.#groups.length > 0;
    this.#st.postChainPass.enabled = this.#postChain.length > 0;
    r.setRenderTarget(null);
    r.setClearColor(0x0b0b0e, 1);
    if (out.screen) r.clear();
    this.#st.renderPass.scene = scene;
    this.#st.renderPass.camera = cam;
    // верхняя дорожка: фон прозрачный (перекрывают только объекты и фон «Окружения»)
    this.#st.renderPass.clearColor = out.opaque ? new THREE.Color(0x0b0b0e) : new THREE.Color(0, 0, 0);
    this.#st.renderPass.clearAlpha = out.opaque ? 1 : 0;
    // DOF — только в виде из камеры
    // размытие по глубине из эффекта «Размытие» — тот же DOF, но со своей дистанцией резкости
    const depth = usePost && !o.view ? post.depthBlur : null;
    const aperture = depth ? Math.min(1, depth.amount) : usePost && !o.view && pose ? pose.aperture : 0;
    this.#st.bokeh.enabled = aperture > 0.001;
    const matte = bokehAlphaOf(this.#st);
    if (matte) matte.enabled = this.#st.bokeh.enabled && !out.opaque;
    if (this.#st.bokeh.enabled && pose) {
      this.#st.bokeh.scene = scene;
      this.#st.bokeh.camera = cam;
      const u = this.#st.bokeh.uniforms as Record<string, { value: number }>;
      u.focus!.value = depth ? depth.focus : pose.focusDistance;
      u.aperture!.value = aperture * 0.02;
      u.maxblur!.value = 0.006 + aperture * 0.012;
    }
    for (const v of this.#st.bloom.bloomTintColors) { const c = new THREE.Color(post.bloom.tint); v.set(c.r, c.g, c.b); }
    this.#st.bloom.enabled = usePost && post.bloom.strength > 0.001;
    this.#st.bloom.strength = post.bloom.strength;
    this.#st.bloom.radius = post.bloom.radius;
    this.#st.bloom.threshold = post.bloom.threshold;
    this.#st.finish.enabled = true;
    const fu = this.#st.finish.uniforms as Record<string, { value: unknown }>;
    post.apply(fu, usePost, new THREE.Vector2(this.#st.w, this.#st.h));
    fu.uKeepAlpha!.value = out.opaque ? 0 : 1;
    this.#st.composer.renderToScreen = out.screen;
    // верхняя дорожка: чёрный фон «по умолчанию» не рисуется — видно нижние дорожки; фон из «Окружения» (включён явно) остаётся
    const bg = scene.background;
    if ((!out.opaque || shot?.montage) && bg === BLACK) scene.background = null;
    this.#opaque = out.opaque;
    for (const h of o.helpers ?? []) scene.add(h);
    try { this.#st.composer.render(); } finally { for (const h of o.helpers ?? []) scene.remove(h); scene.background = bg; this.#opaque = true; }
  }

  /** Загрузить всё, что нужно кадрам документа (HDRI, текстуры, шрифты объёмного текста). Экспорт ждёт это до первого кадра. */
  async prepare(doc: ProjectDoc): Promise<void> {
    const fonts = new Set<string>();
    for (const s of [...doc.shots, ...doc.compositions]) for (const l of s.layers) if (l.type === 'text3d' && l.params.geometry?.value === 'extruded') fonts.add(String(l.params.font?.value ?? 'Unbounded'));
    await Promise.all([this.assets.prepare(doc), textFonts.prepare(doc), ...[...fonts].map(loadGlyphFont)]);
  }

  /** Слой под точкой (NDC −1…1) или null. */
  pick(ndc: THREE.Vector2, camera: THREE.Camera, shotId: string): string | null {
    const entry = this.#scenes.get(shotId);
    if (!entry) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    ray.layers.enableAll();
    // слой «только источник» в кадре не виден — и мышь его не ловит (выбирается в списке слоёв)
    const unseen = new Set([...entry.objects].filter(([, o]) => { const l = o.userData.layerFrame as LayerFrame | undefined; return !!l && (isGuide(l) || isData(l)); }).map(([id]) => id));
    const hits = ray.intersectObjects([...entry.objects.values()], true).filter((h) => h.object.visible && h.object.userData.layer && !unseen.has(h.object.userData.layer as string) && this.#solidAt(h, shotId));
    // слои «в кадре» лежат в одной плоскости: сверху тот, что рисуется позже; фоновые — под объектами сцены
    const rank = (h: THREE.Intersection) => (Math.abs(h.object.renderOrder) >= 500 ? h.object.renderOrder : 0);
    hits.sort((a, b) => rank(b) - rank(a) || a.distance - b.distance);
    return (hits[0]?.object.userData.layer as string | undefined) ?? null;
  }

  /** Композиция — плоскость во весь кадр: мышь попадает в неё только там, где в ней что-то нарисовано. */
  #solidAt(h: THREE.Intersection, shotId: string): boolean {
    const img = this.#nested.get(`${shotId}/${h.object.userData.layer as string}`);
    if (!img || !h.uv || !((h.object as THREE.Mesh).material instanceof THREE.ShaderMaterial)) return true;
    const px = new Uint16Array(4), x = Math.min(img.rt.width - 1, Math.floor(h.uv.x * img.rt.width)), y = Math.min(img.rt.height - 1, Math.floor(h.uv.y * img.rt.height));
    this.renderer.readRenderTargetPixels(img.rt, x, y, 1, 1, px);
    return THREE.DataUtils.fromHalfFloat(px[3]!) > 0.02;
  }

  /** Центр слоя в мире (для гизмо), если слой нарисован. */
  objectOf(shotId: string, layerId: string): THREE.Object3D | undefined {
    return this.#scenes.get(shotId)?.objects.get(layerId);
  }

  get lastPose() { return this.#lastPose; }

  dispose() {
    for (const { scene } of this.#scenes.values()) scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); });
    for (const t of this.#texts.values()) disposeText(t);
    for (const x of [this.#main, ...this.#stages.values()]) x.dispose();
    for (const x of this.#nested.values()) x.rt.dispose();
    this.#blend.dispose();
    this.#hlae.dispose();
    this.#depthRT?.dispose();
    this.#env.dispose();
    this.textImages.dispose();
    this.renderer.dispose();
  }

  /* ─── эффекты слоёв и цепочка поста ─── */

  /**
   * Каналы: 0 — сцена целиком; слой с эффектами рисуется отдельно и ложится поверх. Если есть композиция со своим сведением,
   * слои сводятся строго по порядку (core/draw-order.ts): обычные слои над ней — тоже отдельной группой.
   */
  #assignChannels(shot: ShotFrame) {
    const objects = this.#scenes.get(shot.id)?.objects;
    this.#groups = [];
    if (!objects) return;
    const channel = new Map<string, number>();
    const { items, ordered } = drawOrder(shot.layers.filter((l) => objects.get(l.id)?.visible), shot.post);
    let ch = 0, run = 0;
    for (const it of items) {
      if (it.guide && ch >= MAX_CHANNEL) { channel.set(it.l.id, PARK_CHANNEL); continue; }
      if (it.solo && ch < MAX_CHANNEL) { channel.set(it.l.id, ++ch); this.#groups.push({ ch, l: it.l, blend: it.blend, ...(it.guide ? { guide: true } : {}) }); run = -1; continue; }
      if (ordered && run < 0 && ch < MAX_CHANNEL) { run = ++ch; this.#groups.push({ ch, l: null, blend: false }); }
      channel.set(it.l.id, Math.max(0, run));
    }
    for (const l of shot.layers) { const obj = objects.get(l.id); if (obj) setChannel(obj, channel.get(l.id) ?? 0); }
  }

  /** Отрисовать только канал ch (или всю сцену при ch = -1) в прозрачную цель → текстура из пула цепочки. */
  #isolate(ch: number, w: number, h: number): THREE.Texture {
    const ctx = this.#ctx!;
    const scene = this.#scenes.get(ctx.shot.id)!.scene;
    const r = this.renderer;
    const cam = ctx.cam, mask = cam.layers.mask, bg = scene.background;
    // вся сцена (эхо поста) — без слоёв «только источник»
    if (ch < 0) { cam.layers.enableAll(); cam.layers.disable(PARK_CHANNEL); for (const g of this.#groups) if (g.guide) cam.layers.disable(g.ch); } else { cam.layers.set(ch); scene.background = null; }
    r.setRenderTarget(this.#st.iso);
    r.setClearColor(0x0b0b0e, ch < 0 && this.#opaque ? 1 : 0);
    r.clear();
    r.render(scene, cam);
    cam.layers.mask = mask;
    scene.background = bg;
    const out = this.#st.chain.rt(w, h);
    this.#st.chain.copy(this.#st.iso.texture, out);
    return out.texture;
  }

  /** Прозрачная картинка: слоя в этот момент нет. */
  #blank(w: number, h: number): THREE.Texture {
    const e = this.#st.chain.rt(w, h);
    this.renderer.setRenderTarget(e);
    this.renderer.setClearColor(0, 0);
    this.renderer.clear();
    return e.texture;
  }

  /**
   * Собрать сцену шота на другой момент (выборка эха или затвора) или вернуть её в текущий: вместе с картинками вложенных композиций.
   * Камера остаётся в текущем моменте кадра.
   */
  #sceneAt(shot: ShotFrame, t: number) {
    const ctx = this.#ctx!;
    this.#t = t;
    this.#setSceneT(shot.time);
    this.#renderNested(shot, t, ctx.doc, ctx.hidden, this.#opaque);
    this.#pose(ctx.shot, ctx.shot.time, ctx.doc);
    const scene = this.#build(shot, ctx.doc, ctx.hidden).scene;
    this.#lightText(shot, scene);
    this.#assignChannels(shot);
  }

  /** Выборки другого момента: пометить режим (для медиа и вложенного Motion Blur), выполнить, вернуть сцену в текущий момент кадра. */
  #sampled<T>(mode: 'echo' | 'shutter', run: () => T): T {
    const was = this.#sampling, media = this.media, mediaWas = media?.sampling ?? false;
    this.#sampling = true;
    // внутри выборки затвора точных кадров для эха нет — и оно берёт ближайшие
    if (media && mediaWas !== 'shutter') media.sampling = mode;
    try { return run(); } finally {
      this.#sampling = was;
      if (media) media.sampling = mediaWas;
      this.#sceneAt(this.#ctx!.shot, this.#ctx!.t);
    }
  }

  /** Кадры из прошлого для эха: собрать сцену на момент t − k·delay и отрисовать слой (или всю сцену). Моменты — echoTimes. */
  #echoFrames(layerId: string | null, echo: InstanceFrame, w: number, h: number): THREE.Texture[] {
    const ctx = this.#ctx!;
    return this.#sampled('echo', () => echoTimes(echo, ctx.t).map((t) => {
      const past = t >= 0 ? frameShot(evaluate(ctx.doc, t), ctx.shot.id) : undefined;
      if (!past || (layerId && !past.layers.some((l) => l.id === layerId))) return this.#blank(w, h);
      this.#sceneAt(past, t);
      const ch = layerId ? this.#groups.find((x) => x.l?.id === layerId)?.ch : -1;
      return ch === undefined ? this.#blank(w, h) : this.#isolate(ch, w, h);
    }));
  }

  /* ─── временной Motion Blur слоя ─── */

  /** Качество выборок затвора: экспорт и замеры (точные кадры видео) — все выборки, живое превью — половина. */
  get #temporalQuality(): 'final' | 'preview' { return this.media?.exact ? 'final' : 'preview'; }

  #tapsFor(mb: InstanceFrame, doc: ProjectDoc, t: number): TemporalTaps {
    return temporalTaps(mb.params, { fps: doc.comp.fps, duration: doc.comp.duration, quality: this.#temporalQuality, globalShutter: this.globalShutter }, t);
  }

  /**
   * Моменты, в которые кадру нужны выборки затвора (временной Motion Blur слоёв, в том числе внутри вложенных композиций). Экспорт заранее
   * подгружает кадры видео на эти моменты (`MediaTextures.prepareFrame`): сам рендер синхронный и ждать декодер не может.
   */
  temporalTimes(frame: Frame, doc: ProjectDoc): number[] {
    const out = new Set<number>();
    for (const tr of frame.tracks) for (const top of tr.shots) for (const shot of scenesOf(top)) for (const l of shot.layers) {
      const mb = l.stack.find((i) => i.type === 'motionBlur');
      // слой «только как источник» в кадр не кладётся, его Motion Blur не применяется — выборки для него не нужны
      if (mb && needsChain(l) && !isGuide(l) && !isData(l)) for (const x of this.#tapsFor(mb, doc, frame.t).times) out.add(x);
    }
    return [...out];
  }

  /**
   * Кадр слоя как среднее выборок затвора. Каждая выборка — `evaluate(doc, t_k)`: сцена шота пересобирается на этот момент
   * (скорость, ремап, реверс и стоп-кадр шота, композиций и слоя берутся из документа), слой изолируется и проходит эффекты, стоящие ДО
   * Motion Blur (Shake, Keying, Glow… двигаются вместе со слоем и тоже размываются); эффекты ПОСЛЕ него применяются к накопленному кадру один раз.
   * Накопление последовательное — память ограничена аккумулятором и одной выборкой.
   */
  #temporalLayer(l: LayerFrame, mb: InstanceFrame, taps: TemporalTaps, w: number, h: number): THREE.Texture {
    const ctx = this.#ctx!, chain = this.#st.chain;
    const exact = !!this.media?.exact, full = temporalTaps(mb.params, { fps: ctx.doc.comp.fps, duration: ctx.doc.comp.duration, quality: 'final' }, ctx.t).times.length;
    const prev = this.temporalInfo;
    this.temporalInfo = { layers: (prev?.layers ?? 0) + 1, used: Math.min(prev?.used ?? Infinity, taps.times.length), full: Math.max(prev?.full ?? 0, full), exact: exact && (prev?.exact ?? true) };
    const maps = this.#maps;
    try {
      return this.#sampled('shutter', () => chain.accumulate(w, h, taps.weights, (k) => {
        // картинки второго входа живут одну выборку: после неё их цели возвращаются в пул, и держать на них ссылку нельзя
        this.#maps = new Map();
        const tk = taps.times[k]!;
        const past = Math.abs(tk - ctx.t) < 1e-9 ? ctx.shot : frameShot(evaluate(ctx.doc, tk), ctx.shot.id);
        const pl = past?.layers.find((x) => x.id === l.id);
        if (!past || !pl) return this.#blank(w, h);       // слоя в этот момент нет — вклад прозрачный (слой появляется/исчезает внутри затвора)
        this.#sceneAt(past, tk);
        const ch = this.#groups.find((x) => x.l?.id === l.id)?.ch;
        if (!ch) return this.#blank(w, h);
        const list = fxOf(pl), at = list.findIndex((i) => i.id === mb.id);
        const before = (at < 0 ? list : list.slice(0, at)).filter((i) => i.type !== 'motionBlur');
        return this.#runChain(l.id, this.#isolate(ch, w, h), w, h, before.map((fx) => ({ fx, w: 1 })), tk, false, past);
      }));
    } finally { this.#maps = maps; }
  }

  /* ─── второй вход эффектов (слой-источник), контракт — src/core/second-input.ts ─── */

  /** Владелец цепочки в этот момент (слой или null — пост шота) и кадр шота, по которому ищется слой-источник (при выборках затвора — прошлый). */
  #owner: string | null = null;
  #scope: ShotFrame | null = null;
  /** Уже прочитанные источники этого прохода сведения (у каждой вложенной композиции и выборки затвора — свои). */
  #maps = new Map<string, { tex: THREE.Texture; w: number; h: number } | null>();
  #mapDepth = 0;

  /** Цепочка эффектов от имени слоя (owner) — слой-источник не может сослаться на самого владельца и на цикл. */
  #runChain(owner: string | null, img: THREE.Texture, w: number, h: number, items: ChainItem[], t: number, post = false, scope: ShotFrame | null = null): THREE.Texture {
    const chain = this.#st.chain, o = this.#owner, sc = this.#scope, pr = chain.probe;
    this.#owner = owner; this.#scope = scope;
    chain.probe = owner ? this.#probeFor(owner) : null;
    try { return chain.run(img, w, h, items, t, post); } finally { this.#owner = o; this.#scope = sc; chain.probe = pr; }
  }

  /**
   * Пипетка: взять цвет слоя layer в точке (u, v) кадра (v — вверх) на входе эффекта effect, до него. scope — где лежит слой (`shots/<id>` или
   * `compositions/<id>`): копия слоя с тем же id в другой сцене не читается. Работает со следующим render(); результат — takeProbe().
   */
  armProbe(layer: string, effect: string, u: number, v: number, scope?: string) { this.#probe = { layer, scope: scope ?? null, read: { effect, u, v, result: null } }; }
  takeProbe(): [number, number, number, number] | null { const r = this.#probe?.read.result ?? null; this.#probe = null; return r; }
  #probe: { layer: string; scope: string | null; read: NonNullable<FxChain['probe']> } | null = null;
  /** Пипетка читает только основной проход слоя в текущий момент: не карты, не выборки прошлых моментов и не вложенные композиции (у них свои координаты кадра). */
  #probeFor(owner: string): FxChain['probe'] {
    const p = this.#probe, shot = this.#ctx?.shot;
    if (!p || p.layer !== owner || p.read.result || this.#sampling || this.#mapDepth || this.#depth || !shot) return null;
    return p.scope === null || p.scope === `shots/${shot.id}` || (!!shot.comp && p.scope === `compositions/${shot.comp}`) ? p.read : null;
  }

  #releaseChain() { this.#maps.clear(); this.#st.chain.release(); }

  /**
   * Картинка слоя-источника: тот же момент сцены и размер кадра, слой читается вместе со своими эффектами, цвет — «как на экране» (display)
   * или свет сцены (linear). Источник — любой слой с картинкой: и плашка, и фигура, и композиция, и маска записи.
   * Ссылка на пустой/отсутствующий/выключенный слой, на сам слой-владелец и цикл, глубина EXR — картинки нет (эффект тождествен).
   */
  #secondInput(ref: string, w: number, h: number, space: 'display' | 'linear'): { tex: THREE.Texture; w: number; h: number } | null {
    const ctx = this.#ctx;
    if (!ctx || this.#mapDepth > 8) return null;
    const shot = this.#scope ?? ctx.shot;
    const layers = shot.layers.map((l) => ({ id: l.id, visual: VISUAL.has(l.type), stack: l.stack.map((i) => ({ type: i.type, ref: String(i.params.reference ?? '') })) }));
    if (secondInputStatus(layers, this.#owner, ref) !== 'ok') return null;
    const key = `${this.#t}|${ref}|${w}x${h}|${space}`;
    if (this.#maps.has(key)) return this.#maps.get(key)!;
    const layer = shot.layers.find((l) => l.id === ref)!;
    const obj = this.#scenes.get(shot.id)?.objects.get(ref);
    // глубина записи — числа, а не картинка: её читает только окклюзия
    if (!obj || (layer.type === 'media' && mediaOf(ctx.doc, layer)?.seq?.format === 'exr')) { this.#maps.set(key, null); return null; }
    const chain = this.#st.chain;
    // своя группа — свой канал; слой из общей сцены на время чтения переносится на отдельный и возвращается обратно
    const own = this.#groups.find((x) => x.l?.id === ref), was = channelOf(obj), ch = own?.ch ?? MAP_CHANNEL;
    if (!own) setChannel(obj, ch);
    let img: THREE.Texture;
    try { img = this.#withAlpha(obj, () => this.#isolate(ch, w, h)); } finally { if (!own) setChannel(obj, was); }
    const list = needsChain(layer) ? fxOf(layer).filter((i) => i.type !== 'motionBlur' && i.type !== 'echo') : [];
    if (list.length) {
      this.#mapDepth++;
      try { img = this.#runChain(ref, img, w, h, list.map((fx) => ({ fx, w: 1 })), this.#t, false, this.#scope); } finally { this.#mapDepth--; }
    }
    // композиция со своим сведением рисуется непрозрачной: её прозрачность применяет сведение, а здесь — мы
    const k = ownBlend(layer) ? Math.max(0, Math.min(1, num(layer.params.opacity, 1))) : 1;
    if (k < 0.999) { const m = chain.rt(w, h); chain.pass('mix', img, m, { base: this.#blank(w, h), w: k }); img = m.texture; }
    const out = { tex: space === 'display' ? chain.toDisplay(img, w, h) : img, w, h };
    this.#maps.set(key, out);
    return out;
  }

  /** Внутри композиции свет со сложением не пишет альфу (см. setAdditive), а источнику она нужна: по ней читается матте. */
  #withAlpha<T>(obj: THREE.Object3D, run: () => T): T {
    const mats = new Set<THREE.Material>();
    if (this.#lightOnly) obj.traverse((o) => { const m = (o as THREE.Mesh).material; for (const x of Array.isArray(m) ? m : m ? [m] : []) if (x.blending === THREE.CustomBlending && x.blendSrcAlpha === THREE.ZeroFactor) mats.add(x); });
    for (const m of mats) setAdditive(m, false);
    try { return run(); } finally { for (const m of mats) setAdditive(m, true); }
  }

  #composeLayers(write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    const w = read.width, h = read.height;
    // слои «только как источник» в кадр не кладутся: у них свой канал, его читают другие слои
    const groups = this.#groups.filter((g) => !g.guide);
    let base = read.texture;
    groups.forEach(({ l, blend, ch: ch0 }, i) => {
      // эхо пересобирает сцену: канал слоя мог стать другим
      const ch = l ? this.#groups.find((x) => x.l?.id === l.id)?.ch : ch0;
      const last = i === groups.length - 1;
      const pair = l ? pairOf(l) : null;
      const skip = () => { if (last) this.#st.chain.copy(base, write); };
      if (!ch) return skip();
      if (l && pair) {
        // пара HLAE: без прохода на белом (или его кадра) слой не рисуется — подменять нечем
        const white = this.#pairPartner(l);
        if (white === null) return skip();
        const black = this.#isolate(ch, w, h), wt = this.#isolate(white, w, h);
        const out = last ? write : this.#st.chain.rt(w, h);
        this.#hlae.pair(base, black, wt, out, Math.max(0, Math.min(1, num(l.params.opacity, 1))), String(pair.params.space ?? 'linear'));
        base = out.texture;
        return;
      }
      // эффекты, которые слой не нарисовал сам (плоский текст сам умеет свечение, размытие и вспышку)
      const list = l && needsChain(l) ? fxOf(l) : [];
      // временной Motion Blur: до него — внутри выборок, после — на накопленном кадре; вложенный запуск и тождественные настройки пропускаются
      const mbAt = this.#sampling ? -1 : list.findIndex((x) => x.type === 'motionBlur');
      const taps = mbAt >= 0 ? this.#tapsFor(list[mbAt]!, this.#ctx!.doc, this.#ctx!.t) : null, blur = !!taps && !taps.identity;
      let img = l && blur ? this.#temporalLayer(l, list[mbAt]!, taps, w, h) : this.#isolate(ch, w, h);
      const echo = list.find((x) => x.type === 'echo');
      if (l && echo) img = this.#st.chain.composeEcho(img, this.#echoFrames(l.id, echo, w, h), w, h, echo);
      const rest = (blur ? list.slice(mbAt + 1) : list).filter((x) => x.type !== 'motionBlur');
      if (l && rest.length) img = this.#runChain(l.id, img, w, h, rest.map((fx) => ({ fx, w: 1 })), this.#ctx!.t);
      const out = last ? write : this.#st.chain.rt(w, h);
      // окклюзия по глубине записи: только при статусе ok, иначе — обычное «поверх» (ложной окклюзии нет)
      const occ = l ? this.#occlusion(l) : null;
      if (occ) {
        this.#hlae.occlude(base, img, this.#isolateDepth(ch, w, h), out, occ);
        base = out.texture;
        return;
      }
      if (l && blend && ownBlend(l)) this.#blend.render(base, img, out, Math.max(0, Math.min(1, num(l.params.opacity, 1))), Math.max(0, BLEND_MODES.indexOf(str(l.params.blend, 'normal') as BlendMode)));
      else this.#st.chain.over(base, img, out);
      base = out.texture;
    });
    if (!groups.length) this.#st.chain.copy(read.texture, write);
    this.#releaseChain();
  }

  /** Окклюзия слоя l в этом кадре: текстура глубины записи и параметры, или null — не закрывать (см. OCCLUSION_STATUS_TEXT). */
  #occlusion(l: LayerFrame) {
    const fx = occlusionOf(l), ctx = this.#ctx;
    // только в виде из камеры записи: в свободном виде пиксели кадра не пиксели записи
    if (!fx || !ctx || !this.media || ctx.cam !== this.camera) return null;
    const pl = takePlacement(ctx.doc, ctx.shot);
    if (!pl || typeof pl === 'string') return null;
    const st = occlusionFrameStatus(ctx.doc, ctx.shot.layers, l, pl.take);
    if (st.status !== 'ok' || !st.depth) return null;
    const rec = this.media.depthTexture(st.depth.media, st.depth.index);
    if (!rec) return null;
    // картинка записи в кадре (uv, v вверх): кадр сцены → uv записи
    const F = pl.frame, R = pl.rect;
    const rect: [number, number, number, number] = [R.x / F.w, 1 - (R.y + R.h) / F.h, R.w / F.w, R.h / F.h];
    return { rec, rect, invProj: (ctx.cam as THREE.PerspectiveCamera).projectionMatrixInverse, enc: st.depth.encoding, metersPerUnit: st.depth.metersPerUnit, soft: Math.max(0, num(fx.params.softness, 0.05)), bias: Math.max(0, num(fx.params.bias, 0.1)) };
  }

  /** Глубина объектов канала ch (запись глубины включена у всех их материалов, цвет не пишется) → DepthTexture. */
  #depthRT: THREE.WebGLRenderTarget | null = null;
  #isolateDepth(ch: number, w: number, h: number): THREE.Texture {
    let rt = this.#depthRT;
    if (!rt || rt.width !== w || rt.height !== h) {
      rt?.dispose();
      rt = this.#depthRT = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, depthTexture: new THREE.DepthTexture(w, h, THREE.FloatType) });
    }
    const ctx = this.#ctx!, scene = this.#scenes.get(ctx.shot.id)!.scene, cam = ctx.cam, r = this.renderer;
    const mask = cam.layers.mask, bg = scene.background;
    cam.layers.set(ch); scene.background = null;
    const saved = new Map<THREE.Material, [boolean, boolean, boolean]>();
    scene.traverse((o) => {
      if (!o.layers.isEnabled(ch)) return;
      const mats = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      for (const mat of Array.isArray(mats) ? mats : mats ? [mats] : []) {
        if (!saved.has(mat)) saved.set(mat, [mat.depthWrite, mat.colorWrite, mat.depthTest]);
        mat.depthWrite = true; mat.colorWrite = false; mat.depthTest = true;
      }
    });
    try {
      r.setRenderTarget(rt);
      r.setClearColor(0, 0);
      r.clear(true, true, false);
      r.render(scene, cam);
    } finally {
      for (const [m, [dw, cw, dt]] of saved) { m.depthWrite = dw; m.colorWrite = cw; m.depthTest = dt; }
      cam.layers.mask = mask; scene.background = bg;
    }
    return rt.depthTexture!;
  }

  /**
   * Канал прохода «на белом» для пары слоя l, или null — сводить нечем: ссылки нет, слоя нет или он выключен,
   * или кадра одного из проходов нет в записи (пропуск: показан соседний — чёрный и белый разных моментов дали бы ложную альфу).
   */
  #pairPartner(l: LayerFrame): number | null {
    const { status, partner } = pairFrameStatus(this.#ctx?.shot.layers ?? [], l);
    if (status !== 'ok' || !partner) return null;
    return this.#groups.find((x) => x.l?.id === partner.id)?.ch ?? null;
  }

  #runPostChain(write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    const w = read.width, h = read.height;
    let img: THREE.Texture = read.texture;
    const echo = this.#postChain.find((x) => x.fx.type === 'echo');
    if (echo) {
      const past = this.#echoFrames(null, echo.fx, w, h);
      const eco = this.#st.chain.composeEcho(img, past, w, h, echo.fx);
      if (echo.w < 0.999) { const m = this.#st.chain.rt(w, h); this.#st.chain.pass('mix', eco, m, { base: img, w: echo.w }); img = m.texture; } else img = eco;
    }
    img = this.#runChain(null, img, w, h, this.#postChain, this.#ctx?.t ?? 0, true);
    this.#st.chain.copy(img, write);
    this.#releaseChain();
  }

  /* ─── вложенные композиции ─── */

  /**
   * Картинки всех композиций сцены (и вложенных в них) → #nested по пути экземпляра. Размер — пиксели родителя: при масштабе 100 %
   * точка в точку, увеличенная композиция рисуется крупнее, а не растягивается.
   */
  #renderNested(shot: ShotFrame, t: number, doc: ProjectDoc, hidden: ReadonlySet<string> | undefined, opaque: boolean) {
    const comps = shot.layers.filter((l) => l.type === 'comp' && l.scene && !hidden?.has(l.id));
    if (!comps.length) return;
    const parent = this.#st, F = shot.size ?? doc.comp;
    const was = { t: this.#t, sceneT: this.#sceneT, view: this.#view, hidden: this.#hiddenNow, ctx: this.#ctx, groups: this.#groups, post: this.#postChain, opaque: this.#opaque, light: this.#lightOnly, owner: this.#owner, scope: this.#scope, maps: this.#maps, mapDepth: this.#mapDepth };
    this.#owner = this.#scope = null; this.#maps = new Map(); this.#mapDepth = 0;
    const { bottom } = drawOrder(shot.layers.filter((l) => !hidden?.has(l.id)), shot.post);
    this.#depth++;
    try {
      for (const l of comps) {
        const sc = l.scene!, px = parent.h / F.h, zoom = Math.max(0, num(l.params.scale, 1)), solid = l.params.space === 'scene';
        if (zoom <= 0) continue;
        const k = solid || zoom <= 1.001 ? 1 : zoom <= 2 ? 2 : 4;
        const fit = Math.min(1, 4096 / (Math.max(sc.size!.w, sc.size!.h) * px * k)) * k * px;
        const exact = k === 1 && Math.abs(sc.size!.w * px - parent.w) < 1 && Math.abs(sc.size!.h * px - parent.h) < 1;
        const w = exact ? parent.w : Math.max(2, Math.round(sc.size!.w * fit)), h = exact ? parent.h : Math.max(2, Math.round(sc.size!.h * fit));
        const id = `${this.#depth}|${w}x${h}`;
        let st = this.#stages.get(id);
        if (!st) { st = this.#newStage(false); this.#stages.set(id, st); }
        st.used = this.#tick;
        st.setPixels(w, h);
        this.#st = st;
        // нижний клип монтажа непрозрачен, как нижняя видеодорожка; клипы выше ведут альфу по её правилам; слои сцены — «только свет»
        const under = opaque && bottom?.id === l.id;
        this.#lightOnly = !under && l.params.mix !== 'track';
        this.#renderTrack(sc, sc.transition ?? null, t, doc, { ...(hidden ? { hidden } : {}) }, { screen: false, opaque: under });
        const mips = solid || zoom < 0.75;
        let img = this.#nested.get(sc.id);
        if (img && (img.mips !== mips || img.rt.width !== w || img.rt.height !== h)) { img.rt.dispose(); img = undefined; }
        img ??= { rt: new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: mips, minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter }), mips, used: 0, w: 0, h: 0 };
        img.used = this.#tick; img.w = w / fit; img.h = h / fit;
        this.#nested.set(sc.id, img);
        this.#st.chain.copy(st.composer.readBuffer.texture, img.rt);
      }
    } finally {
      this.#depth--;
      this.#st = parent;
      this.#t = was.t; this.#sceneT = was.sceneT; this.#view = was.view; this.#hiddenNow = was.hidden; this.#ctx = was.ctx;
      this.#groups = was.groups; this.#postChain = was.post; this.#opaque = was.opaque; this.#lightOnly = was.light;
      this.#owner = was.owner; this.#scope = was.scope; this.#maps = was.maps; this.#mapDepth = was.mapDepth;
    }
  }

  /** Цели и сцены композиций, которых давно нет в кадре, — освободить (видеопамять не растёт при работе с большим проектом). */
  #sweep() {
    const old = this.#tick - 120;
    for (const [k, s] of this.#stages) if (s.used < old) { s.dispose(); this.#stages.delete(k); }
    for (const [k, x] of this.#nested) if (x.used < old) { x.rt.dispose(); this.#nested.delete(k); }
    this.textImages.sweep();
  }

  /** Слой «Композиция»: плоскость с её картинкой — в кадре (пиксели) или в сцене (SHAPE_PX_PER_M пикселей на метр). */
  #compLayer(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const p = l.params, img = l.scene ? this.#nested.get(l.scene.id) : undefined, scale = Math.max(0, num(p.scale, 1));
    group.visible = !!img && scale > 0;
    if (!img || !group.visible) return;
    let mesh = group.userData.mesh as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | undefined;
    if (!mesh) {
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), nestedMaterial());
      mesh.userData.layer = l.id;
      group.add(mesh);
      group.userData.mesh = mesh;
    }
    mesh.material.uniforms.map!.value = img.rt.texture;
    // со своим сведением прозрачность применяет TrackBlend
    mesh.material.uniforms.opacity!.value = ownBlend(l) ? 1 : Math.max(0, Math.min(1, num(p.opacity, 1)));
    if (p.space !== 'scene') { this.#placeInFrame(group, mesh, l, shot, doc, img.w * scale, img.h * scale); return; }
    group.position.set(...v3(p.position));
    group.rotation.set(...(v3(p.rotation).map(deg) as [number, number, number]), 'YXZ');
    group.scale.set((img.w * scale) / SHAPE_PX_PER_M, (img.h * scale) / SHAPE_PX_PER_M, 1);
    mesh.renderOrder = 0;
  }

  /* ─── сцена шота ─── */

  #build(shot: ShotFrame, doc: ProjectDoc, hidden?: ReadonlySet<string>) {
    let entry = this.#scenes.get(shot.id);
    if (!entry) {
      entry = { scene: new THREE.Scene(), objects: new Map() };
      const hemi = new THREE.HemisphereLight(0xffffff, 0x202028, 0.35);
      hemi.layers.enableAll();
      entry.scene.add(hemi);
      this.#scenes.set(shot.id, entry);
    }
    const { scene, objects } = entry;
    const alive = new Set<string>();
    scene.background = BLACK; // фон клипа без слоя окружения
    // отражения по умолчанию — мягкая студия (иначе металл и стекло без окружения чёрные); слой окружения заменит
    const def = this.#env.get('builtin:studio');
    scene.environment = def?.pmrem ?? null;
    scene.environmentIntensity = 0.6;
    scene.environmentRotation.set(0, 0, 0);
    let ground = scene.userData.ground as THREE.Mesh | undefined;
    if (!ground) {
      ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.5 }));
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      ground.userData.ground = true;
      scene.add(ground);
      scene.userData.ground = ground;
    }
    ground.visible = false;
    for (const l of shot.layers) {
      alive.add(l.id);
      let obj = objects.get(l.id);
      const want = kindOf(l);
      if (obj && obj.userData.kind !== want) { obj.removeFromParent(); objects.delete(l.id); obj = undefined; }
      if (!obj) {
        obj = this.#create(l);
        obj.userData.kind = want;
        objects.set(l.id, obj);
        scene.add(obj);
      }
      this.#update(obj, l, shot, doc, scene);
      if (hidden?.has(l.id)) obj.visible = false;
    }
    for (const l of shot.layers) {
      const obj = objects.get(l.id)!;
      // медиа на весь кадр привязано к камере, а не к родителю
      const parent = l.parent && !inFrame(l) ? objects.get(l.parent) : undefined;
      const want = parent ?? scene;
      if (obj.parent !== want) want.add(obj);
    }
    for (const [id, obj] of objects) if (!alive.has(id)) {
      obj.removeFromParent(); objects.delete(id);
      const t = this.#texts.get(`${shot.id}|${id}`);
      if (t) { disposeText(t); this.#texts.delete(`${shot.id}|${id}`); }
    }
    return entry;
  }

  #create(l: LayerFrame): THREE.Object3D {
    switch (kindOf(l)) {
      case 'directional': { const d = new THREE.DirectionalLight(); d.add(d.target); d.layers.enableAll(); return d; }
      case 'spot': { const s = new THREE.SpotLight(); s.add(s.target); s.layers.enableAll(); return s; }
      case 'point': { const p = new THREE.PointLight(); p.layers.enableAll(); return p; }
      case 'area': { const a = new THREE.RectAreaLight(); a.layers.enableAll(); return a; }
      case 'ambient': { const a = new THREE.AmbientLight(); a.layers.enableAll(); return a; }
      default: return new THREE.Group();
    }
  }

  #update(obj: THREE.Object3D, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc, scene: THREE.Scene) {
    const p = l.params;
    obj.visible = true;
    obj.userData.layerFrame = l;
    if (l.type === 'environment') {
      const hdri = str(p.hdri, '');
      const env = hdri ? this.#env.get(hdri) : null;
      const rot = deg(num(p.rotation, 0));
      // общая интенсивность и две независимые доли: свет на объекты и яркость задника
      const I = Math.max(0, num(p.intensity, 1));
      const bgI = I * Math.max(0, num(p.backgroundIntensity, 1));
      if (env) { scene.environment = env.pmrem; scene.environmentIntensity = I * Math.max(0, num(p.lightIntensity, 1)); scene.environmentRotation.set(0, rot, 0); }
      if (p.background === true && env) {
        scene.background = env.source;
        scene.backgroundBlurriness = num(p.backgroundBlur, 0);
        scene.backgroundIntensity = bgI;
        scene.backgroundRotation.set(0, rot, 0);
      } else scene.background = p.background === true ? new THREE.Color(str(p.color, '#0B0B0E')).multiplyScalar(bgI) : BLACK;
      const ground = scene.userData.ground as THREE.Mesh;
      ground.visible = p.ground === true;
      ground.position.y = num(p.groundHeight, -0.6);
      (ground.material as THREE.ShadowMaterial).opacity = num(p.shadowOpacity, 0.5);
      return;
    }
    if (l.type === 'light') {
      const light = obj as THREE.Light;
      light.color.copy(lightColor(l));
      const kind = str(p.kind, 'point');
      const pos = v3(p.position, [2, 3, 4]);
      light.intensity = num(p.intensity, 1) * ({ directional: 2, ambient: 0.6, area: 6 } as Record<string, number>)[kind]! || num(p.intensity, 1) * 20;
      light.position.set(...pos);
      if (light instanceof THREE.PointLight || light instanceof THREE.SpotLight) { light.distance = num(p.range, 0); light.decay = num(p.decay, 2); }
      if (light instanceof THREE.SpotLight) { light.angle = deg(num(p.angle, 30)) / 2; light.penumbra = num(p.softness, 0.3); }
      if (light instanceof THREE.DirectionalLight || light instanceof THREE.SpotLight) light.target.position.set(...v3(p.target).map((x, i) => x - pos[i]!) as [number, number, number]);
      if (light instanceof THREE.RectAreaLight) { const sz = (Array.isArray(p.size) ? p.size : [1, 1]) as number[]; light.width = sz[0] ?? 1; light.height = sz[1] ?? 1; light.lookAt(...v3(p.target)); }
      if (light instanceof THREE.DirectionalLight || light instanceof THREE.SpotLight || light instanceof THREE.PointLight) {
        light.castShadow = p.castShadow !== false;
        light.shadow.mapSize.set(1024, 1024);
        light.shadow.radius = 1 + num(p.shadowSoftness, 0.4) * 8;
        light.shadow.bias = -0.0005;
        light.shadow.camera.layers.enableAll(); // тени отбрасывают и слои с эффектами (они на своих каналах)
        if (light instanceof THREE.DirectionalLight) { const c = light.shadow.camera; c.left = c.bottom = -6; c.right = c.top = 6; c.near = 0.1; c.far = 40; c.updateProjectionMatrix(); }
      }
      return;
    }
    if (l.type === 'text3d') {
      this.#text(obj as THREE.Group, l, shot, doc);
      return;
    }
    if (l.type === TEXT_LAYER) {
      this.#text2d(obj as THREE.Group, l, shot, doc);
      return;
    }
    if (l.type === 'emitter') {
      this.#particles(obj as THREE.Group, l, shot, doc);
      return;
    }
    if (l.type === 'particleSystem' || l.type === 'null') {
      // опора и система частиц: общее преобразование эмиттеров-потомков (их частицы — в координатах системы)
      obj.position.set(...v3(p.position));
      obj.rotation.set(...(v3(p.rotation).map(deg) as [number, number, number]), 'YXZ');
      obj.scale.setScalar(num(p.scale, 1));
      return;
    }
    if (l.type === 'comp') {
      this.#compLayer(obj as THREE.Group, l, shot, doc);
      return;
    }
    // глубина и маски в кадр не кладутся; рисуется отдельно только та, которую читает эффект другого слоя (drawOrder)
    if (l.type === 'media' && isData(l) && !dataSources(shot.layers, shot.post).has(l.id)) { obj.visible = false; return; }
    if (l.type === 'media') {
      this.#mediaLayer(obj as THREE.Group, l, shot, doc);
      return;
    }
    if (l.type === 'solid' || l.type === 'shape') {
      this.#shapeLayer(obj as THREE.Group, l, shot, doc);
      return;
    }
    if (l.type === 'lightArcs') {
      this.#lightArcsLayer(obj as THREE.Group, l, shot, doc);
      return;
    }
    // пока не рисуются: модели, код-слои; корректирующий слой действует через пост
    obj.visible = false;
  }

  /** «Световые дуги»: плоскость в кадре, как фигура; импульс идёт по времени внутри шота (скорость и ремап шота действуют). */
  #lightArcsLayer(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const scale = Math.max(0, num(l.params.scale, 1));
    const mesh = scale > 0 ? syncLightArcs(group, lightArcs(l.params, shot.local), Math.max(0, Math.min(1, num(l.params.opacity, 1)))) : null;
    group.visible = !!mesh;
    if (!mesh) return;
    setAdditive(mesh.material, this.#lightOnly && !needsChain(l));
    this.#placeInFrame(group, mesh, l, shot, doc, scale, scale);
  }

  /**
   * Слой «Медиа». На весь кадр: плоскость перед камерой шота в пикселях кадра; если в списке слоёв она раньше 3D-слоёв —
   * фоном (далеко, за объектами), иначе поверх всего. В сцене: плоскость 1 м по высоте, без света (или со светом — «Освещение»).
   * Без света цвет файла сохраняется: материал отдаёт обратный ACES, и тональная кривая кадра возвращает исходный цвет.
   */
  #mediaLayer(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const p = l.params;
    const m = mediaOf(doc, l);
    const t = m ? mediaTime(m, p, l.time) : null;
    const tex = m && t !== null && this.media ? this.media.texture(m, t, `${shot.id}/${l.id}`, this.#t) : null;
    if (!m || !tex) { group.visible = false; return; }
    const scene = p.space === 'scene', lit = scene && p.lit === true;
    let mesh = group.userData.mesh as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial | THREE.MeshStandardMaterial> | undefined;
    if (mesh && mesh.userData.lit !== lit) { group.remove(mesh); mesh.material.dispose(); mesh.geometry.dispose(); mesh = undefined; }
    if (!mesh) {
      const mat = lit ? withFrameBlend(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, transparent: true, roughness: 0.8, metalness: 0 }), 'il-media-lit') : mediaMaterial();
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      mesh.userData.lit = lit;
      mesh.userData.layer = l.id;
      mesh.castShadow = lit;
      mesh.receiveShadow = lit;
      group.add(mesh);
      group.userData.mesh = mesh;
    }
    const mat = mesh.material;
    if (mat.map !== tex) {
      // шейдер зависит только от того, есть ли карта и видео ли это: смена кадра пересборки не требует
      if (!mat.map || (mat.map as THREE.VideoTexture).isVideoTexture !== (tex as THREE.VideoTexture).isVideoTexture) mat.needsUpdate = true;
      mat.map = tex;
    }
    // слоумо со смешиванием соседних кадров (точные кадры экспорта); иначе — ближайший кадр
    const next = p.frameBlend === 'blend' && t !== null ? this.media!.nextFrame(m, t, `${shot.id}/${l.id}`) : null;
    const fb = frameBlendOf(mat);
    fb.uNext.value = next?.tex ?? tex;
    fb.uMix.value = next?.w ?? 0;
    mat.opacity = Math.max(0, Math.min(1, num(p.opacity, 1)));
    // обрезка — по UV, плоскость уменьшается на ту же долю
    const cl = Math.min(0.99, num(p.cropLeft, 0)), cr = Math.min(0.99 - cl, num(p.cropRight, 0));
    const cb = Math.min(0.99, num(p.cropBottom, 0)), ct = Math.min(0.99 - cb, num(p.cropTop, 0));
    const ck = `${cl}|${cr}|${cb}|${ct}`;
    if (mesh.userData.crop !== ck) {
      const uv = mesh.geometry.attributes.uv as THREE.BufferAttribute;
      // PlaneGeometry: вершины (−,+), (+,+), (−,−), (+,−)
      uv.setXY(0, cl, 1 - ct); uv.setXY(1, 1 - cr, 1 - ct); uv.setXY(2, cl, cb); uv.setXY(3, 1 - cr, cb);
      uv.needsUpdate = true;
      mesh.userData.crop = ck;
    }
    const fw = 1 - cl - cr, fh = 1 - cb - ct;
    const scale = Math.max(0, num(p.scale, 1));
    const pos = v3(p.position), rot = v3(p.rotation).map(deg) as [number, number, number];
    group.visible = true;
    if (scene) {
      const aspect = m.w / m.h;
      mat.depthTest = true;
      mat.depthWrite = !m.alpha && mat.opacity >= 0.999;
      mesh.renderOrder = 0;
      mesh.position.set(((cl - cr) / 2) * aspect, (cb - ct) / 2, 0);
      mesh.scale.set(aspect * fw, fh, 1);
      group.position.set(...pos);
      group.rotation.set(...rot, 'YXZ');
      group.scale.setScalar(scale);
      return;
    }
    const size = mediaFrameSize(m, str(p.fit, 'none'), shot.size ?? doc.comp);
    this.#placeInFrame(group, mesh, l, shot, doc, size.w * scale, size.h * scale);
    mesh.position.set((cl - cr) / 2, (cb - ct) / 2, 0);
    mesh.scale.set(fw, fh, 1);
  }

  /**
   * Плоский слой «в кадре»: пиксели кадра → мир на расстоянии d перед камерой шота. sx, sy — пикселей кадра в единице сетки.
   * Раньше 3D-объектов в списке — фоном за ними, позже — поверх всего. Возвращает, сколько мира в пикселе кадра.
   */
  #placeInFrame(group: THREE.Group, mesh: THREE.Mesh, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc, sx: number, sy: number): number {
    const cam = this.camera;
    const pos = v3(l.params.position), roll = deg(v3(l.params.rotation)[2]);
    const index = shot.layers.findIndex((x) => x.id === l.id);
    const behind = !shot.layers.slice(0, index).some(inScene);
    const d = behind ? cam.far * 0.8 : cam.near * 4;
    const F = shot.size ?? doc.comp;
    const k = (2 * d * Math.tan(deg(cam.fov) / 2)) / F.h;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    // оптический центр сдвинут (запись не по центру кадра) — слой кадра считается от центра кадра, а не от оси камеры
    const sx0 = cam.view?.enabled ? cam.view.offsetX * (F.w / cam.view.fullWidth) : 0, sy0 = cam.view?.enabled ? cam.view.offsetY * (F.h / cam.view.fullHeight) : 0;
    group.position.copy(cam.position).addScaledVector(fwd, d).addScaledVector(right, (pos[0] + sx0) * k).addScaledVector(up, (pos[1] - sy0) * k);
    group.quaternion.copy(cam.quaternion).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
    group.scale.set(sx * k, sy * k, 1);
    const mat = mesh.material as THREE.Material;
    mat.depthTest = behind;
    mat.depthWrite = false;
    mesh.renderOrder = behind ? -1000 + index : 1000 + index;
    return k;
  }

  /** «Плашка» и «Фигура»: в кадре — пиксели композиции, в сцене — SHAPE_PX_PER_M пикселей на метр. */
  #shapeLayer(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const p = l.params;
    const scene = p.space === 'scene', scale = Math.max(0, num(p.scale, 1));
    const H = this.#st.h, F = shot.size ?? doc.comp;
    const wpp = worldPerPixel(this.#view ?? this.camera, H);
    // пикселей экрана на пиксель фигуры: в сцене — на глубине слоя (для гладкости кривых хватает оценки)
    const dist = Math.max(0.1, this.camera.position.distanceTo(new THREE.Vector3(...v3(p.position))));
    const zoom = scene ? scale / SHAPE_PX_PER_M / (wpp * dist) : (scale * H) / F.h;
    const mesh = scale > 0 ? syncShape(group, l, Math.max(0, Math.min(1, num(p.opacity, 1))), zoom) : null;
    group.visible = !!mesh;
    if (!mesh) return;
    const u = mesh.material.uniforms;
    u.uPx!.value = wpp;
    if (!scene) { u.uUnit!.value = scale * this.#placeInFrame(group, mesh, l, shot, doc, scale, scale); return; }
    const k = scale / SHAPE_PX_PER_M;
    u.uUnit!.value = k;
    group.position.set(...v3(p.position));
    group.rotation.set(...(v3(p.rotation).map(deg) as [number, number, number]), 'YXZ');
    group.scale.setScalar(k);
    const mat = mesh.material;
    mat.depthTest = true;
    mat.depthWrite = (u.uOpacity!.value as number) >= 0.999;
    // фигуры в одной плоскости: позже в списке — выше, без мерцания глубины
    mat.polygonOffset = true;
    mat.polygonOffsetUnits = -8 * shot.layers.findIndex((x) => x.id === l.id);
    mesh.renderOrder = 0;
  }

  /**
   * «2D-текст». В кадре место, поворот, масштаб и прозрачность уже в картинке: пиксель картинки ложится ровно в пиксель кадра, буквы резкие
   * при любом наезде. В сцене — плоскость, SHAPE_PX_PER_M пикселей на метр; подробность картинки — по размеру на экране, ступенями.
   */
  #text2d(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const p = l.params, font = str(p.font, '');
    group.visible = false;
    textFonts.sync(doc);
    if (!l.text || !textFonts.ready(doc, font)) return;
    const f = textFrame(p, l.stack, l.text, textFonts.book), scene = p.space === 'scene', F = shot.size ?? doc.comp, W = this.#st.w, H = this.#st.h;
    if (!f.glyphs.length || f.place.opacity < 0.002 || f.place.scale <= 0) return;
    const slot = `${shot.id}/${l.id}`, scale = f.place.scale;
    let img, view: number;
    if (scene) {
      const dist = Math.max(0.1, this.camera.position.distanceTo(new THREE.Vector3(...v3(p.position))));
      const want = scale / SHAPE_PX_PER_M / (worldPerPixel(this.#view ?? this.camera, H) * dist);
      const box = Math.max(1, f.layout.box.x1 - f.layout.box.x0, f.layout.box.y1 - f.layout.box.y0);
      // ступени в √2 раза с запасом: при наезде камеры буквы не перерисовываются каждый кадр
      view = Math.min(4, 2800 / box, 2 ** (Math.ceil(2 * Math.log2(Math.max(want, 1 / 16))) / 2));
      img = this.textImages.get(slot, f, [view, 0, 0, view, 0, 0], null, true);
    } else {
      view = H / F.h;
      const r = deg(-f.place.rotation), c = Math.cos(r) * scale * view, n = Math.sin(r) * scale * view;
      img = this.textImages.get(slot, f, [c, n, -n, c, f.place.x * view, -f.place.y * view], [W / 2, H / 2], false);
    }
    if (!img) return;
    let mesh = group.userData.mesh as THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | undefined;
    if (!mesh) {
      mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), textMaterial());
      mesh.userData.layer = l.id;
      group.add(mesh);
      group.userData.mesh = mesh;
    }
    group.visible = true;
    mesh.material.uniforms.map!.value = img.tex;
    (mesh.material.uniforms.uvMax!.value as THREE.Vector2).set(img.w / img.tw, img.h / img.th);
    // центр картинки, y вверх, в пикселях композиции
    const cx = (img.x + img.w / 2) / view, cy = -(img.y + img.h / 2) / view;
    mesh.scale.set(img.w / view, img.h / view, 1);
    if (!scene) {
      // группа стоит в точке слоя и повёрнута с ним (гизмо); поворот уже нарисован — плоскость поворачивается обратно
      this.#placeInFrame(group, mesh, l, shot, doc, 1, 1);
      const r = deg(f.place.rotation), dx = cx - f.place.x, dy = cy - f.place.y;
      mesh.rotation.z = -r;
      mesh.position.set(dx * Math.cos(r) + dy * Math.sin(r), -dx * Math.sin(r) + dy * Math.cos(r), 0);
      return;
    }
    mesh.rotation.z = 0;
    mesh.position.set(cx, cy, 0);
    group.position.set(...v3(p.position));
    group.rotation.set(...(v3(p.rotation).map(deg) as [number, number, number]), 'YXZ');
    group.scale.setScalar(scale / SHAPE_PX_PER_M);
    const mat = mesh.material;
    mat.depthTest = true;
    mat.polygonOffset = true;
    mat.polygonOffsetUnits = -8 * shot.layers.findIndex((x) => x.id === l.id);
    mesh.renderOrder = 0;
  }

  #text(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const p = l.params;
    const extruded = p.geometry === 'extruded';
    // у двух экземпляров одной композиции — свои буквы
    const textId = `${shot.id}|${l.id}`;
    if (extruded) {
      const font = str(p.font, 'Unbounded');
      if (!glyphFontTried(font)) void loadGlyphFont(font).then(() => this.assets.onReady());
      else if (glyphFontReady(font)) {
        // плоский атлас больше не нужен (и не должен попадать в рамку выделения)
        const flat = this.#texts.get(textId);
        if (flat) { for (const m of [...flat.units, ...flat.glows]) group.remove(m); disposeText(flat); this.#texts.delete(textId); }
        this.#text3d(group, l, shot);
        return;
      }
    }
    const t3 = group.userData.text3d as Text3DState | undefined;
    if (t3) { for (const m of t3.meshes) group.remove(m); for (const pair of t3.mats) for (const x of pair) x?.dispose(); delete group.userData.text3d; }
    let text = str(p.text, '');
    const reveal = l.stack.find((i) => i.type === 'reveal');
    const range = str(reveal?.params.range, 'word') as 'letter' | 'word' | 'line';
    const font = str(p.font, 'Unbounded'), align = str(p.align, 'center'), tracking = num(p.tracking, 0);
    const key = JSON.stringify([text, font, align, tracking, reveal ? range : 'all']);
    const layerId = l.id;
    let cache = this.#texts.get(textId);
    if (!cache || cache.key !== key) {
      if (cache) { for (const m of [...cache.units, ...cache.glows]) group.remove(m); disposeText(cache); }
      const layout = layoutText(text, font, tracking, align as 'left' | 'center' | 'right', reveal ? range : 'all');
      const texture = new THREE.DataTexture(layout.data, layout.canvas.width, layout.canvas.height, THREE.RGBAFormat);
      texture.colorSpace = THREE.NoColorSpace;
      texture.anisotropy = 4;
      texture.generateMipmaps = true;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      const mk = (additive: boolean) => layout.units.map((u) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), unitMaterial(texture, additive)) as UnitMesh;
        const W = layout.canvas.width, H = layout.canvas.height, P = layout.pad;
        const cw = Math.ceil(u.x1 - u.x0) + P * 2, ch = Math.ceil(u.y1 - u.y0) + P * 2;
        // плоскость = вся ячейка (фрагмент + поля под размытие и свечение)
        const uv = m.geometry.attributes.uv as THREE.BufferAttribute;
        const l = u.ax / W, r = (u.ax + cw) / W, tp = 1 - u.ay / H, bt = 1 - (u.ay + ch) / H;
        uv.setXY(0, l, tp); uv.setXY(1, r, tp); uv.setXY(2, l, bt); uv.setXY(3, r, bt);
        m.userData.base = { cx: (u.x0 + u.x1) / 2, cy: (u.y0 + u.y1) / 2, w: cw, h: ch };
        m.material.uniforms.rect!.value.set(l, bt, r, tp);
        m.material.uniforms.texel!.value.set(1 / W, 1 / H);
        m.userData.layer = layerId;
        m.userData.glow = additive;
        m.renderOrder = additive ? 2 : 1;
        group.add(m);
        return m;
      });
      cache = { key, layout, texture, units: mk(false), glows: mk(true) };
      this.#texts.set(textId, cache);
    }
    const size = num(p.size, 1);
    const k = size / TEXT_PX; // мир на пиксель атласа
    const color = new THREE.Color(str(p.color, '#F4F5F7'));
    // через цепочку слой рисуется «чистым», а свечение и размытие делает цепочка
    const fx = needsChain(l) ? [] : l.stack.filter((i) => i.type !== 'reveal');
    const glow = fx.filter((i) => i.type === 'glow');
    const blurFx = fx.filter((i) => i.type === 'blur').reduce((a, i) => a + num(i.params.amount, 0.2), 0);
    const flash = fx.filter((i) => i.type === 'flash');
    const flashAdd = new THREE.Color(0, 0, 0);
    for (const f of flash) flashAdd.add(new THREE.Color(str(f.params.color, '#FFFFFF')).multiplyScalar(num(f.params.amount, 0)));
    group.userData.textColor = color;
    group.userData.flash = flashAdd;
    const { anchorX, anchorY } = cache.layout;
    const n = cache.layout.units.length;
    cache.units.forEach((m, i) => {
      const b = m.userData.base as { cx: number; cy: number; w: number; h: number };
      const st = reveal ? revealUnit(reveal, shot.local, i, n) : { offset: [0, 0, 0] as [number, number, number], scale: 1, opacity: 1, blur: 0 };
      const op = num(p.opacity, 1) * st.opacity;
      const blurPx = (st.blur + blurFx) * TEXT_PX * 0.25; // σ, px атласа
      for (const mesh of [m, cache!.glows[i]!]) {
        mesh.scale.set(b.w * k * st.scale, b.h * k * st.scale, 1);
        mesh.position.set((b.cx - anchorX) * k + st.offset[0], (anchorY - b.cy) * k + st.offset[1], st.offset[2]);
      }
      m.visible = true;
      m.material.uniforms.blur!.value = blurPx;
      m.material.uniforms.opacity!.value = Math.max(0, Math.min(1, op));
      const g = cache!.glows[i]!;
      g.visible = glow.length > 0 && op > 0.003;
      if (g.visible) {
        setAdditive(g.material, this.#lightOnly);
        const gi = glow.reduce((a, x) => a + num(x.params.intensity, 0.8), 0);
        const gr = glow.reduce((a, x) => Math.max(a, num(x.params.radius, 0.4)), 0);
        g.material.uniforms.blur!.value = Math.min(40, blurPx + gr * TEXT_PX * 0.3);
        g.material.uniforms.opacity!.value = Math.max(0, Math.min(1, op));
        g.material.uniforms.tint!.value.set(str(glow[0]!.params.color, '#FFFFFF')).multiplyScalar(gi);
      }
    });
    group.position.set(...v3(p.position));
    group.rotation.set(...(v3(p.rotation).map(deg) as [number, number, number]), 'YXZ');
    group.scale.setScalar(num(p.scale, 1));
  }

  /** Объёмный текст: выдавленные фрагменты с фаской, материалы лица и фаски, «Появление» как у плоского. */
  #text3d(group: THREE.Group, l: LayerFrame, shot: ShotFrame) {
    const p = l.params;
    const reveal = l.stack.find((i) => i.type === 'reveal');
    const range = reveal ? (str(reveal.params.range, 'word') as 'letter' | 'word' | 'line') : 'all';
    const size = Math.max(0.01, num(p.size, 1));
    const geo = buildText3D(str(p.text, ''), str(p.font, 'Unbounded'), num(p.tracking, 0), str(p.align, 'center') as 'center', range,
      Math.max(0.0001, num(p.extrude, 0.1) / size), num(p.bevel, 0.015) / size, str(p.bevelShape, 'round'));
    let st = group.userData.text3d as Text3DState | undefined;
    if (!geo) return;
    if (!st || st.src !== geo) {
      if (st) for (const m of st.meshes) group.remove(m);
      const meshes = geo.units.map((u) => {
        const m = new THREE.Mesh(u.geometry, []);
        m.castShadow = m.receiveShadow = true;
        m.userData.layer = l.id;
        group.add(m);
        return m;
      });
      st = { src: geo, meshes, mats: meshes.map((_, i) => st?.mats[i] ?? [null, null]) };
      for (const m of st.mats.slice(meshes.length)) for (const x of m) x?.dispose();
      group.userData.text3d = st;
    }
    delete group.userData.textColor; // освещает three.js, не CPU
    const color = str(p.color, '#F4F5F7');
    const face = materialFor(l, 'face') ?? defaultMaterial(color), side = materialFor(l, 'bevel') ?? face;
    const n = geo.units.length;
    geo.units.forEach((u, i) => {
      const mesh = st!.meshes[i]!;
      const s = reveal ? revealUnit(reveal, shot.local, i, n) : { offset: [0, 0, 0] as [number, number, number], scale: 1, opacity: 1 };
      const op = Math.max(0, Math.min(1, num(p.opacity, 1) * s.opacity));
      const pair = st!.mats[i]!;
      pair[0] = syncMaterial(pair[0], face, this.#sceneT, this.assets, op);
      pair[1] = syncMaterial(pair[1], side, this.#sceneT, this.assets, op);
      mesh.material = [pair[0], pair[1]];
      mesh.visible = op > 0.003;
      mesh.scale.setScalar(size * s.scale);
      mesh.position.set((u.cx - geo.anchorX) * size + s.offset[0], (geo.anchorY - u.cy) * size + s.offset[1], s.offset[2]);
    });
    group.position.set(...v3(p.position));
    group.rotation.set(...(v3(p.rotation).map(deg) as [number, number, number]), 'YXZ');
    group.scale.setScalar(num(p.scale, 1));
  }

  /** Частицы: кадр из детерминированной симуляции ядра → буферы GPU (обновляется только живая часть). */
  #particles(group: THREE.Group, l: LayerFrame, shot: ShotFrame, doc: ProjectDoc) {
    const f = this.#sim.frame(doc, shot.id, l.id, this.#t, (src) => this.#pointsOf(src));
    if (!this.#hiddenNow?.has(l.id)) this.#particleCounts.set(l.id, f?.count ?? 0);
    let po = group.userData.particles as ParticleObjects | undefined;
    const need = f?.count ?? 0;
    if (!po || po.cap < need) {
      if (po) { group.remove(po.points, po.lines); po.points.geometry.dispose(); po.points.material.dispose(); po.lines.geometry.dispose(); po.lines.material.dispose(); }
      const cap = Math.max(1024, 2 ** Math.ceil(Math.log2(Math.max(1, need))));
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
      pg.setAttribute('pcolor', new THREE.BufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage));
      pg.setAttribute('psize', new THREE.BufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage));
      const pm = new THREE.ShaderMaterial({ vertexShader: POINT_VERT, fragmentShader: POINT_FRAG, transparent: true, depthWrite: false, uniforms: { scale: { value: 1 }, ortho: { value: 0 }, softness: { value: 0.5 } } });
      const points = new THREE.Points(pg, pm);
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cap * 6), 3).setUsage(THREE.DynamicDrawUsage));
      lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cap * 8), 4).setUsage(THREE.DynamicDrawUsage));
      const lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
      for (const o of [points, lines]) { o.frustumCulled = false; o.userData.layer = l.id; o.renderOrder = 3; }
      group.add(points, lines);
      po = { points, lines, cap };
      group.userData.particles = po;
    }
    const streak = f?.mode === 'streak';
    po.points.visible = !!f && need > 0 && !streak;
    po.lines.visible = !!f && need > 0 && streak;
    if (!f || !need) return;
    // слой с эффектами рисуется отдельно, со своей альфой — там всё как в обычном кадре
    const setBlend = (m: THREE.Material) => { if (f.blend === 'add') setAdditive(m, this.#lightOnly && !needsChain(l)); else m.blending = THREE.NormalBlending; };
    if (streak) {
      const pos = po.lines.geometry.attributes.position as THREE.BufferAttribute, col = po.lines.geometry.attributes.color as THREE.BufferAttribute;
      const pa = pos.array as Float32Array, ca = col.array as Float32Array;
      const k = Math.max(0.02, f.stretch * 0.1);
      for (let i = 0; i < need; i++) {
        for (let a = 0; a < 3; a++) { pa[i * 6 + a] = f.positions[i * 3 + a]!; pa[i * 6 + 3 + a] = f.positions[i * 3 + a]! - f.velocities[i * 3 + a]! * k; }
        for (let a = 0; a < 3; a++) { ca[i * 8 + a] = f.colors[i * 4 + a]!; ca[i * 8 + 4 + a] = f.colors[i * 4 + a]!; }
        ca[i * 8 + 3] = f.colors[i * 4 + 3]!; ca[i * 8 + 7] = 0;
      }
      for (const [a, n] of [[pos, 6], [col, 8]] as const) { a.clearUpdateRanges(); a.addUpdateRange(0, need * n); a.needsUpdate = true; }
      po.lines.geometry.setDrawRange(0, need * 2);
      setBlend(po.lines.material);
      return;
    }
    const g = po.points.geometry;
    const pos = g.attributes.position as THREE.BufferAttribute, col = g.attributes.pcolor as THREE.BufferAttribute, siz = g.attributes.psize as THREE.BufferAttribute;
    (pos.array as Float32Array).set(f.positions.subarray(0, need * 3));
    (col.array as Float32Array).set(f.colors.subarray(0, need * 4));
    (siz.array as Float32Array).set(f.sizes.subarray(0, need));
    for (const [a, n] of [[pos, 3], [col, 4], [siz, 1]] as const) { a.clearUpdateRanges(); a.addUpdateRange(0, need * n); a.needsUpdate = true; }
    g.setDrawRange(0, need);
    const m = po.points.material;
    setBlend(m);
    m.uniforms.softness!.value = f.softness;
    // пиксели на единицу мира: для перспективы — делится на глубину в шейдере
    const h = this.#st.h;
    const cam = this.#view ?? this.camera;
    if (cam instanceof THREE.OrthographicCamera) { m.uniforms.ortho!.value = h / ((cam.top - cam.bottom) / cam.zoom); m.uniforms.scale!.value = 1; }
    else { const fov = (cam as THREE.PerspectiveCamera).fov ?? 35; m.uniforms.ortho!.value = 0; m.uniforms.scale!.value = h / (2 * Math.tan(deg(fov) / 2)); }
  }

  /** Точки формы «Текст»: непрозрачные пиксели атласа слоя-источника в его координатах. */
  #pointsOf(src: import('../../../core/schema.js').LayerT): Float32Array | null {
    if (src.type === TEXT_LAYER) return this.#points2d(src);
    if (src.type !== 'text3d') return null;
    const v = (k: string, d: unknown) => src.params[k]?.value ?? d;
    const key = JSON.stringify([v('text', ''), v('font', 'Unbounded'), v('tracking', 0), v('align', 'center'), v('size', 1)]);
    let pts = this.#textPts.get(key);
    if (!pts) {
      pts = textPoints(String(v('text', '')), String(v('font', 'Unbounded')), Number(v('tracking', 0)), String(v('align', 'center')) as 'center', Number(v('size', 1)));
      if (this.#textPts.size > 50) this.#textPts.clear();
      this.#textPts.set(key, pts);
    }
    return pts;
  }

  /** То же у 2D-текста: раскладка его значений, метры — как у текста в сцене (SHAPE_PX_PER_M пикселей на метр). */
  #points2d(src: import('../../../core/schema.js').LayerT): Float32Array | null {
    const doc = this.#docNow, params = Object.fromEntries(Object.entries(src.params).map(([k, x]) => [k, x.value]));
    if (!doc) return null;
    textFonts.sync(doc);
    if (!textFonts.ready(doc, str(params.font, ''))) return null;
    const style = textStyle(params), key = `2d|${textFonts.book.version}|${JSON.stringify(style)}`;
    let pts = this.#textPts.get(key);
    if (!pts) {
      const layout = layoutText2D(style, textFonts.book), b = layout.box, k = Math.min(1, 900 / Math.max(1, b.x1 - b.x0, b.y1 - b.y0)), w = Math.max(1, Math.ceil((b.x1 - b.x0) * k)), h = Math.max(1, Math.ceil((b.y1 - b.y0) * k));
      const still = { local: 0, dur: 1, track: { local: 0, dur: 1 }, real: 0, realStart: 0, seed: 0, events: {} };
      const c = textSheet(w, h);
      drawText(c, textFrame({ ...params, position: [0, 0, 0], rotation: [0, 0, 0], scale: 1, opacity: 1 }, [], still, textFonts.book), [k, 0, 0, k, -b.x0 * k, -b.y0 * k], w, h);
      const px = c.getImageData(0, 0, w, h).data, out: number[] = [], m = 1 / k / SHAPE_PX_PER_M;
      for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) if (px[(y * w + x) * 4 + 3]! >= 128) out.push((x + b.x0 * k) * m, -(y + b.y0 * k) * m, 0);
      pts = new Float32Array(out);
      if (this.#textPts.size > 50) this.#textPts.clear();
      this.#textPts.set(key, pts);
    }
    return pts;
  }

  /** Освещение текста на CPU: окружение + ламберт от слоёв света, с учётом стороны, к которой повёрнут текст. */
  #lightText(shot: ShotFrame, scene: THREE.Scene) {
    const lights = shot.layers.filter((l) => l.type === 'light' && !this.#hiddenNow?.has(l.id));
    scene.traverse((o) => {
      if (!o.userData.textColor) return;
      const g = o as THREE.Group;
      g.updateMatrixWorld();
      const pos = new THREE.Vector3().setFromMatrixPosition(g.matrixWorld);
      const normal = new THREE.Vector3(0, 0, 1).transformDirection(g.matrixWorld);
      const light = new THREE.Color(0.8, 0.8, 0.8);
      for (const l of lights) {
        const kind = str(l.params.kind, 'point');
        const I = num(l.params.intensity, 1);
        const c = lightColor(l);
        if (kind === 'ambient') { light.add(c.multiplyScalar(I * 0.6)); continue; }
        const lp = new THREE.Vector3(...v3(l.params.position, [2, 3, 4]));
        const tp = new THREE.Vector3(...v3(l.params.target));
        const dir = kind === 'directional' ? lp.clone().sub(tp).normalize() : lp.clone().sub(pos);
        const d = dir.length();
        dir.normalize();
        // мягче физики у самой лампы: текст плоский и должен читаться; дальность и степень затухания — как у ламп three.js
        let att = kind === 'directional' ? 1 : Math.min(1, attenuation(d, num(l.params.range, 0), num(l.params.decay, 2)) * Math.pow(3.5, num(l.params.decay, 2)));
        if (kind === 'spot') att *= spotFactor(tp.clone().sub(lp).normalize().dot(dir.clone().negate()), num(l.params.angle, 30), num(l.params.softness, 0.3));
        if (kind === 'area') att *= Math.max(0, tp.clone().sub(lp).normalize().dot(dir.clone().negate()));
        const lambert = Math.abs(normal.dot(dir)) * (normal.dot(dir) >= 0 ? 1 : 0.15); // сзади — лёгкий контровой
        light.add(c.multiplyScalar(I * lambert * att));
      }
      const tint = (g.userData.textColor as THREE.Color).clone().multiply(light).add(g.userData.flash as THREE.Color);
      for (const c of g.children) {
        const m = c as UnitMesh;
        if (m.material?.uniforms && !m.userData.glow) m.material.uniforms.tint!.value.copy(tint);
      }
    });
  }
}

/** Эффекты поста, которых нет в финальном шейдере: из поста шота и корректирующих слоёв (с их силой). */
function postChainItems(shot: ShotFrame): ChainItem[] {
  const out: ChainItem[] = [];
  for (const fx of shot.post) if (POST_CHAIN_ONLY.has(fx.type)) out.push({ fx, w: 1 });
  for (const l of shot.layers) if (l.type === 'adjustment') for (const fx of l.stack) if (POST_CHAIN_ONLY.has(fx.type)) out.push({ fx, w: Math.max(0, Math.min(1, num(l.params.opacity, 1))) });
  return out;
}

/** Моменты копий эха для кадра t (от ближней к дальней; отрицательные — пустые копии). */
function echoTimes(echo: InstanceFrame, t: number): number[] {
  const copies = Math.max(1, Math.min(8, Math.round(num(echo.params.copies, 4)))), delay = Math.max(0.005, num(echo.params.delay, 0.05));
  return Array.from({ length: copies }, (_, k) => t - (k + 1) * delay);
}

/**
 * Сцены других моментов, которые понадобятся кадру: копии эха у слоёв и у поста, на любой глубине вложенности.
 * Экспорт и замеры заранее готовят по ним точные кадры видео: сам рендер синхронный и ждать декодер не может.
 */
export function echoSamples(doc: ProjectDoc, frame: Frame, limit = 64): ShotFrame[] {
  const out: ShotFrame[] = [];
  const visit = (sc: ShotFrame, t: number) => {
    const past = (echo: InstanceFrame, layer: string | null) => {
      for (const at of echoTimes(echo, t)) {
        const p = at >= 0 && out.length < limit ? frameShot(evaluate(doc, at), sc.id) : undefined;
        if (!p) continue;
        const only = layer ? { ...p, layers: p.layers.filter((l) => l.id === layer) } : p;
        out.push(only);
        for (const l of only.layers) if (l.scene) visit(l.scene, at);
      }
    };
    for (const i of sc.post) if (i.type === 'echo') past(i, null);
    for (const l of sc.layers) {
      for (const i of l.stack) if (i.type === 'echo') past(i, l.type === 'adjustment' ? null : l.id);
      if (l.scene) visit(l.scene, t);
    }
  };
  for (const tr of frame.tracks) for (const s of tr.shots) visit(s, frame.t);
  return out;
}

/**
 * Сцены других моментов, которые понадобятся точному кадру: extra — копии эха (точно), taps — выборки затвора (число кадров на файл ограничено).
 * Одинаково для экспорта, точного кадра и снимков Claude.
 */
export async function prepareSamples(r: FrameRenderer, media: MediaTextures, doc: ProjectDoc, frame: Frame) {
  const taps = r.temporalTimes(frame, doc).flatMap((t) => evaluate(doc, t).tracks.flatMap((x) => x.shots));
  await media.prepareFrame(doc, frame.tracks.flatMap((x) => x.shots), echoSamples(doc, frame), taps);
}

function disposeText(t: TextCache) {
  t.texture.dispose();
  for (const m of [...t.units, ...t.glows]) { m.geometry.dispose(); m.material.dispose(); }
}

/** Цвет лампы с учётом температуры. */
function lightColor(l: LayerFrame): THREE.Color {
  const k = kelvinTint(num(l.params.temperature, 6500));
  const c = new THREE.Color(str(l.params.color, '#FFFFFF'));
  return c.setRGB(c.r * k[0], c.g * k[1], c.b * k[2]);
}

/** Материал медиа без света: цвет файла в «обратной ACES» — после тональной кривой кадра выходит исходный. */
interface FrameBlend { uNext: { value: THREE.Texture | null }; uMix: { value: number } }
const frameBlendOf = (mat: THREE.Material) => mat.userData.frameBlend as FrameBlend;

/** Смешивание двух кадров в карте материала: map → mix(map, uNext, uMix). */
function withFrameBlend<M extends THREE.Material>(mat: M, cacheKey: string, extra?: (sh: THREE.WebGLProgramParametersWithUniforms) => void): M {
  const fb: FrameBlend = { uNext: { value: null }, uMix: { value: 0 } };
  mat.userData.frameBlend = fb;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uNext = fb.uNext;
    sh.uniforms.uMix = fb.uMix;
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'uniform sampler2D uNext;\nuniform float uMix;\nvoid main() {')
      .replace('#include <map_fragment>', THREE.ShaderChunk.map_fragment.replace('texture2D( map, vMapUv )', 'mix( texture2D( map, vMapUv ), texture2D( uNext, vMapUv ), uMix )'));
    extra?.(sh);
  };
  mat.customProgramCacheKey = () => cacheKey;
  return mat;
}

function mediaMaterial(): THREE.MeshBasicMaterial {
  return withFrameBlend(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false }), 'il-media-aces-inverse', (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', `${ACES_INVERSE_GLSL}\nvoid main() {`)
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n  gl_FragColor.rgb = ilAcesInverse(gl_FragColor.rgb);');
  });
}

function kindOf(l: LayerFrame): string {
  if (l.type === 'light') return String(l.params.kind ?? 'point');
  if (l.type === 'text3d') return 'text';
  return l.type;
}

export type { InstanceFrame };
