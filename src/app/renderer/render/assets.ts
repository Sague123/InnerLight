import * as THREE from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import type { ProjectDoc } from '../../../core/schema.js';

/**
 * Файлы проекта для рендера: картинки (текстуры материалов) и HDRI.
 * Грузятся асинхронно; пока файла нет — рендер обходится без него и просит перерисовку, когда файл готов.
 * Экспорт и замеры перед первым кадром ждут prepare(doc) — кадры одинаковые.
 */

export type ReadFile = (rel: string) => Promise<Uint8Array>;

const IMG = /\.(png|jpe?g|webp)$/i;

function dataTexture(t: { data: ArrayBufferView; width: number; height: number; type: THREE.TextureDataType }): THREE.DataTexture {
  const tex = new THREE.DataTexture(t.data as Uint16Array, t.width, t.height, THREE.RGBAFormat, t.type);
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

export class AssetStore {
  #tex = new Map<string, THREE.Texture | null>();
  #pending = new Map<string, Promise<void>>();
  read: ReadFile | null = null;
  onReady: () => void = () => {};

  /** Текстура файла проекта (картинка или HDRI) или null, пока грузится / если файла нет. */
  get(rel: string): THREE.Texture | null {
    if (!rel) return null;
    if (this.#tex.has(rel)) return this.#tex.get(rel)!;
    void this.load(rel);
    return null;
  }

  load(rel: string): Promise<void> {
    if (this.#tex.has(rel)) return Promise.resolve();
    const p = this.#pending.get(rel);
    if (p) return p;
    const job = (async () => {
      let tex: THREE.Texture | null = null;
      try {
        if (!this.read) throw new Error('нет доступа к файлам');
        const bytes = await this.read(rel);
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        if (/\.hdr$/i.test(rel)) tex = dataTexture(new HDRLoader().parse(buf) as never);
        else if (/\.exr$/i.test(rel)) tex = dataTexture(new EXRLoader().setDataType(THREE.HalfFloatType).parse(buf) as never);
        else if (IMG.test(rel)) {
          const bmp = await createImageBitmap(new Blob([buf]), { imageOrientation: 'flipY' });
          const t = new THREE.Texture(bmp as unknown as HTMLImageElement);
          t.flipY = false;
          t.colorSpace = THREE.SRGBColorSpace;
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.anisotropy = 4;
          t.needsUpdate = true;
          tex = t;
        }
      } catch (e) {
        console.warn(`не загрузился файл ${rel}:`, e);
      }
      this.#tex.set(rel, tex);
      this.#pending.delete(rel);
      this.onReady();
    })();
    this.#pending.set(rel, job);
    return job;
  }

  /** Загрузить всё, на что ссылается документ (HDRI окружения и текстуры материалов). */
  async prepare(doc: ProjectDoc): Promise<void> {
    const files = new Set<string>();
    for (const s of [...doc.shots, ...doc.compositions]) for (const l of s.layers) {
      const h = l.params.hdri?.value;
      if (typeof h === 'string' && h && !h.startsWith('builtin:')) files.add(h);
      for (const it of l.stack) { const m = it.params.map?.value; if (typeof m === 'string' && m) files.add(m); }
    }
    await Promise.all([...files].map((f) => this.load(f)));
  }
}

/* ─── окружение: встроенные HDRI (рисуются кодом — одинаково везде, без файлов) ─── */

export const BUILTIN_HDRI: { id: string; name: string }[] = [
  { id: 'builtin:studio', name: 'Студия' },
  { id: 'builtin:sunset', name: 'Закат' },
  { id: 'builtin:neon', name: 'Неоновый город' },
  { id: 'builtin:overcast', name: 'Пасмурно' },
  { id: 'builtin:night', name: 'Ночь' },
];

/** Equirect-картинка встроенного окружения (линейные цвета в Float32, яркие источники > 1). */
export function builtinEquirect(id: string): THREE.DataTexture {
  const W = 512, H = 256;
  const data = new Float32Array(W * H * 4);
  type C = [number, number, number];
  const mix = (a: C, b: C, t: number): C => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const sky = (v: number): C => {
    // v: 1 — зенит, 0 — горизонт, −1 — надир
    switch (id) {
      case 'builtin:sunset': return v > 0 ? mix([0.55, 0.26, 0.12], [0.04, 0.05, 0.16], Math.pow(v, 0.4)) : mix([0.2, 0.11, 0.08], [0.03, 0.025, 0.03], Math.min(1, -v * 3));
      case 'builtin:neon': return v > 0 ? mix([0.08, 0.03, 0.12], [0.01, 0.01, 0.03], v) : [0.02, 0.02, 0.03];
      case 'builtin:overcast': return v > 0 ? mix([0.6, 0.62, 0.65], [0.42, 0.46, 0.52], v) : mix([0.25, 0.25, 0.25], [0.12, 0.12, 0.12], -v);
      case 'builtin:night': return v > 0 ? mix([0.03, 0.04, 0.09], [0.005, 0.008, 0.02], v) : [0.01, 0.01, 0.012];
      default: return v > 0 ? mix([0.3, 0.3, 0.31], [0.18, 0.18, 0.2], v) : mix([0.16, 0.16, 0.16], [0.06, 0.06, 0.06], -v);
    }
  };
  // яркие пятна: [центр по долготе 0…1, широта −1…1, ширина, высота, цвет]
  const lights: [number, number, number, number, C][] = id === 'builtin:studio'
    ? [[0.12, 0.55, 0.08, 0.25, [9, 9, 9]], [0.45, 0.7, 0.18, 0.08, [6, 6, 6.2]], [0.72, 0.4, 0.05, 0.3, [5, 5, 5]]]
    : id === 'builtin:sunset' ? [[0.3, 0.06, 0.025, 0.04, [24, 9, 3]]]
    : id === 'builtin:neon' ? [[0.1, 0.2, 0.02, 0.4, [0.2, 3, 6]], [0.35, 0.15, 0.06, 0.03, [7, 0.5, 4]], [0.6, 0.25, 0.015, 0.35, [8, 2, 0.4]], [0.85, 0.1, 0.05, 0.02, [1, 6, 3]]]
    : id === 'builtin:overcast' ? [[0.5, 0.9, 0.5, 0.15, [1.6, 1.6, 1.7]]]
    : id === 'builtin:night' ? [[0.7, 0.55, 0.012, 0.024, [6, 6, 7]]]
    : [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = 1 - (y / H) * 2; // v: +1 верх
    let c = sky(v);
    for (const [lu, lv, lw, lh, lc] of lights) {
      const du = Math.min(Math.abs(u - lu), 1 - Math.abs(u - lu)) / lw, dv = (v - lv) / lh;
      const d = du * du + dv * dv;
      if (d < 1) c = mix(c, lc, Math.pow(1 - d, 0.6));
    }
    if (id === 'builtin:night' && v > 0.1) { const h = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; if (h - Math.floor(h) > 0.997) c = [2, 2, 2.2]; }
    const i = ((H - 1 - y) * W + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 1;
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** Окружения для отражений (PMREM) и фона — по ключу HDRI, в кэше на рендерер. */
export class EnvCache {
  #pmrem: THREE.PMREMGenerator;
  #env = new Map<string, { source: THREE.Texture; pmrem: THREE.Texture }>();
  constructor(renderer: THREE.WebGLRenderer, readonly assets: AssetStore) { this.#pmrem = new THREE.PMREMGenerator(renderer); }

  get(hdri: string): { source: THREE.Texture; pmrem: THREE.Texture } | null {
    if (!hdri) return null;
    const hit = this.#env.get(hdri);
    if (hit) return hit;
    const source = hdri.startsWith('builtin:') ? builtinEquirect(hdri) : this.assets.get(hdri);
    if (!source) return null;
    source.mapping = THREE.EquirectangularReflectionMapping;
    const pmrem = this.#pmrem.fromEquirectangular(source).texture;
    const e = { source, pmrem };
    this.#env.set(hdri, e);
    return e;
  }

  dispose() { for (const e of this.#env.values()) e.pmrem.dispose(); this.#pmrem.dispose(); }
}
