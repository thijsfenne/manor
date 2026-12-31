import { useSyncExternalStore } from 'react'
import { MACHINE_LOAD_HIGH, MACHINE_LOAD_WARN, type ClientMessage, type MachineBreakdown, type MachineLoad } from '@manor/contracts'

type Send = (message: ClientMessage) => boolean

/** One reading of every process costs the server most of a second of CPU, so an open pop-up asks no more often. */
export const BREAKDOWN_MS = 10_000

/**
 * The server machine's last reading, asked for only while a meter listens, so a window
 * without one costs the server nothing. Kept outside workspace state: a reading every
 * few seconds must not repaint the app.
 */
export function createMachineLoadStore() {
  const listeners = new Set<() => void>()
  const breakdownListeners = new Set<(breakdown: MachineBreakdown) => void>()
  let send: Send | null = null
  let load: MachineLoad | null = null

  /** Asks for one reading now; false while there is no connection. */
  const askBreakdown = () => send?.({ type: 'get_machine_breakdown' }) ?? false

  return {
    get: () => load,
    receive(next: MachineLoad): void {
      load = next
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      if (listeners.size === 1) send?.({ type: 'watch_machine_load', on: true })
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) send?.({ type: 'watch_machine_load', on: false })
      }
    },
    receiveBreakdown(breakdown: MachineBreakdown): void {
      for (const listener of breakdownListeners) listener(breakdown)
    },
    askBreakdown,
    /** Asks what uses the machine now and again while the caller listens; nothing is kept in between. */
    watchBreakdown(listener: (breakdown: MachineBreakdown) => void): () => void {
      breakdownListeners.add(listener)
      askBreakdown()
      const timer = setInterval(askBreakdown, BREAKDOWN_MS)
      return () => {
        clearInterval(timer)
        breakdownListeners.delete(listener)
      }
    },
    /** The open socket, null while there is none. The server forgets a watcher with its socket, so a new one asks again. */
    setSender(next: Send | null): void {
      send = next
      if (listeners.size > 0) send?.({ type: 'watch_machine_load', on: true })
    },
  }
}

/** Fed by the workspace socket (`useWorkspace`). */
export const machineLoad = createMachineLoadStore()

/** The reading to draw: every one while the meter always shows, else only while memory or CPU is high. */
export function useMachineLoad(always: boolean): MachineLoad | null {
  const read = () => {
    const load = machineLoad.get()
    return always || load?.high === true ? load : null
  }
  return useSyncExternalStore(machineLoad.subscribe, read, read)
}

export type LoadLevel = 'normal' | 'warn' | 'high'

export const loadLevel = (percent: number): LoadLevel =>
  percent >= MACHINE_LOAD_HIGH ? 'high' : percent >= MACHINE_LOAD_WARN ? 'warn' : 'normal'
