/// <reference types="vitest/config" />
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { hugeiconsDeepImports } from './hugeiconsDeepImports'
import { cacheCompiled } from './compilerCache'
import { REACT_COMPILED_FILES, reactCompilerBabel } from './reactCompiler'

const serverOrigin = (process.env.VITE_MANOR_WS ?? 'ws://localhost:8787/ws')
  .replace(/^ws/, 'http')
  .replace(/\/ws$/, '')

// MANOR_WEB_PROFILE=1 builds for render measurement: React's profiling renderer
// (Profiler timings, fiber durations) and unminified component names.
const profile = process.env.MANOR_WEB_PROFILE === '1'

const reactPlugins = [react({ babel: reactCompilerBabel(import.meta.dirname) })].flat()
// Test runs and verify-manor's builds reuse compiled files, a build that ships never does.
// MANOR_COMPILER_CACHE=0 compiles everything again.
const compiled = new Set(REACT_COMPILED_FILES.map((file) => path.resolve(import.meta.dirname, file)))
// What pnpm installed, not what the checkout asks for: the two differ between a pull and an install.
const installed = '../../node_modules/.pnpm/lock.yaml'
const cached = (process.env.MANOR_COMPILER_CACHE ?? (process.env.VITEST === undefined ? '0' : '1')) === '1'
  && existsSync(path.join(import.meta.dirname, installed))

export default defineConfig({
  // Relative assets resolve against the page that loads them. Manor has no client-side
  // route whose trailing slash can change that resolution.
  base: './',
  plugins: [
    hugeiconsDeepImports(import.meta.dirname),
    ...(cached ? cacheCompiled(reactPlugins, {
      root: import.meta.dirname,
      dir: path.join(import.meta.dirname, 'node_modules/.cache/react-compiler'),
      // The lockfile pins Babel, the compiler and the plugin; the other files hold the settings.
      seed: [installed, 'vite.config.ts', 'reactCompiler.ts', 'compilerCache.ts'].map((file) => readFileSync(path.join(import.meta.dirname, file), 'utf8')).join('\0'),
      compiles: (id) => compiled.has(id.split('?')[0]!),
    }) : reactPlugins),
    ...(process.env.VITEST === undefined ? [tailwindcss()] : []),
  ],
  ...(profile ? { resolve: { alias: [{ find: /^react-dom$/, replacement: 'react-dom/profiling' }] } } : {}),
  build: {
    ...(profile ? { minify: false } : {}),
    // The app, and the small page of the desktop's quick ask window.
    rollupOptions: { input: ['index.html', 'quick-ask.html'].map((page) => path.resolve(import.meta.dirname, page)) },
  },
  server: {
    port: 5173,
    // Artifact thumbnails, note pictures, project icons, app icons and the simulator stay same-origin in production. Mirror those
    // paths in Vite so development needs no wider CSP and no credentials in the renderer.
    proxy: {
      '/internal/mymind-thumbnail': { target: serverOrigin },
      '/media/vault/': { target: serverOrigin },
      '/media/project-icon/': { target: serverOrigin },
      '/media/app-icon/': { target: serverOrigin },
      '/simulator/': { target: serverOrigin, ws: true },
    },
  },
  // Review probes run only through vitest.review.config.ts.
  test: { exclude: [...configDefaults.exclude, '**/.review/**'] },
})
