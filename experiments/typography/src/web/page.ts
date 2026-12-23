/** Страница-исполнитель для Node (тесты, демо): тот же код, что будет в превью и в окне экспорта. Управляет src/node/studio.ts. */
import { evalContext, evaluate, type EvalContext } from '../../../../src/core/evaluate.js';
import type { ProjectDoc } from '../../../../src/core/schema.js';
import { FrameRenderer } from '../../../../src/app/renderer/render/frame-renderer.js';
import { evalText } from '../text/drive.js';
import { FontBook } from '../text/font.js';
import { frameBox, geometryHash, geometryText } from '../text/geometry.js';
import { TEXT_LAYER } from '../text/specs.js';
import { bridge, TextMedia } from './engine-bridge.js';
import { context, drawText } from './raster.js';

const book = new FontBook();
const noFiles = { readMedia: () => Promise.reject(new Error('медиа в прототипе не читаются')), mediaPreview: () => Promise.reject(new Error('медиа в прототипе не читаются')) };
let probes = 0;
let renderer: FrameRenderer | null = null, media: TextMedia | null = null, doc: ProjectDoc | null = null, ctx: EvalContext | null = null;
const canvas = document.createElement('canvas'), flat = document.createElement('canvas');
document.body.append(canvas);

const bytesOf = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const send = (url: string, body: Uint8Array) => fetch(url, { method: 'POST', body: body as Uint8Array<ArrayBuffer> }).then((r) => { if (!r.ok) throw new Error(`сервер не принял кадр: ${r.status}`); });

const api = {
  async fonts(urls: { url: string; origin: 'project' | 'bundled' | 'system' }[]) { for (const f of urls) book.add(await bytesOf(f.url), f.origin); return book.families; },
  open(d: ProjectDoc) { doc = d; ctx = evalContext(d); },
  /** Геометрия всех 2D-текстов кадра — считается без единого пикселя. */
  geometry(t: number) {
    const f = evaluate(doc!, t, ctx!);
    return f.tracks.flatMap((tr) => tr.shots).flatMap((s) => s.layers.filter((l) => l.type === TEXT_LAYER).map((l) => {
      const g = evalText(ctx!, s, l, t, book);
      return { layer: l.id, hash: geometryHash(g), text: geometryText(g), missing: g.missing, box: frameBox(g, doc!.comp.w, doc!.comp.h) };
    }));
  },
  /** Один текст на прозрачном холсте → RGBA (сверху вниз). */
  async raster(t: number, view: number, to: string) {
    const { w, h } = doc!.comp, f = evaluate(doc!, t, ctx!);
    flat.width = Math.round(w * view); flat.height = Math.round(h * view);
    const c = context(flat);
    for (const s of f.tracks.flatMap((x) => x.shots)) for (const l of s.layers) if (l.type === TEXT_LAYER) drawText(c, evalText(ctx!, s, l, t, book), w, h, view);
    await send(to, new Uint8Array(c.getImageData(0, 0, flat.width, flat.height).data.buffer));
  },
  /** Кадры через настоящий FrameRenderer → RGBA снизу вверх (как отдаёт WebGL и ждёт src/node/export.ts). mb — подкадров на затвор 180°. */
  async frames(times: number[], view: number, to: string, mb = 1) {
    const w = Math.round(doc!.comp.w * view), h = Math.round(doc!.comp.h * view), px = w * h * 4;
    if (!renderer) { renderer = new FrameRenderer(canvas); media = new TextMedia(noFiles as never, ''); renderer.media = media; await renderer.prepare(doc!); }
    renderer.setSize(w, h, 1);
    const gl = renderer.renderer.getContext(), one = new Uint8Array(px), out = new Uint8Array(px), acc = mb > 1 ? new Float32Array(px) : null, open = 0.5 / doc!.comp.fps;
    for (let i = 0; i < times.length; i++) {
      acc?.fill(0);
      for (let k = 0; k < mb; k++) {
        const t = mb > 1 ? Math.min(doc!.comp.duration, Math.max(0, times[i]! + ((k + 0.5) / mb - 0.5) * open)) : times[i]!;
        const b = bridge(doc!, t, book, media!, view, ctx!);
        renderer.render(b.frame, b.doc);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, acc ? one : out);
        if (acc) for (let p = 0; p < px; p++) acc[p]! += one[p]!;
      }
      if (acc) for (let p = 0; p < px; p++) out[p] = Math.round(acc[p]! / mb);
      await send(`${to}/${i}`, out);
    }
  },
  /** Сумма ширин строки, как её меряет сам Chromium по тому же файлу, — независимая сверка разбора шрифта. */
  async measure(url: string, weight: number, italic: boolean, text: string) {
    const name = `probe${++probes}`;
    const face = new FontFace(name, await bytesOf(url), { weight: '1 1000', style: italic ? 'italic' : 'normal' });
    await face.load(); document.fonts.add(face);
    const c = document.createElement('canvas').getContext('2d')!;
    c.font = `${italic ? 'italic ' : ''}${weight} 1000px "${name}"`; c.fontKerning = 'normal';
    (c as unknown as { textRendering: string }).textRendering = 'geometricPrecision';
    const m = c.measureText(text), r = { width: m.width / 1000, left: -m.actualBoundingBoxLeft / 1000, right: m.actualBoundingBoxRight / 1000, top: m.actualBoundingBoxAscent / 1000, bottom: -m.actualBoundingBoxDescent / 1000 };
    document.fonts.delete(face);
    return r;
  },
  renderer() { const gl = document.createElement('canvas').getContext('webgl2')!; const d = gl.getExtension('WEBGL_debug_renderer_info'); return d ? String(gl.getParameter(d.UNMASKED_RENDERER_WEBGL)) : ''; },
};
export type PageApi = typeof api;
(window as unknown as { typo: PageApi }).typo = api;
