import type { KeyT, ParamT } from '../../core/schema.js';

/** Ключи параметра с применёнными (ещё не отправленными) set_key — для предпросмотра перетаскивания. */
export function applyPending(param: ParamT, path: string, pending: Record<string, unknown>[] | null): ParamT {
  if (!pending) return param;
  let keys = param.keys;
  for (const c of pending) {
    if (c.type !== 'set_key' || c.target !== path) continue;
    const k = c.key as Partial<KeyT> & { id: string } & Record<string, unknown>;
    keys = keys.map((x) => {
      if (x.id !== k.id) return x;
      const n: Record<string, unknown> = { ...x };
      for (const [f, val] of Object.entries(k)) { if (val === null) delete n[f]; else if (val !== undefined) n[f] = val; }
      return n as KeyT;
    });
  }
  return { ...param, keys };
}
