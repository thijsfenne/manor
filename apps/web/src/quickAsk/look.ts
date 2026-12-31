import { PALETTE_STORAGE_KEY, showPalette } from '../colorThemes'
import { applyStoredFonts } from '../fonts'
import { storedTheme } from '../useTheme'

/**
 * The theme, colours and font as the Manor window last stored them. This page stays loaded
 * between two openings, so it reads them again each time it opens.
 */
export function applyStoredLook(): void {
  document.documentElement.dataset.theme = storedTheme()
  try {
    showPalette(window.localStorage.getItem(PALETTE_STORAGE_KEY) ?? '')
  } catch {
    // Blocked storage: the house tones stay.
  }
  applyStoredFonts()
}
