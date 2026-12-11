import { defineConfig } from 'vitest/config';

// Сквозные тесты собранного приложения (Electron). Перед запуском: npm run app:build.
export default defineConfig({
  test: { include: ['tests/e2e/**/*.e2e.ts'], testTimeout: 120000, hookTimeout: 60000, fileParallelism: false },
});
