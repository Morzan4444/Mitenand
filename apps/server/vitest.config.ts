import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Creating and dropping databases is slow while other suites use the same PostgreSQL.
  test: { globals: true, hookTimeout: 30_000 },
})
