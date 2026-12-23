import { fxPresetCommands, listBuiltInFxPresets } from '../../../core/effect-presets.js';
import { isLaunchPreset, launchFxPreset } from '../../../core/fx-launch.js';
/**
 * Claude в редакторе: пометки, переписка, задача в Store, запросы доступа и выполнение инструментов MCP.
 * Claude меняет проект только через Store.dispatch с author: 'claude' — права проверяет ядро.
 */
import { getSpec, isAnimatable, listSpecs, stackKind, type NodeKind } from '../../../core/registry.js';
import type { LayerT } from '../../../core/schema.js';
import type { AccessRequest } from '../../../core/store.js';
import { resolveTime, timeContext } from '../../../core/time.js';
import type { ClaudeEvent } from '../../../node/claude-cli.js';
import type { ToolContent, ToolResult } from '../../../node/mcp-http.js';
import type { AppModel } from '../model.js';
import { isLinkedFile } from '../../../core/media.js';
import { listTextPresets, textPresetCommands } from '../../../core/text/presets.js';
import { fontList, fontUses } from '../../../core/text/fonts.js';
import { textFonts } from '../render/text-fonts.js';
import { frameBase64, measureLayer, stripBase64 } from './snapshot.js';

export interface ChatMsg { id: number; role: 'user' | 'claude' | 'tool' | 'system'; text: string; error?: boolean }

const TOOL_LABEL: Record<string, string> = {
  list_text_presets: 'смотрит пресеты текста', apply_text_preset: 'применяет пресет текста', list_fonts: 'смотрит шрифты',
  list_fx_presets: 'смотрит пресеты эффектов', apply_fx_preset: 'применяет пресет эффекта', get_project: 'смотрит проект', get_layer: 'читает слой', list_types: 'смотрит справочник', apply: 'правит', request_access: 'просит доступ',
  render_frame: 'смотрит кадр', render_strip: 'смотрит раскадровку', measure: 'замеряет', analyze_audio: 'анализирует трек', finish_task: 'заканчивает',
};
const short = (name: string) => name.replace(/^mcp__innerlight__/, '');
const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });
const json = (v: unknown): ToolResult => text(JSON.stringify(v, null, 1));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Слой в обзоре проекта: что это и что у него анимировано. */
const layerInfo = (l: LayerT) => ({
  id: l.id, type: l.type, name: l.name, enabled: l.enabled, parent: l.parent, ...(l.source ? { source: l.source } : {}),
  ...(l.localRange ? { start: r3(l.localRange.start), end: r3(l.localRange.end) } : {}),
  animated: Object.entries(l.params).filter(([, p]) => p.keys.length || p.behaviors.length || p.expr).map(([k]) => k),
  stack: l.stack.map((i) => ({ id: i.id, type: i.type, enabled: i.enabled })),
});

export class ClaudeSession {
  status: { found: boolean; version?: string; path?: string; error?: string } | null = null;
  /** Пути, которые человек отдал Claude (шоты, слои, параметры). Живут между задачами, пока их не убрать. */
  marks: string[] = [];
  messages: ChatMsg[] = [];
  running = false;
  session: string | null = null;
  /** Последний итог задачи (finish_task). */
  #summary: string | null = null;
  #seq = 0;
  #unsubs: (() => void)[] = [];

  constructor(readonly m: AppModel) {
    this.#unsubs.push(window.innerlight.onClaudeEvent((e) => this.#onEvent(e)));
    this.#unsubs.push(window.innerlight.onClaudeTool((c) => void this.#onTool(c)));
  }

  get store() { return this.m.store; }
  get pending(): AccessRequest[] { return this.store?.task?.requests.filter((r) => r.status === 'pending') ?? []; }

  async refresh(force = false) {
    this.status = await window.innerlight.claudeStatus(force);
    this.m.changed();
  }

