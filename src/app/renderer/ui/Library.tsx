import { useState } from 'react';
import { loadPref, savePref, type AppModel } from '../model.js';
import { addLayerHere, targetShot } from '../actions.js';
import { SHAPE_KINDS, SHAPE_LABELS } from '../../../core/shape.js';
import { starterParams, uniqueLayerId } from '../params.js';
import { newShotRange } from '../timeline-math.js';
import { PARTICLE_PRESETS } from '../particle-presets.js';
import { SPARKS_AND_DUST, systemPresetCommand } from '../../../core/particle-system.js';
import { TEXT_PRESETS } from '../../../core/text/presets.js';
import { applyTextPreset } from '../text-actions.js';
import { PresetThumb, TextPresetOptions } from './TextPresets.js';
import { LIGHT_PRESETS } from '../light-presets.js';

type Cat = 'Шоты' | 'Текст' | 'Фигуры' | 'Свет и фон' | 'Реакции' | 'Частицы' | 'Переходы';
const CATS: Cat[] = ['Шоты', 'Текст', 'Фигуры', 'Свет и фон', 'Реакции', 'Частицы', 'Переходы'];
/** words — слова для поиска (синонимы, по-английски). */
interface Tile { name: string; mark: string; bg: string; cat: Cat; words?: string; /** Пресет 2D-текста: вместо метки — живое превью. */ preset?: string; hint?: string; run: (m: AppModel) => void }

function withShot(m: AppModel, fn: (shot: string) => unknown[] | null, reason: string) {
  const shot = targetShot(m);
  if (!shot) return m.toast('Сначала добавь шот и поставь в него плейхед', 'error');
  const cmds = fn(shot);
  if (cmds && m.dispatch(cmds, reason)) {
    const last = m.doc!.shots.find((s) => s.id === shot)?.layers.at(-1);
    if (last && cmds.some((c) => (c as { type: string }).type === 'add_layer')) m.select({ kind: 'layer', shot, id: last.id });
  }
}

/** Пульс ложится на масштаб слоя, у света — на интенсивность, у камеры — на толчок вперёд. */
function pulse(m: AppModel, source: string, amount: number, release: number, reason: string) {
  const s = m.selection;
  const layer = s?.kind === 'layer' ? m.layerOf(s) : undefined;
  if (!layer || s?.kind !== 'layer') return m.toast('Выдели слой', 'error');
  if (source !== 'beat' && !m.doc!.audio.some((a) => a.analysis)) return m.toast('Сначала проанализируй музыкальную дорожку', 'error');
  const param = { light: 'intensity', camera: 'push', environment: 'intensity', emitter: 'opacity', adjustment: 'opacity' }[layer.type] ?? 'scale';
  const mode = param === 'push' ? 'add' : 'multiply';
  m.dispatch([{ type: 'add_behavior', target: `${m.layerPath(s.shot, layer.id)}/params/${param}`, behavior: { type: 'trigger', params: { source, amount: param === 'push' ? amount * 2 : amount, mode, release } } }], reason);
}

/** Слой частиц с готовым стеком модулей — одной записью истории. */
function emitter(m: AppModel, name: string, base: string, params: Record<string, unknown>, stack: [string, Record<string, unknown>][], extra: (shot: string, id: string) => unknown[] = () => []) {
  withShot(m, (shot) => {
    const id = uniqueLayerId(m.doc!, base);
    return [
      { type: 'add_layer', shot, layer: { id, type: 'emitter', name, params } },
      ...stack.map(([type, p]) => ({ type: 'add_stack', target: `shots/${shot}/layers/${id}`, item: { type, params: p } })),
      ...extra(shot, id),
    ];
  }, name.toLowerCase());
}

