import { StopIcon } from '@hugeicons/core-free-icons'
import type { SubagentSummary } from '@manor/contracts'
import {
  SUBAGENT_STATE_LABEL,
  isManorSubagent,
  launchDriver,
  subagentStateOf,
  subagentTask,
  type ChatSubagent,
  type SubagentState,
} from '@manor/client-runtime/turn-trace'
import { useState } from 'react'
import { elapsedLabel } from '../../turnLabels'
import { useNowSecond } from '../../useNowSecond'
import { subagentRuntimeLine } from '../SubagentChildRows'
import { SubagentAvatar } from '../SubagentRows'
import { Branches } from '../ui/Branches'
import { PANEL_ROW_HOVER } from '../ui/dockPanel'
import { IconButton } from '../ui/IconButton'
import { Section } from './SessionSections'

/** How many rows show before the last branch offers the rest. */
const FIRST_ROWS = 6
/** A row is 36px high, with no gap to the next; the line that shows the rest is 32px. */
const ROW_STEP = 36
const ROW_CENTRE = 18
const MORE_CENTRE = 16

const ROW = `flex w-full min-w-0 cursor-pointer items-center rounded-button-sm border-0 bg-transparent pr-2 text-left text-[13px] [font-family:inherit] ${PANEL_ROW_HOVER}`

interface Listed {
  subagent: ChatSubagent
  state: SubagentState
  summary: SubagentSummary | undefined
}

/** Running first, then failed, then the rest; launch order within each. */
const RANK: Record<SubagentState, number> = { running: 0, failed: 1, stopped: 2, done: 2 }

/**
 * The last section of the Session panel: the level's subagents, a row each. Several hang
 * from the title on one branching line, the way a project thread lists its Sessions; one
 * stands without it.
 */
export function SessionAgents({ subagents, summary, onOpen, onStop }: {
  /** Newest first, as `chatSubagents` gives them. */
  subagents: readonly ChatSubagent[]
  summary: (childId: string) => SubagentSummary | undefined
  onOpen: (toolCallId: string) => void
  /** False when the request could not be sent. */
  onStop: (toolCallId: string) => boolean
}) {
  const [all, setAll] = useState(false)
  const rows = subagents.map((subagent): Listed => {
    const childId = subagent.step.subagent?.childChatId
    return { subagent, state: subagentStateOf(subagent, summary), summary: childId === undefined ? undefined : summary(childId) }
  }).reverse().sort((a, b) => RANK[a.state] - RANK[b.state])
  const now = useNowSecond(rows.some((row) => row.state === 'running'))
  if (rows.length === 0) return null
  const shown = all ? rows : rows.slice(0, FIRST_ROWS)
  const hidden = rows.length - shown.length
  const several = rows.length > 1
  const inset = several ? 'pl-1' : 'pl-2'
  return (
    <Section title="Agents">
      <div className={`relative ${several ? 'pl-6.5' : ''}`}>
        {several ? (
          // Starts under the title's first letter.
          <Branches className="left-[7px]" rows={[...shown.map((_, index) => index * ROW_STEP + ROW_CENTRE), ...(hidden === 0 ? [] : [shown.length * ROW_STEP + MORE_CENTRE])]} />
        ) : null}
        <ul aria-label="Agents" className="m-0 flex list-none flex-col p-0">
          {shown.map((row) => <AgentRow key={row.subagent.step.key} row={row} inset={inset} now={now} onOpen={onOpen} onStop={onStop} />)}
        </ul>
        {hidden === 0 ? null : (
          <button type="button" className={`${ROW} ${inset} h-8 text-muted`} onClick={() => setAll(true)}>Show {hidden} more</button>
        )}
      </div>
    </Section>
  )
}

function AgentRow({ row: { subagent, state, summary }, inset, now, onOpen, onStop }: {
  row: Listed
  /** Where the face starts: beside its branch, or under the title without one. */
  inset: string
  now: number
  onOpen: (toolCallId: string) => void
  onStop: (toolCallId: string) => boolean
}) {
  const [stopping, setStopping] = useState(false)
  const { step } = subagent
  const title = subagentTask(step)
  const driver = summary?.driver ?? launchDriver(step.subagent)
  const callId = step.toolCallId
  // A provider's own helper only stops with its turn.
  const stop = state === 'running' && callId !== undefined && isManorSubagent(step) ? () => setStopping(onStop(callId)) : undefined
  const failed = state === 'failed'
  const started = summary?.startedAt ?? step.startedAt
  const ended = summary?.endedAt
  const trailing = failed || state === 'stopped' ? SUBAGENT_STATE_LABEL[state]
    : state === 'running' ? (summary?.ask !== undefined ? 'Waiting' : elapsedLabel(started, now))
    : ended === undefined ? SUBAGENT_STATE_LABEL[state] : elapsedLabel(started, ended)
  const runtime = summary === undefined ? undefined : subagentRuntimeLine(summary)
  return (
    <li className="group relative min-w-0">
      <button
        type="button"
        className={`${ROW} ${inset} h-9 gap-2.5 group-hover:bg-surface-2`}
        title={[title, runtime, SUBAGENT_STATE_LABEL[state]].filter(Boolean).join('\n')}
        onClick={() => { if (callId !== undefined) onOpen(callId) }}
      >
        <SubagentAvatar driver={driver} state={state} edge="border-sidebar group-hover:border-surface-2" />
        <span className="min-w-0 flex-1 truncate font-medium text-text">{title}</span>
        <span className={`flex-none text-meta tabular-nums ${failed ? 'text-danger' : 'text-dim'} ${stop === undefined ? '' : 'group-focus-within:opacity-0 group-hover:opacity-0 [@media(hover:none)]:opacity-0'}`}>{trailing}</span>
      </button>
      {stop === undefined ? null : (
        <IconButton
          icon={StopIcon}
          size={24}
          iconSize={13}
          label={`Stop subagent ${title}`}
          title="Stop subagent"
          disabled={stopping}
          className="absolute top-1.5 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
          onClick={stop}
        />
      )}
    </li>
  )
}
