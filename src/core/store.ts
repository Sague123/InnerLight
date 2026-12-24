import { Command, CommandError, compile, type CommandT, type ErrorCode } from './commands.js';
import { referencedLayerPath, scopeDocLayers } from './second-input.js';
import { applyPatch, getAt, overlaps, pathKey, type Patch } from './patch.js';
import { Project, type AuthorT, type ProjectDoc } from './schema.js';

/* ───────────── Типы ───────────── */

export interface Tx {
  author: AuthorT;
  /** Текст задачи или пояснение — видно в истории. */
  reason?: string;
  commands: unknown[];
}

/** Один патч в истории: что сделали, как отменить и к какому месту документа это относится. */
export interface PatchRec {
  p: Patch;
  inv: Patch;
  /** «Действующий» путь: для вставки и удаления элемента массива — путь самого элемента (…/layers/txt3). */
  path: string;
}

export interface TxRecord {
  id: string;
  kind: 'tx' | 'revert';
  author: AuthorT;
  reason?: string;
  taskId?: string;
  commands: CommandT[];
  parts: PatchRec[];
}

export interface JournalEntry {
  seq: number;
  kind: 'tx' | 'undo' | 'redo' | 'revert';
  txId: string;
  author: AuthorT;
  reason?: string;
  commands?: CommandT[];
  patches: Patch[];
}

export interface AccessRequest {
  id: string;
  taskId: string;
  path: string;
  reason: string;
  status: 'pending' | 'allowed' | 'denied' | 'expired';
}

export interface Task {
  id: string;
  prompt: string;
  /** Что Claude можно менять: пометки человека + одобренные запросы + созданное самим Claude в этой задаче. */
  grants: string[];
  requests: AccessRequest[];
}

export interface Suggestion {
  id: string;
  text: string;
  /** Слои/параметры, к которым относится предложение. Пока оно открыто, они остаются помеченными. */
  paths: string[];
  /** Готовые правки — применяются одной кнопкой. Без них предложение — просто идея. */
  commands?: CommandT[];
}

export interface Version {
  /** null — состояние до первой записи истории. */
  txId: string | null;
  author: AuthorT | null;
  reason?: string;
  value: unknown;
}

export interface StoreErrorInfo {
  code: ErrorCode;
  message: string;
  index?: number;
  /** Для conflict: записи, которые мешают откату. */
  blocking?: string[];
}

export type Result<T = { txId: string }> = ({ ok: true } & T) | { ok: false; error: StoreErrorInfo };

export type StoreEvent =
  | { type: 'change'; doc: ProjectDoc }
  | { type: 'journal'; entry: JournalEntry }
  | { type: 'task'; task: Task | null }
  /** Уведомление в редакторе: Claude просит доступ к слою или параметру. */
  | { type: 'request'; request: AccessRequest }
  | { type: 'suggestions'; suggestions: Suggestion[] };

export interface StoreOptions {
  /** seq последней записи журнала (при загрузке проекта). */
  seq?: number;
}

/* ───────────── Вспомогательное ───────────── */

/** Пути верхнего уровня, которые можно пометить целиком. */
const ROOT_MARKS = new Set(['shots', 'videoTracks', 'audio', 'audioTracks', 'markers', 'words', 'macros', 'grid', 'comp', 'comp/range', 'settings', 'media', 'compositions']);

