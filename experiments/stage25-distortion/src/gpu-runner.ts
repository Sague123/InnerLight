/**
 * Исполнение плана на настоящем GLSL: безголовый Chromium (Playwright) → WebGL2. Цели RGBA32F (или RGBA16F, опция `half`),
 * текстуры LINEAR + CLAMP_TO_EDGE (для 32F нужен OES_texture_float_linear; без него `launchGpu` вернёт null).
 * Только Node: в приложение этот файл не попадает.
 *
 * ВАЖНО: в окружении разработки Chromium рисует через SwiftShader (программный рендерер), а не на физическом GPU —
 * это проверка корректности шейдеров, а не замер скорости. Chromium берётся из DISTORTION_CHROMIUM, иначе /opt/pw-browsers/chromium.
 * Если запустить нельзя — `launchGpu()` возвращает null, GPU-тесты помечаются пропущенными (а не пройденными).
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { FX_HEAD, FX_PASSES, NEAREST_SAMPLERS } from './glsl.js';
import type { Img } from './image.js';
import type { PassDesc } from './plan.js';

export interface GpuInfo { renderer: string; vendor: string; version: string; floatTargets: boolean; floatLinear: boolean }
export interface GpuSession {
  info: GpuInfo;
  run(plan: PassDesc[], inputs: Record<string, Img>, keep?: string[]): Promise<{ out: Img; kept: Record<string, Img> }>;
  /**
   * Для больших кадров (4K): вход строится В СТРАНИЦЕ кодом `genCode` (тело функции (w, h) → Float32Array RGBA, строка 0 сверху),
   * а наружу возвращаются только значения в точках `probes` ([x, y] в пикселях выхода, строка 0 сверху) и выход,
   * уменьшенный в `downscale` раз усреднением коробкой (0 — не возвращать).
   */
  runLarge(plan: PassDesc[], gen: { w: number; h: number; code: string }, opts?: { probes?: [number, number][]; downscale?: number }): Promise<{ probes: number[][]; small?: Img }>;
  /** Время выполнения плана в странице (мс на повтор, медиана), вход строится кодом `gen`; конец каждого повтора — синхронное чтение 1 пикселя. Измеряет SwiftShader, не физический GPU. */
  bench(plan: PassDesc[], gen: { w: number; h: number; code: string }, reps?: number): Promise<{ medianMs: number; allMs: number[] }>;
  /** Скомпилировать все шейдеры; вернуть журнал ошибок (пусто — всё хорошо). */
  compileAll(): Promise<string[]>;
  close(): Promise<void>;
}

const b64 = (f: Float32Array): string => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');
const fromB64 = (s: string, w: number, h: number): Img => { const buf = Buffer.from(s, 'base64'); return { w, h, data: new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) }; };

