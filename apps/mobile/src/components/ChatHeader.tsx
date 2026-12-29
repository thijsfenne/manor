import ArrowLeft01Icon from '@hugeicons/core-free-icons/ArrowLeft01Icon'
import ArrowLeftRightIcon from '@hugeicons/core-free-icons/ArrowLeftRightIcon'
import AtomicPowerIcon from '@hugeicons/core-free-icons/AtomicPowerIcon'
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon'
import CheckmarkCircle02Icon from '@hugeicons/core-free-icons/CheckmarkCircle02Icon'
import CheckListIcon from '@hugeicons/core-free-icons/CheckListIcon'
import Files01Icon from '@hugeicons/core-free-icons/Files01Icon'
import { ProjectMark } from './ProjectMark'
import type { FaceState } from '@manor/client-runtime/face-activity'
import type { DmStatus } from '@manor/client-runtime/turn-trace'
import { markLetters, projectIcon } from '@manor/client-runtime/project-icons'
import { isHomeRoom, knownBotIds, type SessionsDot } from '@manor/client-runtime/state'
import { HugeiconsIcon } from '@hugeicons/react-native'
import type { BotConfig, DriverName, Project, ProjectIcon } from '@manor/contracts'
import { StyleSheet, View } from 'react-native'
import type { SharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { BotStack } from '@/components/BotStack'
import { AiBotHeadLookingIcon } from '@/components/customIcons'
import { Blobatar } from '@/components/Blobatar'
import { DM_BUTTON_TOP, DM_HEADER_HEIGHT, DmIdentity } from '@/components/DmIdentity'
import { EdgeScrim, SCRIM_REACH } from '@/components/EdgeScrim'
import { GlassIconButton } from '@/components/GlassIconButton'
import { GlassPressable } from '@/components/GlassPressable'
import { GlassGroup, GlassSurface } from '@/components/GlassSurface'
import { ProviderMark } from '@/components/ProviderMark'
import { ProjectBadge } from '@/components/ProjectBadge'
import { SessionsDotMark } from '@/components/SessionsDotMark'
import { Text } from '@/components/Text'
import { colors, fonts, spacing } from '@/theme'

/** The control row's height under the status bar, which the transcript pads for. A DM's is `DM_HEADER_HEIGHT`. */
export const CHAT_HEADER_HEIGHT = 60

interface ChatHeaderProps {
  /**
   * How far the transcript is scrolled, so its first message is clear of the fade while it
   * rests at the top. A DM's shorter fade ends above its first message and never moves.
   */
  scrollY?: SharedValue<number>
  title: string
  subtitle: string
  project?: Project
  /**
   * A project's curated thread (2026-10-10): the room's own icon and name are the
   * title, with no badge, since the badge would only repeat the name beside it.
   */
  projectThread?: boolean
  /** A Track: its theme's own pill, which leads to the project's thread. */
  track?: { icon: ProjectIcon; projectName: string; onProject: () => void }
  /** A Session: its title and the line under it stand on one glass pill between the round buttons. */
  session?: boolean
  /** The provider behind the line under the title, as its mark: a Single Session's, or nothing. */
  driver?: DriverName
  /** Who has a seat in the chat, most recent first. Empty until someone has spoken. */
  botIds: readonly string[]
  bots: BotConfig[]
  /** A view-only pair thread's two speakers, each face beside its own name in the title. */
  pair?: readonly BotConfig[]
  /** Absent on a phone limited to one DM: there is nowhere to go back to. */
  onBack?: () => void
  /** Absent in a view-only pair thread, where the faces identify speakers but expose no controls. */
  onBots?: () => void
  /** A Session's subagents; absent until there is one, which drops the button with it. DMs and project threads never pass it. */
  onSubagents?: () => void
  /** How many of them are working, as the dot on that button. */
  subagentsRunning?: number
  /** A project thread's Sessions, on their own screen: the Mac shows them beside the thread. */
  onSessions?: () => void
  /** What the project's Sessions are up to, as the dot on that button; null for nothing. */
  sessionsDot?: SessionsDot | null
  /** A project thread's settings, from its pill: the Mac's Edit project. */
  onProject?: () => void
  /** Settles an open Session, as the Mac's Settle; absent for a settled chat and anything that is not a Session. */
  onSettle?: () => void
  /**
   * A DM's one persona. Her face and name sit in the middle and open her overview, which
   * the chat slides up under them (`open`, with `progress` driving the slide); her files
   * sit on the right. Title, subtitle, role and driver are not drawn then.
   */
  dm?: {
    bot: BotConfig
    open: boolean
    progress: SharedValue<number>
    /** Absent on a phone limited to her DM: the overview edits her, which only the owner does. */
    onOverview?: () => void
    onCloseOverview: () => void
    onFiles: () => void
    /** She works, so her face plays the working loop. */
    working: boolean
    face: FaceState | undefined
    /** What she is doing, shown in place of her name while her turn runs. */
    status: DmStatus | undefined
    /** Opens her Face page from the overview. */
    onEdit: () => void
  }
}

/** The dot is a picture, so the button says the same in words; the base name stays the handle. */
function sessionsLabel(dot: SessionsDot | null): string {
  const base = 'Sessions of this project'
  if (dot === 'waiting') return `${base}, needs you`
  if (dot === 'finished') return `${base}, new result`
  if (dot === 'working') return `${base}, working`
  return base
}

/**
 * The chat's own header, drawn over the transcript rather than above it: back on the
 * left, the title with where the chat lives under it, and on the right the faces of
 * everyone in the room. The scrim behind it is what lets the transcript slide under
 * without going unread.
 */
export function ChatHeader({ title, subtitle, project, projectThread = false, track, session = false, driver, botIds: participants, bots, pair, onBack, onBots, onSubagents, subagentsRunning = 0, onSessions, sessionsDot = null, onProject, onSettle, dm, scrollY }: ChatHeaderProps) {
  // Only personas who still exist get a face; a room of deleted ones shows the bot mark.
  const botIds = knownBotIds(bots, participants)
  const threadMark = projectThread && project !== undefined ? project : undefined
  const insets = useSafeAreaInsets()
  const subagents = onSubagents === undefined ? null : (
    <View>
      <GlassIconButton accessibilityLabel={subagentsRunning === 0 ? 'Subagents' : `Subagents, ${subagentsRunning} running`} icon={AtomicPowerIcon} onPress={onSubagents} />
      {subagentsRunning === 0 ? null : <SessionsDotMark dot="working" />}
    </View>
  )

  // A project thread speaks as the room (2026-10-12): back to Sessions, the room's own
  // pill in the middle, which opens its settings, and its Sessions on the right. No
  // faces, as on the Mac, since the thread is persona-less. A Track is the same kind
  // of room under its own icon and title.
  if (threadMark !== undefined || track !== undefined) {
    return (
      <View pointerEvents="box-none" style={styles.host}>
        <EdgeScrim edge="top" height={insets.top + CHAT_HEADER_HEIGHT + SCRIM_REACH} scrollY={scrollY} />
        <View pointerEvents="box-none" style={[styles.row, { paddingTop: insets.top + 6 }]}>
          <GlassIconButton accessibilityLabel={track === undefined ? 'Back to Sessions' : 'Back'} icon={ArrowLeft01Icon} onPress={() => onBack?.()} />
          <View pointerEvents="box-none" style={styles.centre}>
            <GlassPressable
              accessibilityLabel={track === undefined ? `${threadMark?.name}, project settings` : `${title}, Track in ${track.projectName}`}
              {...(track === undefined ? {} : { accessibilityHint: 'Opens the project thread' })}
              disabled={track === undefined && onProject === undefined}
              fallbackStyle={styles.floatingFallback}
              hitSlop={6}
              onPress={track?.onProject ?? (() => onProject?.())}
              radius={22}
              style={styles.pill}
            >
              <View style={styles.projectPill}>
                {threadMark !== undefined
                  ? <ProjectMark color={threadMark.color} icon={threadMark.icon} letters={markLetters(threadMark)} size={18} src={threadMark.repoIconSrc} />
                  : track === undefined ? null : <HugeiconsIcon color={colors.muted} icon={projectIcon(track.icon)} size={18} strokeWidth={1.8} />}
                <Text numberOfLines={1} style={styles.pillName}>{threadMark?.name ?? title}</Text>
              </View>
            </GlassPressable>
          </View>
          <GlassGroup spacing={8} style={styles.cluster}>
            {subagents}
            {onSessions === undefined ? <View style={styles.round} /> : (
              <View>
                <GlassIconButton accessibilityLabel={sessionsLabel(sessionsDot)} icon={CheckListIcon} onPress={onSessions} />
                {sessionsDot === null ? null : <SessionsDotMark dot={sessionsDot} />}
              </View>
            )}
          </GlassGroup>
        </View>
      </View>
    )
  }

  // A DM is one persona (2026-12-04): her face large in the middle with her name on a
  // glass pill under it, back on the left and her files on the right, both centred
  // on the face. The face opens her overview, which slides up under it, so while that
  // shows the face stays and back closes the overview. The model stays on the composer's chip.
  if (dm !== undefined) {
    const { bot } = dm
    return (
      <View pointerEvents="box-none" style={styles.host}>
        {/* Half the reach: the pill has its own backing against what passes behind the name, so the fade only has to quiet the line beside it. */}
        <EdgeScrim edge="top" height={insets.top + DM_HEADER_HEIGHT + SCRIM_REACH / 2} />
        <View pointerEvents="box-none" style={[styles.dm, { marginTop: insets.top }]}>
          <DmIdentity bot={bot} face={dm.face} onEdit={dm.onEdit} open={dm.open} progress={dm.progress} status={dm.status} working={dm.working} {...(dm.open || dm.onOverview === undefined ? {} : { onPress: dm.onOverview })} />
          <View pointerEvents="box-none" style={styles.dmButtons}>
            {dm.open
              ? <GlassIconButton accessibilityLabel="Close overview" icon={Cancel01Icon} onPress={dm.onCloseOverview} />
              : onBack === undefined
                ? <View style={styles.dmButtonGap} />
                : <GlassIconButton accessibilityLabel="Back" icon={ArrowLeft01Icon} onPress={() => onBack?.()} />}
            <GlassIconButton accessibilityLabel="Library" icon={Files01Icon} onPress={dm.onFiles} />
          </View>
        </View>
      </View>
    )
  }

  // A Session's pill keeps the buttons' height, so its two lines grow only as far as it holds them.
  const capped = session ? { maxFontSizeMultiplier: 1.1 } : {}
  const titleLines = (
    <>
      <View style={styles.identity}>
        {pair === undefined ? <Text {...capped} numberOfLines={1} style={styles.title}>{title}</Text> : pair.map((member, index) => (
          <View key={member.id} style={styles.pairMember}>
            {index === 0 ? null : <HugeiconsIcon color={colors.dim} icon={ArrowLeftRightIcon} size={16} strokeWidth={1.8} />}
            <Blobatar color={member.color} name={member.name} shape={member.avatarShape} finish={member.avatarFinish} tone={member.avatarTone} size={22} src={member.avatar} />
            <Text numberOfLines={1} style={styles.title}>{member.name}</Text>
          </View>
        ))}
      </View>
      <View style={[styles.under, session && styles.underInPill]}>
        {project === undefined ? null : <ProjectBadge {...capped} name={project.name} icon={project.icon} color={project.color} iconSrc={project.repoIconSrc} letters={markLetters(project)} noProject={isHomeRoom(project.id)} style={[styles.projectBadge, session && styles.projectInPill]} />}
        {driver === undefined ? null : <ProviderMark driver={driver} size={12} />}
        <Text {...capped} numberOfLines={1} style={styles.subtitle}>{subtitle}</Text>
      </View>
    </>
  )

  return (
    <View pointerEvents="box-none" style={styles.host}>
      <EdgeScrim edge="top" height={insets.top + CHAT_HEADER_HEIGHT + SCRIM_REACH} scrollY={scrollY} />
      <View pointerEvents="box-none" style={[styles.row, { paddingTop: insets.top + 6 }]}>
        {onBack === undefined ? <View style={styles.dmButtonGap} /> : <GlassIconButton accessibilityLabel="Back" icon={ArrowLeft01Icon} onPress={() => onBack?.()} />}

        <View pointerEvents="none" style={styles.titles}>
          {session ? (
            <GlassSurface fallbackStyle={styles.floatingFallback} radius={22} style={styles.titlePill}>{titleLines}</GlassSurface>
          ) : titleLines}
        </View>

        <GlassGroup spacing={8} style={styles.cluster}>
          {pair !== undefined || (onBots === undefined && botIds.length === 0) ? null : onBots === undefined ? (
            <View style={styles.pairFaces}>
              <BotStack botIds={botIds} bots={bots} size={30} />
            </View>
          ) : (
            <GlassPressable
              accessibilityLabel="Bots in this chat"
              fallbackStyle={styles.floatingFallback}
              fill={botIds.length === 0}
              hitSlop={6}
              onPress={onBots}
              radius={22}
              style={botIds.length === 0 ? styles.round : styles.pill}
            >
              <View style={styles.pillInner}>
                {botIds.length === 0 ? (
                  <HugeiconsIcon color={colors.text} icon={AiBotHeadLookingIcon} size={21} strokeWidth={1.7} />
                ) : (
                  <BotStack botIds={botIds} bots={bots} size={30} />
                )}
              </View>
            </GlassPressable>
          )}
          {subagents}
          {onSettle === undefined ? null : <GlassIconButton accessibilityLabel={`Settle ${title}`} icon={CheckmarkCircle02Icon} onPress={onSettle} />}
        </GlassGroup>
      </View>

    </View>
  )
}

const styles = StyleSheet.create({
  host: { position: 'absolute', top: 0, right: 0, left: 0, zIndex: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg },
  round: { width: 44, height: 44 },
  pill: { height: 44 },
  pillInner: { height: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 7 },
  pairFaces: { height: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 7 },
  floatingFallback: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 16,
    elevation: 6,
  },
  titles: { flex: 1, minWidth: 0, gap: 3 },
  // As wide as its words, up to the room between the buttons; a longer title truncates.
  titlePill: { height: 44, maxWidth: '100%', alignSelf: 'flex-start', justifyContent: 'center', paddingHorizontal: spacing.lg },
  // Pulled up into the title's line height, so the two lines read about 4pt apart.
  underInPill: { marginTop: -2 },
  identity: { minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  pairMember: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  // On the line under the title, beside the runtime: a long project name leaves the runtime readable.
  projectBadge: { maxWidth: '45%' },
  // In a Session's pill it has no fill, which would run into the pill's curve, and a limit in
  // points, since the pill is as wide as its words and a share of that cuts a short name.
  projectInPill: { flexShrink: 1, maxWidth: 130, backgroundColor: 'transparent', paddingLeft: 0, paddingVertical: 0 },
  title: { flexShrink: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 17, fontWeight: '500', letterSpacing: -0.2 },
  under: { minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 5 },
  subtitle: { flexShrink: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 13 },
  cluster: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  centre: { flex: 1, minWidth: 0, alignItems: 'center' },
  projectPill: { height: 44, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg },
  pillName: { flexShrink: 1, color: colors.text, fontFamily: fonts.sansMedium, fontSize: 16, letterSpacing: -0.2 },
  dm: { height: DM_HEADER_HEIGHT },
  /** Holds back's place, so Library stays on the right. */
  dmButtonGap: { width: 44, height: 44 },
  dmButtons: { position: 'absolute', top: DM_BUTTON_TOP, right: 0, left: 0, flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: spacing.lg },
})