  #push(role: ChatMsg['role'], t: string, error = false) {
    this.messages.push({ id: ++this.#seq, role, text: t, ...(error ? { error } : {}) });
    if (this.messages.length > 400) this.messages.splice(0, this.messages.length - 400);
    this.m.changed();
  }

  /* ─── пометки ─── */
  isMarked(path: string) { return this.marks.some((x) => path === x || path.startsWith(x + '/')); }
  toggleMark(path: string) {
    this.marks = this.marks.includes(path) ? this.marks.filter((x) => x !== path) : [...this.marks.filter((x) => !x.startsWith(path + '/')), path];
    this.m.changed();
  }
  /** Подпись пометки для чипа: «Шот 1 › Заголовок › Цвет». */
  label(path: string): string {
    const doc = this.m.doc;
    if (!doc) return path;
    const s = path.split('/');
    if (path === 'compositions') return 'Композиции';
    const shot = s[0] === 'compositions' ? doc.compositions.find((x) => x.id === s[1]) : doc.shots.find((x) => x.id === s[1]);
    const parts = [shot?.name ?? s[1]];
    if (s[2] === 'layers') {
      const l = shot?.layers.find((x) => x.id === s[3]);
      parts.push(l?.name ?? s[3]);
      if (s[4] === 'params' && l) parts.push(getSpec('layer', l.type)?.params[s[5]!]?.label ?? s[5]);
    }
    if (s[2] === 'post') parts.push('пост');
    return parts.filter(Boolean).join(' › ');
  }
  /** Убрать пометки на то, чего больше нет. */
  #pruneMarks() {
    const doc = this.m.doc;
    if (!doc) return;
    this.marks = this.marks.filter((p) => {
      const s = p.split('/');
      if (s.length === 1) return true;
      const shot = s[0] === 'compositions' ? doc.compositions.find((x) => x.id === s[1]) : doc.shots.find((x) => x.id === s[1]);
      if (!shot) return false;
      return s[2] !== 'layers' || shot.layers.some((l) => l.id === s[3]);
    });
  }

