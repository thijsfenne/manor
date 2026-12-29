import { useEffect, useState } from 'react'
import type { DesktopPermissionsBridge, DesktopPermissionStatus, DesktopPrivacyPane } from '@manor/contracts'

/** Often enough that a grant shows while System Settings is still in front. */
const POLL_MS = 1_500

export interface MacPermissions {
  /** False in a browser tab, where there is nothing to grant. */
  available: boolean
  /** Null until macOS answered once. */
  status: DesktopPermissionStatus | null
  failed: boolean
  open: (id: DesktopPrivacyPane) => void
}

/**
 * Manor's own macOS permissions, asked afresh while `active`, which is how a grant
 * shows up without restarting Manor.
 */
export function useMacPermissions(bridge: DesktopPermissionsBridge | undefined, active = true): MacPermissions {
  const [status, setStatus] = useState<DesktopPermissionStatus | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (bridge === undefined || !active) return
    let live = true
    const read = () => {
      bridge.status().then(
        (next) => { if (live) { setStatus(next); setFailed(false) } },
        () => { if (live) setFailed(true) },
      )
    }
    read()
    const timer = setInterval(read, POLL_MS)
    return () => { live = false; clearInterval(timer) }
  }, [bridge, active])
  return {
    available: bridge !== undefined,
    status,
    failed,
    open: (id) => { void bridge?.open(id).then(() => bridge.status()).then(setStatus, () => setFailed(true)) },
  }
}
