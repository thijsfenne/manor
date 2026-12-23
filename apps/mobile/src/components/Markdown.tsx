import CheckmarkSquare02Icon from '@hugeicons/core-free-icons/CheckmarkSquare02Icon'
import BoxIcon from '@hugeicons/core-free-icons/BoxIcon'
import BubbleChatIcon from '@hugeicons/core-free-icons/BubbleChatIcon'
import CellsIcon from '@hugeicons/core-free-icons/CellsIcon'
import File01Icon from '@hugeicons/core-free-icons/File01Icon'
import Globe02Icon from '@hugeicons/core-free-icons/Globe02Icon'
import Image01Icon from '@hugeicons/core-free-icons/Image01Icon'
import MessageMultiple01Icon from '@hugeicons/core-free-icons/MessageMultiple01Icon'
import SquareIcon from '@hugeicons/core-free-icons/SquareIcon'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react-native'
import { faviconSource, imageRefSpans, isBareLink, markdownImageSource, mentionSpans, quoteExcerpt, quoteRefSpans, sessionRefSpans, VAULT_IMAGE_PATH, webLinkOrigin, type AgentConfig, type InlineQuote, type SessionMention, type SkillConfig } from '@manor/contracts'
import { personaOf, sameStructure } from '@manor/client-runtime/state'
import MaskedView from '@react-native-masked-view/masked-view'
import * as Clipboard from 'expo-clipboard'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import { createContext, Fragment, memo, useContext, useRef, useState, type ReactNode } from 'react'
import { Gesture, GestureDetector, type GestureType } from 'react-native-gesture-handler'
import { ActionSheetIOS, Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type ColorValue, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type TextStyle, type ViewStyle } from 'react-native'

import { ImageViewer } from '@/components/Attachments'
import { Blobatar } from '@/components/Blobatar'
import { useBubbleTint } from '@/components/bubbleTint'
import { webLinkLabel } from '@/components/linkLabel'
import { imageParts } from '@/components/markdownImageParts'
import { INLINE, noteLinkAt, splitRow } from '@/components/markdownSyntax'
import { sourceItemHref } from '@/components/sourceLinks'
import { Text } from '@/components/Text'
import { PagerSwipe } from '@/components/ThreadPager'
import { serverMediaUri } from '@/lib/connection'
import { useLinkTitle } from '@/lib/linkTitles'
import { noteImageWidth } from '@/lib/noteImages'
import { bubbleText, colors, fonts, radius, scrims, spacing, squircle } from '@/theme'

/** A note's `[[wikilinks]]`: which note a name means, or null to show its label alone, and how to open the one it found. */
export interface NoteLinks {
  resolve: (target: string) => string | null
  open: (path: string) => void
}

/** A chat's current repo listing: resolve a written path, then open it in Files. */
export interface RepoLinks {
  resolve: (href: string) => string | null
  open: (path: string) => void
}

/**
 * What a link in this text can reach. Without it every link is inert text, which is
 * what a chat reply's `[[brackets]]` and `../paths` are: nothing there knows what
 * they would point at.
 */
export interface MarkdownLinks {
  /** Follows a path relative to the file this text came from. */
  relative?: (href: string) => void
  notes?: NoteLinks
  repo?: RepoLinks
}

/**
 * What a persona said, rendered the way the Mac renders it and no further: headings,
 * bold, italic, code, links, lists, task boxes, quotes, fenced code and tables. Raw
 * HTML never renders: agent output is untrusted text. Resolved persona mentions read
 * as chips; destination pills belong to the user's sent bubble, not agent prose.
 */
export const Markdown = memo(function Markdown({
  text,
  agents,
  links,
  sent,
  size,
  sources,
  bleed = false,
  vaultImages = false,
  selectable = true,
}: {
  text: string
  agents: readonly AgentConfig[]
  links?: MarkdownLinks
  /** Only for a message the user wrote: their routing pills, and the long press that quotes it. */
  sent?: SentMessage
  /**
   * Off the reading size: `small` a step below, for a card that should not outweigh the
   * messages (a kickoff); `bubble` a step above, for the words in a DM bubble.
   */
  size?: ReadingSize
  /**
   * Whether web links read as sources (a Sources list takes site icons for bullets), as on
   * the Mac. On for a reply, off for a note and for what the user wrote themselves. In a
   * reply and a sent message a web link also carries its site's icon inline.
   */
  sources?: boolean
  /**
   * For text that sits straight on the chat page: a table wider than the column then
   * scrolls to the screen's own edges instead of stopping at the column's padding.
   */
  bleed?: boolean
  /**
   * For a Knowledge note whose picture embeds were rewritten to the vault's signed
   * links (`withVaultPictures`): a picture at `/media/vault/` then loads from the Mac
   * itself. Off for a message, which keeps refusing every relative path.
   */
  vaultImages?: boolean
  /**
   * Off where the text's own long press opens Manor's actions (a reply, a sent bubble that
   * quotes), so the system's selection menu never opens on top of them.
   */
  selectable?: boolean
}) {
  const citeSources = sources ?? sent === undefined
  const blocks = parseBlocks(text, links?.notes !== undefined)
  return (
    <InBubble.Provider value={size === 'bubble'}>
    <SentContext.Provider value={sent}>
      <Selectable.Provider value={selectable && sent?.onLongPress === undefined}>
        <CitesSources.Provider value={citeSources}>
          <VaultImages.Provider value={vaultImages}>
            <View style={styles.body}>
              {blocks.map((block, index) => <Block agents={agents} bleed={bleed} block={block} key={index} links={links} size={size} />)}
            </View>
          </VaultImages.Provider>
        </CitesSources.Provider>
      </Selectable.Provider>
    </SentContext.Provider>
    </InBubble.Provider>
  )
})

/**
 * What changes when the text is his own. The destination handles he picked read as
 * pills, as they did before the bubble learned markdown, and every line answers the
 * long press that quotes the message. The ink comes from the bubble's tint, read
 * where each line is drawn.
 */
export interface SentMessage {
  onLongPress?: () => void
  accessibilityHint?: string
  /** The message's own pictures, which its `[Image #n]` references open by index. */
  imageCount?: number
  onOpenImage?: (index: number) => void
  /** What its `[Quote #n]` references stand for: each is drawn as a pill with the opening words. */
  quotes?: readonly InlineQuote[]
  onOpenQuote?: (index: number) => void
  /** The Sessions its `[Session #n]` references name in a project thread: a pill with the title that opens it. */
  sessions?: readonly SessionMention[]
  onOpenSession?: (chatId: string) => void
  /** The skills a `$slug` in the text may name: a known one is drawn as a skill pill. */
  skills?: readonly SkillConfig[]
}

/** A reference in a sent message's text: a picture, a quote or a Session it carries, by number. */
interface SentRef {
  kind: 'image' | 'quote' | 'session'
  start: number
  end: number
  number: number
}

const EMPTY_SENT_REFS: SentRef[] = []

