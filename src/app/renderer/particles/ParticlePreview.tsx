import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { evaluate } from '../../../core/evaluate.js';
import { systemLayerIds, type SystemView } from '../../../core/particle-system.js';
import type { ProjectDoc } from '../../../core/schema.js';
import type { AppModel } from '../model.js';
import { useModel } from '../ui/App.js';
import { FrameRenderer } from '../render/frame-renderer.js';
import { winOf } from '../host-windows.js';
import { sessionOf, type ViewMode } from './session.js';

/** Что превью отдаёт наружу (кадровые тесты и отчёт): время, счётчики, fps, снимок заданного размера. */
export interface ParticlePreviewApi {
  time(): number;
  playing(): boolean;
  counts(): Record<string, number>;
  /** Кадров в секунду, которые превью действительно нарисовало за последнюю секунду. */
  fps(): number;
  /** Сколько кадров превью нарисовало с открытия (для проверки, что скрытая панель не рисует). */
  frames(): number;
  /** Кадр превью в момент t размером w×h (PNG, base64) — тот же FrameRenderer, что и для показа. */
  snapshot(w: number, h: number, t: number, mode: ViewMode): string;
}
declare global { interface Window { __innerlightParticles?: ParticlePreviewApi } }

/**
 * Вьюпорт частиц: свой FrameRenderer, тот же кадр evaluate(doc, t), что в основной сцене и экспорте, но только слои системы
 * (остальное скрыто) — в свободной орбите или в камере шота с постом. Часы и вид — в сессии редактора (session.ts),
 * поэтому панель можно закрыть, перенести или вынести, и всё продолжится с того же места.
 * Рисует только когда видна и что-то изменилось (или идёт игра): скрытая вкладка GPU не занимает.
 */
