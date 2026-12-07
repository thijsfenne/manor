import AiBrain01Icon from '@hugeicons/core-free-icons/AiBrain01Icon'
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon'
import BoxIcon from '@hugeicons/core-free-icons/BoxIcon'
import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon'
import ConnectIcon from '@hugeicons/core-free-icons/ConnectIcon'
import Files01Icon from '@hugeicons/core-free-icons/Files01Icon'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react-native'
import { effectiveDriver, runtimeParts } from '@manor/client-runtime/runtime-choices'
import type { AgentConfig } from '@manor/contracts'
import { router } from 'expo-router'
import { useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { GestureDetector, type NativeGesture } from 'react-native-gesture-handler'
import Animated, { useAnimatedScrollHandler, type SharedValue } from 'react-native-reanimated'

import { useScrimScroll } from '@/components/EdgeScrim'
import { ProviderMark } from '@/components/ProviderMark'
import { routineOn } from '@/components/RoutineRow'
import { AgentRuntimeSheet } from '@/components/RuntimeSheet'
import { Text } from '@/components/Text'
import { TextInput } from '@/components/TextInput'
import { agentHoldings, type AgentList } from '@/lib/agentOverview'
import { useWorkspace, type AgentEdit } from '@/providers/WorkspaceProvider'
import { colors, fonts, radius, spacing, squircle, tracking } from '@/theme'
import { useHostAuto } from '@/useHostAuto'
import { useBenchScreen } from '@/lib/bench'

interface AgentPageProps {
  agent: AgentConfig
  chatId: string
  /**
   * For the overview sliding over her DM: its swipe down runs beside this native scroll,
   * and reads where the page is scrolled so it only pulls the page down from the top.
   */
  swipe?: { gesture: NativeGesture; scrollY: SharedValue<number> }
}

/**
 * A DM's agent at a glance: the Name and Title fields, Model, then Library, Scheduled
 * tasks, Skills and Connectors. Her face and name are not part of it: they stay at the
 * top of the screen (`DmIdentity`) while this page slides under them, and the page pads
 * for them through the scrim insets it sits in.
 */
export function AgentPage({ agent, chatId, swipe }: AgentPageProps) {
  const { workspace, status, setChatOverride, saveAgent } = useWorkspace()
  const hostAuto = useHostAuto()
  const [modelOpen, setModelOpen] = useState(false)
  // Auto never claims a DM, so her pin reads as Auto off, as the composer's chip reads it.
  const override = { ...workspace.threads[chatId]?.overrides[agent.id], auto: false }
  const runtime = runtimeParts(agent, override, hostAuto)
  const runtimeLine = [runtime.model, runtime.effort].filter(Boolean).join(', ')
  const holdings = agentHoldings(workspace, agent)
  useBenchScreen('agent', true)
  const tasksOn = holdings.tasks.filter(routineOn).length
  const openList = (list: AgentList) => router.push({ pathname: '/agent/[chatId]/[list]', params: { chatId, list } })
  const scroll = useScrimScroll(styles.page)
  // Only the shared value goes into the worklet: a gesture object cannot cross to the UI thread.
  const swipeY = swipe?.scrollY
  const onScroll = useAnimatedScrollHandler((event) => {
    swipeY?.set(event.contentOffset.y)
  })
  const page = (
    <Animated.ScrollView
      bounces={swipe === undefined}
      contentContainerStyle={scroll.contentContainerStyle}
      keyboardShouldPersistTaps="handled"
      {...(swipe === undefined ? {} : { onScroll, scrollEventThrottle: 16 })}
      scrollIndicatorInsets={scroll.scrollIndicatorInsets}
      style={scroll.style}
    >
      <IdentityFields agent={agent} live={status === 'live'} onSave={(edit) => saveAgent(agent.id, edit)} />

      <View style={styles.group}>
        <Row
          icon={AiBrain01Icon}
          label="Model"
          last
          onPress={() => setModelOpen(true)}
          spoken={runtimeLine}
          value={(
            <>
              <ProviderMark driver={effectiveDriver(agent, override)} size={13} />
              <Text numberOfLines={1} style={styles.value}>{runtimeLine}</Text>
            </>
          )}
        />
      </View>

      <View style={styles.group}>
        <Row icon={Files01Icon} label="Library" onPress={() => router.push({ pathname: '/files/[chatId]', params: { chatId } })} />
        <Row icon={Clock01Icon} label="Scheduled tasks" onPress={() => openList('tasks')} value={holdings.tasks.length === 0 ? 'None yet' : `${tasksOn} on`} />
        <Row icon={BoxIcon} label="Skills" onPress={() => openList('skills')} value={`${holdings.skills.length} on`} />
        <Row icon={ConnectIcon} label="Connectors" last onPress={() => openList('connectors')} value={`${holdings.connectors.length} on`} />
      </View>
    </Animated.ScrollView>
  )

  return (
    <>
      {swipe === undefined ? page : <GestureDetector gesture={swipe.gesture}>{page}</GestureDetector>}

      <AgentRuntimeSheet
        agent={agent}
        allowAuto={false}
        disabled={status !== 'live'}
        onChange={(next) => setChatOverride(chatId, agent.id, next)}
        onClose={() => setModelOpen(false)}
        open={modelOpen}
        override={override}
      />
    </>
  )
}

/**
 * Name and Title, each saved on its own as it is left, as the Mac saves without a button.
 * A field shows what is typed, then what was sent until the roster answers, else the
 * roster. A name left empty goes back to the stored one; a refused save says why.
 */
/** The two fields of hers typed as text. */
type TextField = 'name' | 'role'

function IdentityFields({ agent, live, onSave }: { agent: AgentConfig; live: boolean; onSave: (edit: Partial<AgentEdit>) => Promise<void> }) {
  const [editing, setEditing] = useState<{ field: TextField; value: string } | null>(null)
  const [sent, setSent] = useState<Partial<Pick<AgentEdit, TextField>>>({})
  const [error, setError] = useState<string | null>(null)
  const shown = (field: TextField) => (editing?.field === field ? editing.value : sent[field] ?? agent[field])

  const commit = () => {
    if (editing === null) return
    const { field } = editing
    const typed = editing.value.trim()
    const before = sent[field] ?? agent[field]
    const value = field === 'name' && typed === '' ? before : typed
    setEditing(null)
    if (value === before) return
    setError(null)
    setSent((current) => ({ ...current, [field]: value }))
    // The roster lands before the ack, so either way the field can fall back to it then.
    const settle = () => setSent((current) => {
      if (current[field] !== value) return current
      const next = { ...current }
      delete next[field]
      return next
    })
    onSave({ [field]: value }).then(settle, (reason: unknown) => {
      setError(reason instanceof Error ? reason.message : 'Manor could not save this agent.')
      settle()
    })
  }

  return (
    <View style={styles.fields}>
      <View style={styles.group}>
        <Field
          editable={live}
          label="Name"
          onBlur={commit}
          onChange={(value) => setEditing({ field: 'name', value })}
          onFocus={() => setEditing({ field: 'name', value: shown('name') })}
          placeholder={agent.name}
          value={shown('name')}
        />
        <Field
          editable={live}
          label="Title"
          last
          onBlur={commit}
          onChange={(value) => setEditing({ field: 'role', value })}
          onFocus={() => setEditing({ field: 'role', value: shown('role') })}
          placeholder="Assistant"
          value={shown('role')}
        />
      </View>
      {error === null ? null : <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </View>
  )
}

function Field({ label, value, placeholder, editable, last = false, onChange, onFocus, onBlur }: {
  label: string
  value: string
  placeholder: string
  editable: boolean
  last?: boolean
  onChange: (value: string) => void
  onFocus: () => void
  onBlur: () => void
}) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="words"
        autoCorrect={false}
        clearButtonMode="while-editing"
        editable={editable}
        onBlur={onBlur}
        onChangeText={onChange}
        onFocus={onFocus}
        placeholder={placeholder}
        placeholderTextColor={colors.dim}
        returnKeyType="done"
        selectionColor={colors.text}
        style={[styles.input, !editable && styles.disabled]}
        value={value}
      />
      {last ? null : <View style={styles.line} />}
    </View>
  )
}