/** The `[Image #n]`, `[Quote #n]` and `[Session #n]` references in `text` that name something the message carries. */
function sentRefs(text: string, message: SentMessage | undefined): SentRef[] {
  if (message === undefined || !text.includes('[')) return EMPTY_SENT_REFS
  const imageCount = message.imageCount ?? 0
  const quoteCount = message.quotes?.length ?? 0
  const sessionCount = message.sessions?.length ?? 0
  if (imageCount === 0 && quoteCount === 0 && sessionCount === 0) return EMPTY_SENT_REFS
  const images = imageCount > 0 ? imageRefSpans(text, imageCount) : []
  const quotes = quoteCount > 0 ? quoteRefSpans(text, quoteCount) : []
  const sessions = sessionCount > 0 ? sessionRefSpans(text, sessionCount) : []
  if (images.length === 0 && quotes.length === 0 && sessions.length === 0) return EMPTY_SENT_REFS
  return [
    ...images.map((span): SentRef => ({ ...span, kind: 'image' })),
    ...quotes.map((span): SentRef => ({ ...span, kind: 'quote' })),
    ...sessions.map((span): SentRef => ({ ...span, kind: 'session' })),
  ].sort((a, b) => a.start - b.start)
}

const SentContext = createContext<SentMessage | undefined>(undefined)
/** Whether the lines are at the DM bubble size, where a pill takes that line's fit. */
const InBubble = createContext(false)
const Selectable = createContext(true)

/**
 * Props every top-level line carries: the bubble's ink, whether the system may select
 * it, a sent message's long press, and the wash a block surface (a code fence) sits on so the ink stays legible.
 */
function useLineProps(): {
  ink: TextStyle | undefined
  wash: ViewStyle | undefined
  press: { onLongPress?: () => void; accessibilityHint?: string; selectable: boolean }
} {
  const sent = useContext(SentContext)
  const tint = useBubbleTint()
  const selectable = useContext(Selectable)
  return {
    ink: tint === undefined ? undefined : { color: tint.ink },
    wash: tint === undefined ? undefined : { backgroundColor: tint.wash },
    press: sent === undefined ? { selectable } : {
      selectable,
      ...(sent.onLongPress === undefined ? {} : { onLongPress: sent.onLongPress }),
      ...(sent.accessibilityHint === undefined ? {} : { accessibilityHint: sent.accessibilityHint }),
    },
  }
}

type MdBlock =
  | { kind: 'paragraph'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: MdItem[] }
  | { kind: 'table'; header: string[]; align: MdAlign[]; rows: string[][] }
  | { kind: 'rule' }

/** `done` separates a task from a plain item: undefined is a bullet, a boolean is a box. */
interface MdItem {
  text: string
  depth: number
  done?: boolean
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const TASK = /^\[([ xX])\]\s+/

/**
 * Where a table begins: a row of cells with its divider under it. The divider is what
 * makes it a table rather than a line with pipes in it, so both lines are read before
 * the first is claimed, and a `---` divider carries pipes so it never reads as a rule.
 */
function tableStartsAt(lines: string[], index: number): boolean {
  const header = lines[index] ?? ''
  const divider = lines[index + 1] ?? ''
  if (!header.includes('|') || !divider.includes('|')) return false
  const cells = splitRow(divider, false)
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))
}

type MdAlign = 'left' | 'center' | 'right'

/** Which side a column hangs from, read off the colons in its divider cell. */
function alignOf(cell: string): MdAlign {
  if (cell.startsWith(':') && cell.endsWith(':')) return 'center'
  if (cell.endsWith(':')) return 'right'
  return 'left'
}

/**
 * True when the text holds a table or a fenced block, the blocks that scroll sideways.
 * A box that sizes to its content must not hold one: Yoga then gives that box and the
 * boxes around it heights far beyond their text, so a sent bubble's fill runs on below
 * its words and under the rows after it. Such a bubble takes its full width instead.
 */
export function scrollsSideways(text: string): boolean {
  if (!text.includes('```') && !text.includes('~~~') && !text.includes('|')) return false
  return parseBlocks(text).some((block) => block.kind === 'table' || block.kind === 'code')
}

