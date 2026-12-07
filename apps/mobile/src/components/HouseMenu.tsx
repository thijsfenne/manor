import Clock01Icon from '@hugeicons/core-free-icons/Clock01Icon'
import Archive02Icon from '@hugeicons/core-free-icons/Archive02Icon'
import BookOpen01Icon from '@hugeicons/core-free-icons/BookOpen01Icon'
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import Unlink01Icon from '@hugeicons/core-free-icons/Unlink01Icon'
import PuzzleIcon from '@hugeicons/core-free-icons/PuzzleIcon'
import Search01Icon from '@hugeicons/core-free-icons/Search01Icon'
import {
  Clock01Icon as Clock01SolidIcon,
  Archive02Icon as Archive02SolidIcon,
  BookOpen01Icon as BookOpen01SolidIcon,
  CellsIcon as CellsSolidIcon,
  PuzzleIcon as PuzzleSolidIcon,
  Search01Icon as Search01SolidIcon,
} from '@manor/client-runtime/solid-icons'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react-native'
import { router, useNavigationContainerRef, type Href } from 'expo-router'
import { Alert, Pressable, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { hostName } from '@/lib/connection'
import { openTabActions, resetTab } from '@/lib/tabNavigation'
import { useConnection } from '@/providers/ConnectionProvider'
import { useWorkspaceActions, useWorkspaceSelector, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { AiBotHeadLookingIcon, AiBotHeadLookingSolidIcon } from '@/components/customIcons'
import { Text } from '@/components/Text'
import { colors, fonts, radius, spacing, squircle } from '@/theme'

export type HouseSection = 'inbox' | 'direct' | 'knowledge' | 'search' | 'routines' | 'plugins' | 'artifacts'

/** `tab` names the tab bar route a tab item switches to; a room opens by `href`. */
type Item = { key: HouseSection; label: string; icon: IconSvgElement; activeIcon: IconSvgElement; href: Href; tab?: string }

/**
 * A solid glyph takes no strokeWidth: the icon component would stroke every shape
 * in it, and that stroke closes the cut-outs (the Agents head lost its eyes).
 *
 * The four tabs first, in the tab bar's order, then the rooms that have no tab; the
 * solid glyph is worn only by the current one. Browser and Reminders are desktop
 * hosts, so the phone has no door for them.
 */
const ITEMS: Item[] = [
  { key: 'direct', label: 'Agents', icon: AiBotHeadLookingIcon, activeIcon: AiBotHeadLookingSolidIcon, href: '/', tab: '(agents)' },
  { key: 'inbox', label: 'Sessions', icon: CellsIcon, activeIcon: CellsSolidIcon, href: '/sessions', tab: '(sessions)' },
  { key: 'knowledge', label: 'Knowledge', icon: BookOpen01Icon, activeIcon: BookOpen01SolidIcon, href: '/knowledge', tab: '(knowledge)' },
  { key: 'search', label: 'Search', icon: Search01Icon, activeIcon: Search01SolidIcon, href: '/search', tab: '(search)' },
  { key: 'artifacts', label: 'Artifacts', icon: Archive02Icon, activeIcon: Archive02SolidIcon, href: '/artifacts' },
  { key: 'routines', label: 'Scheduled tasks', icon: Clock01Icon, activeIcon: Clock01SolidIcon, href: '/routines' },
  { key: 'plugins', label: 'Plugins', icon: PuzzleIcon, activeIcon: PuzzleSolidIcon, href: '/plugins' },
]

/**
 * What sits behind a room when the page slides aside: the house's rooms, the Mac
 * this phone is the remote for, and the way to forget that Mac again.
 */
export function HouseMenu({ active, onClose }: { active: HouseSection; onClose: () => void }) {
  const insets = useSafeAreaInsets()
  const connection = useConnection()
  const { forget } = useWorkspaceActions()
  const showArtifacts = useWorkspaceSelector((workspace) => workspace.artifacts.status !== 'none')
  // As on the Mac's rail, Artifacts exists only where its host does. Still unknown keeps
  // the row, so it does not blink away while the Mac answers. Knowledge is a tab and
  // always stays; without a vault it says so.
  const items = ITEMS.filter((item) => item.key !== 'artifacts' || showArtifacts)
  const status = useWorkspaceStatus()
  const navigation = useNavigationContainerRef()

  const pick = (item: Item) => {
    onClose()
    // A tab picked again still returns to its list, the way a second tap on the bar does.
    if (item.tab === undefined) {
      if (item.key !== active) openRoom(item.href, active)
    } else if (navigation.isReady()) {
      resetTab(item.tab)
      for (const action of openTabActions(navigation.getRootState(), item.tab)) navigation.dispatch(action)
    }
  }

  return (
    <View style={[styles.host, { paddingTop: insets.top + spacing.md, paddingBottom: Math.max(insets.bottom, spacing.lg) }]}>
      <View style={styles.head}>
        <Text style={styles.title}>Manor</Text>
        <View style={styles.hostRow}>
          <View style={[styles.dot, status === 'live' ? styles.dotLive : status === 'connecting' ? styles.dotConnecting : styles.dotOffline]} />
          <Text numberOfLines={1} style={styles.hostName}>{status === 'live' ? hostName() : status === 'connecting' ? 'Connecting…' : 'Offline'}</Text>
        </View>
      </View>

      <View style={styles.items}>
        {items.map((item) => {
          const selected = item.key === active
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              key={item.key}
              onPress={() => pick(item)}
              style={({ pressed }) => [styles.item, selected && styles.itemActive, pressed && styles.pressed]}
            >
              <HugeiconsIcon color={selected ? colors.text : colors.muted} icon={selected ? item.activeIcon : item.icon} size={21} strokeWidth={selected ? undefined : 1.7} />
              <Text style={[styles.label, selected && styles.labelActive]}>{item.label}</Text>
            </Pressable>
          )
        })}
      </View>

      <View style={styles.spacer} />

      {connection.devServer === null ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void forget()
            .then(() => router.replace('/'))
            .catch(() => Alert.alert(
              'Forgetting failed',
              'Manor could not forget this Mac safely. Check the connection to your Mac and try again.',
            ))}
          style={({ pressed }) => [styles.item, pressed && styles.pressed]}
        >
          <HugeiconsIcon color={colors.muted} icon={Unlink01Icon} size={21} strokeWidth={1.7} />
          <Text style={styles.label}>Forget this Mac</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** Rooms without a tab, which open inside the current tab's stack. */
const ROOMS = new Set<HouseSection>(['artifacts', 'routines', 'plugins'])

/**
 * A room opens on top of the current tab and hides the tab bar while it is up; picked from
 * another room it takes that room's place, because the way out of a room is this menu,
 * not a trail of rooms.
 */
function openRoom(href: Href, current: HouseSection) {
  if (ROOMS.has(current)) router.replace(href)
  else router.push(href)
}

const styles = StyleSheet.create({
  host: { flex: 1, paddingHorizontal: spacing.md },
  head: { gap: 4, paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.xl },
  title: { color: colors.text, fontFamily: fonts.display, fontSize: 28, letterSpacing: -0.6 },
  hostRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  dotLive: { backgroundColor: colors.ok },
  dotConnecting: { backgroundColor: colors.busy },
  dotOffline: { backgroundColor: colors.danger },
  hostName: { flexShrink: 1, color: colors.muted, fontFamily: fonts.sans, fontSize: 13 },
  items: { gap: 2 },
  item: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderRadius: radius.lg, ...squircle, paddingHorizontal: spacing.md },
  itemActive: { backgroundColor: colors.fill },
  label: { color: colors.muted, fontFamily: fonts.sans, fontSize: 17, fontWeight: '500' },
  labelActive: { color: colors.text },
  spacer: { flex: 1 },
  pressed: { opacity: 0.6 },
})
