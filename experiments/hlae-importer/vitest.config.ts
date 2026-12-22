import { defineConfig } from 'vitest/config';

// Тесты прототипа HLAE-импорта. Живут отдельно от корневых (корневой vitest смотрит только в tests/).
// globalSetup один раз делает синтетические записи HLAE во временной папке и передаёт путь тестам (inject('acc')).
export default defineConfig({
  test: { root: import.meta.dirname, include: ['tests/**/*.test.ts'], testTimeout: 60000, hookTimeout: 180000, globalSetup: ['tests/global-setup.ts'] },
});