/** `notes` is on where `[[wikilinks]]` are read, so a table keeps one whole in its cell. */
function parseBlocks(source: string, notes = false): MdBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MdBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') {
      index += 1
      continue
    }
    const fence = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(line)
    if (fence !== null) {
      const marker = fence[1] ?? '```'
      const body: string[] = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith(marker)) {
        body.push(lines[index] ?? '')
        index += 1
      }
      index += 1
      blocks.push({ kind: 'code', lang: fence[2] ?? '', text: body.join('\n') })
      continue
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading !== null) {
      blocks.push({ kind: 'heading', level: (heading[1] ?? '#').length, text: heading[2] ?? '' })
      index += 1
      continue
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ kind: 'rule' })
      index += 1
      continue
    }
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = []
      while (index < lines.length && /^\s{0,3}>/.test(lines[index] ?? '')) {
        body.push((lines[index] ?? '').replace(/^\s{0,3}>\s?/, ''))
        index += 1
      }
      blocks.push({ kind: 'quote', text: body.join('\n') })
      continue
    }
    if (tableStartsAt(lines, index)) {
      const header = splitRow(line, notes)
      const divider = splitRow(lines[index + 1] ?? '', false)
      const align = header.map((_, column) => alignOf(divider[column] ?? ''))
      index += 2
      const rows: string[][] = []
      while (index < lines.length && (lines[index] ?? '').includes('|')) {
        const cells = splitRow(lines[index] ?? '', notes)
        // Squared off against the header: a short row gets empty cells, a long one is
        // cut, so every column has exactly as many cells as there are rows.
        rows.push(Array.from({ length: header.length }, (_, column) => cells[column] ?? ''))
        index += 1
      }
      blocks.push({ kind: 'table', header, align, rows })
      continue
    }
    const item = LIST_ITEM.exec(line)
    if (item !== null) {
      const ordered = /\d/.test(item[2] ?? '')
      const start = ordered ? Number.parseInt(item[2] ?? '1', 10) || 1 : 1
      const items: MdItem[] = []
      while (index < lines.length) {
        const current = lines[index] ?? ''
        const match = LIST_ITEM.exec(current)
        if (match !== null && /\d/.test(match[2] ?? '') === ordered) {
          const text = match[3] ?? ''
          const task = TASK.exec(text)
          items.push({
            text: task === null ? text : text.slice(task[0].length),
            depth: Math.min(3, Math.floor((match[1] ?? '').length / 2)),
            ...(task === null ? {} : { done: task[1] !== ' ' }),
          })
          index += 1
          continue
        }
        // A wrapped continuation line belongs to the item above it.
        const last = items.at(-1)
        if (last !== undefined && current.trim() !== '' && /^\s+/.test(current) && match === null) {
          last.text += ` ${current.trim()}`
          index += 1
          continue
        }
        break
      }
      blocks.push({ kind: 'list', ordered, start, items })
      continue
    }
    const body: string[] = []
    while (index < lines.length) {
      const current = lines[index] ?? ''
      if (current.trim() === '' || /^\s*(`{3,}|~{3,})/.test(current) || /^\s{0,3}#{1,6}\s/.test(current) || /^\s{0,3}>/.test(current) || LIST_ITEM.test(current) || tableStartsAt(lines, index)) break
      body.push(current.trim())
      index += 1
    }
    blocks.push({ kind: 'paragraph', text: body.join('\n') })
  }
  return blocks
}

/**
 * Every step of a streamed reply parses the whole text into new blocks, so a block is
 * compared by what it says: only the ones the new words changed draw again.
 */
const Block = memo(function Block({
  block,
  agents,
  bleed,
  links,
  size: reading,
}: {
  block: MdBlock
  agents: readonly AgentConfig[]
  bleed: boolean
  links?: MarkdownLinks
  size: ReadingSize | undefined
}) {
  const { ink, press } = useLineProps()
  const cites = useContext(CitesSources)
  const size = reading === undefined ? undefined : READING[reading].body
  switch (block.kind) {
    case 'paragraph': {
      const parts = imageParts(block.text)
      if (parts === undefined) return <Text {...press} style={[styles.paragraph, size, ink]}><Inline agents={agents} links={links} text={block.text} /></Text>
      // A picture cannot sit inside a line of text here, so the paragraph breaks around it.
      return (
        <View style={styles.imageParagraph}>
          {parts.map((part, index) => part.kind === 'text'
            ? <Text {...press} key={index} style={[styles.paragraph, size, ink]}><Inline agents={agents} links={links} text={part.text} /></Text>
            : <MarkdownImage alt={part.alt} href={part.href} key={`${index}:${part.src}`} src={part.src} />)}
        </View>
      )
    }
    case 'heading':
      return (
        <Text {...press} style={[styles.paragraph, styles.heading, headingRank(block.level, reading), ink]}>
          <Inline agents={agents} links={links} text={block.text} />
        </Text>
      )
    case 'rule':
      return <View style={styles.rule} />
    case 'quote':
      return (
        <View style={styles.quote}>
          <Text {...press} style={[styles.paragraph, size, styles.quoteText, ink]}><Inline agents={agents} links={links} text={block.text} /></Text>
        </View>
      )
    case 'code':
      return <CodeBlock text={block.text} />
    case 'list':
      return (
        <View style={styles.list}>
          {block.items.map((item, index) => {
            // A bullet item that is only a web link is a source: its site's icon takes
            // the bullet's place and the link stays a plain link, as on the Mac.
            const source = !cites || block.ordered || item.done !== undefined ? undefined : sourceItemHref(item.text)
            return (
              <View key={index} style={{ paddingLeft: item.depth * MARK_WIDTH + MARK_ROOM }}>
                <View style={[styles.mark, { left: item.depth * MARK_WIDTH }]}>
                  {source !== undefined ? (
                    <View style={styles.sourceMark}>
                      <Favicon href={source} key={source} size={16} />
                    </View>
                  ) : item.done === undefined ? (
                    <Text style={[styles.marker, size, ink]}>{block.ordered ? `${block.start + index}.` : '•'}</Text>
                  ) : (
                    // A box where the bullet would be, never both, and it is drawn rather
                    // than pressed: ticking one is a write, and the phone reads the note.
                    <View style={styles.box}>
                      <HugeiconsIcon
                        color={item.done ? colors.ok : colors.dim}
                        icon={item.done ? CheckmarkSquare02Icon : SquareIcon}
                        size={16}
                        strokeWidth={1.8}
                      />
                    </View>
                  )}
                </View>
                <PlainLinks.Provider value={source !== undefined}>
                  <Text {...press} style={[styles.paragraph, size, ink]}><Inline agents={agents} links={links} text={item.text} /></Text>
                </PlainLinks.Provider>
              </View>
            )
          })}
        </View>
      )
    case 'table':
      return <Table agents={agents} bleed={bleed} block={block} links={links} />
  }
}, sameStructure)

/** How far in from a table's edge its hidden columns fade out. */
const TABLE_FADE = 36

/**
 * The swipe-to-reply gesture of the message a block sits in. A table wider than its
 * column scrolls sideways, so it holds this gesture back: a sideways swipe on the table
 * moves the table, and one anywhere else on the message still replies. Without it the
 * message's pan wins every horizontal touch over a native scroll view.
 */
export const ReplySwipe = createContext<GestureType | undefined>(undefined)

/**
 * The native gesture of a sideways scroller in a message. While it overflows it holds the
 * thread's page swipe back, and with `reply` the message's swipe to reply too, so a
 * sideways swipe on it scrolls it and one anywhere else still acts.
 */
function useSidewaysScroll(overflowing: boolean, reply: boolean) {
  const replyPan = useContext(ReplySwipe)
  const pagerPan = useContext(PagerSwipe)
  const scroll = Gesture.Native()
  const held = [reply ? replyPan : undefined, pagerPan].filter((pan) => pan !== undefined)
  if (overflowing && held.length > 0) scroll.blocksExternalGesture(...held)
  return scroll
}

/** A fenced block, which scrolls sideways when a line is wider than the column; a swipe to reply still wins on it. */
function CodeBlock({ text }: { text: string }) {
  const { ink, press, wash } = useLineProps()
  const widths = useRef({ content: 0, view: 0 })
  const [overflowing, setOverflowing] = useState(false)
  const measure = () => setOverflowing(widths.current.content > widths.current.view + 1)
  const scroll = useSidewaysScroll(overflowing, false)
  return (
    <GestureDetector gesture={scroll}>
      <ScrollView
        alwaysBounceHorizontal={false}
        contentContainerStyle={styles.codeInner}
        horizontal
        onContentSizeChange={(width) => { widths.current.content = width; measure() }}
        onLayout={(event: LayoutChangeEvent) => { widths.current.view = event.nativeEvent.layout.width; measure() }}
        showsHorizontalScrollIndicator={false}
        style={[styles.sidewaysScroll, styles.codeBlock, wash]}
      >
        <Text {...press} style={[styles.code, ink]}>{text}</Text>
      </ScrollView>
    </GestureDetector>
  )
}

/**
 * Columns rather than rows, so each one is as wide as its own widest cell without a
 * measuring pass, up to the cap, past which a cell wraps onto more lines rather than
 * being cut off; the rows stay level across the columns through `measure`. Narrower than the chat column it fills it, wider than it it scrolls sideways,
 * the way the Mac's `min-w-full` table does; the percentage only resolves against the
 * viewport from the content container, never from a child of it.
 *
 * With `bleed` the scroll area grows to the screen's edges and its content is padded
 * back to the text column, so a column slides out under the screen's side rather than
 * under an invisible line at the padding. A side with columns still hidden fades them
 * out, a mask over the scroll area rather than a colour laid on it, so the fade is the
 * page (or the bubble) whatever sits behind the table. A table that fits has no fade.
 */
function Table({
  block,
  agents,
  bleed,
  links,
}: {
  block: Extract<MdBlock, { kind: 'table' }>
  agents: readonly AgentConfig[]
  bleed: boolean
  links?: MarkdownLinks
}) {
  const { ink, press } = useLineProps()
  const screen = useWindowDimensions()
  const host = useRef<View>(null)
  const [inset, setInset] = useState({ left: 0, right: 0 })
  const [hidden, setHidden] = useState({ start: false, end: false })
  const metrics = useRef({ offset: 0, content: 0, view: 0 })
  const [rowHeights, setRowHeights] = useState<number[]>([])
  const natural = useRef<number[][]>([])
  const scroll = useSidewaysScroll(hidden.start || hidden.end, true)

  // A cell wraps, so the cells of a row sit in different columns at different heights.
  // Each reports the height its own words need, and the tallest sets the row for all of them.
  const measure = (row: number, column: number, height: number) => {
    let rowCols = natural.current[row]
    if (rowCols === undefined) {
      rowCols = []
      natural.current[row] = rowCols
    }
    rowCols[column] = height
    const next = Array.from({ length: block.rows.length + 1 }, (_, index) => (natural.current[index] ?? []).reduce((most, each) => Math.max(most, each), 0))
    setRowHeights((now) => (now.length === next.length && next.every((each, index) => Math.abs(each - (now[index] ?? 0)) < 0.5) ? now : next))
  }

  const settle = () => {
    const { offset, content, view } = metrics.current
    // The bounce past either end is not a column, and neither is the gutter that
    // aligns the first and last one with the text, so only a column cut off by the
    // screen's side counts as hidden.
    const reach = Math.max(content - view, 0)
    const at = Math.min(Math.max(offset, 0), reach)
    const start = at > inset.left + 1
    const end = reach - at > inset.right + 1
    setHidden((now) => (now.start === start && now.end === end ? now : { start, end }))
  }
  // How far the text column sits in from each side of the screen, measured where it is
  // drawn rather than assumed, so the table follows whatever padding the screen has.
  const onHostLayout = () => {
    if (!bleed) return
    host.current?.measureInWindow((x, _y, width) => {
      const left = Math.max(0, Math.round(x))
      const right = Math.max(0, Math.round(screen.width - x - width))
      setInset((now) => (now.left === left && now.right === right ? now : { left, right }))
    })
  }

  return (
    <View onLayout={onHostLayout} ref={host}>
      <MaskedView
        maskElement={
          <View style={styles.tableMask}>
            <LinearGradient
              colors={[hidden.start ? scrims.dark.maskClear : scrims.dark.mask, scrims.dark.mask]}
              end={{ x: 1, y: 0 }}
              start={{ x: 0, y: 0 }}
              style={styles.tableFade}
            />
            <View style={styles.tableMaskBody} />
            <LinearGradient
              colors={[scrims.dark.mask, hidden.end ? scrims.dark.maskClear : scrims.dark.mask]}
              end={{ x: 1, y: 0 }}
              start={{ x: 0, y: 0 }}
              style={styles.tableFade}
            />
          </View>
        }
        style={{ marginLeft: -inset.left, marginRight: -inset.right }}
      >
        <GestureDetector gesture={scroll}>
        <ScrollView
          alwaysBounceHorizontal={false}
          contentContainerStyle={[styles.table, { paddingLeft: inset.left, paddingRight: inset.right }]}
          horizontal
          onContentSizeChange={(width) => { metrics.current.content = width; settle() }}
          onLayout={(event: LayoutChangeEvent) => { metrics.current.view = event.nativeEvent.layout.width; settle() }}
          onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => { metrics.current.offset = event.nativeEvent.contentOffset.x; settle() }}
          scrollEventThrottle={16}
          showsHorizontalScrollIndicator={false}
          style={styles.sidewaysScroll}
        >
          {block.header.map((title, column) => {
            const side = { textAlign: block.align[column] ?? 'left' } as const
            const cell = (row: number, text: string) => (
              <View key={row} style={[row === 0 ? styles.headBox : styles.cellBox, { minHeight: rowHeights[row] === undefined ? undefined : rowHeights[row] + (row === 0 ? 1 : StyleSheet.hairlineWidth) }]}>
                <Text {...press} onLayout={(event: LayoutChangeEvent) => measure(row, column, event.nativeEvent.layout.height)} style={[styles.cell, row === 0 && styles.headCell, side, ink]}>
                  <Inline agents={agents} links={links} text={text} />
                </Text>
              </View>
            )
            return (
              <View key={column} style={styles.column}>
                {cell(0, title)}
                {block.rows.map((row, index) => cell(index + 1, row[column] ?? ''))}
              </View>
            )
          })}
        </ScrollView>
        </GestureDetector>
      </MaskedView>
    </View>
  )
}

/**
 * How far a heading sits above the reading size. Rank 3 and 4 share a step, and the
 * last two fall below the body in the muted colour rather than climbing further: six
 * ranks cannot be told apart by a point of size each, and a chat rarely goes past two.
 */
function headingRank(level: number, reading: ReadingSize | undefined): TextStyle {
  const steps = reading === undefined ? styles : READING[reading]
  if (level <= 1) return steps.h1
  if (level === 2) return steps.h2
  if (level <= 4) return steps.h3
  return styles.h5
}

/** The schemes a tap may hand to the system; anything else stays inert text. */
const EXTERNAL_LINK = /^(https?:\/\/|mailto:|tel:|sms:)/i
/** The tallest a picture in a message may stand, and the room it holds while it loads. */
const IMAGE_CAP = 280
const IMAGE_LOADING_WIDTH = 360
/** The page's side padding plus a sent bubble's own, both sides. */
const IMAGE_INSET = 2 * spacing.lg + 2 * (spacing.md + 2)
/** A note's picture while it loads and its own size is unknown: the height it holds. */
const VAULT_LOADING_HEIGHT = 200

/** True inside a Knowledge note, where `/media/vault/` links are the Mac's own pictures. */
const VaultImages = createContext(false)

/**
 * A picture written into a message. A remote one comes through the Mac, which fetches it
 * for the phone. While it loads it holds the cap's height, so a photo lands without moving
 * the text under it; a press opens the viewer, or follows the link the picture sits in.
 * One that cannot be shown reads as a link with its alt text.
 */
function MarkdownImage({ alt, src, href: link }: { alt: string; src: string; href?: string }) {
  const href = link !== undefined && EXTERNAL_LINK.test(link) ? link : undefined
  const [failed, setFailed] = useState(false)
  const [natural, setNatural] = useState<{ width: number; height: number }>()
  const [open, setOpen] = useState(false)
  const screen = useWindowDimensions()
  const { ink } = useLineProps()
  const inNote = useContext(VaultImages)
  const [column, setColumn] = useState<number>()
  // A note's picture is read off its signed link: shown straight from the Mac, at the
  // width its embed stored, and never wider than the column.
  const vault = inNote && src.startsWith(VAULT_IMAGE_PATH) ? noteImageWidth(src) : undefined
  const source = vault === undefined ? markdownImageSource(src) : vault.src
  const uri = source === undefined ? undefined : source.startsWith('data:') ? source : serverMediaUri(source)
  if (uri === undefined || failed) {
    const target = href ?? (/^https?:\/\//i.test(src) ? src : undefined)
    const label = alt === '' ? target ?? '' : alt
    if (label === '') return null
    return target === undefined
      ? <Text style={[styles.paragraph, ink]}>{label}</Text>
      : <Text style={[styles.paragraph, ink]}><ExternalLink href={target} label={label} /></Text>
  }
  // Sized from the picture and the window rather than from the parent: a sent bubble is
  // only as wide as its content, so its width says nothing until the picture claims one.
  // The window budget is what fits inside the narrowest bubble, a sent one.
  const widest = screen.width * 0.86 - IMAGE_INSET
  const frame = vault !== undefined
    ? noteFrame(natural, vault.width, column ?? screen.width - 2 * spacing.lg)
    : natural === undefined
    ? { width: Math.min(IMAGE_LOADING_WIDTH, widest), height: IMAGE_CAP }
    : (() => {
        const scale = Math.min(1, IMAGE_CAP / natural.height, widest / natural.width)
        return { width: natural.width * scale, height: natural.height * scale }
      })()
  return (
    <View onLayout={vault === undefined ? undefined : (event: LayoutChangeEvent) => setColumn(event.nativeEvent.layout.width)} style={styles.imageRoom}>
      <Pressable
        accessibilityHint={href === undefined ? 'Opens the image' : 'Opens the link'}
        accessibilityLabel={alt === '' ? 'Image' : alt}
        accessibilityRole={href === undefined ? 'imagebutton' : 'link'}
        onPress={() => (href === undefined ? setOpen(true) : void Linking.openURL(href))}
        style={({ pressed }) => [styles.image, frame, pressed && styles.imagePressed]}
      >
        <Image
          accessibilityIgnoresInvertColors
          contentFit="contain"
          onError={() => setFailed(true)}
          onLoad={({ source: { width, height } }) => {
            if (width > 0 && height > 0) setNatural({ width, height })
          }}
          source={{ uri }}
          style={StyleSheet.absoluteFill}
        />
      </Pressable>
      {open ? <ImageViewer images={[{ name: alt === '' ? 'Image' : alt, src: uri }]} initialIndex={0} onClose={() => setOpen(false)} /> : null}
    </View>
  )
}

/**
 * A note picture's box: the stored width, else its own width, held to the column, with the
 * picture's ratio. Before it loads the box is as wide as it will be and holds a fixed height.
 */
function noteFrame(natural: { width: number; height: number } | undefined, stored: number | undefined, column: number) {
  if (natural === undefined) return { width: Math.min(stored ?? column, column), height: VAULT_LOADING_HEIGHT }
  const width = Math.min(stored ?? natural.width, column)
  return { width, height: (width * natural.height) / natural.width }
}

/** False for text that cites nothing: a note, or a message the user wrote. Neither turns a list into Sources. */
const CitesSources = createContext(true)
/** True inside a Sources list item, whose link needs no icon beside the one in the bullet's place. */
const PlainLinks = createContext(false)

/**
 * A site's icon, fetched by the Mac so no third party is asked. It holds its square while
 * loading, and a site without one shows a neutral globe instead of a broken picture.
 */
function Favicon({ href, size, color = colors.dim }: { href: string; size: number; color?: ColorValue }) {
  const [failed, setFailed] = useState(false)
  const source = faviconSource(href)
  const uri = source === undefined ? undefined : serverMediaUri(source)
  const box = { width: size, height: size }
  if (uri === undefined || failed) return <HugeiconsIcon color={color} icon={Globe02Icon} size={size} strokeWidth={1.8} />
  return <Image accessibilityIgnoresInvertColors contentFit="contain" onError={() => setFailed(true)} source={{ uri }} style={[box, styles.favicon]} />
}

/** A link's colour, taking a tinted bubble's ink the way every other link in it does. */
function useLinkStyle(): TextStyle[] {
  const tint = useBubbleTint()
  return tint === undefined ? [styles.link] : [styles.link, { color: tint.ink }]
}

/** What a long press on a link offers, with the whole address to read first. */
function showLinkActions(url: string) {
  const open = () => void Linking.openURL(url)
  const copy = () => void Clipboard.setStringAsync(url)
  if (Platform.OS !== 'ios') {
    Alert.alert(url, undefined, [{ text: 'Open link', onPress: open }, { text: 'Copy link', onPress: copy }, { text: 'Cancel', style: 'cancel' }])
    return
  }
  ActionSheetIOS.showActionSheetWithOptions({ title: url, options: ['Open link', 'Copy link', 'Cancel'], cancelButtonIndex: 2 }, (index) => {
    if (index === 0) open()
    else if (index === 1) copy()
  })
}

/**
 * A link that leaves the app, as words in the sentence. A web link in a chat takes the
 * site's icon and no underline, and a bare one its page's title; a note's stays as written.
 * Its long press is the innermost, so it wins over the message's own.
 */
function ExternalLink({ href, label }: { href: string; label: string }) {
  const tint = useBubbleTint()
  const inBubble = useContext(InBubble)
  const sent = useContext(SentContext) !== undefined
  const cites = useContext(CitesSources)
  const sourceItem = useContext(PlainLinks)
  const linkStyle = useLinkStyle()
  const web = (cites || sent) && webLinkOrigin(href) !== undefined
  const title = useLinkTitle(web && isBareLink(href, label) ? href : undefined)
  const shown = web ? webLinkLabel(href, label, title) : label
  return (
    <Text
      accessibilityHint={href}
      accessibilityLabel={shown}
      accessibilityRole="link"
      onLongPress={() => showLinkActions(href)}
      onPress={() => void Linking.openURL(href)}
      style={web ? [styles.webLink, tint && styles.inkLink, tint && { color: tint.ink }] : linkStyle}
    >
      {web && !sourceItem ? (
        <>
          <ChipGlyph size={inBubble ? 14 : 12}><Favicon color={tint?.ink ?? colors.busy} href={href} key={href} size={inBubble ? 14 : 12} /></ChipGlyph>
          {/* A narrow no-break space: the gap a margin on an inline view does not give, and the
              icon never ends a line without its words. */}
          {'\u202f'}
        </>
      ) : null}
      {shown}
    </Text>
  )
}

/** Every branch of `INLINE` contains at least one of these characters. */
const INLINE_TRIGGER = /[*_`[~:]/

const agentsByNameCache = new WeakMap<readonly AgentConfig[], Map<string, AgentConfig>>()
function agentsByName(agents: readonly AgentConfig[]): Map<string, AgentConfig> {
  let map = agentsByNameCache.get(agents)
  if (map === undefined) {
    map = new Map()
    for (let i = 0; i < agents.length; i += 1) {
      const agent = agents[i]
      if (agent !== undefined) map.set(agent.name.toLowerCase(), agent)
    }
    agentsByNameCache.set(agents, map)
  }
  return map
}

const skillsByIdCache = new WeakMap<readonly SkillConfig[], Map<string, SkillConfig>>()
function skillsById(skills: readonly SkillConfig[]): Map<string, SkillConfig> {
  let map = skillsByIdCache.get(skills)
  if (map === undefined) {
    map = new Map()
    for (let i = 0; i < skills.length; i += 1) {
      const skill = skills[i]
      if (skill !== undefined) map.set(skill.id, skill)
    }
    skillsByIdCache.set(skills, map)
  }
  return map
}

/** Emphasis, code, links, wikilinks and mentions inside one run of text, nested one level. */
function Inline({
  text,
  agents,
  style,
  links,
}: {
  text: string
  agents: readonly AgentConfig[]
  style?: TextStyle
  links?: MarkdownLinks
}): ReactNode {
  // In a tinted bubble code and links take its ink and wash, as its chips do; their
  // page colours sat on the fill at whatever contrast they happened to get.
  const tint = useBubbleTint()
  const message = useContext(SentContext)
  if (!INLINE_TRIGGER.test(text)) return <Mentions agents={agents} text={text} />
  // Code too long for a pill follows the pills' colours: the tint, blue in his grey bubble.
  const codeStyle = tint !== undefined
    ? [styles.inlineCode, { color: tint.ink, backgroundColor: tint.wash }]
    : message === undefined ? styles.inlineCode : [styles.inlineCode, styles.inlineCodeBlue]
  const linkStyle = tint === undefined ? styles.link : [styles.link, { color: tint.ink }]
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0
    const noteLink = match[11] === undefined || links?.notes === undefined ? null : noteLinkAt(text, at, match[11])
    const from = noteLink?.from ?? at
    if (from > last) out.push(<Mentions agents={agents} key={`t${last}`} text={text.slice(last, from)} />)
    const key = `m${at}`
    // His picture reference right before `(detail)` is still the reference, not a link
    // label; what follows it is read again as ordinary inline text.
    const reference = match[5] === undefined ? '' : `[${match[5]}]`
    if (reference !== '' && sentRefs(reference, message)[0]?.end === reference.length) {
      out.push(<Mentions agents={agents} key={key} text={reference} />)
      out.push(<Inline agents={agents} key={`r${at}`} links={links} {...(style === undefined ? {} : { style })} text={text.slice(at + reference.length)} />)
      last = text.length
      break
    }
    if (match[2] !== undefined || match[3] !== undefined) {
      out.push(<Text key={key} style={[styles.bold, style]}><Inline agents={agents} links={links} text={match[2] ?? match[3] ?? ''} /></Text>)
    } else if (match[4] !== undefined) {
      // A file path is a pill with only its name, as on the Mac, and opens the file when this
      // chat's repo holds it. Other short code is a pill too; longer code stays text so it can wrap.
      const file = filePathName(match[4])
      const repo = links?.repo
      const repoPath = file === null ? null : repo?.resolve(match[4].replace(LINE_SUFFIX, '')) ?? null
      out.push(file !== null
        ? <InlinePill key={key} label={file} title={match[4]} tone="file" {...(repoPath === null || repo === undefined ? {} : { onPress: () => repo.open(repoPath) })} />
        : match[4].length <= CODE_PILL_CHARS
          ? <InlinePill key={key} label={match[4]} tone="code" />
          : <Text key={key} style={codeStyle}>{match[4]}</Text>)
    } else if (match[5] !== undefined && match[6] !== undefined) {
      const href = match[6]
      const external = EXTERNAL_LINK.test(href)
      const relative = !href.startsWith('/') && !href.startsWith('#') && !href.startsWith('?') && !/^[a-z][a-z\d+.-]*:/i.test(href)
      const follow = links?.relative
      const repo = links?.repo
      const repoPath = repo?.resolve(href) ?? null
      const open = repoPath !== null && repo !== undefined
        ? () => repo.open(repoPath)
        : relative && follow !== undefined
          ? () => follow(href)
          : undefined
      // A local destination the current repo does not hold is still authored as a
      // labelled link. Show that compact label, never its machine-specific path.
      out.push(repoPath === null && external
        ? <ExternalLink href={href} key={key} label={match[5]} />
        : open === undefined
          ? <Fragment key={key}>{match[5]}</Fragment>
          : <Text accessibilityRole="link" key={key} onPress={open} style={linkStyle}>{match[5]}</Text>)
    } else if (match[7] !== undefined) {
      out.push(<Text key={key} style={styles.strike}><Inline agents={agents} links={links} text={match[7]} /></Text>)
    } else if (match[8] !== undefined || match[9] !== undefined) {
      out.push(<Text key={key} style={styles.italic}><Inline agents={agents} links={links} text={match[8] ?? match[9] ?? ''} /></Text>)
    } else if (match[10] !== undefined) {
      // Punctuation right after a bare address closes the sentence, not the address, as on the Mac.
      const url = match[10].replace(/[.,:;!?*_~]+$/, '')
      out.push(<ExternalLink href={url} key={key} label={url} />)
      if (url.length < match[10].length) out.push(<Fragment key={`${key}p`}>{match[10].slice(url.length)}</Fragment>)
    } else if (match[12] !== undefined || match[15] !== undefined) {
      const linked = match[12] !== undefined
      const alt = (linked ? match[12] : match[15]) ?? ''
      const src = (linked ? match[13] : match[16]) ?? ''
      const target = linked ? (EXTERNAL_LINK.test(match[14] ?? '') ? match[14] : undefined) : /^https?:\/\//i.test(src) ? src : undefined
      const label = alt === '' ? target ?? '' : alt
      out.push(target === undefined
        ? <Fragment key={key}>{label}</Fragment>
        : <ExternalLink href={target} key={key} label={label} />)
    } else if (match[11] !== undefined) {
      // A note's own link syntax. Outside a note the brackets stay the characters they are;
      // in one, a link that points at nothing reads as its label.
      const notes = links?.notes
      const path = notes === undefined || noteLink === null ? null : notes.resolve(noteLink.target)
      out.push(notes === undefined || noteLink === null
        ? <Fragment key={key}>{match[0]}</Fragment>
        : path === null
          ? <Fragment key={key}>{noteLink.label}</Fragment>
          : <Text accessibilityRole="link" key={key} onPress={() => notes.open(path)} style={linkStyle}>{noteLink.label}</Text>)
    }
    last = at + match[0].length
  }
  if (last < text.length) out.push(<Mentions agents={agents} key={`t${last}`} text={text.slice(last)} />)
  return <Fragment>{out}</Fragment>
}

/**
 * Plain text with every resolved persona mention drawn in her colour. In a sent message
 * the personas and destinations he picked are pills; in agent prose destinations stay words.
 */
function Mentions({ text, agents }: { text: string; agents: readonly AgentConfig[] }): ReactNode {
  const message = useContext(SentContext)
  const sent = message !== undefined
  const tint = useBubbleTint()
  const hasAt = text.includes('@')
  const hasDollar = text.includes('$')
  const hasBracket = text.includes('[')
  if (!hasAt && !hasDollar && !hasBracket) return text
  // His `[Image #n]`, `[Quote #n]` and `[Session #n]` references read as pills: an image
  // opens the picture it names, a quote the words it holds, a Session that Session.
  const refs = hasBracket ? sentRefs(text, message) : EMPTY_SENT_REFS
  if (refs.length > 0) {
    const parts: ReactNode[] = []
    let at = 0
    for (const ref of refs) {
      if (ref.start > at) parts.push(<Mentions agents={agents} key={`t${at}`} text={text.slice(at, ref.start)} />)
      const quote = ref.kind === 'quote' ? message?.quotes?.[ref.number - 1] : undefined
      const session = ref.kind === 'session' ? message?.sessions?.[ref.number - 1] : undefined
      const openSession = message?.onOpenSession
      const open = ref.kind === 'image' ? message?.onOpenImage : message?.onOpenQuote
      parts.push(
        session !== undefined ? (
          <InlinePill
            key={`${ref.kind}${ref.start}`}
            label={session.title}
            tone="carried"
            icon={CellsIcon}
            {...(openSession === undefined ? {} : { onPress: () => openSession(session.chatId) })}
          />
        ) : (
          <InlinePill
            key={`${ref.kind}${ref.start}`}
            label={quote === undefined ? `Image #${ref.number}` : quoteExcerpt(quote)}
            tone="carried"
            icon={quote === undefined ? Image01Icon : BubbleChatIcon}
            {...(open === undefined ? {} : { onPress: () => open(ref.number - 1) })}
          />
        ),
      )
      at = ref.end
    }
    if (at < text.length) parts.push(<Mentions agents={agents} key={`t${at}`} text={text.slice(at)} />)
    return <Fragment>{parts}</Fragment>
  }
  if (!hasAt && !hasDollar) return text
  const byName = agentsByName(agents)
  const destination = (handle: string) => sent && (handle === 'browser' || handle === 'work')
  const spans: { start: number; handle: string; skill?: SkillConfig }[] = [
    ...(hasAt ? mentionSpans(text).filter((span) => byName.has(span.handle.toLowerCase()) || destination(span.handle.toLowerCase())) : []),
    ...(hasDollar ? skillSpans(text, message?.skills ?? []) : []),
  ]
  if (spans.length === 0) return text
  if (spans.length > 1) spans.sort((a, b) => a.start - b.start)
  const out: ReactNode[] = []
  let last = 0
  for (const span of spans) {
    if (span.start < last) continue
    const handle = span.handle.toLowerCase()
    if (span.start > last) out.push(text.slice(last, span.start))
    const agent = byName.get(handle)
    if (span.skill !== undefined) {
      out.push(<InlinePill key={span.start} label={span.skill.name} title={span.skill.description} tone="skill" />)
    } else if (agent !== undefined && sent) {
      out.push(<AgentPill agent={agent} key={span.start} />)
    } else if (agent !== undefined) {
      const persona = personaOf([...agents], agent.id)
      out.push(<Text key={span.start} style={[styles.mention, { color: tint?.ink ?? persona.color }]}>@{agent.name}</Text>)
    } else {
      out.push(<InlinePill key={span.start} label={handle === 'browser' ? 'Browser' : 'Sessions'} tone="chip" icon={handle === 'browser' ? Globe02Icon : MessageMultiple01Icon} />)
    }
    last = span.start + 1 + span.handle.length
  }
  if (last < text.length) out.push(text.slice(last))
  return <Fragment>{out}</Fragment>
}

/** A `$slug` at a word start, as the Mac's composer and sent bubble read it. */
const SKILL_TOKEN = /(?<![\p{L}\p{N}_-])\$(\S+)/gu
const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]+$/

/** The `$slug` tokens in `text` that name one of `skills`; any other `$word` stays text. */
function skillSpans(text: string, skills: readonly SkillConfig[]) {
  if (skills.length === 0 || !text.includes('$')) return []
  const byId = skillsById(skills)
  return [...text.matchAll(SKILL_TOKEN)].flatMap((match) => {
    const handle = (match[1] ?? '').replace(TRAILING_PUNCTUATION, '')
    const skill = byId.get(handle.toLowerCase())
    return skill === undefined ? [] : [{ start: match.index, handle, skill }]
  })
}

/** Inline code up to this length fits one pill line; longer code stays wrapping text. */
const CODE_PILL_CHARS = 24
/**
 * A path with at least one folder and a file name with an extension, optionally `:line` or
 * `:from-to`. Every named segment holds a letter and no glob or `=` is allowed, so `1/2.5`,
 * a `--flag=a/b.json` and a glob stay code instead of losing everything before the last slash.
 */
const FILE_PATH = /^(?:~|\.{1,2}|[\w@.-]*[A-Za-z_][\w@.-]*)?(?:\/[\w@.-]*[A-Za-z_][\w@.-]*)*\/([\w@.-]*[A-Za-z_][\w@.-]*\.[A-Za-z0-9]+(?::\d+(?:-\d+)?)?)$/
const LINE_SUFFIX = /:\d+(?:-\d+)?$/

/** The name a file path pill shows, or null when the code is not a file path. */
function filePathName(code: string): string | null {
  return FILE_PATH.exec(code)?.[1] ?? null
}

/**
 * A chip inside a sentence. Short code (`code`) keeps its rounded fill, as code does in prose.
 * Every other tone is its icon and its words in one colour with no fill, as on the Mac: a file
 * path by its name (`file`), a destination handle (`chip`), a picture, quote or Session the
 * message carries (`carried`), all blue, or a skill (`skill`, purple). On a tinted bubble the
 * colour is the bubble's ink, so it keeps contrast on any face or project colour.
 */
function InlinePill({ label, title = label, tone, icon, onPress }: {
  label: string
  /** The whole thing the pill stands for, for VoiceOver, when the label is cut down. */
  title?: string
  tone: 'code' | 'chip' | 'carried' | 'file' | 'skill'
  icon?: IconSvgElement
  onPress?: () => void
}) {
  const tint = useBubbleTint()
  const inBubble = useContext(InBubble)
  // Short code in his own grey bubble reads blue on a blue wash, like longer code there.
  const sent = useContext(SentContext) !== undefined
  const blueCode = tint === undefined && sent
  const code = tone === 'code'
  const color = tint?.ink ?? (code ? (blueCode ? colors.busy : colors.text) : tone === 'skill' ? colors.skill : colors.busy)
  const shown = icon ?? (tone === 'file' ? File01Icon : tone === 'skill' ? BoxIcon : undefined)
  if (!code) {
    // Nested text rather than an inline view: the words take the sentence's own size and
    // baseline, and only the glyph is a view.
    return (
      <Text
        accessibilityLabel={title}
        {...(onPress === undefined ? {} : { accessibilityRole: 'link' as const, onPress })}
        style={[styles.linkPillText, { color }]}
      >
        {shown === undefined ? null : <ChipGlyph size={inBubble ? 16 : 13}><HugeiconsIcon color={color} icon={shown} size={inBubble ? 16 : 13} strokeWidth={1.8} /></ChipGlyph>}
        {label}
      </Text>
    )
  }
  const box = [styles.pill, inBubble && styles.pillInBubble, styles.codePill, blueCode && styles.inlineCodeBlue, tint && { backgroundColor: tint.wash }]
  const text = <Text numberOfLines={1} style={[styles.pillText, styles.codePillText, { color }]}>{label}</Text>
  if (onPress === undefined) return <View accessibilityLabel={title} style={box}>{text}</View>
  return (
    <Pressable
      accessibilityLabel={title}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [...box, pressed && styles.pillPressed]}
    >
      {text}
    </Pressable>
  )
}

