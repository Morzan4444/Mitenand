import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Creating and dropping databases is slow while other suites use the same PostgreSQL. The timeout
  // of a test leaves room for whileLocked.
  test: { globals: true, hookTimeout: 30_000, testTimeout: 15_000 },
})
