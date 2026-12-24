import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const PUBLIC_DIR = join(import.meta.dirname, 'public')

/**
 * Writes sw.js with the list of files that make up the app shell. The version is a hash of their
 * content, so every changed build makes browsers install the new service worker.
 */
function serviceWorker(): Plugin {
  return {
    name: 'service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const template = readFileSync(join(import.meta.dirname, 'sw.js'), 'utf8')
      const hash = createHash('sha256').update(template)
      const files = ['/']
      for (const [name, output] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        hash.update(name).update(output.type === 'chunk' ? output.code : output.source)
        if (name !== 'index.html') files.push(`/${name}`)
      }
      for (const name of readdirSync(PUBLIC_DIR).sort()) {
        hash.update(name).update(readFileSync(join(PUBLIC_DIR, name)))
        files.push(`/${name}`)
      }
      const source = template
        .replace("'__VERSION__'", JSON.stringify(hash.digest('hex').slice(0, 16)))
        .replace("['__FILES__']", JSON.stringify(files))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

const port = Number(process.env.WEB_PORT ?? 5173)

export default defineConfig({
  plugins: [react(), serviceWorker()],
  // Used by "./dev serve". The host is that of the container; the script publishes it locally only.
  server: { host: '0.0.0.0', port, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3000' } },
  test: { globals: true, environment: 'jsdom', setupFiles: './test/setup.ts' },
})
