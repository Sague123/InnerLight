import { useEffect, useRef, useState } from 'react';
import { evalContext, eventTimes } from '../../../core/evaluate.js';
import type { SystemView } from '../../../core/particle-system.js';
import type { LayerT } from '../../../core/schema.js';
import type { AppModel } from '../model.js';
import { formatTime } from '../timeline-math.js';
import { emitterBar, fromX, rulerTicks, snapFrame, toX, type EditorPick } from './editor-state.js';
import { sessionOf } from './session.js';

const paramPath = (shot: string, layer: string, name: string) => `shots/${shot}/layers/${layer}/params/${name}`;
const num = (l: LayerT, k: string, d: number) => { const v = l.params[k]?.value; return typeof v === 'number' && Number.isFinite(v) ? v : d; };

/** Моменты вспышек эмиттера в отрезке окна (секунды клипа): «в начале / каждого цикла» и события (доли, удары, метки, моменты). */
function burstTimes(model: AppModel, em: LayerT, bar: { a: number; b: number; loop: boolean; cycle: number }): number[] {
  const doc = model.doc!;
  const out: number[] = [];
  for (const m of em.stack) {
    if (m.type !== 'spawnBurst' || !m.enabled) continue;
    const on = String(m.params.on?.value ?? 'kick');
    if (on === 'start') {
      if (bar.loop && bar.cycle > 0) for (let t = bar.a; t < bar.b - 1e-9 && out.length < 400; t += bar.cycle) out.push(t);
      else out.push(bar.a);
    } else {
      const times = eventTimes(evalContext(doc), on === 'times' ? { source: 'times', times: m.params.times?.value } : { source: on });
      for (const t of times) if (t >= bar.a && t < bar.b && out.length < 400) out.push(t);
    }
  }
  return out;
}

/**
 * Таймлайн эмиттеров: транспорт превью, линейка шота с делениями и отрезком игры, по дорожке на эмиттер.
 * На дорожке — окно эмиттера (начало, длительность, циклы), скрытый прогрев и вспышки. Полосу можно тянуть:
 * за середину — начало, за правый край — длительность; во время перетаскивания кадр показывает новое значение,
 * в историю ложится одна запись при отпускании.
 */