const under = (path: string, root: string) => path === root || path.startsWith(root + '/');
const isMeta = (path: string) => path.startsWith('meta/');
const isNote = (path: string) => path === 'notes' || path.startsWith('notes/');
/** Раскладка браузера (папки, вложение) — не сцена: её правят только команды человека, а уборку ссылок при удалении шота или медиа должен мочь сделать и Claude. */
const isBrowser = (path: string) => path === 'browser' || path.startsWith('browser/');
/** meta/owner/<путь> и meta/created/<путь> относятся к <путь>. */
const target = (path: string) => path.replace(/^meta\/(owner|created)\//, '');

/**
 * Пометка видеодорожки открывает Claude её шоты: правку шотов на ней и новые шоты на неё.
 * Перенос шота на другую дорожку — только если и та помечена.
 */
function viaTrack(doc: ProjectDoc, live: string[], e: string, p: Patch): boolean {
  const m = /^shots\/([^/]+)/.exec(e);
  if (!m) return false;
  const granted = (track: unknown) => typeof track === 'string' && live.some((g) => under(`videoTracks/${track}`, g));
  const shot = doc.shots.find((s) => s.id === m[1]);
  const track = shot?.track ?? (p.op === 'insert' && e === `shots/${m[1]}` ? (p.value as { track?: unknown } | undefined)?.track : undefined);
  if (!granted(track)) return false;
  if (p.op === 'set' && e === `shots/${m[1]}/track`) return granted(p.value);
  return true;
}

class StoreError extends CommandError {
  constructor(code: ErrorCode, message: string, readonly blocking?: string[]) {
    super(code, message);
  }
}

const fail = (e: unknown): { ok: false; error: StoreErrorInfo } => {
  if (e instanceof CommandError)
    return {
      ok: false,
      error: {
        code: e.code, message: e.message,
        ...(e.index !== undefined ? { index: e.index } : {}),
        ...(e instanceof StoreError && e.blocking ? { blocking: e.blocking } : {}),
      },
    };
  return { ok: false, error: { code: 'invalid', message: e instanceof Error ? e.message : String(e) } };
};

const idOf = (x: unknown) => (x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' ? (x as { id: string }).id : undefined);

/** Значение ссылки `reference` в патче (строка, Param или целый эффект), иначе undefined. */
function refValueOf(p: Patch): unknown {
  if (p.op !== 'set' && p.op !== 'insert') return undefined;
  const v = (p as { value?: unknown }).value;
  if (typeof v === 'string') return v;
  const o = v as { value?: unknown; params?: { reference?: { value?: unknown } } } | null;
  return o?.params?.reference?.value ?? o?.value;
}

function effectivePath(doc: unknown, p: Patch): string {
  const base = pathKey(p.path);
  if (p.op === 'insert' || p.op === 'remove') {
    const id = idOf(p.op === 'insert' ? p.value : (getAt(doc, p.path) as unknown[] | undefined)?.[p.index]);
    if (id) return `${base}/${id}`;
  }
  return base;
}

/** Применить патчи к черновику, записав для каждого обратный патч и действующий путь. */
function applyTracked(draft: unknown, patches: readonly Patch[]): PatchRec[] {
  const out: PatchRec[] = [];
  for (const p of patches) {
    const path = effectivePath(draft, p);
    out.push({ p, inv: applyPatch(draft, p), path });
  }
  return out;
}

/**
 * При выборочном откате массив мог измениться после записи (добавили ключ, слой).
 * Индексы пересчитываются по id элемента, чтобы не удалить чужой элемент.
 */
function rebase(draft: unknown, p: Patch): Patch {
  if (p.op !== 'insert') return p;
  const arr = getAt(draft, p.path);
  return Array.isArray(arr) ? { ...p, index: Math.min(p.index, arr.length) } : p;
}

function rebaseRemove(draft: unknown, part: PatchRec): Patch {
  const p = part.inv;
  if (p.op !== 'remove') return rebase(draft, p);
  const arr = getAt(draft, p.path);
  const id = part.path.slice(pathKey(p.path).length + 1);
  if (Array.isArray(arr) && id) {
    const i = arr.findIndex((x) => idOf(x) === id);
    if (i >= 0) return { ...p, index: i };
  }
  return p;
}

/** Все id документа (новые id выдаются в обход занятых). */
export function collectIds(doc: ProjectDoc): Set<string> {
  const ids = new Set<string>();
  const walk = (x: unknown) => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      if (typeof o.id === 'string') ids.add(o.id);
      Object.values(o).forEach(walk);
    }
  };
  walk(doc);
  return ids;
}