export async function launchGpu(opts: { half?: boolean } = {}): Promise<GpuSession | null> {
  let chromium: typeof import('playwright-core').chromium;
  try { chromium = (createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core')).chromium; } catch { return null; }
  const candidates = [process.env.DISTORTION_CHROMIUM, '/opt/pw-browsers/chromium', undefined].filter((x) => x === undefined || (typeof x === 'string' && existsSync(x)));
  for (const exe of candidates) {
    try {
      const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
      const page = await browser.newPage();
      const shaders: Record<string, string> = {};
      for (const k of Object.keys(FX_PASSES)) shaders[k] = FX_HEAD + FX_PASSES[k as keyof typeof FX_PASSES];
      const info = (await page.evaluate(`(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return null;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return { renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown', vendor: dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : 'unknown', version: String(gl.getParameter(gl.VERSION)), floatTargets: !!gl.getExtension('EXT_color_buffer_float'), floatLinear: !!gl.getExtension('OES_texture_float_linear') };
      })()`)) as GpuInfo | null;
      if (!info || !info.floatTargets || (!opts.half && !info.floatLinear)) { await browser.close(); continue; }
      await page.evaluate(`window.__shaders = ${JSON.stringify(shaders)}; window.__nearest = ${JSON.stringify(NEAREST_SAMPLERS)}; ${HARNESS.replace('__INTERNAL__', opts.half ? 'gl.RGBA16F' : 'gl.RGBA32F')}`);
      return {
        info,
        async run(plan, inputs, keep = []) {
          const sizes: Record<string, [number, number]> = {};
          for (const [k, v] of Object.entries(inputs)) sizes[k] = [v.w, v.h];
          for (const ps of plan) sizes[ps.output] = ps.size;
          const payload = { plan, keep, inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, { w: v.w, h: v.h, data: b64(v.data) }])) };
          const res = (await page.evaluate(`window.__run(${JSON.stringify(payload)})`)) as { out: string; kept: Record<string, string>; error?: string };
          if (res.error) throw new Error(res.error);
          const kept: Record<string, Img> = {};
          for (const [k, v] of Object.entries(res.kept)) kept[k] = fromB64(v, sizes[k]![0], sizes[k]![1]);
          return { out: fromB64(res.out, sizes.out![0], sizes.out![1]), kept };
        },
        async runLarge(plan, gen, o = {}) {
          const payload = { plan, gen, probes: o.probes ?? [], downscale: o.downscale ?? 0 };
          const res = (await page.evaluate(`window.__runLarge(${JSON.stringify(payload)})`)) as { probes: number[][]; small?: string; sw?: number; sh?: number; error?: string };
          if (res.error) throw new Error(res.error);
          return { probes: res.probes, small: res.small ? fromB64(res.small, res.sw!, res.sh!) : undefined };
        },
        async bench(plan, gen, reps = 5) {
          const res = (await page.evaluate(`window.__bench(${JSON.stringify({ plan, gen, reps })})`)) as { medianMs: number; allMs: number[]; error?: string };
          if (res.error) throw new Error(res.error);
          return res;
        },
        async compileAll() { return (await page.evaluate('window.__compileAll()')) as string[]; },
        async close() { await browser.close(); },
      };
    } catch { /* пробуем следующий */ }
  }
  return null;
}

