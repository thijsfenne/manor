import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// House rules that used to be prose in AGENTS.md. Each check runs on the repository
// and on a violating input, so a broken check cannot pass silently.

const root = fileURLToPath(new URL('../../..', import.meta.url))
const hook = join(root, '.claude/hooks/check-colors.sh')

type Manifest = { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }

const manifests = (): Manifest[] =>
  ['apps', 'packages'].flatMap((group) =>
    readdirSync(join(root, group)).flatMap((name) => {
      try {
        return [JSON.parse(readFileSync(join(root, group, name, 'package.json'), 'utf8')) as Manifest]
      } catch {
        return []
      }
    }),
  )

// Icons are the free HugeIcons set at one exact version (a newer one redraws glyphs);
// motion comes from `motion/react`. Any other icon or animation library is refused,
// also under an npm alias, and code imports motion through `motion/react` only.
const FOREIGN = /^(lucide-react|react-icons|react-feather|@heroicons\/|@tabler\/icons|@phosphor-icons\/|@radix-ui\/react-icons|@mui\/icons-material|@fortawesome\/|@iconify\/|@hugeicons-pro\/|@hugeicons\/core-(?!free-icons\b)|framer-motion|react-spring|@react-spring\/|gsap|animejs|react-transition-group|@formkit\/auto-animate|velocity-animate)/

function dependencyProblems(packages: Manifest[]): string[] {
  const problems: string[] = []
  const pins = new Set<string>()
  for (const manifest of packages) {
    for (const [key, spec] of [...Object.entries(manifest.dependencies ?? {}), ...Object.entries(manifest.devDependencies ?? {})]) {
      // An npm alias (`icons: npm:pkg@1.0.0`, or `npm:pkg` for any version) installs pkg, so judge pkg.
      const alias = /^npm:(@?[^@]+)(?:@(.*))?$/.exec(spec)
      const dep = alias?.[1] ?? key
      const version = alias ? (alias[2] ?? '*') : spec
      if (FOREIGN.test(dep)) problems.push(`${manifest.name ?? '?'} depends on ${key}@${spec}; use @hugeicons/core-free-icons and motion/react`)
      if (dep !== '@hugeicons/core-free-icons') continue
      if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`${manifest.name ?? '?'} pins ${dep} loosely (${version}); pin the exact version`)
      pins.add(version)
    }
  }
  if (pins.size !== 1) problems.push(`@hugeicons/core-free-icons must be pinned at exactly one version, found: ${[...pins].join(', ') || 'none'}`)
  return problems
}

describe('dependency rules', () => {
  it('holds for every workspace package', () => {
    expect(dependencyProblems(manifests())).toEqual([])
  })

  it('refuses a loose pin, a second version, a missing pin and a foreign library', () => {
    expect(
      dependencyProblems([
        { name: 'a', dependencies: { '@hugeicons/core-free-icons': '^4.3.0', 'lucide-react': '1.0.0' }, devDependencies: { '@hugeicons/core-free-icons': '4.3.0' } },
        { name: 'b', dependencies: { '@hugeicons/core-free-icons': '4.4.0', icons: 'npm:framer-motion@11.0.0', glyphs: 'npm:@hugeicons/core-free-icons@^4.4.0' } },
        { name: 'd', dependencies: { anim: 'npm:framer-motion', glyphs: 'npm:@hugeicons/core-free-icons' } },
      ]),
    ).toEqual([
      'a pins @hugeicons/core-free-icons loosely (^4.3.0); pin the exact version',
      'a depends on lucide-react@1.0.0; use @hugeicons/core-free-icons and motion/react',
      'b depends on icons@npm:framer-motion@11.0.0; use @hugeicons/core-free-icons and motion/react',
      'b pins @hugeicons/core-free-icons loosely (^4.4.0); pin the exact version',
      'd depends on anim@npm:framer-motion; use @hugeicons/core-free-icons and motion/react',
      'd pins @hugeicons/core-free-icons loosely (*); pin the exact version',
      '@hugeicons/core-free-icons must be pinned at exactly one version, found: ^4.3.0, 4.3.0, 4.4.0, ^4.4.0, *',
    ])
    expect(dependencyProblems([{ name: 'c', dependencies: {} }])).toEqual(['@hugeicons/core-free-icons must be pinned at exactly one version, found: none'])
  })
})

/** Modules imported from an animation library other than `motion/react`, as the compiler reads imports. */
const motionImportProblems = (files: Array<[path: string, source: string]>) =>
  files.flatMap(([path, source]) =>
    ts
      .preProcessFile(source, true, true)
      .importedFiles.map((file) => file.fileName)
      .filter((name) => /^(motion|framer-motion)(\/|$)/.test(name) && name !== 'motion/react')
      .map((name) => `${path}: ${name}`),
  )