/**
 * A persona he named in his own message: her face and name in her colour, no fill, as the
 * Mac draws it. Inside a tinted bubble the name takes that bubble's ink instead.
 */
function AgentPill({ agent }: { agent: AgentConfig }) {
  const tint = useBubbleTint()
  const inBubble = useContext(InBubble)
  return (
    <Text accessibilityLabel={`@${agent.name}`} style={[styles.linkPillText, { color: tint?.ink ?? agent.color }]}>
      <ChipGlyph size={inBubble ? 17 : 14}>
        <Blobatar color={agent.color} name={agent.name} shape={agent.avatarShape} size={inBubble ? 17 : 14} src={agent.avatar} finish={agent.avatarFinish} tone={agent.avatarTone} />
      </ChipGlyph>
      {agent.name}
    </Text>
  )
}

/**
 * How far above an inline view's resting bottom a glyph's middle sits, in body and bubble
 * text alike (both on a 25 point line), measured on the Simulator: between the middle of the
 * capitals and of the small letters, so it reads centred beside a word of either. iOS rests
 * the view on the line's foot, below the baseline, so a fixed lift put small glyphs too high.
 */
const GLYPH_MIDDLE = 8.4

/** The glyph or face in front of a chip's words, centred on the words, with a narrow gap before them. */
function ChipGlyph({ size, children }: { size: number; children: ReactNode }) {
  return <View style={[styles.chipGlyph, { transform: [{ translateY: size / 2 - GLYPH_MIDDLE }] }]}>{children}</View>
}