export function ParticlePreview({ model, view }: { model: AppModel; view: SystemView }) {
  useModel(model);
  const s = sessionOf(model);
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const countEl = useRef<HTMLSpanElement>(null), fpsEl = useRef<HTMLSpanElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const live = useRef({ view, reset: () => {}, redraw: () => {} });
  live.current.view = view;

  useEffect(() => {
    let renderer: FrameRenderer;
    try { renderer = new FrameRenderer(canvas.current!); } catch (e) { setFailed(e instanceof Error ? e.message : String(e)); return; }
    renderer.assets.read = (rel) => window.innerlight.readMedia(model.project!.dir, rel);
    const el = canvas.current!;
    // кадры — от окна, где сейчас панель (может быть вынесена в отдельное окно ОС)
    const hw = winOf(el);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 0.05, 2000);
    const orbit = new OrbitControls(cam, el);
    orbit.enableDamping = false;
    orbit.screenSpacePanning = true;
    const size = { w: 0, h: 0 };
    let raf = 0, lastKey = '', moved = true, drawn = 0, second = performance.now(), inSecond = 0;
    orbit.addEventListener('change', () => {
      moved = true;
      s.orbit = { pos: cam.position.toArray() as [number, number, number], target: orbit.target.toArray() as [number, number, number] };
    });

    const center = (): THREE.Vector3 => {
      const v = live.current.view;
      const p = (v.system ?? v.emitters[0])?.params.position?.value;
      return Array.isArray(p) && p.length === 3 ? new THREE.Vector3(p[0], p[1], p[2]) : new THREE.Vector3();
    };
    const reset = () => {
      const c = center();
      cam.position.copy(c).add(new THREE.Vector3(0, 1.6, 9));
      orbit.target.copy(c);
      orbit.update();
      s.orbit = null;
      moved = true;
    };
    // вернуть орбиту, с которой ушли (другое пространство, закрытая панель), иначе — вписать систему
    if (s.orbit) { cam.position.fromArray(s.orbit.pos); orbit.target.fromArray(s.orbit.target); orbit.update(); } else reset();
    live.current.reset = reset;

    const fit = () => {
      const b = box.current;
      if (!b) return;
      const d = model.renderDoc;
      const aspect = s.mode === 'camera' && d ? d.comp.w / d.comp.h : Math.max(0.2, b.clientWidth / Math.max(1, b.clientHeight));
      const w = Math.max(1, Math.min(b.clientWidth, b.clientHeight * aspect)), h = w / aspect;
      el.style.width = `${w}px`; el.style.height = `${h}px`;
      const k = Math.min(devicePixelRatio, 1.5);
      const pw = Math.max(16, Math.round(w * k)), ph = Math.max(9, Math.round(h * k));
      if (pw !== size.w || ph !== size.h) { size.w = pw; size.h = ph; renderer.setSize(pw, ph); lastKey = ''; }
      cam.aspect = aspect; cam.updateProjectionMatrix();
    };

    /** Один кадр превью в момент t: только слои системы; орбита — без поста, камера шота — как в экспорте. */
    const drawAt = (d: ProjectDoc, t: number, m: ViewMode) => {
      const v = live.current.view;
      const shotDoc = d.shots.find((x) => x.id === v.shot.id);
      if (!shotDoc) return;
      const keep = systemLayerIds(v);
      const hidden = new Set(shotDoc.layers.filter((l) => !keep.has(l.id)).map((l) => l.id));
      const frame = evaluate(d, t);
      renderer.render(frame, d, m === 'orbit' ? { view: cam, focus: v.shot.id, hidden, post: false } : { focus: v.shot.id, hidden, soloTracks: new Set([shotDoc.track]) });
    };
    const counts = (): Record<string, number> => Object.fromEntries(live.current.view.emitters.map((e) => [e.id, renderer.particleCounts.get(e.id) ?? 0]));
    const draw = (t: number) => {
      const d = model.renderDoc; // с предпросмотром перетаскивания; открытая композиция — как шот
      if (!d) return;
      drawAt(d, t, s.mode);
      drawn++; inSecond++;
      s.counts = counts();
      const total = Object.values(s.counts).reduce((a, b) => a + b, 0);
      if (countEl.current) {
        countEl.current.textContent = `${total.toLocaleString('ru-RU')} частиц`;
        countEl.current.title = live.current.view.emitters.map((e) => `${e.name}: ${(s.counts[e.id] ?? 0).toLocaleString('ru-RU')}`).join('\n');
      }
    };

    const loop = () => {
      raf = hw.requestAnimationFrame(loop);
      const now = performance.now();
      if (now - second >= 1000) {
        s.fps = Math.round((inSecond * 1000) / (now - second));
        inSecond = 0; second = now;
        if (fpsEl.current) fpsEl.current.textContent = `${s.fps} fps`;
      }
      const t = s.time(live.current.view.shot.id);
      s.frame(t);
      // скрытая вкладка (соседняя в группе, свёрнутое окно) не рисует
      if (!el.isConnected || !el.checkVisibility() || size.w === 0) return;
      const key = `${model.store?.seq}|${t}|${model.version}|${size.w}x${size.h}|${s.mode}|${model.dragDoc ? Math.random() : ''}`;
      if (s.playing || model.playing || key !== lastKey || moved) { draw(t); moved = false; }
      lastKey = key;
    };
    live.current.redraw = () => { lastKey = ''; fit(); };
    // панель могут перенести в другое окно (вынос на второй монитор): следить за размером в любом документе
    const ro = new ResizeObserver(fit);
    ro.observe(box.current!);
    const unsub = model.subscribe(() => { fit(); lastKey = ''; });
    const hook = () => { lastKey = ''; };
    model.renderHooks.add(hook);
    fit();
    raf = hw.requestAnimationFrame(loop);
    el.addEventListener('dblclick', reset);

    const api: ParticlePreviewApi = {
      time: () => s.time(live.current.view.shot.id),
      playing: () => s.playing,
      counts,
      fps: () => s.fps,
      frames: () => drawn,
      snapshot: (w, h, t, m) => {
        const d = model.renderDoc!;
        const prev = { ...size }, aspect = cam.aspect;
        renderer.setSize(w, h);
        cam.aspect = w / h; cam.updateProjectionMatrix();
        drawAt(d, t, m);
        const png = el.toDataURL('image/png').split(',')[1]!;
        renderer.setSize(prev.w, prev.h);
        cam.aspect = aspect; cam.updateProjectionMatrix();
        lastKey = '';
        return png;
      },
    };
    window.__innerlightParticles = api;
    return () => {
      hw.cancelAnimationFrame(raf);
      ro.disconnect(); unsub(); model.renderHooks.delete(hook);
      el.removeEventListener('dblclick', reset);
      orbit.dispose();
      renderer.dispose();
      s.fps = 0;
      if (window.__innerlightParticles === api) delete window.__innerlightParticles;
    };
  }, [model]); // eslint-disable-line react-hooks/exhaustive-deps

  // смена системы и вида — перерисовать сразу
  useEffect(() => { live.current.redraw(); }, [view, s.mode]);

  const mode = s.mode;
  return (
    <div className="pe-preview" data-testid="particle-view">
      <div className="pe-viewbar">
        <span ref={countEl} className="mono pe-count" data-testid="particle-count">0 частиц</span>
        <span ref={fpsEl} className="mono quiet pe-fps" data-testid="particle-fps" title="Кадров в секунду, которые превью действительно нарисовало (пока ничего не меняется и игра стоит — 0: превью не перерисовывает)">0 fps</span>
        <span className="quiet small pe-hint">{mode === 'orbit' ? 'ЛКМ — орбита · колесо — зум · ПКМ — сдвиг · двойной клик — вписать' : 'Камера шота с постом — как в экспорте'}</span>
        <div className="grow" />
        <div className="seg" role="radiogroup" aria-label="Вид превью">
          <button role="radio" aria-checked={mode === 'orbit'} className={mode === 'orbit' ? 'on' : ''} onClick={() => s.setMode('orbit')} title="Свободная орбита вокруг системы">Орбита</button>
          <button role="radio" aria-checked={mode === 'camera'} className={mode === 'camera' ? 'on' : ''} onClick={() => s.setMode('camera')} title="Камера шота с постом — как в экспорте">Камера шота</button>
        </div>
        {mode === 'orbit' && <button className="ghost small" onClick={() => live.current.reset()} title="Вернуть орбиту к системе">Вписать</button>}
      </div>
      <div className="pe-stage" ref={box} data-testid="particle-preview">
        {failed ? <div className="empty">WebGL недоступен: {failed}</div> : <canvas ref={canvas} aria-label="Превью системы частиц" />}
      </div>
    </div>
  );
}
