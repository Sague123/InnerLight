import { Icon as ControlIcon } from './Icons.js';
import { useEffect, useRef } from 'react';
import { getSpec } from '../../../core/registry.js';
import { loadPref, savePref, type AppModel } from '../model.js';
import { PARTICLE_PRESETS, presetCommands } from '../particle-presets.js';
import { Params, StackItem } from './Inspector.js';
import { itemsOf, Picker } from './Picker.js';

/** Этапы симуляции, как в Niagara: модули идут сверху вниз, в этом порядке. */
const STAGES: { title: string; hint: string; types: string[] }[] = [
  { title: 'Рождение', hint: 'сколько, где и какими рождаются', types: ['spawnRate', 'spawnBurst', 'shape', 'init'] },
  { title: 'Силы', hint: 'что двигает частицы', types: ['gravity', 'curl', 'attract', 'drag'] },
  { title: 'Вид', hint: 'как меняются и рисуются', types: ['overLife', 'render'] },
];

interface Win { x: number; y: number; w: number; h: number }

/**
 * Окно редактора частиц поверх приложения: эмиттер, модули по этапам, эффекты, пресеты.
 * Окно таскается за заголовок и тянется за угол; место и размер запоминаются. Превью — в основном окне.
 */
export function ParticleEditor({ model }: { model: AppModel }) {
  const ref = useRef<HTMLDivElement>(null);
  const sel = model.particles!;
  const shot = model.doc!.shots.find((s) => s.id === sel.shot);
  const layer = shot?.layers.find((l) => l.id === sel.layer);
  const win = loadPref<Win>('particleWin', { x: Math.max(20, innerWidth - 760), y: 70, w: 700, h: Math.min(640, innerHeight - 120) });
  // размер — тянут за угол (CSS resize), запоминаем после
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => { clearTimeout(t); t = setTimeout(() => savePref('particleWin', { ...loadPref<Win>('particleWin', win), w: el.offsetWidth, h: el.offsetHeight }), 300); });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!shot || !layer || layer.type !== 'emitter') {
    // слой удалили или отменили — окно закрывается само
    queueMicrotask(() => model.closeParticles());
    return null;
  }
  const target = `shots/${shot.id}/layers/${layer.id}`;
  const modules = layer.stack.filter((i) => getSpec('module', i.type));
  const effects = layer.stack.filter((i) => !getSpec('module', i.type));
  const drag = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, select, input')) return;
    e.preventDefault(); // без этого браузер начинает «перетаскивание» элемента под курсором (у dockview заголовки перетаскиваются) и обрывает движение
    const el = ref.current!, x0 = e.clientX - el.offsetLeft, y0 = e.clientY - el.offsetTop;
    const move = (ev: MouseEvent) => {
      el.style.left = `${Math.max(0, Math.min(innerWidth - 120, ev.clientX - x0))}px`;
      el.style.top = `${Math.max(0, Math.min(innerHeight - 40, ev.clientY - y0))}px`;
    };
    const up = () => {
      window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up);
      savePref('particleWin', { ...loadPref<Win>('particleWin', win), x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const applyPreset = (id: string) => {
    const p = PARTICLE_PRESETS.find((x) => x.id === id)!;
    if (p.needsAnalysis && !model.doc!.audio.some((a) => a.analysis)) model.toast('Этот пресет реагирует на удары — проанализируй трек, иначе вспышек не будет');
    model.dispatch(presetCommands(target, modules.map((m) => m.id), p), `пресет частиц: ${p.name.toLowerCase()}`);
  };
  return (
    <div className="floating particle-editor" ref={ref} role="dialog" aria-label="Редактор частиц" style={{ left: win.x, top: win.y, width: win.w, height: win.h }}>
      <div className="floating-head" onMouseDown={drag}>
        <strong>Частицы · {layer.name}</strong>
        <span className="quiet small">{shot.name}</span>
        <div className="grow" />
        <Picker label="Пресет частиц" text="Пресет…" items={PARTICLE_PRESETS.map((p) => ({ value: p.id, label: p.name, group: 'Пресеты', ...(p.needsAnalysis ? { note: 'нужен анализ' } : {}) }))} onPick={applyPreset} />
        <button className="ghost" aria-label="Закрыть редактор частиц" title="Закрыть (Esc)" onClick={() => model.closeParticles()}><ControlIcon name="close" /></button>
      </div>
      <div className="floating-body" onKeyDown={(e) => { if (e.key === 'Escape') model.closeParticles(); }}>
        <section className="pe-col">
          <h3>Эмиттер</h3>
          <Params model={model} kind="layer" type="emitter" base={target} params={layer.params} />
          <div className="section">
            <h3>Эффекты слоя</h3>
            {effects.map((it) => <StackItem key={it.id} model={model} target={target} item={it} kind="effect" layerType="emitter" index={layer.stack.indexOf(it)} total={layer.stack.length} />)}
            <Picker label="Эффект на частицы" text="+ эффект…" items={itemsOf(['effect'])} onPick={(type) => model.dispatch([{ type: 'add_stack', target, item: { type } }], 'эффект частиц')} />
          </div>
        </section>
        {STAGES.map((st) => {
          const items = modules.filter((m) => st.types.includes(m.type));
          return (
            <section key={st.title} className="pe-col">
              <h3>{st.title} <span className="quiet small">· {st.hint}</span></h3>
              {!items.length && <p className="quiet small">Нет модулей.</p>}
              {items.map((it) => <StackItem key={it.id} model={model} target={target} item={it} kind="module" index={layer.stack.indexOf(it)} total={layer.stack.length} defaultOpen />)}
              <Picker label={`Модуль: ${st.title.toLowerCase()}`} text="+ модуль…" items={itemsOf(['module'], (t) => st.types.includes(t))}
                onPick={(type) => {
                  // новый модуль — в конец своего этапа, чтобы порядок этапов сохранялся
                  const lastOfStage = Math.max(-1, ...layer.stack.map((x, i) => (st.types.includes(x.type) ? i : -1)));
                  const firstLater = layer.stack.findIndex((x) => STAGES.findIndex((s) => s.types.includes(x.type)) > STAGES.indexOf(st));
                  const index = lastOfStage >= 0 ? lastOfStage + 1 : firstLater >= 0 ? firstLater : modules.length;
                  model.dispatch([{ type: 'add_stack', target, index, item: { type } }], 'модуль частиц');
                }} />
            </section>
          );
        })}
      </div>
    </div>
  );
}