type ReadingSize = 'small' | 'bubble'

/** A list mark's column, which is also one step of nesting. */
const MARK_WIDTH = 18
/** The indent a list item's text starts at: the mark's column and the gap after it. */
const MARK_ROOM = MARK_WIDTH + spacing.sm

/** The other reading sizes, each with its headings the same steps above its body. */
const READING = {
  small: StyleSheet.create({
    body: { fontSize: 15, lineHeight: 22 },
    h1: { fontSize: 19, lineHeight: 25 },
    h2: { fontSize: 17, lineHeight: 23 },
    h3: { fontSize: 16, lineHeight: 22 },
  }),
  bubble: StyleSheet.create({
    body: bubbleText,
    h1: { fontSize: 23, lineHeight: 29 },
    h2: { fontSize: 21, lineHeight: 27 },
    h3: { fontSize: 20, lineHeight: 26 },
  }),
}

const styles = StyleSheet.create({
  body: { gap: spacing.sm },
  paragraph: { color: colors.text, fontFamily: fonts.sans, fontSize: 17, lineHeight: 25 },
  // A heading sat at the body's own 17px, so Medium was the only thing telling the two
  // apart, and with one weight above regular that is not enough. Size carries the rank
  // here as it does on the Mac, at the same steps above the reading size.
  heading: { fontWeight: '500', marginTop: spacing.xs },
  h1: { fontSize: 21, lineHeight: 27 },
  h2: { fontSize: 19, lineHeight: 25 },
  h3: { fontSize: 18, lineHeight: 24 },
  h5: { fontSize: 14, lineHeight: 19, color: colors.muted },
  bold: { fontWeight: '500' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through', color: colors.muted },
  inlineCode: { fontFamily: fonts.mono, fontSize: 14, color: colors.text, backgroundColor: colors.chip, borderRadius: 4, ...squircle },
  inlineCodeBlue: { color: colors.busy, backgroundColor: colors.busyWash },
  link: { color: colors.busy, textDecorationLine: 'underline' },
  // No underline, size or weight of its own: it reads as words of the sentence it sits in.
  webLink: { color: colors.busy },
  // Without the blue, the weight is what tells a link from the words around it.
  inkLink: { fontWeight: '500' },
  mention: { fontWeight: '500' },
  // Shorter than the paragraph's fixed line height, so a pill never pushes lines apart.
  pill: { flexDirection: 'row', alignItems: 'center', height: 19, maxWidth: 220, transform: [{ translateY: 2 }] },
  codePill: { paddingHorizontal: 7, borderRadius: radius.round, ...squircle, backgroundColor: colors.chip },
  codePillText: { fontFamily: fonts.mono, fontSize: 13 },
  linkPillText: { fontFamily: fonts.sans, fontWeight: '500' },
  // iOS stands an inline view low against the line; lifted 3pt it centres on the capitals (measured).
  chipGlyph: { marginRight: 3 },
  pillText: { flexShrink: 1, color: colors.text, fontFamily: fonts.sans, fontSize: 14, lineHeight: 17 },
  // A taller inline view lifts the line's top to its own, so at the bubble size a 19pt pill
  // made a one-line bubble taller and pushed its words down. At 18 the line keeps a plain
  // line's height. The half-point nudge (measured) splits the last point between the bubble's
  // centre and the capitals', which sit a point apart.
  pillInBubble: { height: 18, transform: [{ translateY: 0.5 }] },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line, marginVertical: spacing.xs },
  imageParagraph: { gap: spacing.sm },
  imageRoom: { alignItems: 'flex-start' },
  image: { backgroundColor: colors.surface2, borderRadius: radius.md, ...squircle, overflow: 'hidden' },
  imagePressed: { opacity: 0.82 },
  quote: { borderLeftWidth: 2, borderLeftColor: colors.line, paddingLeft: spacing.md },
  quoteText: { color: colors.muted },
  codeBlock: { borderRadius: radius.md, ...squircle, backgroundColor: colors.surface },
  codeInner: { padding: spacing.md },
  code: { fontFamily: fonts.mono, fontSize: 13, lineHeight: 19, color: colors.text },
  list: { gap: 4 },
  // The mark hangs in the item's indent instead of standing beside the text in a row. In a
  // bubble that sizes to its words, a row measured the text at the whole width and only then
  // shrank it by the mark's room, so the bubble kept the taller first measure (blank lines at
  // its foot) while the text was drawn wider than the bubble. With the text the item's only
  // child, its width is the bubble's less the indent from the first measure on.
  mark: { position: 'absolute', top: 0 },
  marker: { width: MARK_WIDTH, color: colors.muted, fontFamily: fonts.sans, fontSize: 17, lineHeight: 25, textAlign: 'right' },
  box: { width: MARK_WIDTH, alignItems: 'flex-end', paddingTop: 4 },
  sourceMark: { width: MARK_WIDTH, alignItems: 'flex-end', paddingTop: 5 },
  favicon: { borderRadius: radius.xs },
  pillPressed: { opacity: 0.6 },
  // A scroll view grows by default. Inside a box that sizes to its content (a DM bubble),
  // Yoga then counts free space it never hands out into that box's height, so the bubble's
  // fill runs on below its last line and under the rows after it. The style belongs on the
  // scroll view itself. On a wrapper around it, it does nothing.
  sidewaysScroll: { flexGrow: 0 },
  tableMask: { flex: 1, flexDirection: 'row' },
  tableMaskBody: { flex: 1, backgroundColor: scrims.dark.mask },
  tableFade: { width: TABLE_FADE },
  table: { minWidth: '100%', flexDirection: 'row' },
  // Spare width is shared out rather than left over, so the rules run to the edge like a
  // table and not like a stack of labels. The cap sits on the column so a cell's own
  // border still spans it; one long cell may not make a column the width of the screen.
  column: { flexGrow: 1, flexShrink: 0, maxWidth: 220 },
  cell: {
    color: colors.text,
    fontFamily: fonts.sans,
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 6,
    paddingRight: spacing.lg,
  },
  cellBox: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  // The header carries the only full-weight rule in the table, which is what separates a
  // table from a stack of rows; between the rows a hairline is enough.
  headBox: { borderBottomWidth: 1, borderBottomColor: colors.line },
  headCell: { color: colors.muted, fontWeight: '500' },
})
