/**
 * Инструментовка окна — снаружи, без правок приложения:
 * - учёт памяти текстур и буферов WebGL (по вызовам выделения; это оценка «сколько запрошено», не занятая VRAM);
 * - время обработчиков requestAnimationFrame (CPU-часть кадра);
 * - счётчики потерь контекста, долгих задач и чтения пикселей (окно экспорта).
 *
 * installProbe сериализуется в страницу целиком: внутри нельзя ссылаться на что-либо из модуля.
 */
export function installProbe() {
  const W = window as unknown as Record<string, any>;
  if (W.__perf) return;
  const P: any = (W.__perf = {
    textures: 0, textureCount: 0, texturePeak: 0, buffersRb: 0, rbPeak: 0, uploads: 0, uploadBytes: 0,
    contextLost: 0, longTasks: 0, longTaskMs: 0, raf: [] as number[], rafRec: false,
    readPixels: 0, readPixelsMs: 0, lostLog: [] as string[], contexts: [] as WebGL2RenderingContext[],
  });
  for (const C of [W.HTMLCanvasElement, W.OffscreenCanvas]) {
    const orig = C?.prototype.getContext;
    if (!orig) continue;
    C.prototype.getContext = function (this: any, type: string, ...rest: any[]) {
      const c = orig.call(this, type, ...rest);
      if (type === 'webgl2' && c && !P.contexts.includes(c)) P.contexts.push(c);
      return c;
    };
  }
  const GL = (W.WebGL2RenderingContext || {}).prototype as any;
  if (GL) {
    // байт на точку по внутреннему формату
    const BPP: Record<number, number> = {
      0x8058: 4, 0x8c43: 4, 0x881a: 8, 0x8814: 16, 0x822e: 4, 0x8229: 1, 0x822b: 2, 0x8051: 4, 0x8c41: 4,
      0x81a5: 2, 0x81a6: 4, 0x8cac: 4, 0x88f0: 4, 0x8cad: 8, 0x822d: 2, 0x822f: 4, 0x8230: 8, 0x8c3a: 4, 0x8059: 4, 0x8d62: 2, 0x8056: 2,
    };
    const bpp = (internal: number, type?: number) => BPP[internal] ?? (type === 0x1406 ? 16 : type === 0x140b || type === 0x8d61 ? 8 : 4);
    const state = new WeakMap<object, { unit: number; bound: Map<string, any>; rb: any }>();
    const st = (gl: object) => { let s = state.get(gl); if (!s) { s = { unit: 0x84c0, bound: new Map(), rb: null }; state.set(gl, s); } return s; };
    const sizes = new WeakMap<object, Map<string, number>>(), rbSizes = new WeakMap<object, number>();
    const binding = (target: number) => (target >= 0x8515 && target <= 0x851a ? 0x8513 : target);
    const boundTex = (gl: object, target: number) => { const s = st(gl); return s.bound.get(`${s.unit}:${binding(target)}`); };
    const setSize = (tex: object | undefined, key: string, bytes: number) => {
      if (!tex) return;
      let m = sizes.get(tex);
      if (!m) { m = new Map(); sizes.set(tex, m); P.textureCount++; }
      P.textures += bytes - (m.get(key) ?? 0);
      m.set(key, bytes);
      P.texturePeak = Math.max(P.texturePeak, P.textures);
    };
    const dims = (src: any): [number, number] => [src?.videoWidth || src?.naturalWidth || src?.displayWidth || src?.width || 0, src?.videoHeight || src?.naturalHeight || src?.displayHeight || src?.height || 0];
    const wrap = (name: string, after: (gl: any, args: any[], result: any) => void) => {
      const orig = GL[name];
      if (!orig) return;
      GL[name] = function (this: any, ...args: any[]) { const r = orig.apply(this, args); try { after(this, args, r); } catch { /* учёт не должен ломать кадр */ } return r; };
    };
    wrap('activeTexture', (gl, [u]) => { st(gl).unit = u; });
    wrap('bindTexture', (gl, [target, tex]) => { const s = st(gl); s.bound.set(`${s.unit}:${target}`, tex); });
    wrap('texStorage2D', (gl, [target, levels, internal, w, h]) => {
      let bytes = 0;
      for (let l = 0; l < levels; l++) bytes += Math.max(1, w >> l) * Math.max(1, h >> l) * bpp(internal);
      setSize(boundTex(gl, target), 'storage', bytes * (binding(target) === 0x8513 ? 6 : 1));
    });
    wrap('texStorage3D', (gl, [target, levels, internal, w, h, d]) => {
      let bytes = 0;
      for (let l = 0; l < levels; l++) bytes += Math.max(1, w >> l) * Math.max(1, h >> l) * d * bpp(internal);
      setSize(boundTex(gl, target), 'storage', bytes);
    });
    const upload = (bytes: number) => { P.uploads++; P.uploadBytes += bytes; };
    wrap('texImage2D', (gl, a) => {
      const [target, level, internal] = a;
      const sized = a.length >= 8;
      const [w, h] = sized ? [a[3], a[4]] : dims(a[5]);
      const bytes = w * h * bpp(internal, sized ? a[7] : a[4]);
      setSize(boundTex(gl, target), `${target}:${level}`, bytes);
      if (!sized || a[8] != null) upload(bytes);
    });
    wrap('texSubImage2D', (_gl, a) => { const [w, h] = a.length >= 8 ? [a[4], a[5]] : dims(a[6]); upload(w * h * bpp(0, a.length >= 8 ? a[7] : a[5])); });
    wrap('texImage3D', (gl, a) => setSize(boundTex(gl, a[0]), `${a[0]}:${a[1]}`, a[3] * a[4] * a[5] * bpp(a[2], a[8])));
    wrap('generateMipmap', (gl, [target]) => {
      const tex = boundTex(gl, target), m = tex && sizes.get(tex);
      if (!m || m.has('storage') || m.has('mips')) return;
      let base = 0;
      for (const v of m.values()) base += v;
      setSize(tex, 'mips', Math.round(base / 3));
    });
    wrap('deleteTexture', (_gl, [tex]) => {
      const m = tex && sizes.get(tex);
      if (!m) return;
      for (const v of m.values()) P.textures -= v;
      sizes.delete(tex);
      P.textureCount--;
    });
    wrap('bindRenderbuffer', (gl, [, rb]) => { st(gl).rb = rb; });
    const rbSet = (gl: object, bytes: number) => {
      const rb = st(gl).rb;
      if (!rb) return;
      P.buffersRb += bytes - (rbSizes.get(rb) ?? 0);
      rbSizes.set(rb, bytes);
      P.rbPeak = Math.max(P.rbPeak, P.buffersRb);
    };
    wrap('renderbufferStorage', (gl, [, internal, w, h]) => rbSet(gl, w * h * bpp(internal)));
    wrap('renderbufferStorageMultisample', (gl, [, samples, internal, w, h]) => rbSet(gl, w * h * bpp(internal) * Math.max(1, samples)));
    wrap('deleteRenderbuffer', (_gl, [rb]) => { if (rb && rbSizes.has(rb)) { P.buffersRb -= rbSizes.get(rb)!; rbSizes.delete(rb); } });
    const read = GL.readPixels;
    GL.readPixels = function (this: any, ...args: any[]) {
      const t = performance.now();
      const r = read.apply(this, args);
      P.readPixels++;
      P.readPixelsMs += performance.now() - t;
      // окно экспорта уничтожается сразу после конца — итог отдаётся по ходу через консоль
      if (location.pathname.endsWith('export.html')) console.log(`__perf:${JSON.stringify({ reads: P.readPixels, readMs: P.readPixelsMs, textures: P.texturePeak })}`);
      return r;
    };
  }
  window.addEventListener('webglcontextlost', (e) => {
    P.contextLost++;
    const c = e.target as HTMLCanvasElement;
    P.lostLog.push(`${Math.round(performance.now())} мс: ${c.getAttribute?.('data-testid') ?? c.className ?? 'canvas'} ${c.width}×${c.height}`);
  }, true);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { P.longTasks++; P.longTaskMs += e.duration; } }).observe({ type: 'longtask', buffered: true }); } catch { /* нет long tasks */ }
  // CPU одного кадра окна: сумма времени всех обработчиков rAF этого кадра
  const raf = window.requestAnimationFrame.bind(window);
  let stamp = -1;
  window.requestAnimationFrame = (cb: FrameRequestCallback) => raf((ts) => {
    const t = performance.now();
    try { cb(ts); } finally {
      if (P.rafRec) {
        const ms = performance.now() - t;
        if (ts !== stamp) { stamp = ts; P.raf.push(ms); } else P.raf[P.raf.length - 1] += ms;
      }
    }
  });
}
