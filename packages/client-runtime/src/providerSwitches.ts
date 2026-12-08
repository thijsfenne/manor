import { modelLabel, type ChatKind, type DriverName, type TurnRuntime } from '@manor/contracts'
import { PROVIDERS } from './runtimes'
import type { Row } from './transcriptState'

/** One end of a switch line: the provider's mark and the name beside it. */
export interface SwitchEnd {
  driver: DriverName
  label: string
}

export interface ProviderSwitch {
  from: SwitchEnd
  to: SwitchEnd
}

const NO_SWITCHES: ReadonlyMap<string, ProviderSwitch> = new Map()

/** An unknown model shows its provider, not the provider's current default: an old turn may not have run on that. */
const endOf = ({ driver, model }: TurnRuntime): SwitchEnd => ({
  driver,
  label: model === undefined ? PROVIDERS.find((provider) => provider.value === driver)?.label ?? driver : modelLabel(driver, model),
})

/**
 * The turns that ran on another provider than the turn before them, by row key: a
 * transcript draws the switch line above each. Only Sessions and project threads show it.
 * A turn that does not know what it ran on is passed over, so it neither shows a line nor
 * hides one, and so is a turn the user did not start. Takes every row of the thread as it is drawn, not a page of them: the turn
 * before the first one on screen decides that turn's line.
 */
export function providerSwitches(rows: readonly Row[], kind: ChatKind | undefined): ReadonlyMap<string, ProviderSwitch> {
  if (kind !== 'project' && kind !== 'browser') return NO_SWITCHES
  let switches: Map<string, ProviderSwitch> | undefined
  let previous: TurnRuntime | undefined
  for (const row of rows) {
    if (row.kind !== 'turn' || row.runtime === undefined || row.woken) continue
    if (previous !== undefined && previous.driver !== row.runtime.driver) {
      switches ??= new Map()
      switches.set(row.key, { from: endOf(previous), to: endOf(row.runtime) })
    }
    previous = row.runtime
  }
  return switches ?? NO_SWITCHES
}

/** The wavy rule on each side of a switch line, in px. `height` holds the whole stroke. */
export const WAVE = { period: 20, peak: 2.5, stroke: 1.25, height: 7 } as const

/**
 * The wave across a width, as an SVG path: whole waves from end to end, so the period
 * gives a little. Undefined where not even one fits.
 */
export function wavePath(width: number): string | undefined {
  const inset = WAVE.stroke / 2
  const span = width - WAVE.stroke
  const waves = Math.round(span / WAVE.period)
  if (waves < 1) return undefined
  const half = span / waves / 2
  // A quadratic curve peaks at half its control point's height.
  return `M${inset} ${WAVE.height / 2}q${half / 2} ${-2 * WAVE.peak} ${half} 0${`t${half} 0`.repeat(waves * 2 - 1)}`
}
