/**
 * Исполнение плана на настоящем GLSL: безголовый Chromium (Playwright) → WebGL2, цели RGBA32F, текстуры NEAREST + CLAMP_TO_EDGE.
 * Только Node: ядро (src/core) от этого файла не зависит и в приложение он не попадает.
 *
 * Chromium берётся из KEYING_CHROMIUM, иначе из /opt/pw-browsers/chromium (образ сессии), иначе из playwright-core.
 * Если запустить нельзя — `launchGpu()` возвращает null, и GPU-тесты помечаются пропущенными (а не пройденными).
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { KEYING_COMMON, KEYING_HEAD, KEYING_PASSES, type PassName } from './glsl.js';
import type { Img } from './image.js';
import type { PassDesc } from './plan.js';

export interface GpuInfo { renderer: string; vendor: string; version: string; floatTargets: boolean }
export interface GpuSession {
  info: GpuInfo;
  run(plan: PassDesc[], inputs: Record<string, Img>, keep?: string[]): Promise<{ out: Img; kept: Record<string, Img> }>;
  /** Скомпилировать все шейдеры; вернуть журнал ошибок компиляции (пусто — всё хорошо). */
  compileAll(): Promise<string[]>;
  close(): Promise<void>;
}

const b64 = (f: Float32Array): string => Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64');
const fromB64 = (s: string, w: number, h: number): Img => { const buf = Buffer.from(s, 'base64'); const data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)); return { w, h, data }; };

/** half: цели и текстуры RGBA16F (как half-float цепочка эффектов), иначе RGBA32F. */
export async function launchGpu(opts: { half?: boolean } = {}): Promise<GpuSession | null> {
  let chromium: typeof import('playwright-core').chromium;
  try { chromium = (createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core')).chromium; } catch { return null; }
  const candidates = [process.env.KEYING_CHROMIUM, '/opt/pw-browsers/chromium', undefined].filter((x) => x === undefined || (typeof x === 'string' && existsSync(x)));
  for (const exe of candidates) {
    try {
      const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
      const page = await browser.newPage();
      const shaders: Record<string, string> = {};
      for (const k of Object.keys(KEYING_PASSES)) shaders[k] = KEYING_HEAD + KEYING_COMMON + KEYING_PASSES[k as PassName];
      const info = (await page.evaluate(`(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return null;
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return { renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown', vendor: dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : 'unknown', version: String(gl.getParameter(gl.VERSION)), floatTargets: !!gl.getExtension('EXT_color_buffer_float') };
      })()`)) as GpuInfo | null;
      if (!info || !info.floatTargets) { await browser.close(); continue; }
      await page.evaluate(`window.__shaders = ${JSON.stringify(shaders)}; ${HARNESS.replace('__INTERNAL__', opts.half ? 'gl.RGBA16F' : 'gl.RGBA32F')}`);
      return {
        info,
        async run(plan, inputs, keep = []) {
          const w = Object.values(inputs)[0]!.w, h = Object.values(inputs)[0]!.h;
          const payload = { w, h, plan, keep, inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, b64(v.data)])) };
          const res = (await page.evaluate(`window.__run(${JSON.stringify(payload)})`)) as { out: string; kept: Record<string, string>; error?: string };
          if (res.error) throw new Error(res.error);
          const kept: Record<string, Img> = {};
          for (const [k, v] of Object.entries(res.kept)) kept[k] = fromB64(v, w, h);
          return { out: fromB64(res.out, w, h), kept };
        },
        async compileAll() { return (await page.evaluate('window.__compileAll()')) as string[]; },
        async close() { await browser.close(); },
      };
    } catch { /* пробуем следующий */ }
  }
  return null;
}

/** Код страницы (строкой — выполняется в браузере). Строка 0 изображения — верхняя; в GL — нижняя, поэтому переворачиваем при загрузке и чтении. */
const HARNESS = /* js */ `
(() => {
  const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
  gl.getExtension('EXT_color_buffer_float');
  const VS = 'attribute vec2 p; varying vec2 vUv; void main(){ vUv = p*0.5+0.5; gl_Position = vec4(p,0.0,1.0); }';
  const progs = {};
  function compile(name) {
    if (progs[name]) return progs[name];
    const mk = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s)); return s; };
    // vUv объявлен в VS и в HEAD фрагментного как varying — для вершинного добавим объявление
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
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  function readTex(t, w, h) {
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const out = new Float32Array(w*h*4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
    return flip(out, w, h);
  }
  window.__run = ({ w, h, plan, keep, inputs }) => {
    try {
      const tex = {};
      for (const [k, v] of Object.entries(inputs)) tex[k] = makeTex(w, h, flip(unb64(v), w, h));
      for (const ps of plan) {
        const pr = compile(ps.shader); gl.useProgram(pr);
        const out = makeTex(w, h, null);
        const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
        gl.viewport(0, 0, w, h);
        let unit = 0;
        const bind = (name, id) => { const loc = gl.getUniformLocation(pr, name); if (!loc) return; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex[id]); gl.uniform1i(loc, unit++); };
        bind('tex', ps.inputs.tex);
        for (const [name, id] of Object.entries(ps.inputs)) if (name !== 'tex') bind(name, id);
        const r = gl.getUniformLocation(pr, 'res'); if (r) gl.uniform2f(r, w, h);
        for (const [k, v] of Object.entries(ps.uniforms)) {
          const loc = gl.getUniformLocation(pr, k); if (!loc) continue;
          if (Array.isArray(v)) { if (v.length === 2) gl.uniform2f(loc, v[0], v[1]); else gl.uniform3f(loc, v[0], v[1], v[2]); } else gl.uniform1f(loc, v);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete ' + st);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
        tex[ps.output] = out;
      }
      const kept = {}; for (const k of keep) if (tex[k]) kept[k] = tob64(readTex(tex[k], w, h));
      const res = { out: tob64(readTex(tex.out, w, h)), kept };
      for (const t of Object.values(tex)) gl.deleteTexture(t);
      return res;
    } catch (e) { return { out: '', kept: {}, error: String(e && e.message || e) }; }
  };
})();
`;
