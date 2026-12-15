import type { KeyT, ValueT } from './schema.js';

export type TimeMap = (time: number) => number;
export const shiftBy = (delta: number): TimeMap => (time) => time + delta;
export const scaleAround = (pivot: number, factor: number): TimeMap => (time) => pivot + (time - pivot) * factor;

/** Translate the whole group back into range when its first key crosses zero. */
export function fitKeyTimes(times: number[], map: TimeMap): TimeMap {
  const offset = Math.max(0, -Math.min(...times.map(map)));
  return (time) => map(time) + offset;
}

export const comps = (v: ValueT): number[] =>
  typeof v === 'number' ? [v] : Array.isArray(v) ? v : typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255) : [];

export const fromComps = (orig: ValueT, c: number[]): ValueT =>
  typeof orig === 'number' ? c[0]! : Array.isArray(orig) ? c : '#' + c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();

type ReversedFields = {
  ease: KeyT['ease'];
  in: NonNullable<KeyT['in']> | null;
  out: NonNullable<KeyT['out']> | null;
  sIn: NonNullable<KeyT['sIn']> | null;
  sOut: NonNullable<KeyT['sOut']> | null;
};

const reverseHandle = (handle: KeyT['in']): ReversedFields['in'] =>
  handle ? [1 - handle[0], 1 - handle[1]] : null;

const REVERSE_EASE: Partial<Record<KeyT['ease'], KeyT['ease']>> = {
  'ease-in': 'ease-out', 'ease-out': 'ease-in', anticipate: 'overshoot', overshoot: 'anticipate',
};

/** The outgoing ease belongs to the segment that now starts at this key. */
export function reverseKeyFields(key: KeyT, previous?: KeyT): ReversedFields {
  const ease = previous?.ease ?? key.ease;
  return {
    ease: REVERSE_EASE[ease] ?? ease,
    in: reverseHandle(key.out),
    out: reverseHandle(key.in),
    sIn: key.sOut ?? null,
    sOut: key.sIn ?? null,
  };
}

/** Invert each component around the midpoint of its selected range. */
export function invertKeyValues(values: ValueT[]): ValueT[] {
  const components = values.map(comps);
  const bounds = components[0]?.map((_, i) => {
    const axis = components.map((c) => c[i]!);
    return Math.min(...axis) + Math.max(...axis);
  });
  return values.map((value, index) => {
    const c = components[index]!;
    return c.length ? fromComps(value, c.map((v, i) => bounds![i]! - v)) : value;
  });
}

/** Repeat the whole selected interval. Keep both endpoints one frame apart at the seam. */
export function repeatOffsets(times: number[], copies: number, frameDuration: number): number[] {
  const period = Math.max(...times) - Math.min(...times) + frameDuration;
  return Array.from({ length: copies - 1 }, (_, i) => (i + 1) * period);
}
