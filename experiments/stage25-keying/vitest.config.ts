import { defineConfig } from 'vitest/config';

/** Отдельный конфиг прототипа: общий vitest.config.ts проекта не затрагивается. Запуск: npm run test:keying не добавлен намеренно — см. README. */
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], testTimeout: 120000, hookTimeout: 120000, fileParallelism: false },
});
