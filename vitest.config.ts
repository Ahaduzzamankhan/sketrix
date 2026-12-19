import { defineConfig } from 'vitest/config';

// No React plugin here: unit tests exercise stores/services/logic (no JSX), and
// Vitest 2 bundles its own Vite 5 types which clash with the app's Vite 6 types.
export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/unit/setup.ts'],
    include: ['tests/unit/**/*.test.{ts,tsx}'],
    css: false,
  },
});
