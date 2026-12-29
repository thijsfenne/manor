import { useCallback, useEffect, useRef, useState } from 'react'
import { DEFAULT_HOUSE_SETTINGS, RailSettingsSchema, type RailSettings } from '@manor/contracts'
import { requestOutcome } from './useRequest'
import type { Manor } from './useWorkspace'

const KEY = 'manor:rail'

/** The last arrangement seen here, so a start draws it before the server has answered. */
function cached(): RailSettings {
  try {
    const parsed = RailSettingsSchema.safeParse(JSON.parse(window.localStorage.getItem(KEY) ?? '{}'))
    return parsed.success ? parsed.data : DEFAULT_HOUSE_SETTINGS.rail
  } catch {
    return DEFAULT_HOUSE_SETTINGS.rail
  }
}

/**
 * The rail's arrangement and the one way to change it. A change shows at once and holds
 * until the server answers the newest one; refused, the saved arrangement is back.
 */
export function useRailSettings({ workspace, saveHouseSettings, requestEvents }: Pick<Manor, 'workspace' | 'saveHouseSettings' | 'requestEvents'>) {
  const settings = workspace.houseSettings
  const saved = settings?.rail
  const [start] = useState(cached)
  const [draft, setDraft] = useState<RailSettings | null>(null)
  const newest = useRef<string | null>(null)

  useEffect(() => requestEvents.subscribe((response) => {
    if (newest.current === null || requestOutcome(newest.current, response) === null) return
    requestEvents.waiting?.delete(newest.current)
    newest.current = null
    setDraft(null)
  }), [requestEvents])

  useEffect(() => {
    if (saved === undefined) return
    try {
      window.localStorage.setItem(KEY, JSON.stringify(saved))
    } catch {
      // Blocked storage: the next start shows the shipped order until the server answers.
    }
  }, [saved])

  const arrange = useCallback((rail: RailSettings) => {
    // Before the record is here there is nothing to change it in.
    if (settings === null) return
    const requestId = crypto.randomUUID()
    if (!saveHouseSettings({ ...settings, rail }, requestId)) return
    if (newest.current !== null) requestEvents.waiting?.delete(newest.current)
    requestEvents.waiting?.add(requestId)
    newest.current = requestId
    setDraft(rail)
  }, [settings, saveHouseSettings, requestEvents])

  return { rail: draft ?? saved ?? start, arrange }
}
