import { ANTIGRAVITY_MODEL_PREFIX, type DriverName, type Effort } from '@manor/contracts'
import { CATALOG_DRIVERS, EFFORTS, MODELS, PROVIDERS, STANDARD_EFFORTS, effortsFor } from './runtimes'

/** The providers a subagent can run on, in the catalog's order. The mock is a test double. */
export const SUBAGENT_DRIVERS = CATALOG_DRIVERS

export const providerLabel = (driver: DriverName): string =>
  PROVIDERS.find((option) => option.value === driver)?.label ?? driver

export const effortLabel = (effort: Effort): string =>
  EFFORTS.find((option) => option.value === effort)?.label ?? effort

/** Keeps a picked list in catalog order, so the saved policy reads the same for the same picks. */
export const inOrder = <T extends string>(all: readonly T[], picked: ReadonlySet<T>): T[] =>
  all.filter((value) => picked.has(value))

/** Picked models in catalog order, with the Antigravity ones the account does not list right now behind them. */
export function modelsInOrder(picked: ReadonlySet<string>): string[] {
  const all = SUBAGENT_DRIVERS.flatMap((driver) => MODELS[driver].map((option) => option.value))
  return [...inOrder(all, picked), ...[...picked].filter((model) => model.startsWith(ANTIGRAVITY_MODEL_PREFIX) && !all.includes(model))]
}
export const ALL_EFFORTS: Effort[] = STANDARD_EFFORTS.map((option) => option.value)

/**
 * The selected models a level list leaves narrower than the list says, or with
 * nothing at all. Most models run every level, so only the exceptions are worth a
 * line: twenty rows repeating the list above would bury the two that matter.
 */
export function narrowerModels(models: readonly string[], efforts: readonly Effort[]) {
  return SUBAGENT_DRIVERS.flatMap((driver) => MODELS[driver]
    .filter((option) => models.includes(option.value))
    .map((option) => ({
      label: option.label,
      efforts: effortsFor(driver, option.value).map((level) => level.value).filter((level) => efforts.includes(level)),
    }))
    .filter((entry) => entry.efforts.length < efforts.length))
}