const TILES: Tile[] = [
  { name: 'Шот · 1 такт', mark: '1 BAR', bg: '#20283A', cat: 'Шоты', words: 'shot bar такт клип', run: (m) => m.addShot(1) },
  { name: 'Шот · 2 такта', mark: '2 BARS', bg: '#20283A', cat: 'Шоты', words: 'shot bars такт клип', run: (m) => m.addShot(2) },
  {
    name: '3D-текст', mark: 'TEXT', bg: '#2E2420', cat: 'Текст', words: 'text title надпись слово',
    run: (m) => withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'text3d', name: 'Текст', params: { ...starterParams('text3d'), text: 'ТЕКСТ' } } }], 'текст'),
  },
  { name: '2D-текст', mark: '2D', bg: '#1C2A33', cat: 'Текст', words: 'text title надпись титр типографика слово шрифт', run: (m) => { addLayerHere(m, 'text2d'); } },
  ...TEXT_PRESETS.map((p): Tile => ({
    name: p.name, mark: 'TXT', bg: '#101216', cat: 'Текст', words: `text preset пресет типографика титр анимация появление ${p.tags.join(' ')} ${p.hint}`, preset: p.id, hint: p.hint, run: (m) => { applyTextPreset(m, p.id); },
  })),
  { name: 'Строка песни', mark: 'LYRIC', bg: '#2E2420', cat: 'Текст', words: 'lyrics текст песни строка караоке слова', run: (m) => {
    if (!m.doc!.words.length) { m.lyricsOpen = true; m.changed(); return m.toast('Сначала вставь текст песни и разложи по долям'); }
    withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'text3d', name: 'Строка песни', source: 'lyric:build', params: { ...starterParams('text3d'), text: 'ТЕКСТ' } } }], 'строка песни');
  } },
  { name: 'Появление текста', mark: 'REVEAL', bg: '#2E2420', cat: 'Текст', words: 'reveal animate появление анимация буквы', run: (m) => {
    const s = m.selection;
    const layer = s?.kind === 'layer' ? m.layerOf(s) : undefined;
    if (!layer || layer.type !== 'text3d' || s?.kind !== 'layer') return m.toast('Выдели слой с текстом', 'error');
    m.dispatch([{ type: 'add_stack', target: `${m.layerPath(s.shot, layer.id)}`, item: { type: 'reveal' } }], 'появление');
  } },
  { name: 'Плашка', mark: 'SOLID', bg: '#1E242C', cat: 'Фигуры', words: 'solid заливка цвет фон прямоугольник', run: (m) => { addLayerHere(m, 'solid'); } },
  ...SHAPE_KINDS.map((kind): Tile => ({
    name: SHAPE_LABELS[kind], mark: ({ rect: '▭', roundRect: '▢', ellipse: '◯', polygon: '⬠', star: '★', line: '╱' } as const)[kind], bg: '#2C1E2A', cat: 'Фигуры', words: `shape фигура ${kind}`,
    run: (m) => { addLayerHere(m, 'shape', { kind, ...(kind === 'line' ? { stroke: true, strokeColor: '#FFFFFF' } : {}) }, SHAPE_LABELS[kind]); },
  })),
  ...LIGHT_PRESETS.map((p): Tile => ({
    name: p.lights.length > 1 ? `Свет: ${p.name}` : p.id === 'key' ? 'Ключевой свет' : p.name, mark: p.id.toUpperCase(), bg: p.id === 'rim' ? '#2C1E2A' : '#2A2718', cat: 'Свет и фон', words: `light свет лампа ${p.words}`,
    run: (m) => withShot(m, (shot) => p.lights.map((l) => ({ type: 'add_layer', shot, layer: { type: 'light', name: l.name, params: l.params } })), `свет: ${p.name.toLowerCase()}`),
  })),
  { name: 'Фон', mark: 'BG', bg: '#1C1C22', cat: 'Свет и фон', words: 'background environment цвет фона окружение', run: (m) => withShot(m, (shot) => [{ type: 'add_layer', shot, layer: { type: 'environment', name: 'Фон', params: { background: true, color: '#14121C' } } }], 'фон') },
  { name: 'Пульс на долю', mark: 'PULSE', bg: '#1F2A26', cat: 'Реакции', words: 'beat pulse бит ритм', run: (m) => pulse(m, 'beat', 0.12, 0.2, 'пульс на долю') },
  { name: 'Реакция на бочку', mark: 'KICK', bg: '#2C2618', cat: 'Реакции', words: 'kick drum удар бас-бочка', run: (m) => pulse(m, 'kick', 0.2, 0.25, 'реакция на бочку') },
  { name: 'Искры на бочку', mark: 'SPARK', bg: '#2E2216', cat: 'Частицы', words: 'sparks particles kick частицы огонь', run: (m) => {
    if (!m.doc!.audio.some((a) => a.analysis)) return m.toast('Сначала проанализируй музыкальную дорожку — искры летят на удары бочки', 'error');
    const p = PARTICLE_PRESETS.find((x) => x.id === 'sparks')!;
    emitter(m, 'Искры', 'sparks', p.params ?? {}, p.stack);
  } },
  { name: 'Искры и пыль (система)', mark: 'SYSTEM', bg: '#2A2018', cat: 'Частицы', words: 'particle system emitters sparks dust система эмиттеры искры пыль niagara', run: (m) => {
    const id = uniqueLayerId(m.doc!, 'ps'), comp = m.composition;
    // открыта композиция — система встаёт в неё, и редактор открывает её там же
    if (comp) { if (m.dispatch([systemPresetCommand({ comp: comp.id }, SPARKS_AND_DUST, { id })], 'система частиц: искры и пыль')) m.openParticles(m.compositionShot!, id); return; }
    withShot(m, (shot) => { queueMicrotask(() => m.openParticles(shot, id)); return [systemPresetCommand(shot, SPARKS_AND_DUST, { id })]; }, 'система частиц: искры и пыль');
  } },
  { name: 'Пыль в воздухе', mark: 'DUST', bg: '#1C1F26', cat: 'Частицы', words: 'dust particles атмосфера пылинки', run: (m) => { const p = PARTICLE_PRESETS.find((x) => x.id === 'dust')!; emitter(m, 'Пыль', 'dust', p.params ?? {}, p.stack); } },
  { name: 'Снег', mark: 'SNOW', bg: '#1E242C', cat: 'Частицы', words: 'snow снег зима хлопья', run: (m) => { const p = PARTICLE_PRESETS.find((x) => x.id === 'snow')!; emitter(m, 'Снег', 'snow', p.params ?? {}, p.stack); } },
  { name: 'Угли вверх', mark: 'EMBERS', bg: '#2C1C16', cat: 'Частицы', words: 'embers fire огонь искры угли', run: (m) => { const p = PARTICLE_PRESETS.find((x) => x.id === 'embers')!; emitter(m, 'Угли', 'embers', p.params ?? {}, p.stack); } },
  { name: 'Текст рассыпается', mark: 'DISSOLVE', bg: '#2A1E2A', cat: 'Частицы', words: 'dissolve disintegrate текст частицы распад', run: (m) => {
    const s = m.selection;
    const layer = s?.kind === 'layer' ? m.layerOf(s) : undefined;
    if (!layer || layer.type !== 'text3d' || s?.kind !== 'layer') return m.toast('Выдели слой с текстом — он рассыплется в момент плейхеда', 'error');
    if (targetShot(m) !== s.shot) return m.toast('Поставь плейхед в шот с этим текстом', 'error');
    const t = Math.round(m.time * 1000) / 1000;
    emitter(m, `${layer.name}: рассыпание`, `${layer.id}dust`, {}, [
      ['spawnBurst', { count: 6000, on: 'times', times: [t] }], ['shape', { kind: 'text', source: layer.id }],
      ['init', { life: 1.8, lifeVar: 0.5, speed: 0.25, spread: 180, size: 0.012, sizeVar: 0.4, color: String(layer.params.color?.value ?? '#F4F5F7') }],
      ['curl', { strength: 1.2, scale: 1.5, speed: 0.6 }], ['drag', { amount: 0.4 }], ['overLife', { sizeEnd: 0.4, fadeIn: 0, fadeOut: 0.7 }],
    ], (shot) => [{ type: 'set_keys', target: `shots/${shot}/layers/${layer.id}/params/opacity`, keys: [{ time: { s: Math.max(0, t - 0.02) }, v: 1, ease: 'hold' }, { time: { s: t }, v: 0, ease: 'hold' }] }]);
  } },
  { name: 'Переход: вспышка', mark: 'FLASH', bg: '#2A2A2A', cat: 'Переходы', words: 'transition flash белый', run: (m) => withShot(m, (shot) => [{ type: 'set_transition', shot, transition: { type: 'flash', dur: 0.3 } }], 'переход') },
  { name: 'Реакция на бас', mark: 'BASS', bg: '#231E2E', cat: 'Реакции', words: 'bass бас низ 808', run: (m) => pulse(m, 'bass', 0.15, 0.3, 'реакция на бас') },
  { name: 'Реакция на снейр', mark: 'SNARE', bg: '#1E2433', cat: 'Реакции', words: 'snare clap хлопок малый', run: (m) => pulse(m, 'snare', 0.15, 0.2, 'реакция на снейр') },
  { name: 'Переход: зум', mark: 'ZOOM', bg: '#202830', cat: 'Переходы', words: 'transition zoom приближение', run: (m) => withShot(m, (shot) => [{ type: 'set_transition', shot, transition: { type: 'zoom', dur: 0.35 } }], 'переход') },
  { name: 'Переход: whip', mark: 'WHIP', bg: '#28222E', cat: 'Переходы', words: 'transition whip pan рывок смаз', run: (m) => withShot(m, (shot) => [{ type: 'set_transition', shot, transition: { type: 'whip', dur: 0.3 } }], 'переход') },
  { name: 'Переход: затемнение', mark: 'FADE', bg: '#18181C', cat: 'Переходы', words: 'transition fade чёрный', run: (m) => withShot(m, (shot) => [{ type: 'set_transition', shot, transition: { type: 'fade', dur: 0.4 } }], 'переход') },
];

