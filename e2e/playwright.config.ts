import { defineConfig, devices } from '@playwright/test'
import { RUN_DIR } from './support/run.ts'
import { BASE_URL } from './support/stack.ts'

const chrome = devices['Desktop Chrome']

export default defineConfig({
  testDir: './tests',
  outputDir: `${RUN_DIR}/failures`,
  globalSetup: './support/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    baseURL: BASE_URL,
    locale: 'de-CH',
    timezoneId: 'Europe/Zurich',
    trace: 'retain-on-failure',
    permissions: ['clipboard-read', 'clipboard-write'],
  },
  projects: [
    { name: 'phone', use: { ...chrome, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    { name: 'desktop', use: { ...chrome, viewport: { width: 1280, height: 800 } } },
  ],
})
