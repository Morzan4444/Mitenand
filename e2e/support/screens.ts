import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { RUN_DIR } from './run.ts'
import { expect, test } from './test.ts'

/** Checks accessibility in light and dark, and leaves pictures in the directory of the run to look at. */
export async function check(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await expect(page.getByText('Einen Moment …')).toHaveCount(0)
    await page.evaluate(() => document.fonts.ready)
    const { violations } = await new AxeBuilder({ page }).analyze()
    expect.soft(violations.map(({ id, nodes }) => [id, nodes.map((n) => n.html)]), `${name} ${colorScheme}`).toEqual([])
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect.soft(overflow, `${name} is wider than the window`).toBeLessThanOrEqual(0)
    const file = `${name}-${test.info().project.name}-${colorScheme}.png`
    await page.screenshot({ path: join(RUN_DIR, 'screens', file), fullPage: true })
  }
}