function validate(draft: ProjectDoc) {
  const check = Project.safeParse(draft);
  if (!check.success) throw new CommandError('invalid', `документ после изменения некорректен: ${check.error.issues.map((x) => x.message).join('; ')}`);
}

/* ───────────── Store ───────────── */

/**
 * Единственная точка изменения документа. И UI, и Claude (через MCP) шлют сюда транзакции.
 *
 * Права Claude: только в рамках задачи и только то, что человек пометил, одобрил по запросу
 * или что Claude сам создал в этой задаче. Правки применяются сразу; откатить можно
 * целиком (undo), по слою или параметру (revertPart) или вернуть место к версии (restoreVersion).
 */
export class Store {
  #doc: ProjectDoc;
  #seq: number;
  #txCounter = 0;
  #idCounter = 0;
  #done: TxRecord[] = [];
  #undone: TxRecord[] = [];
  #task: Task | null = null;
  #suggestions: Suggestion[] = [];
  #editingLayers = new Set<string>();
  #editingShots = new Set<string>();
  #listeners = new Set<(e: StoreEvent) => void>();

  constructor(doc: ProjectDoc, opts: StoreOptions = {}) {
    this.#doc = Project.parse(structuredClone(doc)) as ProjectDoc;
    this.#seq = opts.seq ?? 0;
  }

