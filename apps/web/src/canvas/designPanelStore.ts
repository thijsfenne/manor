import { useSyncExternalStore } from 'react'

/**
 * What ties a design card in the transcript to the Design panel beside the same chat: the
 * card asks for its design to open, the app opens the panel, the panel takes the request and
 * says which design it shows, and the card reads that back as Opened. Per chat, in memory;
 * nothing here is stored.
 */
const shown = new Map<string, string>()
const pending = new Map<string, string>()
const listeners = new Set<() => void>()
const openers = new Set<(chatId: string) => void>()

function changed() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Asks the chat's Design panel to open on `designId`; the panel opens if it is closed. */
export function requestOpenDesign(chatId: string, designId: string) {
  pending.set(chatId, designId)
  changed()
  for (const open of openers) open(chatId)
}

/** Runs `open` for every request, so the app can bring up the chat's panel. */
export function onDesignOpenRequest(open: (chatId: string) => void) {
  openers.add(open)
  return () => {
    openers.delete(open)
  }
}

/** The design a card asked the chat's panel to open, until the panel takes it. */
export function useOpenRequest(chatId: string) {
  return useSyncExternalStore(subscribe, () => pending.get(chatId))
}

/** Clears the chat's request once the panel shows the design. */
export function takeOpenRequest(chatId: string) {
  if (pending.delete(chatId)) changed()
}

/** The panel says which design it has open, or null when it shows the list or closes. */
export function setShownDesign(chatId: string, designId: string | null) {
  if ((shown.get(chatId) ?? null) === designId) return
  if (designId === null) shown.delete(chatId)
  else shown.set(chatId, designId)
  changed()
}

/** The design the chat's panel has open now, if any. */
export function useShownDesign(chatId: string) {
  return useSyncExternalStore(subscribe, () => shown.get(chatId) ?? null)
}