/** Код страницы (строкой). Строка 0 изображения — верхняя; в GL — нижняя, поэтому переворачиваем при загрузке и чтении. */
const HARNESS = /* js */ `
(() => {
  const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
  gl.getExtension('EXT_color_buffer_float'); gl.getExtension('OES_texture_float_linear');
  const VS = 'attribute vec2 p; varying vec2 vUv; void main(){ vUv = p*0.5+0.5; gl_Position = vec4(p,0.0,1.0); }';
  const progs = {};
  function compile(name) {
    if (progs[name]) return progs[name];
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s)); return s; };
    const vs = mk(gl.VERTEX_SHADER, 'precision highp float;\\n' + VS);
    const fs = mk(gl.FRAGMENT_SHADER, 'precision highp float;\\nprecision highp sampler2D;\\n' + window.__shaders[name]);
    const pr = gl.createProgram(); gl.attachShader(pr, vs); gl.attachShader(pr, fs);
    gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(name + ' link: ' + gl.getProgramInfoLog(pr));
    progs[name] = pr; return pr;
  }
  window.__compileAll = () => { const errs = []; for (const k of Object.keys(window.__shaders)) { try { compile(k); } catch (e) { errs.push(String(e.message)); } } return errs; };
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const flip = (a, w, h) => { const o = new Float32Array(a.length); for (let y = 0; y < h; y++) o.set(a.subarray((h-1-y)*w*4, (h-y)*w*4), y*w*4); return o; };
  const unb64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };
  const tob64 = (f) => { const u = new Uint8Array(f.buffer, f.byteOffset, f.byteLength); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  function makeTex(w, h, data) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, __INTERNAL__, w, h, 0, gl.RGBA, gl.FLOAT, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return { t, w, h };
  }
  function readTex(o) {
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, o.t, 0);
    const out = new Float32Array(o.w*o.h*4); gl.readPixels(0, 0, o.w, o.h, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    return flip(out, o.w, o.h);
  }
  function pass(ps, tex) {
    const [w, h] = ps.size;
    const pr = compile(ps.shader); gl.useProgram(pr);
    const out = makeTex(w, h, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.t, 0);
    gl.viewport(0, 0, w, h);
    let unit = 0;
    for (const [name, id] of Object.entries(ps.inputs)) { const loc = gl.getUniformLocation(pr, name); if (!loc) continue; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex[id].t); const nn = ((window.__nearest[ps.shader] || []).indexOf(name) >= 0) ? gl.NEAREST : gl.LINEAR; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, nn); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nn); gl.uniform1i(loc, unit++); }
    const r = gl.getUniformLocation(pr, 'res'); if (r) gl.uniform2f(r, w, h);
    for (const [k, v] of Object.entries(ps.uniforms)) {
      const loc = gl.getUniformLocation(pr, k); if (!loc) continue;
      if (Array.isArray(v)) { if (v.length === 2) gl.uniform2f(loc, v[0], v[1]); else if (v.length === 3) gl.uniform3f(loc, v[0], v[1], v[2]); else gl.uniform4f(loc, v[0], v[1], v[2], v[3]); } else gl.uniform1f(loc, v);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete ' + st);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    return out;
  }
  window.__runLarge = ({ plan, gen, probes, downscale }) => {
    try {
      const src = new Function('w', 'h', gen.code)(gen.w, gen.h);
      const tex = { src: makeTex(gen.w, gen.h, flip(src, gen.w, gen.h)) };
      for (const ps of plan) tex[ps.output] = pass(ps, tex);
      const out = readTex(tex.out);
      const W = tex.out.w, H = tex.out.h;
      const pr = probes.map(([x, y]) => Array.from(out.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)));
      let small = null, sw = 0, sh = 0;
      if (downscale > 0) {
        sw = Math.floor(W / downscale); sh = Math.floor(H / downscale);
        const o = new Float32Array(sw * sh * 4);
        for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) for (let j = 0; j < downscale; j++) for (let i = 0; i < downscale; i++) for (let c = 0; c < 4; c++) o[(y * sw + x) * 4 + c] += out[((y * downscale + j) * W + x * downscale + i) * 4 + c] / (downscale * downscale);
        small = tob64(o);
      }
      for (const o of Object.values(tex)) gl.deleteTexture(o.t);
      return { probes: pr, small, sw, sh };
    } catch (e) { return { probes: [], error: String(e && e.message || e) }; }
  };
  window.__bench = ({ plan, gen, reps }) => {
    try {
      const src = new Function('w', 'h', gen.code)(gen.w, gen.h);
      const base = { src: makeTex(gen.w, gen.h, flip(src, gen.w, gen.h)) };
      const once = () => {
        const tex = { ...base };
        for (const ps of plan) tex[ps.output] = pass(ps, tex);
        const o = tex.out, fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, o.t, 0);
        const px = new Float32Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
        for (const [k, v] of Object.entries(tex)) if (k !== 'src') gl.deleteTexture(v.t);
      };
      once();
      const all = [];
      for (let i = 0; i < reps; i++) { const t0 = performance.now(); once(); all.push(performance.now() - t0); }
      gl.deleteTexture(base.src.t);
      const sorted = [...all].sort((a, b) => a - b);
      return { medianMs: sorted[sorted.length >> 1], allMs: all };
    } catch (e) { return { medianMs: 0, allMs: [], error: String(e && e.message || e) }; }
  };
  window.__run = ({ plan, keep, inputs }) => {
    try {
      const tex = {};
      for (const [k, v] of Object.entries(inputs)) tex[k] = makeTex(v.w, v.h, flip(unb64(v.data), v.w, v.h));
      for (const ps of plan) tex[ps.output] = pass(ps, tex);
      const kept = {}; for (const k of keep) if (tex[k]) kept[k] = tob64(readTex(tex[k]));
      const res = { out: tob64(readTex(tex.out)), kept };
      for (const o of Object.values(tex)) gl.deleteTexture(o.t);
      return res;
    } catch (e) { return { out: '', kept: {}, error: String(e && e.message || e) }; }
  };
})();
`;
