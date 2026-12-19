/**
 * A path with the home folder as `~`, which is how a person reads their own folders.
 * `/Users/Shared` is nobody's home, so it stays as written.
 */
export const tildePath = (path: string): string => path.replace(/^\/Users\/(?!Shared(?:\/|$))[^/]+(?=\/|$)/, '~')

/**
 * A path cut in the middle to fit `room` characters. The start and the folder's own name
 * stay, and whole names between them give way to one `…`, fewer of them the more room
 * there is. A path that fits comes back whole. Where even the two ends do not fit they
 * still come back, and the caller's own overflow rule clips what is left.
 */
export function middlePath(path: string, room: number): string {
  if (path.length <= room) return path
  const parts = path.split('/')
  // A leading slash leaves the first part empty, so the root travels with the first name.
  const lead = parts[0] === '' ? 2 : 1
  if (parts.length <= lead + 1) return path
  const cut = (head: number, tail: number) =>
    [...parts.slice(0, head), '…', ...parts.slice(parts.length - tail)].join('/')
  let head = lead
  let tail = 1
  for (;;) {
    const before = head + tail
    // At least one name stays hidden: swapping the last one for the mark gains nothing.
    if (head + tail < parts.length - 1 && cut(head + 1, tail).length <= room) head += 1
    if (head + tail < parts.length - 1 && cut(head, tail + 1).length <= room) tail += 1
    if (head + tail === before) return cut(head, tail)
  }
}
