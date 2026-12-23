/**
 * Песочница: пресеты на своём тексте и своём шрифте, вживую. Проект — настоящий документ, каждое действие — команда Store (есть Undo),
 * кадр рисует настоящий FrameRenderer через мост. Файл шрифта никуда не отправляется: он читается в этой вкладке.
 */
import { analyzeAudio } from '../../../../src/core/analysis/analyze.js';
import { createProject } from '../../../../src/core/defaults.js';
import { evalContext, type EvalContext } from '../../../../src/core/evaluate.js';
import { Store } from '../../../../src/core/store.js';
import { FrameRenderer } from '../../../../src/app/renderer/render/frame-renderer.js';
import { makeBeat, SR } from '../demo/beat.js';
import { FontBook } from '../text/font.js';
import { TEXT2D_PARAMS } from '../text/specs.js';
import { TEXT_PRESETS, textPresetCommands, type Cmd } from '../text/presets.js';
import { bridge, TextMedia } from './engine-bridge.js';

const BPM = 128, DUR = (60 / BPM) * 8, LAYER = 'shots/s1/layers/type', book = new FontBook();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view'), preset = $<HTMLSelectElement>('preset'), text = $<HTMLTextAreaElement>('text'), font = $<HTMLSelectElement>('font'), marks = $<HTMLInputElement>('marks'), scrub = $<HTMLInputElement>('scrub'), note = $('note');
const say = (s: string, bad = false) => { note.textContent = s; note.classList.toggle('bad', bad); };

const store = new Store(createProject({ duration: DUR, bpm: BPM, seed: 7 })), beat = makeBeat(BPM, DUR);
const run = (commands: Cmd[], reason: string) => { const r = store.dispatch({ author: 'user', reason, commands }); if (!r.ok) say(r.error.message, true); return r.ok; };
run([
  { type: 'add_audio', clip: { id: 'trk', name: 'Бит', file: 'beat.wav', role: 'music', dur: DUR } },
  { type: 'set_analysis', clip: 'trk', analysis: analyzeAudio(beat.samples, SR).analysis },
  { type: 'set_grid', bpm: BPM, downbeat: 0, manual: true },
  { type: 'add_shot', id: 's1', name: 'Шот', start: { beat: 0 }, end: { beat: 8 } },
  { type: 'add_layer', shot: 's1', layer: { id: 'bg', type: 'solid', name: 'Фон', params: { color: '#101319' } } },
  { type: 'add_layer', shot: 's1', layer: { id: 'type', type: 'text2d', name: 'Текст' } },
], 'песочница');

let ctx: EvalContext = evalContext(store.doc), dirty = true, playing = true, from = performance.now(), sound: { ctx: AudioContext; node: AudioBufferSourceNode } | null = null;
const FIELDS = ['size', 'weight', 'tracking', 'leading'] as const;
/** Поля показывают то, что в документе, — и после пресета, и после Undo. */
function fields() {
  const p = store.doc.shots[0]!.layers.find((l) => l.id === 'type')!.params, val = (k: string) => p[k]?.value ?? TEXT2D_PARAMS[k]!.default;
  for (const k of FIELDS) $<HTMLInputElement>(k).value = String(val(k));
  text.value = String(p.text?.keys.length ? text.value : val('text')); font.value = String(val('font'));
}
store.subscribe(() => { ctx = evalContext(store.doc); dirty = true; fields(); });

/** Пресет + метки + текст — одной записью истории. */
function applyPreset(own: boolean) {
  const p = TEXT_PRESETS.find((x) => x.id === preset.value)!;
  if (!own) text.value = p.sample;
  const beats = marks.value.split(/[\s,]+/).filter(Boolean).map(Number).filter((x) => Number.isFinite(x) && x >= 0 && x < 8).slice(0, 16);
  const old: Cmd[] = store.doc.markers.map((m) => ({ type: 'remove_marker', marker: m.id, detach: true }));
  const add: Cmd[] = beats.map((b, i) => ({ type: 'add_marker', marker: { id: `m${i + 1}`, time: { beat: b } } }));
  if (!run([...old, ...add], 'метки')) return;
  const r = textPresetCommands(store.doc, p.id, { scene: 'shots/s1', layer: 'type', text: text.value, markers: beats.map((_, i) => `m${i + 1}`), exit: $<HTMLInputElement>('exit').checked, restyle: true })!;
  // вид прошлого пресета (обводка, перенос…) не должен остаться под новым
  const reset: Cmd[] = Object.keys(store.doc.shots[0]!.layers.find((l) => l.id === 'type')!.params).map((k) => ({ type: 'reset_param', target: `${LAYER}/params/${k}` }));
  if (!run([...reset, ...r.commands], p.name)) return;
  $('hint').textContent = p.hint;
  from = performance.now();
  say('');
}