function Row({ icon, label, value, spoken, last = false, onPress }: {
  icon: IconSvgElement
  label: string
  value?: ReactNode
  /** What a drawn value says aloud; a string value speaks for itself. */
  spoken?: string
  last?: boolean
  onPress: () => void
}) {
  const said = spoken ?? (typeof value === 'string' ? value : undefined)
  return (
    <Pressable
      accessibilityLabel={said === undefined ? label : `${label}, ${said}`}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <HugeiconsIcon color={colors.text} icon={icon} size={20} strokeWidth={1.7} />
      <Text numberOfLines={1} style={styles.label}>{label}</Text>
      <View style={styles.valueSlot}>
        {typeof value === 'string' ? <Text numberOfLines={1} style={styles.value}>{value}</Text> : value}
      </View>
      <HugeiconsIcon color={colors.dim} icon={ArrowRight01Icon} size={16} strokeWidth={1.7} />
      {last ? null : <View style={styles.line} />}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  page: { width: '100%', maxWidth: 760, alignSelf: 'center', gap: spacing.xl, paddingHorizontal: spacing.lg, paddingTop: spacing.xl, paddingBottom: 48 },
  fields: { gap: spacing.sm },
  // The grouped list of the runtime sheet, on the page instead of in a sheet.
  group: { overflow: 'hidden', borderRadius: radius.panel, ...squircle, backgroundColor: colors.sheetSurface },
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg },
  rowPressed: { backgroundColor: colors.sheetPressed },
  label: { color: colors.text, fontFamily: fonts.sans, fontSize: 16 },
  input: {
    flex: 1,
    minHeight: 56,
    color: colors.text,
    fontFamily: fonts.sans,
    fontSize: 16,
    letterSpacing: tracking.body,
    textAlign: 'right',
  },
  valueSlot: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 5 },
  value: { flexShrink: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 15 },
  line: { position: 'absolute', right: spacing.lg, bottom: 0, left: spacing.lg, height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  error: { color: colors.danger, fontFamily: fonts.sans, fontSize: 13, lineHeight: 18, paddingHorizontal: spacing.xs },
  disabled: { opacity: 0.5 },
})
