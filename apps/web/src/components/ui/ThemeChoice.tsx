import { ComputerIcon, Moon02Icon, Sun03Icon } from '@hugeicons/core-free-icons'
import type { ThemeChoice as Choice } from '../../useTheme'
import { Icon } from '../Icon'
import { SegmentedControl } from './SegmentedControl'

/** The three choices in the order every theme control shows them. */
export const THEME_CHOICES = [
  { value: 'light', label: 'Light', icon: Sun03Icon },
  { value: 'dark', label: 'Dark', icon: Moon02Icon },
  { value: 'system', label: 'System', icon: ComputerIcon },
] as const

/**
 * The three theme states side by side, so the one in force and the other two are all
 * visible.
 */
export function ThemeChoice({ choice, onChange }: {
  choice: Choice
  onChange: (choice: Choice) => void
}) {
  return (
    <SegmentedControl
      label="Theme"
      variant="symbols"
      compact
      value={choice}
      onChange={onChange}
      options={THEME_CHOICES.map((option) => ({
        value: option.value,
        label: option.label,
        symbol: <Icon icon={option.icon} size={15} />,
      }))}
    />
  )
}
