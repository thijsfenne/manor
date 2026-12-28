/**
 * Which names the socket's messages use. A client says it as `wire` when it opens its
 * socket, and the server names its own in `host_capabilities`. It goes up only when a
 * client and a server on either side of the change cannot read each other's messages:
 * each side then says which of the two to update instead of dropping frames one by one.
 *
 * 1 is every build from before this number, whose messages said `agent` for a bot.
 * 2 called a Track a work thread.
 */
export const WIRE_VERSION = 3

/** The version a client names in its socket's address; one that names none is from before it. */
export function wireVersionOf(requestUrl: string | undefined): number {
  const named = Number(new URL(requestUrl ?? '/', 'http://manor.invalid').searchParams.get('wire') ?? 1)
  return Number.isInteger(named) && named > 0 ? named : 1
}
