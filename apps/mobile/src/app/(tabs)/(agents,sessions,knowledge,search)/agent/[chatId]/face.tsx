/*
 * THESIS: Her face, changed on the phone the way Agent settings changes it on the Mac.
 * FIRST VIEWPORT: Back to her overview, her face as it stands, then Colour, Shape, Finish and Tone.
 */
import { palette } from '@manor/blobatar'
import { accentHue } from '@manor/client-runtime/accent-hue'
import { BLOB_SHAPES, BLOB_TONES, DEFAULT_BLOB_TONE, blobShapeOf } from '@manor/client-runtime/blob-shapes'
import { personaColorChoices, safeHex } from '@manor/client-runtime/persona-colors'
import { AVATAR_FINISHES, type AgentConfig, type AvatarFinish } from '@manor/contracts'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { useRef, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import { Blobatar } from '@/components/Blobatar'
import { ConnectGate } from '@/components/ConnectGate'
import { ScrimScrollView } from '@/components/EdgeScrim'
import { SectionScaffold } from '@/components/SectionScaffold'
import { Text } from '@/components/Text'
import { agentOfDm } from '@/lib/agentOverview'
import { useWorkspace, useWorkspaceData, type AgentEdit } from '@/providers/WorkspaceProvider'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

const FINISH_LABELS: Record<AvatarFinish, string> = { clay: 'Clay', flat: 'Flat', fluffy: 'Fluffy', glass: 'Glass' }
const PREVIEW = 112
const TILE = 44
const TILE_FACE = 30

type FaceEdit = Partial<Pick<AgentEdit, 'color' | 'avatarShape' | 'avatarFinish' | 'avatarTone'>>

export default function AgentFaceScreen() {
  const { chatId } = useLocalSearchParams<{ chatId: string }>()
  const back = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/agent/[chatId]', params: { chatId } }))
  // A phone limited to one agent may not change her; its server refuses the save.
  const scope = useWorkspaceData().workspace.deviceScope
  if (scope !== null) return <Redirect href={{ pathname: '/chat/[id]', params: { id: scope.chatId } }} />
  return (
    <ConnectGate>
      <SectionScaffold onBack={back} title="Face">
        <FaceBody chatId={chatId} />
      </SectionScaffold>
    </ConnectGate>
  )
}

function FaceBody({ chatId }: { chatId: string }) {
  const { workspace } = useWorkspace()
  const agent = agentOfDm(workspace, chatId)
  if (agent === undefined) return <Text style={styles.note}>This agent is no longer in Manor.</Text>
  // Keyed on the agent, so a choice still on its way never shows on another one.
  return <FaceChoices agent={agent} key={agent.id} />
}

/**
 * Colour, shape, finish and tone, every tile her own face, as on the Mac's Face page.
 * A tap saves at once, as Name and Title save as they are left; the tile shows the
 * choice until the roster brings it back. An own picture replaces the drawn face, so
 * only the colour applies then, and the picture itself is changed on the Mac.
 */
function FaceChoices({ agent }: { agent: AgentConfig }) {
  const { status, saveAgent } = useWorkspace()
  const [sent, setSent] = useState<FaceEdit>({})
  const [error, setError] = useState<string | null>(null)
  const live = status === 'live'
  const picture = agent.avatar !== undefined && agent.avatar !== ''
  const face = { ...agent, ...sent }
  const accent = safeHex(face.color)
  const worn = blobShapeOf(face.name, face.avatarShape)?.id
  const tone = face.avatarTone ?? DEFAULT_BLOB_TONE
  const finish = face.avatarFinish ?? 'clay'
  const hue = accentHue(accent) ?? 0

  // The newest tap per field, so an older answer never undoes a newer choice.
  const latest = useRef(new Map<keyof FaceEdit, number>())

  const choose = (field: keyof FaceEdit, value: NonNullable<FaceEdit[keyof FaceEdit]>) => {
    const tap = (latest.current.get(field) ?? 0) + 1
    latest.current.set(field, tap)
    setError(null)
    setSent((current) => ({ ...current, [field]: value }))
    // Once the Mac answers, the field falls back to the roster, unless a newer tap took its place.
    const settle = (failure?: string) => {
      if (latest.current.get(field) !== tap) return
      if (failure !== undefined) setError(failure)
      setSent((current) => {
        const next = { ...current }
        delete next[field]
        return next
      })
    }
    saveAgent(agent.id, { [field]: value }).then(() => settle(), (reason: unknown) => settle(reason instanceof Error ? reason.message : 'Manor could not save this face.'))
  }

  return (
    <ScrimScrollView contentContainerStyle={styles.page}>
      <View style={styles.preview}>
        <Blobatar animate="blink" color={accent} finish={face.avatarFinish} name={face.name} shape={face.avatarShape} size={PREVIEW} src={face.avatar} tone={face.avatarTone} />
      </View>
      {picture ? <Text style={styles.note}>{agent.name} wears her own picture. Change or remove it in Agent settings on your Mac.</Text> : null}
      {error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}

      <Section label="Colour">
        {personaColorChoices(face.color).map((option) => (
          <Tile
            disabled={!live}
            key={option.value}
            label={option.label}
            onPress={() => choose('color', option.value)}
            picked={option.value.toLowerCase() === accent.toLowerCase()}
          >
            <View style={[styles.swatch, { backgroundColor: option.value }]} />
          </Tile>
        ))}
      </Section>

      <Section label="Shape">
        {BLOB_SHAPES.map((option) => (
          <Tile disabled={!live || picture} key={option.id} label={`Shape: ${option.label}`} onPress={() => choose('avatarShape', option.id)} picked={worn === option.id}>
            <Blobatar color={accent} finish={face.avatarFinish} name={face.name} shape={option.id} size={TILE_FACE} tone={face.avatarTone} />
          </Tile>
        ))}
      </Section>

      <Section label="Finish">
        {AVATAR_FINISHES.map((option) => (
          <Tile disabled={!live || picture} key={option} label={`Finish: ${FINISH_LABELS[option]}`} onPress={() => choose('avatarFinish', option)} picked={finish === option}>
            <Blobatar color={accent} finish={option} name={face.name} shape={face.avatarShape} size={TILE_FACE} tone={face.avatarTone} />
          </Tile>
        ))}
      </Section>

      <Section label="Tone">
        {BLOB_TONES.map((option) => (
          <Tile disabled={!live || picture} key={option.value} label={`Tone: ${option.label}`} onPress={() => choose('avatarTone', option.value)} picked={tone === option.value}>
            <View style={[styles.swatch, { backgroundColor: palette(hue, true, option.value).head ?? colors.muted }]} />
          </Tile>
        ))}
      </Section>
    </ScrimScrollView>
  )
}

/** One face choice: its label above, its tiles on a card of their own, as the overview's rows sit. */
function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.label}>{label}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  )
}

