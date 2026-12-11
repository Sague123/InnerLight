import { Command, CommandError, compile, type CommandT, type ErrorCode, type Where } from './commands.js';
import { applyPatches, overlaps, pathKey, type Patch } from './patch.js';
import { Project, type AuthorT, type ProjectDoc } from './schema.js';

export interface Scope {
  shots?: string[];
  layers?: string[];
}

export interface Tx {
  author: AuthorT;
  /** Текст задачи или пояснение — видно в истории. */
  reason?: string;
  /** Рамки задачи Claude: команды за их пределами отклоняются. */
  scope?: Scope;
  commands: unknown[];
}

export interface TxRecord {
  id: string;
  kind: 'tx' | 'revert';
  /** Для отката — id откатанной записи. */
  revertOf?: string;
  author: AuthorT;
  reason?: string;
  commands: CommandT[];
  patches: Patch[];
  inverse: Patch[];
  /** Пути всех патчей — для проверки, можно ли откатить запись не с вершины стека. */
  footprint: string[];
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

export interface Proposal {
  id: string;
  tx: Tx & { author: 'claude' };
  commands: CommandT[];
  /** Индексы команд, которые трогают свойства, закреплённые человеком. */
  conflicts: number[];
  /** seq документа, на котором предложение собрано. */
  baseSeq: number;
}

export interface StoreErrorInfo {
  code: ErrorCode;
  message: string;
  index?: number;
}

export type Result<T = { txId: string }> = ({ ok: true } & T) | { ok: false; error: StoreErrorInfo };

export type StoreEvent =
  | { type: 'change'; doc: ProjectDoc }
  | { type: 'journal'; entry: JournalEntry }
  | { type: 'proposals'; proposals: Proposal[] };

export interface StoreOptions {
  /** seq последней записи журнала (при загрузке проекта). */
  seq?: number;
}

interface RunOptions {
  checkOwnership: boolean;
  allowLocked?: ReadonlySet<number>;
}

interface RunResult {
  draft: ProjectDoc;
  commands: CommandT[];
  patches: Patch[];
  inverse: Patch[];
  conflicts: number[];
}

const fail = (e: unknown): { ok: false; error: StoreErrorInfo } => {
  if (e instanceof CommandError) return { ok: false, error: { code: e.code, message: e.message, ...(e.index !== undefined ? { index: e.index } : {}) } };
  return { ok: false, error: { code: 'invalid', message: e instanceof Error ? e.message : String(e) } };
};

function collectIds(doc: ProjectDoc): Set<string> {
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

function inScope(w: Where, scope: Scope): boolean {
  if (w.note) return true;
  if (w.global || !w.shot) return false;
  if (scope.shots && !scope.shots.includes(w.shot)) return false;
  if (scope.layers && (!w.layer || !scope.layers.includes(w.layer))) return false;
  return true;
}

/**
 * Единственная точка изменения документа. И UI, и Claude (через MCP) шлют сюда транзакции.
 * Документ не мутируется: каждая транзакция собирается на копии и заменяет его целиком.
 */
export class Store {
  #doc: ProjectDoc;
  #seq: number;
  #txCounter = 0;
  #done: TxRecord[] = [];
  #undone: TxRecord[] = [];
  #proposals = new Map<string, Proposal>();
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
  get proposals(): Proposal[] { return [...this.#proposals.values()]; }

  subscribe(fn: (e: StoreEvent) => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** Мягкая блокировка: пока человек редактирует слой или шот, Claude их не трогает. */
  setEditing(layers: Iterable<string>, shots: Iterable<string> = []) {
    this.#editingLayers = new Set(layers);
    this.#editingShots = new Set(shots);
  }

  /* ─── транзакции ─── */

  dispatch(tx: Tx, opts: { allowLocked?: ReadonlySet<number> } = {}): Result {
    try {
      const r = this.#run(tx, { checkOwnership: true, ...(opts.allowLocked ? { allowLocked: opts.allowLocked } : {}) });
      const rec = this.#commit(r, tx, 'tx');
      return { ok: true, txId: rec.id };
    } catch (e) {
      return fail(e);
    }
  }

  undo(): Result {
    const rec = this.#done.pop();
    if (!rec) return fail(new CommandError('empty', 'нечего отменять'));
    this.#doc = this.#applied(rec.inverse);
    this.#undone.push(rec);
    this.#journal({ kind: 'undo', txId: rec.id, author: rec.author, patches: rec.inverse });
    return { ok: true, txId: rec.id };
  }

  redo(): Result {
    const rec = this.#undone.pop();
    if (!rec) return fail(new CommandError('empty', 'нечего повторять'));
    this.#doc = this.#applied(rec.patches);
    this.#done.push(rec);
    this.#journal({ kind: 'redo', txId: rec.id, author: rec.author, patches: rec.patches });
    return { ok: true, txId: rec.id };
  }

  /**
   * Откатить одну запись истории, даже не последнюю — если после неё никто не трогал те же пути.
   * Сам откат — новая запись, его тоже можно отменить.
   */
  revert(txId: string, author: AuthorT = 'user'): Result {
    const i = this.#done.findIndex((r) => r.id === txId);
    if (i < 0) return fail(new CommandError('not_found', `запись «${txId}» не найдена в истории`));
    const rec = this.#done[i]!;
    const after = this.#done.slice(i + 1);
    if (after.some((r) => r.revertOf === rec.id)) return fail(new CommandError('conflict', `«${txId}» уже откатан`));
    // Пара «правка + её откат» после записи ничего не меняет — её не считаем конфликтом.
    const cancelled = new Set(after.flatMap((r) => (r.revertOf && after.some((x) => x.id === r.revertOf) ? [r.id, r.revertOf] : [])));
    for (const later of after.filter((r) => !cancelled.has(r.id)))
      for (const a of rec.footprint)
        if (later.footprint.some((b) => overlaps(a, b)))
          return fail(new CommandError('conflict', `после «${txId}» те же данные менял «${later.id}» — сначала откати его`));
    try {
      const draft = this.#applied(rec.inverse);
      const revert: TxRecord = {
        id: this.#nextTxId(), kind: 'revert', revertOf: rec.id, author, reason: `откат ${rec.id}`, commands: [],
        patches: rec.inverse, inverse: rec.patches, footprint: rec.footprint,
      };
      this.#doc = draft;
      this.#done.push(revert);
      this.#undone = [];
      this.#journal({ kind: 'revert', txId: revert.id, author, reason: revert.reason!, patches: revert.patches });
      return { ok: true, txId: revert.id };
    } catch (e) {
      return fail(e);
    }
  }

  /** Откатить все правки автора, начиная с последних. Останавливается на первом конфликте. */
  revertAllBy(author: AuthorT): Result<{ reverted: string[] }> {
    const reverted: string[] = [];
    for (const rec of [...this.#done].reverse()) {
      if (rec.author !== author || rec.kind !== 'tx') continue;
      if (this.#done.some((r) => r.revertOf === rec.id)) continue;
      const r = this.revert(rec.id);
      if (!r.ok) return reverted.length ? { ok: true, reverted } : r;
      reverted.push(rec.id);
    }
    return { ok: true, reverted };
  }

  /* ─── предложения Claude ─── */

  propose(tx: Tx): Result<{ proposalId: string; conflicts: number[] }> {
    if (tx.author !== 'claude') return fail(new CommandError('invalid', 'предлагать может только Claude'));
    try {
      const r = this.#run(tx, { checkOwnership: false });
      const id = `p${this.#proposals.size + 1}_${this.#seq}`;
      this.#proposals.set(id, { id, tx: tx as Proposal['tx'], commands: r.commands, conflicts: r.conflicts, baseSeq: this.#seq });
      this.#emit({ type: 'proposals', proposals: this.proposals });
      return { ok: true, proposalId: id, conflicts: r.conflicts };
    } catch (e) {
      return fail(e);
    }
  }

  /** Документ «после» — для сравнения до/после. Ничего не меняет. */
  preview(proposalId: string): Result<{ doc: ProjectDoc }> {
    const p = this.#proposals.get(proposalId);
    if (!p) return fail(new CommandError('not_found', `предложение «${proposalId}» не найдено`));
    try {
      return { ok: true, doc: this.#run({ ...p.tx, commands: p.commands }, { checkOwnership: false }).draft };
    } catch (e) {
      return fail(e);
    }
  }

  /**
   * Принять предложение целиком или выбранные команды.
   * По умолчанию принимаются все, кроме конфликтных; конфликтные — только если указаны в allowLocked.
   */
  accept(proposalId: string, opts: { indices?: number[]; allowLocked?: number[] } = {}): Result {
    const p = this.#proposals.get(proposalId);
    if (!p) return fail(new CommandError('not_found', `предложение «${proposalId}» не найдено`));
    const allow = new Set(opts.allowLocked ?? []);
    const indices = opts.indices ?? p.commands.map((_, i) => i).filter((i) => !p.conflicts.includes(i) || allow.has(i));
    if (!indices.length) return fail(new CommandError('empty', 'не выбрано ни одной правки'));
    const commands = indices.map((i) => p.commands[i]).filter((c): c is CommandT => !!c);
    const allowed = new Set(indices.flatMap((orig, j) => (allow.has(orig) ? [j] : [])));
    const tx: Tx = { author: 'claude', reason: p.tx.reason ?? `предложение ${p.id}`, ...(p.tx.scope ? { scope: p.tx.scope } : {}), commands };
    const r = this.dispatch(tx, { allowLocked: allowed });
    if (r.ok) {
      this.#proposals.delete(proposalId);
      this.#emit({ type: 'proposals', proposals: this.proposals });
    }
    return r;
  }

  reject(proposalId: string): Result {
    if (!this.#proposals.delete(proposalId)) return fail(new CommandError('not_found', `предложение «${proposalId}» не найдено`));
    this.#emit({ type: 'proposals', proposals: this.proposals });
    return { ok: true, txId: proposalId };
  }

  /* ─── внутреннее ─── */

  #run(tx: Tx, opts: RunOptions): RunResult {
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
    const patches: Patch[] = [];
    let inverse: Patch[] = [];
    const conflicts: number[] = [];
    commands.forEach((cmd, i) => {
      try {
        const c = compile(draft, cmd, ctx);
        const isClaude = tx.author === 'claude';
        if (isClaude && tx.scope && !inScope(c.where, tx.scope)) throw new CommandError('out_of_scope', 'команда вне рамок задачи');
        if (isClaude && ((c.where.layer && this.#editingLayers.has(c.where.layer)) || (c.where.shot && this.#editingShots.has(c.where.shot))))
          throw new CommandError('locked', 'этот слой или шот сейчас редактирует человек');
        const owners = draft.meta.owner;
        const userEdited = (t: string) => Object.entries(owners).some(([k, who]) => who === 'user' && overlaps(k, t));
        const userOwned = c.touched.some(userEdited) || (c.removed ?? []).some((r) => draft.meta.created[r] === 'user' || userEdited(r));
        if (isClaude && userOwned) {
          conflicts.push(i);
          if (opts.checkOwnership && !opts.allowLocked?.has(i))
            throw new CommandError('owner_conflict', 'свойство закреплено человеком — нужно предложение и его согласие');
        }
        const ownerPatches: Patch[] = [];
        for (const t of c.touched) {
          const cur = owners[t];
          if (cur === tx.author || (isClaude && cur === 'user')) continue;
          ownerPatches.push({ op: 'set', path: ['meta', 'owner', t], value: tx.author });
        }
        for (const e of c.created ?? []) ownerPatches.push({ op: 'set', path: ['meta', 'created', e], value: tx.author });
        const all = [...c.patches, ...ownerPatches];
        inverse = [...applyPatches(draft, all), ...inverse];
        patches.push(...all);
      } catch (e) {
        if (e instanceof CommandError) { e.index ??= i; throw e; }
        throw new CommandError('invalid', `команда ${i}: ${e instanceof Error ? e.message : String(e)}`, i);
      }
    });
    const check = Project.safeParse(draft);
    if (!check.success) throw new CommandError('invalid', `документ после транзакции некорректен: ${check.error.issues.map((x) => x.message).join('; ')}`);
    return { draft, commands, patches, inverse, conflicts };
  }

  #commit(r: RunResult, tx: Tx, kind: TxRecord['kind']): TxRecord {
    const rec: TxRecord = {
      id: this.#nextTxId(), kind, author: tx.author, ...(tx.reason ? { reason: tx.reason } : {}),
      commands: r.commands, patches: r.patches, inverse: r.inverse,
      footprint: [...new Set(r.patches.map((p) => pathKey(p.path)))],
    };
    this.#doc = r.draft;
    this.#done.push(rec);
    this.#undone = [];
    this.#journal({ kind: 'tx', txId: rec.id, author: rec.author, ...(rec.reason ? { reason: rec.reason } : {}), commands: rec.commands, patches: rec.patches });
    return rec;
  }

  #applied(patches: Patch[]): ProjectDoc {
    const draft = structuredClone(this.#doc);
    applyPatches(draft, patches);
    return draft;
  }

  #nextTxId() {
    return `tx${this.#seq + 1}_${++this.#txCounter}`;
  }

  #journal(e: Omit<JournalEntry, 'seq'>) {
    const entry: JournalEntry = { seq: ++this.#seq, ...e };
    this.#emit({ type: 'journal', entry });
    this.#emit({ type: 'change', doc: this.#doc });
  }

  #emit(e: StoreEvent) {
    for (const fn of this.#listeners) fn(e);
  }
}