const renderer = new FrameRenderer(canvas), media = new TextMedia({ readMedia: () => Promise.reject(new Error()), mediaPreview: () => Promise.reject(new Error()) } as never, '');
renderer.media = media;
const VIEW = 0.5;
renderer.setSize(1920 * VIEW, 1080 * VIEW, 1);
function draw() {
  if (playing) { scrub.value = String((((performance.now() - from) / 1000) % DUR) / DUR); dirty = true; }
  if (dirty) {
    dirty = false;
    const t = Math.min(DUR - 1e-4, Number(scrub.value) * DUR);
    try { const b = bridge(store.doc, t, book, media, VIEW, ctx); renderer.render(b.frame, b.doc); const m = b.texts.flatMap((x) => x.frame.missing); if (m.length) say(`нет в шрифтах: ${m.join(', ')}`, true); } catch (e) { say(String(e), true); playing = false; }
    $('time').textContent = `${t.toFixed(2)} с · доля ${((t * BPM) / 60).toFixed(1)}`;
  }
  requestAnimationFrame(draw);
}
function mute() { sound?.node.stop(); void sound?.ctx.close(); sound = null; }
function listen() {
  mute();
  const a = new AudioContext(), buf = a.createBuffer(1, Math.round(DUR * SR), SR), node = a.createBufferSource();
  buf.copyToChannel(beat.samples.slice(0, buf.length) as Float32Array<ArrayBuffer>, 0);
  node.buffer = buf; node.loop = true; node.connect(a.destination); node.start();
  sound = { ctx: a, node }; from = performance.now(); playing = true;
}
function families() { const was = font.value; font.replaceChildren(...book.families.map((f) => new Option(f, f))); if (was) font.value = was; }

async function start() {
  for (const url of (window as unknown as { FONTS: string[] }).FONTS) book.add(new Uint8Array(await (await fetch(url)).arrayBuffer()), 'bundled');
  families();
  preset.append(...TEXT_PRESETS.map((p) => new Option(p.name, p.id)));
  await renderer.prepare(store.doc);
  applyPreset(false);
  preset.onchange = () => applyPreset(false);
  $('exit').onchange = marks.onchange = () => applyPreset(true);
  text.onchange = () => (preset.value === 'text-word-flash-v1' ? applyPreset(true) : run([{ type: 'set_param', target: `${LAYER}/params/text`, value: text.value }], 'текст'));
  font.onchange = () => run([{ type: 'set_param', target: `${LAYER}/params/font`, value: font.value }], 'шрифт');
  for (const k of FIELDS) $<HTMLInputElement>(k).onchange = (e) => { const el = e.target as HTMLInputElement; if (el.value) run([{ type: 'set_param', target: `${LAYER}/params/${k}`, value: Number(el.value) }], k); };
  $<HTMLInputElement>('file').onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try { const own = book.add(new Uint8Array(await f.arrayBuffer()), 'project'); families(); font.value = own[0]!.info.family; font.dispatchEvent(new Event('change')); say(`${own[0]!.info.family}: начертаний ${own.length}${own.some((x) => x.has('Ж')) ? '' : ' — в шрифте нет кириллицы'}`); } catch (x) { say(x instanceof Error ? x.message : String(x), true); }
  };
  scrub.oninput = () => { playing = false; mute(); dirty = true; };
  $('play').onclick = () => { playing = !playing; mute(); from = performance.now() - Number(scrub.value) * DUR * 1000; };
  $('sound').onclick = () => (sound ? mute() : listen());
  $('undo').onclick = () => { store.undo(); }; $('redo').onclick = () => { store.redo(); };
  document.body.dataset.ready = '1';
  draw();
}
void start().catch((e) => say(String(e), true));
