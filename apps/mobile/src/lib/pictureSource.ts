/**
 * A link to a picture stored with a chat: a message's picture (its index), a delivered
 * file (`f0`) or a result's screenshot (`e`), then the signature of this server run.
 * Stored events never change their pictures and a stored chat's id is random, so the path
 * names one picture for good. The chat ids of an in-memory server are counted, so they
 * start over and do not match. Neither does a picture a tool call read or wrote (`i0`):
 * that link serves the file as it is on disk now, which may have been written again.
 */
const STORED_PICTURE = /^(https?:\/\/[^/?#]+\/media\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/[^/?#]+\/(?:\d+|e|f0))\/[\w-]{32}(?:(\?preview=1)|\?retry=\d+)?$/

/**
 * What expo-image draws for a picture's absolute link. The Mac signs its links with a new
 * key at every server start, so a stored picture is cached under its address without the
 * signature and is not fetched again after a restart. The address names the Mac, so two
 * Macs never share one. Every other link stays cached under its whole address.
 */
export function pictureSource(uri: string): { uri: string; cacheKey?: string } {
  const [, address, preview = ''] = STORED_PICTURE.exec(uri) ?? []
  return address === undefined ? { uri } : { uri, cacheKey: `${address}${preview}` }
}
