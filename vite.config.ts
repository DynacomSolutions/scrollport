import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vitest/config'
import react from '@vitejs/plugin-react'

function emitLicensePlugin(): Plugin {
  return {
    name: 'emit-license',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'LICENSE',
        source: readFileSync(resolve(__dirname, 'LICENSE'), 'utf8'),
      })
    },
  }
}

export default defineConfig({
  // Relative asset paths: the static build works under any sub-path.
  base: './',
  plugins: [react(), emitLicensePlugin()],
  test: { environment: 'jsdom' },
})
