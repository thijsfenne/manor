import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// Metro reads the `@/` alias from tsconfig.json; vitest does not.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
})
