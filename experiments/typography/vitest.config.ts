import { defineConfig } from 'vitest/config';

/** Отдельный конфиг прототипа: общий vitest.config.ts проекта не затрагивается. */
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], testTimeout: 180000, hookTimeout: 180000 },
});