const webSources = (): Array<[string, string]> =>
  readdirSync(join(root, 'apps/web/src'), { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.(ts|tsx)$/.test(path))
    .map((path) => [path, readFileSync(join(root, 'apps/web/src', path), 'utf8')])

describe('motion imports', () => {
  it('go through motion/react in apps/web/src', () => {
    expect(motionImportProblems(webSources())).toEqual([])
  })

  it('refuses the bare package, another entry point and framer-motion', () => {
    const source = "import { motion } from 'motion/react'\n// import { animate } from 'motion'\nimport 'motion'\nconst m = import(\"motion/mini\")\nimport { x } from\t'framer-motion/react'\n"
    expect(motionImportProblems([['A.tsx', source]])).toEqual(['A.tsx: motion', 'A.tsx: motion/mini', 'A.tsx: framer-motion/react'])
  })
})

/**
 * Files that ask the system for reduced motion themselves, more often than listed here.
 * `prefersReducedMotion` in `src/motion.ts` is the one place that asks.
 */
const OWN_MOTION_QUERY: Record<string, number> = {
  'motion.ts': 1, // the helper itself
  'components/Avatar.tsx': 1, // keeps the query object, to hear the setting change under a face that is moving
}
const MOTION_QUERY = /matchMedia\(\s*['"`]\(prefers-reduced-motion/g

const motionQueryProblems = (files: Array<[path: string, source: string]>) =>
  files.flatMap(([path, source]) => {
    if (/\.test\.tsx?$/.test(path)) return []
    const found = source.match(MOTION_QUERY)?.length ?? 0
    const allowed = OWN_MOTION_QUERY[path] ?? 0
    return found > allowed ? [`${path} asks for prefers-reduced-motion itself ${found}x (allowed ${allowed}). Call prefersReducedMotion() from src/motion.ts, or useReducedMotion from motion/react in a component that renders by it.`] : []
  })

describe('reduced motion', () => {
  it('is asked through prefersReducedMotion in apps/web/src', () => {
    expect(motionQueryProblems(webSources())).toEqual([])
  })

  it('refuses a private copy of the check, and leaves a media rule in a style alone', () => {
    const copy = "const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches\n"
    expect(motionQueryProblems([['components/faceGaze.ts', copy]])).toHaveLength(1)
    expect(motionQueryProblems([['A.tsx', 'if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return\n']])).toHaveLength(1)
    expect(motionQueryProblems([['theme.ts', "const theme = { '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }\n"]])).toEqual([])
    expect(motionQueryProblems([['A.test.tsx', copy]])).toEqual([])
  })
})

const colours = (cwd: string) => spawnSync('bash', [hook, '--tracked'], { cwd, encoding: 'utf8' })

describe('colour tokens', () => {
  it('apps/web/src draws no colour outside the exempt files', () => {
    const run = colours(root)
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
  })

  it('refuses a hex literal in a tracked web file, and skips comments and tests', () => {
    const repo = mkdtempSync(join(tmpdir(), 'manor-colours-'))
    try {
      mkdirSync(join(repo, 'apps/web/src'), { recursive: true })
      writeFileSync(join(repo, 'apps/web/src/Chip.tsx'), "// rgb() in prose is fine\nexport const fill = '#ff0000'\nexport const ring = 'ring-[#00ff00]'\n")
      writeFileSync(join(repo, 'apps/web/src/Chip.test.tsx'), "export const fixture = '#00ff00'\n")
      expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0)
      expect(spawnSync('git', ['add', '.'], { cwd: repo }).status).toBe(0)
      writeFileSync(join(repo, 'apps/web/src/Scratch.tsx'), "export const untracked = '#0000ff'\n")
      const run = colours(repo)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("apps/web/src/Chip.tsx:2:export const fill = '#ff0000'")
      expect(run.stderr).toContain("apps/web/src/Chip.tsx:3:export const ring = 'ring-[#00ff00]'")
      expect(run.stderr).not.toContain('Chip.test.tsx')
      expect(run.stderr).not.toContain('Scratch.tsx')
      expect(run.stderr).not.toContain('rgb() in prose')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('judges the files on disk in a snapshot without git, as the commit hook runs it', () => {
    const snapshot = mkdtempSync(join(tmpdir(), 'manor-colours-'))
    try {
      mkdirSync(join(snapshot, 'apps/web/src'), { recursive: true })
      writeFileSync(join(snapshot, 'apps/web/src/Chip.tsx'), 'export const fill = `#ff0000`\n')
      const run = colours(snapshot)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain('apps/web/src/Chip.tsx:1:')
    } finally {
      rmSync(snapshot, { recursive: true, force: true })
    }
  })
})