function Tile({ label, picked, disabled, onPress, children }: { label: string; picked: boolean; disabled: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected: picked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.tile, picked && styles.picked, disabled && styles.disabled]}
    >
      {children}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, width: '100%', maxWidth: 760, alignSelf: 'center', gap: spacing.xl, padding: spacing.lg, paddingBottom: 48 },
  preview: { alignItems: 'center', paddingVertical: spacing.sm },
  note: { color: colors.muted, fontFamily: fonts.sans, fontSize: 15, lineHeight: 21, textAlign: 'center' },
  error: { color: colors.danger, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18, textAlign: 'center' },
  section: { gap: spacing.sm },
  label: { color: colors.muted, fontFamily: fonts.sans, fontSize: 13, paddingHorizontal: spacing.xs },
  card: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 6, padding: spacing.md, borderRadius: radius.panel, ...squircle, backgroundColor: colors.sheetSurface },
  tile: { width: TILE, height: TILE, alignItems: 'center', justifyContent: 'center', borderRadius: TILE / 2, borderWidth: 1.5, borderColor: 'transparent' },
  picked: { borderColor: colors.text, backgroundColor: colors.sheetPressed },
  swatch: { width: TILE_FACE, height: TILE_FACE, borderRadius: TILE_FACE / 2 },
  disabled: { opacity: 0.45 },
})
