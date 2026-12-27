import { secretCardNote, type UserInputQuestion } from '@manor/contracts'
import { useRef, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { TextInput } from '@/components/TextInput'
import { KeyboardController } from 'react-native-keyboard-controller'

import { CardButton } from '@/components/CardButton'
import { Text } from '@/components/Text'
import { OPEN_SEND_LOCK, settleSendLock } from '@/lib/sendWait'
import { useWorkspaceSocket, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { colors, fonts, radius, spacing, squircle, tracking } from '@/theme'

/**
 * The private card behind `request_secret`. The value stays in this field's state and is
 * emptied when it is sent. Autofill and the keyboard's suggestions stay off on purpose:
 * the system must not offer saved logins here or learn what was typed. `oneTimeCode` is
 * what removes iOS's Passwords bar from a secure field; `none` leaves it up.
 */
export function SecretCard({
  ask,
  question,
  who,
  onAnswer,
  onStop,
}: {
  /** The request as the client read it last; a new reading after a reconnect unlocks the card. */
  ask: unknown
  question: UserInputQuestion
  who: string
  /** No value declines. False when the socket did not take it. */
  onAnswer: (value?: string) => boolean
  onStop?: () => void
}) {
  const destination = question.secret
  const [value, setValue] = useState('')
  // A value lost with its socket unlocks the card, as a question's answer does.
  const [sendLock, setSendLock] = useState(OPEN_SEND_LOCK)
  const live = useWorkspaceStatus() === 'live'
  const socket = useWorkspaceSocket()
  const settledLock = settleSendLock(sendLock, live, socket, ask)
  if (settledLock !== sendLock) setSendLock(settledLock)
  const sent = settledLock.kind !== 'open'
  const [failed, setFailed] = useState(false)
  // Set from the tap until the socket takes the value; `sent` holds from there.
  const answering = useRef(false)
  if (destination === undefined) return null
  // A sign-in card asks for a username beside the password, and only the Mac's card has both fields.
  const macOnly = destination.target === 'browser' && destination.login !== undefined

  const answer = async (given?: string) => {
    if (sent || answering.current) return
    answering.current = true
    setFailed(false)
    // The keyboard goes first: this card can close the moment the answer lands, and the
    // transcript loses its place when a tall footer and the keyboard leave together.
    await KeyboardController.dismiss()
    const taken = onAnswer(given)
    setValue('')
    if (taken) setSendLock({ kind: 'sent', socket })
    else setFailed(true)
    answering.current = false
  }

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.heading}>
          <Text style={styles.who}>{who} asks for a secret</Text>
          <Text style={styles.label}>{question.header}</Text>
        </View>
        <CardButton label="Stop" onPress={() => onStop?.()} variant="secondary" />
      </View>
      <Text style={styles.reason}>{question.question}</Text>
      {destination.target === 'command' ? (
        <ScrollView style={styles.command} keyboardShouldPersistTaps="handled">
          <Text style={styles.commandText}>{destination.command}</Text>
        </ScrollView>
      ) : null}
      <Text style={styles.note}>{macOnly ? `Enter this sign-in for ${destination.site} on your Mac.` : secretCardNote(destination)}</Text>
      {macOnly ? null : <TextInput
        accessibilityLabel={question.header ?? 'Secret value'}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        editable={!sent}
        importantForAutofill="no"
        onChangeText={setValue}
        placeholder="Enter the value"
        placeholderTextColor={colors.dim}
        secureTextEntry
        spellCheck={false}
        style={styles.field}
        textContentType="oneTimeCode"
        value={value}
      />}
      {failed ? <Text style={styles.failed}>Could not send. Try again.</Text> : null}
      <View style={styles.actions}>
        <CardButton disabled={sent} label="Decline" onPress={() => void answer()} style={styles.decline} variant="secondary" />
        {macOnly ? null : <CardButton
          busy={sent}
          disabled={sent || value === ''}
          label={sent ? 'Using it once' : 'Use once'}
          onPress={() => void answer(value)}
          style={styles.submit}
          variant="primary"
        />}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { maxHeight: 470, gap: spacing.md, borderRadius: radius.composer, ...squircle, backgroundColor: colors.raised, padding: spacing.lg },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  heading: { flex: 1, gap: 2 },
  who: { color: colors.muted, fontFamily: fonts.sans, fontSize: 12, fontWeight: '500' },
  label: { color: colors.text, fontFamily: fonts.sans, fontSize: 20, fontWeight: '500' },
  reason: { color: colors.text, fontFamily: fonts.sans, fontSize: 16, lineHeight: 22 },
  command: { maxHeight: 96, borderRadius: radius.md, ...squircle, backgroundColor: colors.fill, padding: spacing.md },
  commandText: { color: colors.text, fontFamily: fonts.mono, fontSize: 12, lineHeight: 17 },
  note: { color: colors.muted, fontFamily: fonts.sans, fontSize: 14, lineHeight: 20 },
  field: { minHeight: 44, borderRadius: radius.md, ...squircle, backgroundColor: colors.fill, color: colors.text, fontFamily: fonts.sans, letterSpacing: tracking.small, paddingHorizontal: spacing.md },
  failed: { color: colors.danger, fontFamily: fonts.sans, fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: spacing.sm },
  decline: { flex: 1 },
  submit: { flex: 2 },
})
