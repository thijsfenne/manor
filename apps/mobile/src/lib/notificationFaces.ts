import type { AgentConfig } from '@manor/contracts'
import Constants from 'expo-constants'
import { Directory, File, Paths } from 'expo-file-system'
import { Platform } from 'react-native'

/**
 * The persona faces an iOS notification shows as its sender. The app draws each face
 * while it runs and leaves it in the app group, where the notification extension reads
 * `faces/<agent id>` (a PNG, or a portrait as the persona stored it) for the `agentId` a push carries. A face that is missing there
 * leaves the push a plain notice, so nothing here may block or fail loudly.
 */

/** The face's side in points; the picture is captured at the screen's scale. */
export const NOTIFICATION_FACE_SIZE = 64

/** Bump when the drawing changes, so every face is drawn again. */
const DRAWING = 1

/** The ids the extension accepts as a file name; anything else stays a plain notice. */
const FILE_SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

export type FaceAgent = Pick<AgentConfig, 'id' | 'name' | 'color' | 'avatar' | 'avatarShape' | 'avatarTone' | 'avatarFinish'>

/** Everything that changes how a face looks, so a face is drawn again only when it would look different. */
export function faceSignature(agent: FaceAgent): string {
  return [DRAWING, agent.name, agent.color, agent.avatarShape ?? '', agent.avatarTone ?? '', agent.avatarFinish ?? '', hash(agent.avatar ?? '')].join('|')
}

/** The first persona whose face the extension does not have as she looks now. */
export function nextFaceToDraw(agents: readonly FaceAgent[], drawn: Readonly<Record<string, string>>): FaceAgent | undefined {
  return agents.find((agent) => FILE_SAFE_ID.test(agent.id) && drawn[agent.id] !== faceSignature(agent))
}

/** The portrait's bytes as base64, for a persona who wears a picture instead of a drawn face. */
export function portraitBase64(avatar: string | undefined): string | null {
  const match = avatar === undefined ? null : /^data:image\/[a-z+.-]+;base64,(.+)$/s.exec(avatar)
  return match?.[1] ?? null
}

/** The app group's faces folder, or null where there is none: off iOS, or a build without the group. */
export function facesFolder(): Directory | null {
  if (Platform.OS !== 'ios') return null
  const bundleId = Constants.expoConfig?.ios?.bundleIdentifier
  const group = bundleId === undefined ? undefined : Paths.appleSharedContainers[`group.${bundleId}`]
  return group === undefined ? null : new Directory(group, 'faces')
}

const MANIFEST = 'drawn.json'

/** Which face, by signature, each persona's file holds. */
export function readDrawn(folder: Directory): Record<string, string> {
  try {
    const file = new File(folder, MANIFEST)
    if (!file.exists) return {}
    const parsed: unknown = JSON.parse(file.textSync())
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

/** Writes one persona's face as `signature` and returns the record of saved faces with it. */
export function saveFace(folder: Directory, agentId: string, signature: string, png: string, saved: Readonly<Record<string, string>>): Record<string, string> {
  const next = { ...saved, [agentId]: signature }
  try {
    if (!folder.exists) folder.create({ intermediates: true })
    new File(folder, agentId).write(png.replace(/\s+/g, ''), { encoding: 'base64' })
    new File(folder, MANIFEST).write(JSON.stringify(next))
  } catch (error) {
    console.warn('manor mobile could not save a notification face', agentId, error)
    return saved
  }
  return next
}

/** A short, stable stand-in for a portrait that can be hundreds of kilobytes long. */
function hash(text: string): string {
  let h = 5381
  for (let index = 0; index < text.length; index += 1) h = ((h << 5) + h + text.charCodeAt(index)) | 0
  return `${text.length}:${(h >>> 0).toString(36)}`
}
