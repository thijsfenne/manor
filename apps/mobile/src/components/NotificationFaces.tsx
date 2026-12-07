import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type Svg from 'react-native-svg'

import { NOTIFICATION_FACE_SIZE, faceSignature, facesFolder, nextFaceToDraw, portraitBase64, readDrawn, saveFace, type FaceAgent } from '@/lib/notificationFaces'
import { useWorkspaceSelector } from '@/providers/WorkspaceProvider'
import { PlatedFace } from './Blobatar'

/**
 * Keeps the faces the iOS notification extension shows up to date: one persona at a
 * time, only when her face changed since it was last drawn. Draws off screen and
 * renders nothing visible; off iOS, or in a build without the app group, it does nothing.
 */
export function NotificationFaces() {
  const agents = useWorkspaceSelector((workspace) => workspace.agents)
  const [folder] = useState(facesFolder)
  const [saved, setSaved] = useState(() => (folder === null ? null : readDrawn(folder)))
  // Faces this launch could not draw or write: skipped until the next launch tries them again.
  const [failed, setFailed] = useState<Readonly<Record<string, string>>>({})
  if (folder === null || saved === null) return null
  const agent = nextFaceToDraw(agents, { ...saved, ...failed })
  if (agent === undefined) return null
  // The face is saved under the look it was drawn from: a persona who changes while it is
  // drawn gets a new capture, and the old one's answer is dropped.
  const signature = faceSignature(agent)
  const done = (png: string | null) => {
    const next = png === null ? saved : saveFace(folder, agent.id, signature, png, saved)
    if (next === saved) setFailed({ ...failed, [agent.id]: signature })
    else setSaved(next)
  }
  return portraitBase64(agent.avatar) === null
    ? <FaceCapture agent={agent} key={`${agent.id}|${signature}`} onCaptured={done} />
    : <PortraitCopy agent={agent} key={`${agent.id}|${signature}`} onCopied={done} />
}

function FaceCapture({ agent, onCaptured }: { agent: FaceAgent; onCaptured: (png: string | null) => void }) {
  const svg = useRef<Svg>(null)
  // The native view exists only once it is mounted, which is after layout, not after the first effect.
  const [laidOut, setLaidOut] = useState(false)
  const captured = useEffectEvent(onCaptured)
  useEffect(() => {
    let current = true
    const answer = (png: string | null) => {
      if (current) captured(png)
      current = false
    }
    // A face that is never laid out or never answered (the native view went away first) counts as failed.
    const timer = setTimeout(() => answer(null), CAPTURE_TIMEOUT_MS)
    const frame = laidOut
      ? requestAnimationFrame(() => {
          // The native side answers with no argument when it could not draw.
          svg.current?.toDataURL((png?: string) => answer(typeof png === 'string' && png !== '' ? png : null), { width: NOTIFICATION_FACE_SIZE, height: NOTIFICATION_FACE_SIZE })
        })
      : undefined
    return () => {
      current = false
      clearTimeout(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [laidOut])
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={() => setLaidOut(true)} pointerEvents="none" style={styles.offscreen}>
      <PlatedFace
        color={agent.color}
        name={agent.name}
        size={NOTIFICATION_FACE_SIZE}
        svgRef={svg}
        {...(agent.avatarShape === undefined ? {} : { shape: agent.avatarShape })}
        {...(agent.avatarTone === undefined ? {} : { tone: agent.avatarTone })}
        {...(agent.avatarFinish === undefined ? {} : { finish: agent.avatarFinish })}
      />
    </View>
  )
}

function PortraitCopy({ agent, onCopied }: { agent: FaceAgent; onCopied: (png: string | null) => void }) {
  const copied = useEffectEvent(onCopied)
  useEffect(() => copied(portraitBase64(agent.avatar)), [agent.avatar])
  return null
}

const CAPTURE_TIMEOUT_MS = 5_000

const styles = StyleSheet.create({
  offscreen: { position: 'absolute', left: -NOTIFICATION_FACE_SIZE * 4, top: 0, width: NOTIFICATION_FACE_SIZE, height: NOTIFICATION_FACE_SIZE },
})
