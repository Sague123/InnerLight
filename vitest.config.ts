import { defineConfig } from 'vitest/config';

// hookTimeout: первая сборка синтетических записей HLAE (tests/hlae/acc.ts) на холодной машине дольше стандартных 10 с
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30000, hookTimeout: 120000 },
});
