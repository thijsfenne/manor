import { useEffect, useState } from 'react'
import { DEFAULT_HOUSE_SETTINGS, type HouseSettings } from '@manor/contracts'
import { desktopNotch } from '../../desktopBrowser'
import { Switch } from '../ui/Switch'
import { SettingsGroup, SettingsRow } from './SettingsLayout'

/**
 * The Notch group on General: the one switch for the status surface at the top of the
 * Mac's display. Only a desktop shell that carries the helper can draw it, so the group
 * is absent in a browser tab, on another platform, and while the settings are unread.
 */
export function NotchGroup({ settings, onSaveSettings }: {
  settings: HouseSettings | null
  onSaveSettings: (settings: HouseSettings) => void
}) {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    let current = true
    void desktopNotch()?.available().then((value) => { if (current) setAvailable(value) }, () => undefined)
    return () => { current = false }
  }, [])
  if (settings === null || !available) return null
  const save = (notchStatus: boolean) => {
    if (notchStatus !== settings.notchStatus) onSaveSettings({ ...settings, notchStatus })
  }
  return (
    <SettingsGroup
      title="Notch"
      onRestore={() => save(DEFAULT_HOUSE_SETTINGS.notchStatus)}
      restoreDisabled={settings.notchStatus === DEFAULT_HOUSE_SETTINGS.notchStatus}
    >
      <SettingsRow
        label="Status in the notch"
        description="Shows what needs you, what works and what is done at the top of the screen, above other apps. While it is on, closing the Manor window hides it."
      >
        <Switch label="Status in the notch" checked={settings.notchStatus} onChange={save} />
      </SettingsRow>
    </SettingsGroup>
  )
}
