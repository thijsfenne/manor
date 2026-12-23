import type { AgentConfig, DeliveredFile } from '@manor/contracts'
import { isDeliveredPage } from '@manor/client-runtime/delivered-page'
import { deliveredViewerFile, dmFileReadsAs } from '@manor/client-runtime/dm-files'
import { isUnlinked } from '@manor/client-runtime/unlinked-media'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'

import { DeliveredFileCard } from '@/components/DeliveredFileCard'
import { DeliveredPage } from '@/components/DeliveredPage'
import { FileViewer } from '@/components/FileViewer'
import { spacing } from '@/theme'

/**
 * Files a persona handed over, under the answer of the turn that made them. An HTML
 * page is drawn into the thread itself, as on the Mac without a row: a tap opens it in
 * the file viewer, which holds Download. A page that cannot be drawn gets a card instead.
 * Every other file is a card with a preview (`DeliveredFileCard`). The viewer steps
 * through the turn's pages and its Markdown and text files.
 */
export function DeliveredFiles({ files, agents }: { files: readonly DeliveredFile[]; agents: readonly AgentConfig[] }) {
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [undrawn, setUndrawn] = useState<readonly string[]>([])
  if (files.length === 0) return null
  // The browser already previews PDFs and video; the viewer would only show them as a card.
  const viewable = files.filter((file) => !isUnlinked(file.src) && (isDeliveredPage(file) || (file.src !== undefined && dmFileReadsAs(file) !== null)))
  const viewports = Object.fromEntries(files.flatMap((file) => (file.viewport === undefined ? [] : [[file.id, file.viewport] as const])))
  return (
    <View style={styles.stack}>
      {files.map((file) => {
        const onRead = viewable.includes(file) ? () => setViewingId(file.id) : undefined
        if (!isDeliveredPage(file) || undrawn.includes(file.id)) return <DeliveredFileCard file={file} key={file.id} onRead={onRead} />
        return (
          <DeliveredPage
            file={file}
            key={file.id}
            onFail={() => setUndrawn((ids) => (ids.includes(file.id) ? ids : [...ids, file.id]))}
            onOpen={() => setViewingId(file.id)}
          />
        )
      })}
      {viewingId === null ? null : (
        <FileViewer agents={agents} files={viewable.map(deliveredViewerFile)} initialId={viewingId} onClose={() => setViewingId(null)} viewports={viewports} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  stack: { gap: spacing.sm },
})