  /* ─── задача ─── */
  async send(prompt: string) {
    const store = this.store;
    if (!store || this.running || !prompt.trim()) return;
    await this.refresh();
    if (!this.status?.found) { this.#push('system', this.status?.error ?? 'Claude Code не найден', true); return; }
    if (store.task) store.endTask();
    this.#pruneMarks();
    const start = store.startTask({ prompt, marks: this.marks });
    if (!start.ok) { this.#push('system', start.error.message, true); return; }
    const before = new Set(this.marks);
    this.#push('user', prompt);
    this.running = true;
    this.#summary = null;
    this.m.changed();
    const ctx = this.#context();
    const r = await window.innerlight.claudeSend({ prompt: `${prompt}\n\n${ctx}`, resume: this.session });
    this.running = false;
    if (!r.ok && r.error) this.#push('system', r.error, true);
    // задача закрывается сама, если Claude не позвал finish_task; созданное им остаётся помеченным для продолжения
    const task = store.task;
    if (task) {
      for (const g of task.grants) if (!before.has(g) && /^(shots|compositions)\/[^/]+(\/layers\/[^/]+)?$/.test(g)) this.marks.push(g);
      store.endTask();
    }
    this.#pruneMarks();
    this.m.changed();
  }

  stop() { void window.innerlight.claudeStop(); }
  newChat() { this.session = null; this.messages = []; this.m.changed(); }

  /** Контекст к промпту: что помечено, где плейхед, что выделено. */
  #context(): string {
    const marks = this.marks.length ? this.marks.map((p) => `${p} (${this.label(p)})`).join('; ') : 'ничего — сначала попроси доступ через request_access';
    const sel = this.m.selection;
    const selText = !sel ? 'ничего' : sel.kind === 'layer' ? `слой shots/${sel.shot}/layers/${sel.id}` : sel.kind === 'shot' ? `шот shots/${sel.id}` : `${sel.kind} ${sel.id}`;
    return `[Контекст редактора] Помечено для тебя: ${marks}. Плейхед: ${r3(this.m.time)} с. Выделено: ${selText}.`;
  }

  answer(id: string, allow: boolean) {
    const r = this.store?.answerRequest(id, allow);
    if (r && !r.ok) this.m.toast(r.error.message, 'error');
    this.m.changed();
  }

  /* ─── поток событий Claude Code ─── */
  #onEvent(e: ClaudeEvent) {
    switch (e.kind) {
      case 'init':
        this.session = e.session || this.session;
        if (e.mcp.some((s) => s.name === 'innerlight' && s.status !== 'connected')) this.#push('system', 'Claude Code не подключился к InnerLight (MCP)', true);
        break;
      case 'text': this.#push('claude', e.text); break;
      case 'tool': {
        const n = short(e.name);
        const input = e.input as Record<string, unknown> | undefined;
        const extra = n === 'apply' ? ` — ${(input?.reason as string) ?? `${(input?.commands as unknown[] | undefined)?.length ?? 0} команд`}` : n === 'render_frame' || n === 'measure' ? ` · ${input?.t} с` : n === 'request_access' ? ` · ${this.label(String(input?.path ?? ''))}` : '';
        this.#push('tool', `${TOOL_LABEL[n] ?? n}${extra}`);
        break;
      }
      case 'toolResult': if (e.isError) this.#push('tool', e.text.slice(0, 300), true); break;
      case 'done':
        this.session = e.session || this.session;
        if (!e.ok) {
          const auth = /auth|log ?in|sign(ed)? in|войд/i.test(e.text);
          this.#push('system', auth ? 'Claude Code не вошёл в аккаунт. Открой терминал, выполни claude и войди — потом повтори.' : e.text || 'Claude остановился с ошибкой', true);
        } else if (this.#summary && !this.messages.some((x) => x.role === 'claude' && x.text.includes(this.#summary!))) this.#push('claude', this.#summary);
        break;
      case 'error': this.#push('system', e.text, true); break;
    }
  }

  /* ─── инструменты MCP ─── */
  async #onTool(c: { id: number; name: string; args: Record<string, unknown> }) {
    let res: ToolResult;
    try { res = await this.#tool(c.name, c.args); } catch (e) { res = text(`Ошибка: ${e instanceof Error ? e.message : String(e)}`, true); }
    await window.innerlight.claudeToolResult(c.id, res);
  }

  async #tool(name: string, a: Record<string, unknown>): Promise<ToolResult> {
    const store = this.store, doc = this.m.doc;
    if (!store || !doc) return text('Проект не открыт', true);
    const tc = timeContext(doc);
    switch (name) {
      case 'get_project': {
        const task = store.task;
        const sel = this.m.selection;
        return json({
          comp: doc.comp, grid: doc.grid, settings: doc.settings,
          videoTracks: doc.videoTracks,
          audioTracks: doc.audioTracks,
          // файлы фото/GIF/видео: добавляет только человек; слой «Медиа» берёт файл через source 'media:<id>'
          media: doc.media.map((m) => ({ id: m.id, name: m.name, kind: m.kind, w: m.w, h: m.h, dur: m.dur, fps: m.fps, alpha: m.alpha, audio: m.audio,
            linked: isLinkedFile(m.file), ...(this.m.missing.includes(m.file) ? { missing: true } : {}) })),
          audio: doc.audio.map((t) => ({ id: t.id, track: t.track, name: t.name, role: t.role, link: t.link, offset: t.offset, in: t.in, dur: t.dur ?? (this.m.fileDur(t.file) !== undefined ? r3(this.m.fileDur(t.file)! - t.in) : null),
            startSec: r3(t.offset + t.in), gain: t.gain, muted: t.muted, fadeIn: t.fadeIn, fadeOut: t.fadeOut,
            analysis: t.analysis ? { bpm: t.analysis.bpm, downbeat: t.analysis.downbeat, sections: t.analysis.sections, onsets: { kick: t.analysis.onsets.kick.length, snare: t.analysis.onsets.snare.length, hat: t.analysis.onsets.hat.length, bass: t.analysis.onsets.bass?.length ?? 0 } } : null })),
          markers: doc.markers.map((m) => ({ id: m.id, name: m.name, time: m.time, sec: r3(resolveTime(tc, m.time)) })),
          words: { count: doc.words.length, sample: doc.words.slice(0, 12).map((w) => ({ id: w.id, t: w.t, d: w.d, text: w.text })) },
          shots: doc.shots.map((s) => ({
            id: s.id, name: s.name, track: s.track, start: s.start, end: s.end, startSec: r3(resolveTime(tc, s.start)), endSec: r3(resolveTime(tc, s.end)), transition: s.transition,
            opacity: s.params.opacity?.value ?? 1, blend: s.params.blend?.value ?? 'normal',
            ...(Object.values(s.params).some((p) => p.keys.length || p.behaviors.length || p.expr) ? { mixAnimated: Object.entries(s.params).filter(([, p]) => p.keys.length || p.behaviors.length || p.expr).map(([k]) => k) } : {}),
            post: s.post.map((p) => ({ id: p.id, type: p.type, enabled: p.enabled })),
            ...(s.comp ? { comp: s.comp } : {}),
            layers: s.layers.map(layerInfo),
          })),
          compositions: doc.compositions.map((c) => ({
            id: c.id, name: c.name, kind: c.kind, w: c.w, h: c.h, fps: c.fps, duration: r3(c.duration),
            post: c.post.map((p) => ({ id: p.id, type: p.type, enabled: p.enabled })), layers: c.layers.map(layerInfo),
            ...(c.audio?.length ? { audio: c.audio.map((x) => ({ id: x.id, name: x.name, gain: x.gain, muted: x.muted })) } : {}),
          })),
          task: task ? { id: task.id, prompt: task.prompt, grants: task.grants, requests: task.requests } : null,
          editing: sel?.kind === 'layer' ? [this.m.layerPath(sel.shot, sel.id)] : [],
          playhead: r3(this.m.time),
        });
      }
      case 'get_layer': {
        const scene = a.comp ? doc.compositions.find((c) => c.id === a.comp) : doc.shots.find((s) => s.id === a.shot);
        const layer = scene?.layers.find((l) => l.id === a.layer);
        if (!layer) return text(`нет слоя ${String(a.comp ?? a.shot)}/${String(a.layer)}`, true);
        const spec = getSpec('layer', layer.type);
        const kinds = spec?.stack ?? [];
        return json({
          path: `${a.comp ? 'compositions' : 'shots'}/${scene!.id}/layers/${layer.id}`, ...layer,
          spec: spec?.params,
          stackSpecs: Object.fromEntries(layer.stack.map((i) => [i.id, getSpec(stackKind(layer.type, i.type) ?? 'effect', i.type)?.params])),
          canAddToStack: kinds.map((k) => ({ kind: k, types: listSpecs(k).filter((x) => stackKind(layer.type, x.type) === k).map((x) => x.type) })),
        });
      }
      case 'list_types': {
        const kinds: NodeKind[] = a.kind ? [a.kind as NodeKind] : ['layer', 'effect', 'module', 'animator', 'behavior', 'transition'];
        return json(Object.fromEntries(kinds.map((k) => [k, listSpecs(k).map((s) => ({ type: s.type, label: s.label, ...(s.fx ? { fx: s.fx } : {}), ...(s.stack ? { stack: s.stack } : {}), ...(s.layers ? { layers: s.layers } : {}), params: Object.fromEntries(Object.entries(s.params).map(([n, p]) => [n, { type: p.type, label: p.label, default: p.default, ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}), ...(p.options ? { options: p.options } : {}), ...(p.unit ? { unit: p.unit } : {}), animatable: isAnimatable(p), tier: p.tier ?? 'all' }])) }))])));
      }
      case 'list_fx_presets': return json(listBuiltInFxPresets());
      case 'apply_fx_preset': {
        const id = String(a.id ?? ''), target = String(a.target ?? '');
        let commands = fxPresetCommands(id, target);
        if (!commands) return text('Встроенный пресет не найден', true);
        if (isLaunchPreset(id)) {
          // ударный пресет (движение, Shockwave, Beat Distortion) оживает на ударах: те же команды, что и у кнопки в редакторе (эффекты + ключи — одна запись Undo)
          const hits = [...(Array.isArray(a.at) ? a.at.map((s) => ({ s: Number(s) })) : []), ...(Array.isArray(a.markers) ? a.markers.map((m) => ({ marker: String(m) })) : [])];
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
          const l = launchFxPreset(store.doc, id, target, hits, { ...(num(a.intensity) !== undefined ? { intensity: num(a.intensity)! } : {}), ...(num(a.attack) !== undefined ? { attack: num(a.attack)! } : {}), ...(num(a.decay) !== undefined ? { decay: num(a.decay)! } : {}) });
          if (!l.ok) return text(`Пресет движения не запущен: ${l.error}. Передай at (секунды) и/или markers.`, true);
          commands = l.commands as typeof commands;
        }
        const r = store.dispatch({ author: 'claude', reason: `пресет ${id}`, commands });
        return r.ok ? json({ ok: true, txId: r.txId }) : text(`Не применено (${r.error.code}): ${r.error.message}`, true);
      }
      case 'list_text_presets': return json(listTextPresets());
      case 'apply_text_preset': {
        const id = String(a.id ?? ''), scene = String(a.scene ?? ''), markers = Array.isArray(a.markers) ? a.markers.map(String) : [];
        const lost = markers.filter((m) => !doc.markers.some((x) => x.id === m));
        if (lost.length) return text(`Нет меток: ${lost.join(', ')}`, true);
        const p = textPresetCommands(store.doc, id, {
          scene, markers, exit: a.exit === true, restyle: a.restyle === true,
          ...(typeof a.layer === 'string' && a.layer ? { layer: a.layer } : {}), ...(typeof a.at === 'number' && Number.isFinite(a.at) ? { at: { s: Math.max(0, a.at) } } : {}),
        });
        if (!p) return text('Пресет, сцена или слой text2d не найдены: id — из list_text_presets, scene — shots/<id> или compositions/<id>', true);
        if (!p.commands.length) return json({ ok: true, layer: p.layer, note: 'пресет уже стоит в точности так, менять нечего' });
        // ключи человека внутри прежнего пресета Claude сам не выбрасывает
        if (p.lost) return text(`Не применено: внутри прежнего пресета есть правки человека (${p.lost}). Спроси его или правь аниматоры командами.`, true);
        const r = store.dispatch({ author: 'claude', reason: `пресет текста ${id}`, commands: p.commands });
        return r.ok ? json({ ok: true, txId: r.txId, layer: p.layer }) : text(`Не применено (${r.error.code}): ${r.error.message}${r.error.code === 'not_granted' ? '. Это место не помечено: попроси доступ через request_access.' : ''}`, true);
      }
      case 'list_fonts': {
        await textFonts.prepare(doc);
        return json(fontList(doc).map((f) => ({
          id: f.id, family: f.family, source: f.source, state: textFonts.state(doc, f.id), faces: textFonts.book.entries.find((e) => e.id === f.id)?.faces.map((x) => ({ style: x.info.style, weight: x.info.wght ? [x.info.wght.min, x.info.wght.max] : x.info.weight, italic: x.info.italic, cyrillic: x.info.cyrillic })) ?? [],
          usedBy: fontUses(doc, f.id).map((u) => `${u.root}/${u.owner}/layers/${u.layer}`),
        })));
      }
      case 'apply': {
        const commands = Array.isArray(a.commands) ? a.commands : [];
        const r = store.dispatch({ author: 'claude', reason: typeof a.reason === 'string' ? a.reason : store.task?.prompt ?? 'Claude', commands });
        if (r.ok) return json({ ok: true, txId: r.txId });
        const hint = r.error.code === 'not_granted' ? ' Это место не помечено: попроси доступ через request_access.' : r.error.code === 'locked' ? ' Человек сейчас держит этот слой выделенным — займись другим или подожди.' : r.error.code === 'no_task' ? ' Задача закончена — дождись новой от человека.' : '';
        return text(`Не применено (${r.error.code}${r.error.index !== undefined ? `, команда ${r.error.index}` : ''}): ${r.error.message}.${hint}`, true);
      }
      case 'request_access': {
        const r = store.requestAccess({ path: String(a.path ?? ''), reason: String(a.reason ?? '') });
        if (!r.ok) return text(r.error.message, true);
        this.m.changed();
        if (r.request.status !== 'pending') return json({ status: r.request.status });
        const wait = Math.max(0, Math.min(600, Number(a.wait_seconds ?? 120))) * 1000;
        const id = r.request.id, until = Date.now() + wait;
        while (Date.now() < until) {
          const st = store.task?.requests.find((x) => x.id === id)?.status;
          if (st && st !== 'pending') return json({ status: st });
          if (!store.task) return json({ status: 'expired' });
          await new Promise((res) => setTimeout(res, 250));
        }
        return json({ status: 'pending', note: 'человек пока не ответил; продолжай с тем, что доступно, и упомяни это в итоге' });
      }
      case 'render_frame': {
        const t = Number(a.t ?? this.m.time);
        return { content: [{ type: 'image', data: await frameBase64(doc, this.m.project?.dir ?? null, t, Number(a.width ?? 768)), mimeType: 'image/png' }, { type: 'text', text: `кадр ${r3(t)} с` }] };
      }
      case 'render_strip': {
        const s = await stripBase64(doc, this.m.project?.dir ?? null, Number(a.from ?? 0), Number(a.to ?? doc.comp.duration), Number(a.count ?? 8));
        const content: ToolContent[] = [{ type: 'image', data: s.png, mimeType: 'image/png' }, { type: 'text', text: `кадры: ${s.times.join(', ')} с` }];
        return { content };
      }
      case 'measure': return json(await measureLayer(doc, this.m.project?.dir ?? null, Number(a.t ?? 0), String(a.shot ?? ''), String(a.layer ?? '')));
      case 'analyze_audio': {
        const id = String(a.clip ?? a.track ?? '');
        if (!doc.audio.some((t) => t.id === id)) return text(`нет аудиоклипа ${id}`, true);
        const sens = a.sensitivity && typeof a.sensitivity === 'object' ? Object.fromEntries(Object.entries(a.sensitivity as Record<string, unknown>).filter(([k, v]) => ['kick', 'bass', 'snare', 'hat'].includes(k) && typeof v === 'number').map(([k, v]) => [k, Math.min(1, Math.max(0, v as number))])) : undefined;
        await this.m.analyze(id, sens);
        const t = this.m.doc!.audio.find((x) => x.id === id);
        return t?.analysis ? json({ bpm: t.analysis.bpm, downbeat: t.analysis.downbeat, sections: t.analysis.sections, onsets: { kick: t.analysis.onsets.kick.length, snare: t.analysis.onsets.snare.length, hat: t.analysis.onsets.hat.length, bass: t.analysis.onsets.bass?.length ?? 0 } }) : text('анализ не удался', true);
      }
      case 'finish_task': {
        if (!store.task) return text('задача уже закончена');
        const before = new Set(this.marks);
        for (const g of store.task.grants) if (!before.has(g) && /^(shots|compositions)\/[^/]+(\/layers\/[^/]+)?$/.test(g)) this.marks.push(g);
        const sug = Array.isArray(a.suggestions) ? (a.suggestions as { text: string; paths: string[]; commands?: unknown[] }[]) : [];
        const r = store.endTask({ suggestions: sug as never });
        if (!r.ok) return text(r.error.message, true);
        this.#summary = typeof a.summary === 'string' ? a.summary : null;
        this.m.changed();
        return json({ ok: true, unanswered: r.expired.map((x) => x.path) });
      }
      default: return text(`нет инструмента ${name}`, true);
    }
  }
}
