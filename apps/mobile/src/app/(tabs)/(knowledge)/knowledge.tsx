import BookOpen01Icon from '@hugeicons/core-free-icons/BookOpen01Icon'
import { buildNoteIndex, resolveNote } from '@manor/client-runtime/vault-notes'
import { useFocusEffect } from 'expo-router'
import { useCallback, useMemo, useState } from 'react'

import { ConnectGate } from '@/components/ConnectGate'
import { EmptyState } from '@/components/EmptyState'
import { FileBrowser, ROOT_PLACE, placeBehind, placeTitles, type BrowserPlace } from '@/components/FileBrowser'
import { SectionScaffold } from '@/components/SectionScaffold'
import { UsageButton } from '@/components/UsageButton'
import { useTabReset } from '@/lib/tabNavigation'
import { useWorkspaceActions, useWorkspaceSelector, useWorkspaceStatus } from '@/providers/WorkspaceProvider'
import { useBenchScreen } from '@/lib/bench'

export default function KnowledgeScreen() {
  return <ConnectGate><Vault /></ConnectGate>
}

/**
 * The vault, walked folder by folder like a project's files. The listing is asked
 * for here and not on connect, because a second brain is thousands of paths and
 * nobody pays for them until they open this screen.
 */
function Vault() {
  const vault = useWorkspaceSelector((workspace) => workspace.vault)
  const agents = useWorkspaceSelector((workspace) => workspace.agents)
  const status = useWorkspaceStatus()
  const { listVault, readVaultFile } = useWorkspaceActions()
  const [place, setPlace] = useState<BrowserPlace>(ROOT_PLACE)
  const live = status === 'live'
  useTabReset('(knowledge)', () => setPlace(ROOT_PLACE))

  // Its own file, not the vault's last read: the Search tab opens notes through the same slot.
  useFocusEffect(
    useCallback(() => {
      if (!live || vault.status !== 'ready') return
      listVault()
      if (place.file !== null) readVaultFile(place.file)
    }, [listVault, live, readVaultFile, place.file, vault.status]),
  )

  const behind = placeBehind(place)
  const { title } = placeTitles(place, 'Knowledge', vault.name ?? 'Vault')
  // What a `[[wikilink]]` resolves against, and the reason the syntax is live here at
  // all. The vault listing is notes and nothing else, which is what makes it an index;
  // the project files sheet hands the same browser none, so brackets stay brackets.
  const notes = useMemo(() => buildNoteIndex(vault.files ?? []), [vault.files])
  useBenchScreen('knowledge', vault.files !== undefined)

  const pictures = useMemo(
    () => ({ images: vault.images ?? {}, attachmentFolder: vault.attachmentFolder ?? null }),
    [vault.images, vault.attachmentFolder],
  )

  const content = vault.status === 'none' ? (
      <EmptyState icon={BookOpen01Icon} title="No Knowledge folder on this Mac" body="Check Settings → Memory & knowledge on your Mac." />
  ) : (
    <FileBrowser
      agents={agents}
      emptyText="The vault is empty, or Manor is not allowed to read it."
      files={vault.status === 'unknown' ? null : vault.files}
      live={live}
      onPlace={setPlace}
      onRead={readVaultFile}
      pictures={pictures}
      place={place}
      preview={vault.note}
      resolveWikilink={(target) => resolveNote(notes, target)}
      truncated={vault.truncated}
    />
  )

  return (
    <SectionScaffold
      onBack={behind === null ? undefined : () => setPlace(behind)}
      title={title}
      // Only the vault's root is the tab root; a folder or a note inside it is a detail.
      trailing={behind === null ? <UsageButton /> : undefined}
    >
      {content}
    </SectionScaffold>
  )
}
