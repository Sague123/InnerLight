import { useEffect, useRef, useState } from 'react';
import { evaluate } from '../../../core/evaluate.js';
import type { AppModel } from '../model.js';
import { FrameRenderer } from '../render/frame-renderer.js';
import { shotAt } from '../timeline-math.js';

/**
 * Превью: каждый кадр — evaluate(doc, t) → FrameRenderer. Время — из часов звука.
 * Превью рисуется в половинном разрешении клипа (этап 5), полное качество — в экспорте.
 */
export function Viewport({ model }: { model: AppModel }) {
  const box = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [hud, setHud] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  useEffect(() => {
    let renderer: FrameRenderer;
    try { renderer = new FrameRenderer(canvas.current!); } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    let raf = 0, lastHud = '', frames = 0, since = performance.now();
    const fit = () => {
      const doc = model.doc, el = box.current, c = canvas.current;
      if (!doc || !el || !c) return;
      const aspect = doc.comp.w / doc.comp.h;
      const w = Math.max(1, Math.min(el.clientWidth, el.clientHeight * aspect)), h = w / aspect;
      c.style.width = `${w}px`; c.style.height = `${h}px`;
      const scale = Math.min(1, (doc.comp.w / 2) / w); // половинное разрешение клипа максимум
      renderer.setSize(Math.round(w * scale * devicePixelRatio), Math.round(h * scale * devicePixelRatio));
    };
    const ro = new ResizeObserver(fit);
    ro.observe(box.current!);
    const loop = () => {
      const doc = model.doc;
      if (doc) {
        const t = model.time;
        if (model.playing && t >= doc.comp.duration) model.pause();
        renderer.render(evaluate(doc, t), doc);
        if (model.playing) model.tick(t);
        const s = shotAt(doc, t);
        const next = s ? s.shot.name : '';
        if (next !== lastHud) { lastHud = next; setHud(next); }
        // счётчик кадров превью — для проверки критерия этапа (60 fps)
        frames++;
        const now = performance.now();
        if (now - since > 500) { setFps(Math.round((frames * 1000) / (now - since))); frames = 0; since = now; }
      }
      raf = requestAnimationFrame(loop);
    };
    fit();
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); renderer.dispose(); };
  }, [model]);
  const doc = model.doc!;
  return (
    <div className="viewport-wrap">
      <div className="viewport" ref={box}>
        <canvas ref={canvas} data-testid="viewport" />
        {hud && <span className="hud">{hud}</span>}
        <span className="hud fps mono small" title="Кадров в секунду в превью">{fps} fps</span>
        {failed && <div className="empty">Не удалось включить WebGL — превью недоступно.<br />Обнови драйвер видеокарты. Монтаж и сохранение работают.<br /><span className="small quiet">{failed}</span></div>}
        {!doc.shots.length && <div className="empty">Шотов пока нет.<br />Поставь плейхед и нажми «+ Шот» внизу или плитку «Шот» слева.</div>}
      </div>
    </div>
  );
}