export function EmitterTimeline({ model, view, pick, choose }: { model: AppModel; view: SystemView; pick: EditorPick; choose: (p: EditorPick) => void }) {
  const s = sessionOf(model);
  const sp = s.span(view.shot.id);
  const tracks = useRef<HTMLDivElement>(null), head = useRef<HTMLDivElement>(null), readout = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = tracks.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // плейхед превью — каждый кадр, без перерисовки React
  useEffect(() => s.onFrame((t) => {
    const cur = s.span(view.shot.id);
    if (!cur) return;
    if (head.current) head.current.style.left = `${toX(t, cur.shot) * 100}%`;
    if (readout.current) readout.current.textContent = formatTime(t - cur.shot.a);
  }), [s, view.shot.id]);
  if (!sp) return null;
  const { shot, range: r, fps } = sp;
  const shotId = view.shot.id;
  const full = r.a <= shot.a + 1e-9 && r.b >= shot.b - 1e-9;
  const at = (clientX: number) => { const b = tracks.current!.getBoundingClientRect(); return snapFrame(fromX((clientX - b.left) / Math.max(1, b.width), shot), fps); };

  /** Перетаскивание по линейке: скраб или ручка отрезка. */
  const dragRuler = (what: 'scrub' | 'in' | 'out') => (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const apply = (x: number) => {
      const t = at(x);
      if (what === 'scrub') s.seek(shotId, t);
      else {
        const cur = s.span(shotId)!.range;
        s.setRange(what === 'in' ? { a: Math.min(t, cur.b - 2 / fps), b: cur.b } : { a: cur.a, b: Math.max(t, cur.a + 2 / fps) });
      }
    };
    apply(e.clientX);
    follow(e, (ev) => apply(ev.clientX));
  };

  /** Перетаскивание окна эмиттера: середина — начало, правый край — длительность. Одна запись истории. */
  const dragBar = (em: LayerT, what: 'move' | 'end') => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    choose({ kind: 'emitter', emitter: em.id });
    const x0 = e.clientX, t0 = at(x0);
    const start0 = Math.max(0, num(em, 'start', 0)), dur0 = Math.max(0, num(em, 'duration', 0));
    const bar0 = emitterBar(em, shot);
    let value: number | null = null;
    const name = what === 'move' ? 'start' : 'duration';
    const path = paramPath(shotId, em.id, name);
    const apply = (x: number) => {
      const dt = at(x) - t0;
      if (Math.abs(x - x0) < 3 && value === null) return;
      value = what === 'move'
        ? Math.max(0, snapFrame(start0 + dt, fps))
        : Math.max(1 / fps, snapFrame((dur0 > 0 ? dur0 : bar0.b - bar0.a) + dt, fps));
      model.previewParam(path, value);
    };
    follow(e, (ev) => apply(ev.clientX), () => {
      model.endPreview();
      if (value !== null && value !== (what === 'move' ? start0 : dur0)) model.dispatch([{ type: 'set_param', target: path, value }], what === 'move' ? 'начало эмиттера' : 'длительность эмиттера');
    });
  };

  const ticks = rulerTicks(shot, width);
  const selEm = pick.kind === 'system' ? null : pick.emitter;
  return (
    <div className="pe-panel pe-timeline" data-testid="particle-timeline">
      <div className="pe-tl-bar">
        <button className="ghost" onClick={() => s.toggle(shotId)} aria-label={s.playing ? 'Пауза превью' : 'Играть превью'} title={s.playing ? 'Пауза (плейхед проекта встанет на этот кадр)' : 'Играть по кругу в отрезке, без звука'}>{s.playing ? '❚❚' : '▶'}</button>
        <button className="ghost" onClick={() => s.restart(shotId)} aria-label="Сначала" title="К началу отрезка">⟲</button>
        <span ref={readout} className="mono pe-time" aria-label="Время превью от начала шота">{formatTime(s.time(shotId) - shot.a)}</span>
        <span className="quiet small pe-range-text">Отрезок {formatTime(r.a - shot.a)} – {formatTime(r.b - shot.a)}</span>
        {!full && <button className="ghost small" onClick={() => s.setRange(null)}>Весь шот</button>}
        <div className="grow" />
        <span className="quiet small pe-tl-hint">Полосу тяни за середину — начало, за край — длительность</span>
      </div>
      <div className="pe-tl-grid">
        <div className="pe-tl-corner quiet small">{view.shot.name}</div>
        <div className="pe-tl-ruler" onPointerDown={dragRuler('scrub')} role="slider" aria-label="Время превью" aria-valuemin={0} aria-valuemax={+(shot.b - shot.a).toFixed(2)} tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); s.seek(shotId, s.time(shotId) + (e.key === 'ArrowLeft' ? -1 : 1) / fps); } }}>
          {ticks.map((t) => <span key={t} className="pe-tick" style={{ left: `${toX(t, shot) * 100}%` }}>{toX(t, shot) < 0.96 ? formatTime(t - shot.a).replace(/^00:/, '') : ''}</span>)}
          <div className="pe-range" style={{ left: `${toX(r.a, shot) * 100}%`, width: `${(toX(r.b, shot) - toX(r.a, shot)) * 100}%` }} />
          <div className="pe-handle in" style={{ left: `${toX(r.a, shot) * 100}%` }} onPointerDown={dragRuler('in')} title="Начало отрезка превью" aria-label="Начало отрезка" />
          <div className="pe-handle out" style={{ left: `${toX(r.b, shot) * 100}%` }} onPointerDown={dragRuler('out')} title="Конец отрезка превью" aria-label="Конец отрезка" />
        </div>
        <div className="pe-tl-names">
          {view.emitters.map((em) => (
            <div key={em.id} className={`pe-tl-name ${selEm === em.id ? 'sel' : ''} ${em.enabled ? '' : 'off'}`} onClick={() => choose({ kind: 'emitter', emitter: em.id })}>
              <button className="sw" role="switch" aria-checked={em.enabled} aria-label={`Дорожка включена: ${em.name}`} title={em.enabled ? 'Выключить эмиттер' : 'Включить эмиттер'}
                onClick={(ev) => { ev.stopPropagation(); model.dispatch([{ type: 'set_layer', shot: shotId, layer: em.id, enabled: !em.enabled }], `${em.enabled ? 'выключить' : 'включить'} эмиттер`); }}><i /></button>
              <span className="pe-name">{em.name}</span>
            </div>
          ))}
          {!view.emitters.length && <div className="quiet small pe-tl-name">нет эмиттеров</div>}
        </div>
        <div className="pe-tl-tracks" ref={tracks}>
          {ticks.map((t) => <i key={t} className="pe-grid-line" style={{ left: `${toX(t, shot) * 100}%` }} />)}
          {view.emitters.map((em) => {
            const bar = emitterBar(em, shot);
            const pre = Math.max(0, num(em, 'prewarm', 0));
            const bursts = burstTimes(model, em, bar);
            const fixed = !bar.loop && num(em, 'duration', 0) > 0;
            return (
              <div key={em.id} className={`pe-tl-row ${selEm === em.id ? 'sel' : ''} ${em.enabled ? '' : 'off'}`} data-emitter-lane={em.id}
                title={`${em.name}: ${formatTime(bar.a - shot.a)} → ${bar.b >= shot.b - 1e-9 && !fixed ? 'до конца шота' : formatTime(bar.b - shot.a)}${bar.loop ? ` · цикл ${bar.cycle} с` : ''}${pre ? ` · прогрев ${pre} с` : ''}`}>
                {pre > 0 && bar.a > shot.a + 1e-9 && <span className="pe-prewarm" style={{ left: `${Math.max(0, toX(bar.a - pre, shot)) * 100}%`, width: `${(toX(bar.a, shot) - Math.max(0, toX(bar.a - pre, shot))) * 100}%` }} />}
                <span className={`pe-wbar ${bar.loop ? 'loop' : ''}`} onPointerDown={dragBar(em, 'move')} data-testid={`emitter-bar-${em.id}`}
                  style={{ left: `${toX(bar.a, shot) * 100}%`, width: `${Math.max(0.4, (toX(bar.b, shot) - toX(bar.a, shot)) * 100)}%` }}>
                  {bar.loop && bar.cycle > 0 && Array.from({ length: Math.min(200, Math.ceil((bar.b - bar.a) / bar.cycle) - 1) }, (_, i) => (
                    <i key={i} className="pe-cycle" style={{ left: `${(((i + 1) * bar.cycle) / Math.max(1e-6, bar.b - bar.a)) * 100}%` }} />
                  ))}
                  <span className="pe-wbar-label">{em.name}</span>
                  <span className="pe-wbar-end" onPointerDown={dragBar(em, 'end')} title="Длительность" />
                </span>
                {bursts.map((t, i) => <i key={i} className="pe-burst" style={{ left: `${toX(t, shot) * 100}%` }} title={`Вспышка ${formatTime(t - shot.a)}`} />)}
              </div>
            );
          })}
          <div className="pe-tl-head" ref={head} style={{ left: `${toX(s.time(shotId), shot) * 100}%` }} />
        </div>
      </div>
    </div>
  );
}

/** Следить за мышью до отпускания — в том окне, где панель (её можно вынести в отдельное окно). */
function follow(from: React.PointerEvent, move: (e: PointerEvent) => void, done?: () => void) {
  const w = (from.currentTarget as Element).ownerDocument.defaultView ?? window;
  const up = () => { w.removeEventListener('pointermove', move); w.removeEventListener('pointerup', up); done?.(); };
  w.addEventListener('pointermove', move);
  w.addEventListener('pointerup', up);
}
