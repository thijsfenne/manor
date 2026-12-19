import { useEffect, useState } from 'react'
import { AccessibilityInfo } from 'react-native'

/** Whether VoiceOver (TalkBack on Android) is reading the screen, kept current while mounted. */
export function useScreenReader(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let current = true
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => { if (current) setOn(enabled) })
    const listener = AccessibilityInfo.addEventListener('screenReaderChanged', setOn)
    return () => {
      current = false
      listener.remove()
    }
  }, [])
  return on
}