/** Подходит ли плитка под поиск: все слова запроса есть в названии, метке или словах для поиска. */
export function tileMatches(t: { name: string; mark: string; words?: string }, q: string): boolean {
  const hay = `${t.name} ${t.mark} ${t.words ?? ''}`.toLowerCase().replace(/ё/g, 'е');
  return q.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export function Library({ model }: { model: AppModel }) {
  const doc = model.doc!;
  const room = newShotRange(doc, model.time, 1, model.snap);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<Cat | null>(loadPref<Cat | null>('libraryCat', null));
  const pick = (c: Cat | null) => { setCat(c); savePref('libraryCat', c); };
  const shown = TILES.filter((t) => (q ? tileMatches(t, q) : !cat || t.cat === cat))
    // пресеты текста — после обычных плиток: Enter в поиске запускает то же, что и раньше
    .sort((a, b) => Number(!!a.preset) - Number(!!b.preset));
  return (
    <div>
      <h3>Библиотека</h3>
      <input type="search" className="search" aria-label="Поиск в библиотеке" placeholder="Поиск: текст, бочка, переход…" value={q} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); if (e.key === 'Enter' && shown[0] && !(shown[0].cat === 'Шоты' && !room)) shown[0].run(model); e.stopPropagation(); }} />
      <div className="chips" role="group" aria-label="Категории">
        <button className={!cat && !q ? 'on' : ''} aria-pressed={!cat} onClick={() => { pick(null); setQ(''); }}>Все</button>
        {CATS.map((c) => <button key={c} className={cat === c && !q ? 'on' : ''} aria-pressed={cat === c} onClick={() => { pick(c); setQ(''); }}>{c}</button>)}
      </div>
      {shown.some((t) => t.preset) && (cat === 'Текст' || !!q) && <TextPresetOptions model={model} />}
      {!shown.length && <p className="quiet small">Ничего не нашлось по «{q}».</p>}
      <div className="tiles">
        {shown.map((t) => (
          <button key={t.name} className="tile" title={t.hint} onClick={() => t.run(model)} disabled={t.name.startsWith('Шот') && !room}>
            {t.preset ? <PresetThumb id={t.preset} bg={t.bg} /> : <span className="thumb" style={{ background: t.bg }}>{t.mark}</span>}
            <span className="small">{t.name}</span>
          </button>
        ))}
      </div>
      <p className="quiet small" style={{ marginTop: 10 }}>Плитки действуют на шот под плейхедом или на выделенный слой. Глубже — в режиме «Сцена» (Tab).</p>
    </div>
  );
}
