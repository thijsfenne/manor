import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// Chromium keeps a parsed media query for every restyle of a `thead` without its own
// `break-inside`. No test DOM has that rule, so this guards the declaration itself.
const styles = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8')

it('gives every table head its own break-inside', () => {
  expect(styles).toMatch(/@media screen \{\s*thead \{\s*break-inside: auto;/)
})
