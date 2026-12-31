import { describe, expect, it } from 'vitest'
import { appName, chatFolderOf, createMachineBreakdown, parseFolders, parsePs, parseTop, type ProcessTable } from '../src/machineBreakdown.js'

const MB = 2 ** 20
const SCRATCH = '/manor-test/scratch'
const WORKTREES = '/manor-test/worktrees'

const PS = `  300     1   8.0 /opt/node/bin/node
  310   300  40.0 /Users/me/.local/bin/claude
  311   310  80.0 node
  320     1   4.0 node
  330   300   0.0 /Users/me/.local/bin/claude
  340   300   0.0 /opt/node/bin/node
  400     1   0.0 /Applications/Manor.app/Contents/MacOS/Manor
  500     1   0.8 /Applications/Design Tool.app/Contents/MacOS/Design Tool
  501   500   0.0 /Applications/Design Tool.app/Contents/Frameworks/Helper (GPU).app/Contents/MacOS/Helper (GPU)
  600     1   0.0 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
  601   600   0.0 -zsh
  602   601   0.0 vim
  700     1   0.0 /bin/sh
  701   700   0.0 /opt/homebrew/bin/mysqld
  800     1   1.6 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer
    1     0   0.0 /sbin/launchd
`
const table: ProcessTable = {
  processes: parsePs(PS).map((entry) => (entry.pid === 300 ? { ...entry, pid: process.pid } : entry.ppid === 300 ? { ...entry, ppid: process.pid } : entry)),
  memory: new Map([[process.pid, 90 * MB], [310, 200 * MB], [311, 50 * MB], [320, 300 * MB], [330, 70 * MB], [340, 10 * MB], [400, 400 * MB], [500, 100 * MB], [501, 900 * MB], [600, 30 * MB], [602, 5 * MB], [701, 450 * MB], [800, 1000 * MB]]),
  folders: new Map([
    [310, `${SCRATCH}/session-a`],
    // Started by the turn, but working in the Session's worktree.
    [311, `${WORKTREES}/project/session-a/key/Repo/apps`],
    // A server that outlived its turn: launchd is its parent now.
    [320, `${WORKTREES}/project/session-a/key/Repo`],
    [330, `${SCRATCH}/subagent`],
    [340, `${SCRATCH}/memory_writer_1`],
    [600, '/Users/me'],
  ]),
}
const CHATS: Record<string, { id: string; title: string; parentChatId: string | null }> = {
  'session-a': { id: 'session-a', title: 'Fix the login', parentChatId: null },
  'session-b': { id: 'session-b', title: 'Write the plan', parentChatId: null },
  subagent: { id: 'subagent', title: 'Look around', parentChatId: 'session-b' },
}
const breakdown = (over: Partial<Parameters<typeof createMachineBreakdown>[0]> = {}) => createMachineBreakdown({
  scratch: SCRATCH, worktrees: WORKTREES, platform: 'darwin', getChat: async (id) => CHATS[id], read: async () => table, iconSrc: (bundle) => `icon:${bundle}`, ...over,
})

describe('what uses the machine', () => {
  it('counts a Session with everything it started, also what outlived its turn', async () => {
    const { users } = await breakdown()()
    const mb = Object.fromEntries(users!.map(({ chatId, name, memory }) => [chatId ?? name, Math.round(memory / MB)]))
    expect(mb).toEqual({
      'session-a': 550,
      // A subagent counts for the chat that started it.
      'session-b': 70,
      // The server, its side work in a folder that is no chat's, and the desktop app.
      Manor: 500,
      'Design Tool': 1000,
      Terminal: 35,
      // Named after itself, not after the shell that started it.
      mysqld: 450,
      sh: 0,
      macOS: 1000,
    })
    expect(users!.find((user) => user.chatId === 'session-a')?.name).toBe('Fix the login')
  })

  it('gives an app the icon of its outermost bundle, and nothing else one', async () => {
    const { users } = await breakdown()()
    expect(Object.fromEntries(users!.filter((user) => user.iconSrc !== undefined).map((user) => [user.name, user.iconSrc]))).toEqual({
      Manor: 'icon:/Applications/Manor.app',
      'Design Tool': 'icon:/Applications/Design Tool.app',
      Terminal: 'icon:/System/Applications/Utilities/Terminal.app',
    })
  })

  it('gives CPU as a share of all cores', async () => {
    const { users } = await breakdown()()
    const os = await import('node:os')
    expect(users!.find((user) => user.chatId === 'session-a')?.cpu).toBeCloseTo(124 / os.cpus().length)
  })

  it('shares one reading between clients that ask at once, and reads again later', async () => {
    let reads = 0
    const ask = breakdown({ read: async () => { reads += 1; return table } })
    await Promise.all([ask(), ask()])
    expect(reads).toBe(1)
    await ask()
    expect(reads).toBe(2)
  })

  it('says it cannot tell when a reading fails or the machine is no Mac', async () => {
    expect(await breakdown({ platform: 'linux' })()).toEqual({ users: null })
    expect(await breakdown({ read: async () => { throw new Error('no top') } })()).toEqual({ users: null })
  })

  it('reads the units and folders macOS prints', () => {
    expect(parseTop('PID    MEM\n98908  4752K\n12     1.5G+\n7      13M  \nVM: 301T vsize\n')).toEqual(new Map([[98908, 4752 * 1024], [12, 1.5 * 2 ** 30], [7, 13 * MB]]))
    expect(parseFolders('p12\nfcwd\nn/Users/me\np13\nfcwd\nnunknown\n')).toEqual(new Map([[12, '/Users/me']]))
    expect(chatFolderOf('/manor-test/scratch-old/x', { scratch: SCRATCH, worktrees: WORKTREES })).toBeUndefined()
    expect(appName('/Users/me/Applications/Notes.app/Contents/MacOS/Notes')).toBe('Notes')
  })
})
