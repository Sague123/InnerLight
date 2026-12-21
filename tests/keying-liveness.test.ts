import { describe, expect, it } from 'vitest';
import { lastReads } from '../src/core/keying/liveness.js';
import { planKeyer } from '../src/core/keying/plan.js';
import { KEYING_TYPES } from '../src/core/registry.js';

describe('время жизни целей Keying', () => {
  for (const type of KEYING_TYPES) it(`${type}: каждый вход существует до последнего чтения`, () => {
    const plan = planKeyer(type, {}, { srcLinear: true, premulIn: true, premulOut: true, scale: 1 });
    const last = lastReads(plan), available = new Set(['src']);
    plan.forEach((pass, i) => {
      expect(available.has(pass.output)).toBe(false);
      for (const input of Object.values(pass.inputs)) expect(available.has(input), `${type}: ${input}`).toBe(true);
      available.add(pass.output);
      for (const input of new Set(Object.values(pass.inputs))) if (last.get(input) === i) available.delete(input);
    });
    expect(available.has('out')).toBe(true);
  });
});
