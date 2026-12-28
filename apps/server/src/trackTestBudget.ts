/**
 * What a Track tests, and where (2026-12-28). In the first real Track two thirds of the
 * time went to tests and builds, much of it whole passes repeated after a small fix. So a
 * Session proves its own change once, and the final check covers what only shows when
 * everything is together. All texts live here, because the plan, the Sessions and the
 * final check have to say the same.
 */

const ONE_PASS =
  'Test budget of this Session. While you build, take only quick looks and run no test rounds. When the build is ready, run your checks once, beside the required review and not after it. From then on rerun only what failed or what a fix touches, never the whole pass again.'

const KEPT_SCRIPTS =
  'Look for a test script in the project before you write one. Keep one that a later Session can use in the folder the project has for tests, or in scripts/checks when it has none, and name it in your report.'

const WHERE =
  'For work with a web interface, use Chromium and WebKit, each at desktop, phone, small phone, landscape phone and tablet size. Other work gets the checks that fit it.'

/** What the check over the combined work covers, whoever does it. */
export const FINAL_CHECK_SCOPE = `Test what the change can affect, and everything only when shared code changed. ${WHERE}`

/** The same after an earlier check, which these Sessions passed. */
export const lateCheckScope = (checked: string, into: string): string =>
  `${checked} passed an earlier check. Test only what the work since then, and new commits from ${into}, can affect, and do not repeat the rest. ${WHERE}`

/** `own`: a final check follows. `all`: the only Session of its Track, which does that check itself. */
export type TrackTests = 'own' | 'all'

export const trackTestRule = (tests: TrackTests): string => [
  ONE_PASS,
  tests === 'all'
    ? `This is the only Session of its Track, so no final check follows and your one pass is that check. ${FINAL_CHECK_SCOPE}`
    : 'Test only what this Session changes: Manor runs a final check over the whole Track, with the other browser and the other sizes. Walk through a journey in one browser: WebKit for phone, focus or touch work, otherwise Chromium. A layout change also gets a quick look at a small phone and a landscape phone. When only copy or an image changed, one look at desktop and phone size is enough, plus a small phone when the shape or position of the image changed. Security, data or widely shared parts may get more tests; say why in your report.',
  KEPT_SCRIPTS,
].join(' ')

/** For whoever writes the briefs: the budget is Manor's to give, so a brief does not ask for more. */
export const BRIEF_TEST_RULE =
  'Manor gives each Session its test budget: one pass over what it changes, in one browser for web work. So a task names only the checks that prove its own result, and never asks for two browsers, every screen size, a test of everything or a test round after each step. When Sessions can share a test script, the first keeps it in the project\'s folder for tests and the later tasks name it.'