  get doc(): ProjectDoc { return this.#doc; }
  get seq(): number { return this.#seq; }
  get canUndo(): boolean { return this.#done.length > 0; }
  get canRedo(): boolean { return this.#undone.length > 0; }
  get history(): readonly TxRecord[] { return this.#done; }
  get task(): Task | null { return this.#task ? structuredClone(this.#task) : null; }
  get suggestions(): Suggestion[] { return structuredClone(this.#suggestions); }

  /** Пометки, которые остаются после задачи: всё, к чему относятся открытые предложения Claude. */
  get retainedMarks(): string[] {
    return [...new Set(this.#suggestions.flatMap((s) => s.paths))];
  }

  subscribe(fn: (e: StoreEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** Мягкая блокировка: пока человек крутит слой или шот, Claude их не трогает, даже если они помечены. */
  setEditing(layers: Iterable<string>, shots: Iterable<string> = []) {
    this.#editingLayers = new Set(layers);
    this.#editingShots = new Set(shots);
  }

  /* ─── задачи, пометки, запросы ─── */

  /** Человек отправляет промпт и помечает, что Claude можно менять. */
  startTask(o: { prompt: string; marks: string[] }): Result<{ taskId: string }> {
    if (this.#task) return fail(new CommandError('conflict', `уже идёт задача ${this.#task.id}`));
    for (const m of o.marks) if (!this.#markExists(m)) return fail(new CommandError('not_found', `нечего пометить: ${m}`));
    this.#task = { id: this.#nextId('task'), prompt: o.prompt, grants: [...new Set(o.marks)], requests: [] };
    this.#emit({ type: 'task', task: this.task });
    return { ok: true, taskId: this.#task.id };
  }

  /** Claude просит доступ к слою или параметру, который человек не пометил. В редакторе — уведомление. */
  requestAccess(o: { path: string; reason: string }): Result<{ request: AccessRequest }> {
    const task = this.#task;
    if (!task) return fail(new CommandError('no_task', 'нет активной задачи'));
    if (!this.#markExists(o.path)) return fail(new CommandError('not_found', `нет такого места: ${o.path}`));
    const existing = task.requests.find((r) => r.path === o.path && r.status === 'pending');
    if (existing) return { ok: true, request: { ...existing } };
    const status = task.grants.some((g) => under(o.path, g)) ? 'allowed' : 'pending';
    const request: AccessRequest = { id: this.#nextId('req'), taskId: task.id, path: o.path, reason: o.reason, status };
    task.requests.push(request);
    if (status === 'pending') this.#emit({ type: 'request', request: { ...request } });
    return { ok: true, request: { ...request } };
  }

  answerRequest(id: string, allow: boolean): Result<{ request: AccessRequest }> {
    const req = this.#task?.requests.find((r) => r.id === id);
    if (!req || !this.#task) return fail(new CommandError('not_found', `запрос «${id}» не найден`));
    if (req.status !== 'pending') return fail(new CommandError('conflict', `запрос уже ${req.status}`));
    req.status = allow ? 'allowed' : 'denied';
    if (allow && !this.#task.grants.includes(req.path)) this.#task.grants.push(req.path);
    this.#emit({ type: 'task', task: this.task });
    return { ok: true, request: { ...req } };
  }

  /**
   * Claude закончил задачу. Пометки снимаются, кроме тех, к которым относятся его предложения.
   * Неотвеченные запросы закрываются — их список возвращается, чтобы Claude сказал, что не доделано.
   */
  endTask(o: { suggestions?: Omit<Suggestion, 'id'>[] } = {}): Result<{ expired: AccessRequest[] }> {
    const task = this.#task;
    if (!task) return fail(new CommandError('no_task', 'нет активной задачи'));
    const incoming = o.suggestions ?? [];
    for (const s of incoming) {
      if (!s.paths.length) return fail(new CommandError('invalid', 'у предложения нет ни одного слоя или параметра'));
      for (const p of s.paths) if (!this.#markExists(p)) return fail(new CommandError('not_found', `предложение ссылается на несуществующее: ${p}`));
      for (const [i, c] of (s.commands ?? []).entries())
        if (!Command.safeParse(c).success) return fail(new CommandError('invalid', `команда ${i} в предложении некорректна`, i));
    }
    const expired = task.requests.filter((r) => r.status === 'pending');
    for (const r of expired) r.status = 'expired';
    for (const s of incoming) this.#suggestions.push({ ...structuredClone(s), id: this.#nextId('sug') });
    this.#task = null;
    this.#emit({ type: 'task', task: null });
    if (incoming.length) this.#emit({ type: 'suggestions', suggestions: this.suggestions });
    return { ok: true, expired: expired.map((r) => ({ ...r })) };
  }

  /** Человек нажал «Применить» на предложении: его правки идут сразу, в пределах путей предложения. */
  applySuggestion(id: string): Result {
    const s = this.#suggestions.find((x) => x.id === id);
    if (!s) return fail(new CommandError('not_found', `предложение «${id}» не найдено`));
    if (!s.commands?.length) return fail(new CommandError('empty', 'у предложения нет готовых правок'));
    try {
      const r = this.#run({ author: 'claude', reason: s.text, commands: s.commands }, [...s.paths]);
      const rec = this.#commitParts(r.draft, r.parts, { author: 'claude', reason: s.text }, 'tx', r.commands);
      this.#suggestions = this.#suggestions.filter((x) => x.id !== id);
      this.#emit({ type: 'suggestions', suggestions: this.suggestions });
      return { ok: true, txId: rec.id };
    } catch (e) {
      return fail(e);
    }
  }

  dismissSuggestion(id: string): Result {
    const before = this.#suggestions.length;
    this.#suggestions = this.#suggestions.filter((x) => x.id !== id);
    if (before === this.#suggestions.length) return fail(new CommandError('not_found', `предложение «${id}» не найдено`));
    this.#emit({ type: 'suggestions', suggestions: this.suggestions });
    return { ok: true, txId: id };
  }

  /* ─── транзакции ─── */

  /** Локально показать предложение без применения; те же пути и команды, что при подтверждении. */
  previewSuggestion(id: string): Result<{ seq: number; doc: ProjectDoc }> {
    const s = this.#suggestions.find((x) => x.id === id);
    if (!s) return fail(new CommandError('not_found', `предложение «${id}» не найдено`));
    if (!s.commands?.length) return fail(new CommandError('empty', 'у предложения нет готовых правок'));
    try {
      const result = this.#run({ author: 'claude', reason: s.text, commands: s.commands }, [...s.paths]);
      return { ok: true, seq: this.#seq, doc: result.draft };
    } catch (e) { return fail(e); }
  }

  /** Проверка той же транзакции и тех же разрешений без изменения документа и истории. */
  check(tx: Tx): Result<{ seq: number }> {
    const r = this.preview(tx);
    return r.ok ? { ok: true, seq: r.seq } : r;
  }

  /** Локальный проверенный снимок для предпросмотра; не сохраняет изменения и не добавляет историю. */
  preview(tx: Tx): Result<{ seq: number; doc: ProjectDoc }> {
    try {
      let grants: string[] | null = null;
      if (tx.author === 'claude') {
        if (!this.#task) throw new CommandError('no_task', 'агент меняет проект только в рамках задачи');
        grants = this.#task.grants;
      }
      const r = this.#run(tx, grants);
      return { ok: true, seq: this.#seq, doc: r.draft };
    } catch (e) { return fail(e); }
  }

  /** Адресный откат одной транзакции без затрагивания более поздних независимых правок. */
  revertTransaction(txId: string): Result {
    const i = this.#done.findIndex((r) => r.id === txId);
    if (i < 0) return fail(new CommandError('not_found', `запись «${txId}» не найдена`));
    const rec = this.#done[i]!;
    const later = this.#done.slice(i + 1).filter((r) => r.parts.some((a) => rec.parts.some((b) => overlaps(target(a.path), target(b.path)))));
    if (later.length) return fail(new StoreError('conflict', 'после этой операции изменены те же данные', later.map((r) => r.id)));
    return this.#revertParts([rec.parts], `откат операции ${txId}`);
  }

  dispatch(tx: Tx): Result {
    try {
      let grants: string[] | null = null;
      if (tx.author === 'claude') {
        if (!this.#task) throw new CommandError('no_task', 'Claude меняет проект только в рамках задачи');
        grants = this.#task.grants;
      }
      const r = this.#run(tx, grants);
      if (this.#task && tx.author === 'claude') for (const g of r.created) if (!this.#task.grants.includes(g)) this.#task.grants.push(g);
      const rec = this.#commitParts(r.draft, r.parts, tx, 'tx', r.commands);
      return { ok: true, txId: rec.id };
    } catch (e) {
      return fail(e);
    }
  }

  /** Обычный Ctrl/Cmd+Z — отменяет последнюю запись целиком. */
  undo(): Result {
    const rec = this.#done.pop();
    if (!rec) return fail(new CommandError('empty', 'нечего отменять'));
    const inverse = [...rec.parts].reverse().map((x) => x.inv);
    this.#doc = this.#applied(inverse);
    this.#undone.push(rec);
    this.#journal({ kind: 'undo', txId: rec.id, author: rec.author, patches: inverse });
    return { ok: true, txId: rec.id };
  }

  redo(): Result {
    const rec = this.#undone.pop();
    if (!rec) return fail(new CommandError('empty', 'нечего повторять'));
    const forward = rec.parts.map((x) => x.p);
    this.#doc = this.#applied(forward);
    this.#done.push(rec);
    this.#journal({ kind: 'redo', txId: rec.id, author: rec.author, patches: forward });
    return { ok: true, txId: rec.id };
  }

  /* ─── откат по слою и параметру ─── */

  /** История с фильтром: записи, которые меняли этот слой, параметр, шот (или что-то внутри). */
  historyFor(path: string): TxRecord[] {
    return this.#done.filter((r) => this.#subset(r, path).length > 0);
  }

  /**
   * Откатить в записи только то, что относится к `path` (слой или параметр). Остальное в той же записи остаётся.
   * Если после неё это же место меняли — ошибка conflict со списком мешающих записей;
   * с cascade: true откатываются и они (сначала самые новые), и место возвращается к состоянию до записи.
   */
  revertPart(txId: string, path: string, opts: { cascade?: boolean } = {}): Result {
    const i = this.#done.findIndex((r) => r.id === txId);
    if (i < 0) return fail(new CommandError('not_found', `запись «${txId}» не найдена в истории`));
    const rec = this.#done[i]!;
    if (!this.#subset(rec, path).length) return fail(new CommandError('empty', `запись «${txId}» не меняла ${path}`));
    const later = this.#done.slice(i + 1).filter((r) => this.#subset(r, path).length);
    if (later.length && !opts.cascade)
      return fail(new StoreError('conflict', `после этой записи ${path} меняли ещё ${later.length} раз(а)`, later.map((r) => r.id)));
    return this.#revertParts([...later].reverse().concat(rec).map((r) => this.#subset(r, path)), `откат ${path} в ${txId}`);
  }

  /** Лента версий: от текущей к самой ранней. Для слоя — снимок слоя целиком. */
  versions(path: string): Version[] {
    const segs = path.split('/');
    const draft = structuredClone(this.#doc);
    const out: Version[] = [];
    let current: unknown = structuredClone(getAt(draft, segs));
    for (const rec of [...this.#done].reverse()) {
      const subset = this.#subset(rec, path);
      if (!subset.length) continue;
      out.push({ txId: rec.id, author: rec.author, ...(rec.reason ? { reason: rec.reason } : {}), value: current });
      try {
        for (const part of [...subset].reverse()) applyPatch(draft, rebaseRemove(draft, part));
      } catch {
        return out; // раньше это место удаляли или заменяли целиком — дальше версий нет
      }
      current = structuredClone(getAt(draft, segs));
    }
    out.push({ txId: null, author: null, value: current });
    return out;
  }

  /** Вернуть слой/параметр к состоянию сразу после записи txId (null — до всей истории). */
  restoreVersion(path: string, txId: string | null): Result {
    const i = txId === null ? -1 : this.#done.findIndex((r) => r.id === txId);
    if (txId !== null && i < 0) return fail(new CommandError('not_found', `запись «${txId}» не найдена в истории`));
    const later = this.#done.slice(i + 1).filter((r) => this.#subset(r, path).length);
    if (!later.length) return fail(new CommandError('empty', 'это и есть текущая версия'));
    return this.#revertParts([...later].reverse().map((r) => this.#subset(r, path)), `возврат ${path} к версии ${txId ?? 'исходной'}`);
  }

  /**
   * «Откатить только правки Claude»: его изменения убираются, твои остаются.
   * Место, которое ты менял после Claude, не трогается — твоя правка важнее.
   */
  revertAllBy(author: AuthorT): Result<{ reverted: string[]; kept: string[] }> {
    const groups: PatchRec[][] = [];
    const kept = new Set<string>();
    const reverted: string[] = [];
    this.#done.forEach((rec, i) => {
      if (rec.author !== author || rec.kind !== 'tx') return;
      const laterOthers = this.#done.slice(i + 1).filter((r) => r.author !== author);
      const parts = rec.parts.filter((x) => {
        const t = target(x.path);
        const touchedLater = laterOthers.some((r) => r.parts.some((y) => overlaps(target(y.path), t)));
        if (touchedLater && !isMeta(x.path)) kept.add(t.replace(/(\/params\/[^/]+)\/.*$/, '$1'));
        return !touchedLater;
      });
      if (parts.length) { groups.unshift(parts); reverted.push(rec.id); }
    });
    if (!groups.length) return { ok: true, reverted: [], kept: [...kept] };
    const r = this.#revertParts(groups, `откат всех правок: ${author}`);
    return r.ok ? { ok: true, reverted, kept: [...kept] } : r;
  }

  /**
   * «Откатить правки Claude в этом слое/параметре»: как revertAllBy, но только внутри path.
   * Места, которые после Claude менял человек, остаются — они возвращаются в kept.
   */
  revertAuthorOn(author: AuthorT, path: string): Result<{ reverted: string[]; kept: string[] }> {
    const groups: PatchRec[][] = [];
    const kept = new Set<string>();
    const reverted: string[] = [];
    this.#done.forEach((rec, i) => {
      if (rec.author !== author || rec.kind !== 'tx') return;
      const laterOthers = this.#done.slice(i + 1).filter((r) => r.author !== author);
      const parts = this.#subset(rec, path).filter((x) => {
        const t = target(x.path);
        const touchedLater = laterOthers.some((r) => r.parts.some((y) => overlaps(target(y.path), t)));
        if (touchedLater && !isMeta(x.path)) kept.add(t.replace(/(\/params\/[^/]+)\/.*$/, '$1'));
        return !touchedLater;
      });
      if (parts.length) { groups.unshift(parts); reverted.push(rec.id); }
    });
    if (!groups.length) return { ok: true, reverted: [], kept: [...kept] };
    const r = this.#revertParts(groups, `откат правок ${author} в ${path}`);
    return r.ok ? { ok: true, reverted, kept: [...kept] } : r;
  }

  /** Слои и шоты, которые меняли записи автора (для значков «правил Claude»). */
  touchedBy(author: AuthorT): Set<string> {
    const out = new Set<string>();
    for (const rec of this.#done) {
      if (rec.author !== author || rec.kind !== 'tx') continue;
      for (const x of rec.parts) {
        const m = /^(?:shots|compositions)\/[^/]+(\/layers\/[^/]+)?/.exec(target(x.path));
        if (m) out.add(m[0]);
      }
    }
    return out;
  }

  /* ─── внутреннее ─── */

  #subset(rec: TxRecord, path: string): PatchRec[] {
    return rec.parts.filter((x) => under(target(x.path), path));
  }

  /** groups — части записей от самой новой к самой старой; применяются их обратные патчи. */
  #revertParts(groups: PatchRec[][], reason: string): Result {
    try {
      const draft = structuredClone(this.#doc);
      const parts: PatchRec[] = [];
      for (const g of groups) for (const part of [...g].reverse()) parts.push(...applyTracked(draft, [rebaseRemove(draft, part)]));
      validate(draft);
      const rec = this.#commitParts(draft, parts, { author: 'user', reason }, 'revert', []);
      return { ok: true, txId: rec.id };
    } catch (e) {
      if (e instanceof CommandError) return fail(e);
      return fail(new StoreError('conflict', `не получается откатить: место позже удалили или заменили целиком — сначала верни родительский слой или шот (${e instanceof Error ? e.message : String(e)})`));
    }
  }

  #markExists(path: string): boolean {
    if (ROOT_MARKS.has(path)) return true;
    if (!/^(shots|compositions|videoTracks|audio|audioTracks|media|markers|words|macros)\//.test(path)) return false;
    return getAt(this.#doc, path.split('/')) !== undefined;
  }

  #run(tx: Tx, grants: string[] | null): { draft: ProjectDoc; commands: CommandT[]; parts: PatchRec[]; created: string[] } {
    if (!tx.commands.length) throw new CommandError('empty', 'пустая транзакция');
    const commands = tx.commands.map((c, i) => {
      const r = Command.safeParse(c);
      if (!r.success) throw new CommandError('invalid', `команда ${i}: ${r.error.issues.map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}`, i);
      return r.data;
    });
    const draft = structuredClone(this.#doc);
    const ids = collectIds(draft);
    const counters = new Map<string, number>();
    const ctx = {
      author: tx.author,
      newId: (prefix: string) => {
        let n = counters.get(prefix) ?? 1;
        while (ids.has(`${prefix}${n}`)) n++;
        counters.set(prefix, n + 1);
        ids.add(`${prefix}${n}`);
        return `${prefix}${n}`;
      },
    };
    const live = grants ? [...grants] : null;
    const parts: PatchRec[] = [];
    const created: string[] = [];
    commands.forEach((cmd, i) => {
      try {
        const c = compile(draft, cmd, ctx);
        if (live) {
          if ((c.where.layer && this.#editingLayers.has(c.where.layer)) || (c.where.shot && this.#editingShots.has(c.where.shot)))
            throw new CommandError('locked', 'этот слой или шот сейчас редактирует человек');
          for (const p of c.patches) {
            const e = effectivePath(draft, p);
            if (isMeta(e) || isNote(e) || isBrowser(e)) continue;
            if (!live.some((g) => under(e, g)) && !viaTrack(draft, live, e, p))
              throw new CommandError('not_granted', `нет доступа к «${e}» — пометь его или ответь на запрос доступа`);
            // второй вход эффекта (слой-карта): ссылка отдаёт картинку чужого слоя, поэтому нужен доступ и к нему (если он существует)
            const lp = referencedLayerPath(e, refValueOf(p));
            if (lp && scopeDocLayers(draft, lp.split('/layers/')[0]!).some((l) => `${lp.split('/layers/')[0]}/layers/${l.id}` === lp) && !live.some((g) => under(lp, g)))
              throw new CommandError('not_granted', `нет доступа к слою-карте «${lp}» — пометь его или ответь на запрос доступа`);
          }
        }
        const meta: Patch[] = [];
        for (const t of c.touched) if (draft.meta.owner[t] !== tx.author) meta.push({ op: 'set', path: ['meta', 'owner', t], value: tx.author });
        for (const e of c.created ?? []) meta.push({ op: 'set', path: ['meta', 'created', e], value: tx.author });
        parts.push(...applyTracked(draft, [...c.patches, ...meta]));
        for (const e of c.created ?? []) { created.push(e); live?.push(e); }
      } catch (e) {
        if (e instanceof CommandError) { e.index ??= i; throw e; }
        throw new CommandError('invalid', `команда ${i}: ${e instanceof Error ? e.message : String(e)}`, i);
      }
    });
    validate(draft);
    return { draft, commands, parts, created };
  }

  #commitParts(draft: ProjectDoc, parts: PatchRec[], tx: Pick<Tx, 'author' | 'reason'>, kind: TxRecord['kind'], commands: CommandT[]): TxRecord {
    const rec: TxRecord = {
      id: this.#nextTxId(), kind, author: tx.author,
      ...(tx.reason ? { reason: tx.reason } : {}),
      ...(this.#task && tx.author === 'claude' ? { taskId: this.#task.id } : {}),
      commands, parts,
    };
    this.#doc = draft;
    this.#done.push(rec);
    this.#undone = [];
    this.#journal({ kind, txId: rec.id, author: rec.author, ...(rec.reason ? { reason: rec.reason } : {}), ...(commands.length ? { commands } : {}), patches: parts.map((x) => x.p) });
    return rec;
  }

  #applied(patches: Patch[]): ProjectDoc {
    const draft = structuredClone(this.#doc);
    for (const p of patches) applyPatch(draft, p);
    return draft;
  }

  #nextTxId() { return `tx${this.#seq + 1}_${++this.#txCounter}`; }
  #nextId(prefix: string) { return `${prefix}${++this.#idCounter}`; }

  #journal(e: Omit<JournalEntry, 'seq'>) {
    const entry: JournalEntry = { seq: ++this.#seq, ...e };
    this.#emit({ type: 'journal', entry });
    this.#emit({ type: 'change', doc: this.#doc });
  }

  #emit(e: StoreEvent) {
    for (const fn of this.#listeners) fn(e);
  }
}
