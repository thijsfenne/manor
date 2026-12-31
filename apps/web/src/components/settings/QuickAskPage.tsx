import { useEffect, useState } from 'react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import type { DesktopQuickAskBridge, QuickAskSettings } from '@manor/contracts'
import { shortcutFrom, shortcutLabel } from '../../quickAsk/shortcut'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { SettingsGroup, SettingsPage, SettingsRow } from './SettingsLayout'

const DESCRIPTION = 'Ask a bot about what is on your screen, from any app.'

/** The shortcut and the protected apps live on this Mac, so a browser tab has nothing to set. */
export function QuickAskPage({ bridge }: { bridge: DesktopQuickAskBridge | undefined }) {
  const [settings, setSettings] = useState<QuickAskSettings | null>()
  const [recording, setRecording] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  useEffect(() => {
    let wanted = true
    void (bridge?.settings() ?? Promise.resolve(null)).catch(() => null).then((next) => { if (wanted) setSettings(next) })
    return () => { wanted = false }
  }, [bridge])

  if (bridge === undefined || settings === null) {
    return (
      <SettingsPage title="Quick ask">
        <p className="m-0 text-[14px] text-muted">Quick ask only works in the Manor desktop app on your Mac. Open Manor there to set it up.</p>
      </SettingsPage>
    )
  }
  if (settings === undefined) return <SettingsPage title="Quick ask" description={DESCRIPTION}>{null}</SettingsPage>

  const save = (shortcut: string | null) => {
    setRecording(false)
    bridge.setShortcut(shortcut).then((next) => {
      setSettings(next)
      setRefused(null)
    }, () => setRefused(shortcut === null ? 'Manor could not save this.' : `${shortcutLabel(shortcut)} cannot be used. Add another modifier key.`))
  }
  const { shortcut, taken, protectedApps } = settings
  const problem = refused ?? (shortcut === null || taken === null ? null
    : taken === 'app' ? `${shortcutLabel(shortcut)} is taken by another app. Choose another shortcut.`
      : `macOS also uses ${shortcutLabel(shortcut)}. Choose another, or turn it off in System Settings, Keyboard.`)

  return (
    <SettingsPage title="Quick ask" description={DESCRIPTION}>
      <SettingsGroup title="Shortcut">
        <SettingsRow
          label="Open quick ask"
          description={problem === null ? 'Press it again, or Esc, to close.' : <span role="alert" className="text-danger">{problem}</span>}
        >
          <Button
            size="compact"
            aria-label={recording ? 'Press the new shortcut' : shortcut === null ? 'Set a shortcut' : `Change the shortcut, now ${shortcutLabel(shortcut)}`}
            onClick={() => {
              setRefused(null)
              setRecording(true)
            }}
            onBlur={() => setRecording(false)}
            onKeyDown={(event) => {
              if (!recording || event.key === 'Tab') return
              event.preventDefault()
              event.stopPropagation()
              if (event.key === 'Escape') setRecording(false)
              else {
                const next = shortcutFrom(event)
                if (next !== null) save(next)
              }
            }}
          >
            {recording ? 'Press the new shortcut' : shortcut === null ? 'Set a shortcut' : shortcutLabel(shortcut)}
          </Button>
          {shortcut === null || recording ? null : <IconButton icon={Cancel01Icon} size={28} label="Turn the shortcut off" onClick={() => save(null)} />}
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Protected apps">
        <SettingsRow label="Never in a picture" description="These apps stay out of every picture, also of the whole screen or an area.">
          <Button size="compact" onClick={() => void bridge.addProtectedApp().then(setSettings, () => undefined)}>Add app</Button>
        </SettingsRow>
        {protectedApps.map((app) => (
          <SettingsRow key={app.id} label={app.name}>
            <IconButton icon={Cancel01Icon} size={28} label={`Remove ${app.name}`} onClick={() => void bridge.removeProtectedApp(app.id).then(setSettings, () => undefined)} />
          </SettingsRow>
        ))}
      </SettingsGroup>
    </SettingsPage>
  )
}
